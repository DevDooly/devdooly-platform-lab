// Node 24, JDK 21, Docker, curl with AWS SigV4. No npm dependencies.
import { createCluster, brokerPorts, replicatedClient } from './ha/nodes.mjs';
import { clusterId, controlBroker } from './broker.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, createReadStream, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export const images = {
  kafka: 'apache/kafka:4.1.2@sha256:5cc2a2fd93fa2687b44015eee04fb2c3edd9e526bd64bf8bec5ff1e268772e0e',
  db: 'mariadb:11.8.9@sha256:6422478cb8e159f080fb1d8ccf65101e26fe51385787fde7d16c3b165a331f15',
  garage: 'dxflrs/garage@sha256:0d7c74fc8ca6fef68a5a941c0e7558c8b1e92ba3588fa7505400e1350456c796',
};
const jar = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(import.meta.dirname, '../../apps/api/target/lab.jar');
let prefix, label, dir;
const bucket = 'lab-rebuild';
const containers = [];
const jvmEnv = {};
for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG']) {
  if (process.env[name]) jvmEnv[name] = process.env[name];
}
let network,
  dockerHost,
  interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    interrupted = true;
  });

function command(bin, args, { env = process.env, timeout = 30000, input, binary = false } = {}) {
  const result = spawnSync(bin, args, { timeout, env, input, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) {
    // Never emit CLI arguments, output or credentials.
    const cause = result.error?.code ?? 'exit ' + result.status;
    throw new Error(bin + ' ' + (bin === 'docker' ? args.at(2) : 'request') + ' failed (' + cause + ')');
  }
  return binary ? result.stdout : result.stdout.toString('utf8').trim();
}

function docker(args, options) {
  return command('docker', ['--host', dockerHost, ...args], options);
}

function create(role, port, env, options = [], image = images[role], args = []) {
  const id = docker(
    [
      'create',
      '--pull=never',
      '--name',
      prefix + '-' + role,
      '--label',
      label,
      '--network',
      network,
      ...(port ? ['--publish', '127.0.0.1:' + port] : []),
      ...Object.keys(env).flatMap((name) => ['--env', name]),
      ...options,
      image,
      ...args,
    ],
    { env: { ...process.env, ...env } },
  );
  assert.match(id, /^[a-f0-9]{64}$/);
  containers.push(id);
  return id;
}

export async function until(description, probe, seconds = 70) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline && !interrupted) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await wait(500);
  }
  throw new Error(description + ' unavailable' + (last ? ' (' + last.message + ')' : ''));
}

async function reservePort(port) {
  const server = createServer();
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  const selected = server.address().port;
  await new Promise((ok) => server.close(ok));
  return selected;
}

function singleBroker(kafkaBackup) {
  const cluster = clusterId(kafkaBackup);
  const kafka = create('kafka', '19092:19092', {
    CLUSTER_ID: cluster,
    KAFKA_LOG_DIRS: '/var/lib/kafka/data',
    KAFKA_NODE_ID: '1',
    KAFKA_PROCESS_ROLES: 'broker,controller',
    KAFKA_LISTENERS: 'BROKER://0.0.0.0:19092,CONTROLLER://127.0.0.1:19093',
    KAFKA_ADVERTISED_LISTENERS: 'BROKER://127.0.0.1:19092',
    KAFKA_CONTROLLER_QUORUM_VOTERS: '1@127.0.0.1:19093',
    KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: 'BROKER:PLAINTEXT,CONTROLLER:PLAINTEXT',
    KAFKA_INTER_BROKER_LISTENER_NAME: 'BROKER',
    KAFKA_CONTROLLER_LISTENER_NAMES: 'CONTROLLER',
    KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: '1',
    KAFKA_OFFSETS_TOPIC_NUM_PARTITIONS: '1',
    KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: '1',
    KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: '1',
    KAFKA_AUTO_CREATE_TOPICS_ENABLE: 'true',
    KAFKA_NUM_PARTITIONS: '1',
    KAFKA_DEFAULT_REPLICATION_FACTOR: '1',
    KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: '0',
    KAFKA_HEAP_OPTS: '-Xms256m -Xmx512m',
  });
  const controller = controlBroker({
    id: kafka,
    cluster,
    docker,
    label,
    image: images.kafka,
    idle: () => processes.size === 0,
  });
  if (kafkaBackup !== undefined) controller.restore(kafkaBackup);
  return { broker: kafka, controller };
}

async function provision(kafkaBackup, multiBroker, nodeCluster) {
  dockerHost = command('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  assert.match(
    dockerHost,
    /^(npipe:\/\/\/\/[.]\/pipe\/docker(DesktopLinuxEngine|_engine)|unix:\/\/\/[^:]+)$/,
  );
  // The VM supervisor has already bound all three local SSH forwards.
  const ports = nodeCluster ? [] : multiBroker ? brokerPorts : [19092];
  for (const port of [13306, 13900, ...ports]) await reservePort(port);
  for (const image of Object.values(images)) docker(['image', 'inspect', '--format', '{{.Id}}', image]);
  const created = docker(['network', 'create', '--label', label, prefix]);
  assert.match(created, /^[a-f0-9]{64}$/);
  network = created;
  const kafka = nodeCluster
    ? { ha: replicatedClient(dir, nodeCluster, until) }
    : multiBroker
      ? createCluster({ create, image: images.kafka, dir, until, docker, label })
      : singleBroker(kafkaBackup);
  if (multiBroker) jvmEnv.LAB_KAFKA_BOOTSTRAP = kafka.ha.bootstrap;
  const db = create('db', '13306:3306', {
    MARIADB_DATABASE: 'lab_rebuild',
    MARIADB_USER: 'lab_rebuild',
    MARIADB_ROOT_PASSWORD: randomBytes(24).toString('hex'),
    MARIADB_PASSWORD: jvmEnv.LAB_DB_PASSWORD,
  });
  const garage = create('garage', '13900:3900', {});
  const config = join(dir, 'garage.toml');
  writeFileSync(
    config,
    [
      'metadata_dir="/meta"',
      'data_dir="/data"',
      'db_engine="sqlite"',
      'replication_factor=1',
      'rpc_secret="' + randomBytes(32).toString('hex') + '"',
      'rpc_bind_addr="127.0.0.1:3901"',
      'rpc_public_addr="127.0.0.1:3901"',
      '[s3_api]',
      's3_region="us-east-1"',
      'api_bind_addr="0.0.0.0:3900"',
      'root_domain=".s3.invalid"',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  docker(['cp', config, garage + ':/etc/garage.toml']);
  for (const id of containers) docker(['start', id]);

  const run = (...args) => docker(['exec', garage, '/garage', '-c', '/etc/garage.toml', ...args]);
  const node = (await until('Garage', () => run('node', 'id', '--quiet'))).split('@')[0];
  assert.match(node, /^[0-9a-f]{64}$/);
  run('layout', 'assign', '-z', 'local', '-c', '128M', node);
  run('layout', 'apply', '--version', '1');
  const api = (op, payload) => {
    const output = run('json-api', op, JSON.stringify(payload));
    try {
      return JSON.parse(output);
    } catch {
      throw new Error('Invalid Garage response for ' + op);
    }
  };
  const store = api('CreateBucket', { globalAlias: bucket });
  const key = api('CreateKey', { name: prefix });
  const validKey = (value) => typeof value === 'string' && /^[a-zA-Z0-9]+$/.test(value);
  if (!validKey(key?.accessKeyId) || !validKey(key?.secretAccessKey)) {
    throw new Error('Garage credentials missing or malformed');
  }
  api('AllowBucketKey', {
    bucketId: store.id,
    accessKeyId: key.accessKeyId,
    permissions: { read: true, write: true, owner: false },
  });
  jvmEnv.LAB_ACCESS_KEY = key.accessKeyId;
  jvmEnv.LAB_SECRET_KEY = key.secretAccessKey;
  await until(
    'MariaDB',
    () => {
      docker(['exec', db, 'healthcheck.sh', '--connect', '--innodb_initialized']);
      return true;
    },
    100,
  );
  if (multiBroker) {
    await kafka.ha.prepare();
  } else {
    await until('Kafka', () => {
      docker([
        'exec',
        kafka.broker,
        '/opt/kafka/bin/kafka-topics.sh',
        '--bootstrap-server',
        '127.0.0.1:19092',
        '--list',
      ]);
      return true;
    });
  }
  return { ...kafka, db };
}

function s3(key, extra = [], bytes = '') {
  const user = jvmEnv.LAB_ACCESS_KEY + ':' + jvmEnv.LAB_SECRET_KEY;
  const result = command(
    'curl',
    [
      '-q',
      '--silent',
      '--write-out',
      '%{http_code}',
      '--max-time',
      '5',
      '--noproxy',
      '*',
      '--aws-sigv4',
      'aws:amz:us-east-1:s3',
      '--header',
      'x-amz-content-sha256: ' + createHash('sha256').update(bytes).digest('hex'),
      '--config',
      '-',
      ...extra,
      'http://127.0.0.1:13900/' + bucket + '/' + key,
    ],
    { input: 'user = "' + user + '"\n', binary: true },
  );
  const status = result.subarray(-3).toString();
  const body = result.subarray(0, -3);
  return { status, body };
}

export function readObject(key, allowMissing = false) {
  const { status, body } = s3(key);
  if (allowMissing && status === '404' && body.toString().includes('<Code>NoSuchKey</Code>')) return null;
  assert.equal(status, '200', 'Garage GET ' + key);
  return body;
}

export function objectNames() {
  const { status, body } = s3('?list-type=2');
  assert.equal(status, '200', 'Garage ListObjectsV2');
  const xml = body.toString('utf8');
  assert.match(xml, /<IsTruncated>false<\/IsTruncated>/);
  const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1]).sort();
  assert.ok(xml.includes('<KeyCount>' + keys.length + '</KeyCount>'));
  return keys;
}

export function restoreObject(name, bytes) {
  assert.ok(dir && processes.size === 0, 'Restore requires a stopped app');
  assert.match(name, /^synthetic-(?:v1-seed-4[23]|v[23]-seed-42)\/(raw\.ndjson|result\.json|failures\.json)$/);
  const path = join(dir, 'object.bin');
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  try {
    const type = name.endsWith('.ndjson') ? 'application/x-ndjson' : 'application/json';
    const { status } = s3(
      name,
      [
        '--request',
        'PUT',
        '--header',
        'If-None-Match: *',
        '--header',
        'Content-Type: ' + type,
        '--data-binary',
        '@' + path,
      ],
      bytes,
    );
    assert.equal(status, '200', 'Garage PUT ' + name);
    assert.ok(readObject(name).equals(bytes), 'byte comparison: ' + name);
  } finally {
    rmSync(path, { force: true });
  }
}

export function dump(db) {
  assert.ok(containers.includes(db) && processes.size === 0, 'Dump requires an owned, idle DB');
  const sql = docker(
    [
      'exec',
      '--env',
      'MYSQL_PWD',
      db,
      'mariadb-dump',
      '--user=lab_rebuild',
      '--single-transaction',
      '--skip-lock-tables',
      '--skip-add-drop-table',
      '--skip-add-locks',
      '--skip-comments',
      '--skip-triggers',
      '--order-by-primary',
      '--hex-blob',
      'lab_rebuild',
    ],
    { env: { ...process.env, MYSQL_PWD: jvmEnv.LAB_DB_PASSWORD }, binary: true },
  );
  assert.ok(sql.includes('CREATE TABLE') && sql.includes('lab_event'), 'Missing dump schema');
  return sql;
}

export function restoreDatabase(db, sql) {
  assert.ok(containers.includes(db) && processes.size === 0, 'Restore requires an owned, idle DB');
  assert.equal(query(db, 'SHOW TABLES'), '', 'Only restore into an empty database');
  docker(
    [
      'exec',
      '--interactive',
      '--env',
      'MYSQL_PWD',
      db,
      'mariadb',
      '--user=lab_rebuild',
      '--database=lab_rebuild',
      '--binary-mode',
    ],
    { env: { ...process.env, MYSQL_PWD: jvmEnv.LAB_DB_PASSWORD }, input: sql },
  );
}

export function checkFreshBroker(broker) {
  assert.ok(containers.includes(broker));
  const names = docker([
    'exec',
    broker,
    '/opt/kafka/bin/kafka-topics.sh',
    '--bootstrap-server',
    '127.0.0.1:19092',
    '--list',
  ]);
  assert.ok(!names.split(/\s+/).includes('lab-rebuild-v1'));
}

export function query(db, sql) {
  return docker(
    [
      'exec',
      '--env',
      'MYSQL_PWD',
      db,
      'mariadb',
      '--user=lab_rebuild',
      '--database=lab_rebuild',
      '--batch',
      '--skip-column-names',
      '--raw',
      '--execute',
      sql,
    ],
    { env: { ...process.env, MYSQL_PWD: jvmEnv.LAB_DB_PASSWORD } },
  );
}

export function offsets(broker, allowUncommitted = false) {
  const kafka = (tool, ...args) =>
    docker([
      'exec',
      broker,
      '/opt/kafka/bin/kafka-' + tool + '.sh',
      '--bootstrap-server',
      '127.0.0.1:19092',
      ...args,
    ]);
  const group = 'lab-rebuild-worker-v1';
  const topic = 'lab-rebuild-v1';
  if (allowUncommitted && !kafka('consumer-groups', '--list').split(/\s+/).includes(group)) {
    // 첫 DB 커밋 전에 종료하면 이 그룹이 offset을 한 번도 저장하지 않았을 수 있다.
    const log = kafka('get-offsets', '--topic', topic, '--time', 'latest');
    const match = /^lab-rebuild-v1:0:(\d+)$/.exec(log);
    assert.ok(match, 'expected one Kafka partition');
    return { committed: null, end: Number(match[1]), lag: null };
  }
  const output = kafka('consumer-groups', '--group', group, '--describe');
  const rows = output
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter((row) => row[0] === group);
  assert.equal(rows.length, 1, 'Kafka partition count');
  const [, name, partition, committed, end, lag] = rows[0];
  assert.equal(name, topic);
  assert.equal(partition, '0');
  for (const value of [committed, end, lag]) assert.match(value, /^\d+$/);
  return { committed: Number(committed), end: Number(end), lag: Number(lag) };
}

export const expected = {
  'synthetic-v1-seed-42': [12, 7, 3, 2, 0],
  'synthetic-v1-seed-43': [12, 12, 0, 0, 0],
  'synthetic-v2-seed-42': [1000, 500, 300, 200, 0],
};

// Preserve the three-input sequence used by the worker and broker fault drills.
export const batchExpected = { ...expected, 'synthetic-v3-seed-42': [20_000, 15_000, 3_000, 2_000, 0] };

export async function records(api, total = 3, plan = Object.keys(batchExpected)) {
  const jobs = await api('/api/jobs/observation');
  const runs = await api('/api/demo/runs');
  const outcomes = {};
  assert.equal(jobs.mode, 'integration');
  for (const list of [jobs.items, runs.items]) {
    assert.deepEqual(list.map((row) => row.id).sort(), plan.slice(0, total).sort());
  }
  for (const run of runs.items) {
    assert.equal(run.status, 'COMPLETED');
    assert.deepEqual(
      [run.inputCount, run.successCount, run.failureCount, run.duplicateCount, run.pendingCount],
      batchExpected[run.id.split('-job-')[0]],
    );
    const job = jobs.items.find((item) => item.id === run.id);
    assert.ok(job.completedAt && job.exportedAt);
    const detail = await api('/api/demo/runs/' + run.id);
    assert.equal(detail.outcomes.length, run.inputCount);
    outcomes[run.id] = detail.outcomes;
    for (const [name, hash] of [
      ['raw.ndjson', job.sourceHash],
      ['result.json', job.resultHash],
      ['failures.json', job.failuresHash],
    ]) {
      const bytes = readObject(run.id + '/' + name);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, name + ' checksum');
      if (name === 'result.json') assert.deepEqual(JSON.parse(bytes), detail.outcomes);
      if (name === 'failures.json')
        assert.deepEqual(
          JSON.parse(bytes),
          detail.outcomes.filter((o) => o.status === 'FAILED'),
        );
      if (name === 'raw.ndjson') assert.equal(bytes.toString().trim().split('\n').length, run.inputCount);
    }
  }
  return { jobs: jobs.items, runs: runs.items, outcomes };
}

export async function snapshot(api, broker, total = 3) {
  const state = await records(api, total);
  const position = offsets(broker);
  assert.deepEqual(position, { committed: total, end: total, lag: 0 });
  return { ...state, offsets: position };
}

const processes = new Set();

// Only handles returned by this spawn belong to the test. No PID discovery or shell processes.
export function launch(role, { barrier, id, port, standby } = {}) {
  if (interrupted) throw new Error('Interrupted');
  const env = { ...jvmEnv };
  if (role === 'api' || role === 'submit') {
    delete env.LAB_ACCESS_KEY;
    delete env.LAB_SECRET_KEY;
  }
  const args = [
    '-jar',
    'lab.jar',
    '--spring.profiles.active=' + (barrier ? 'integration,fault-test' : 'integration'),
  ];
  if (role !== 'batch') args.push('--lab.role=' + role);
  if (port) args.push('--server.port=' + port, '--management.endpoint.health.probes.enabled=true');
  if (barrier) args.push('--lab.test-barrier=' + barrier);
  if (standby === false) args.push('--lab.standby=false');
  if (id) args.push('--lab.run-id=' + id);
  const child = spawn('java', args, { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const app = { role, exited: false, logs: '', stdout: '' };
  processes.add(app);
  for (const output of [child.stdout, child.stderr]) {
    output.on('data', (data) => {
      app.logs = (app.logs + data.toString()).slice(-32768);
      if (output === child.stdout) app.stdout = (app.stdout + data.toString()).slice(-32768);
      if (app.stdout.includes('LAB_WORKER_ACTIVE generation=')) app.activeAt ??= performance.now();
      if (app.stdout.includes('LAB_BARRIER ')) app.barrierAt ??= performance.now();
    });
  }
  child.on('error', () => {
    app.failed = true;
  });
  child.on('close', (code, signal) => {
    app.exited = true;
    app.code = code;
    app.signal = signal;
    processes.delete(app);
  });
  app.failure = () => {
    const types = app.logs
      .split(/\r?\n/)
      .filter((line) => /^(Caused by: |[a-z]+\.[a-z.]+[A-Z]\w*Exception)/.test(line))
      .map((line) => line.replace(/^Caused by: /, '').split(':')[0])
      .filter((name) => /^[a-zA-Z0-9.$]+$/.test(name));
    return new Error(role + ' JVM exited (' + app.code + '): ' + types.join(' → '));
  };
  app.waitFor = async (description, probe, seconds = 90) => {
    const result = await until(description, () => app.exited || probe(), seconds);
    if (app.exited) throw app.failure();
    return result;
  };
  app.stop = async (force = false) => {
    if (app.exited && !force) return;
    assert.ok(!app.exited && processes.has(app), role + ' JVM already stopped');
    assert.ok(child.kill(force ? 'SIGKILL' : 'SIGTERM'), role + ' JVM stop failed');
    const deadline = Date.now() + 10_000;
    while (!app.exited && Date.now() < deadline) await wait(50);
    if (!app.exited && !force) return app.stop(true);
    assert.ok(app.exited && !app.failed, role + ' JVM close event missing');
    if (force)
      assert.ok(
        app.signal === 'SIGKILL' || (process.platform === 'win32' && app.code === 1),
        'expected forced exit',
      );
  };
  return app;
}

export async function startApi(role = 'api') {
  const port = await reservePort(0);
  const app = launch(role, { port });
  app.url = 'http://127.0.0.1:' + port;
  app.get = async (path) => {
    const response = await fetch(app.url + path, {
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
    return response.json();
  };
  await app.waitFor(
    'ApplicationRunner',
    async () => (await app.get('/actuator/health/readiness')).status === 'UP',
    140,
  );
  return app;
}

function cleanup() {
  const failed = [];
  for (const id of containers.reverse()) {
    try {
      docker(['container', 'rm', '--force', '--volumes', id]);
    } catch {
      failed.push(id);
    }
  }
  if (network) {
    try {
      docker(['network', 'rm', network]);
    } catch {
      failed.push(network);
    }
  }
  for (const name of ['garage.toml', 'lab.jar']) rmSync(join(dir, name), { force: true });
  // Only the probe's private dependency directory, under this run's mkdtemp.
  rmSync(join(dir, 'BOOT-INF'), { recursive: true, force: true });
  rmdirSync(dir);
  if (failed.length) throw new Error('Cleanup incomplete for ' + failed.join(', '));
}

export async function withLab(run, { kafkaBackup, multiBroker = false, nodeCluster } = {}) {
  if (nodeCluster !== undefined) {
    assert.ok(multiBroker && process.env.RUNNER_ENVIRONMENT === 'github-hosted');
    assert.match(nodeCluster, /^[a-zA-Z0-9_-]{22}$/);
  }
  assert.ok(!multiBroker || kafkaBackup === undefined, 'Single-broker backups require a single broker');
  if (dir || interrupted) throw new Error('Only one local fixture can run at a time');
  const nonce = randomBytes(12).toString('hex');
  prefix = 'lab-it-' + nonce;
  label = 'devdooly.rebuild.it=' + nonce;
  jvmEnv.LAB_DB_PASSWORD = randomBytes(24).toString('hex');
  dir = mkdtempSync(join(tmpdir(), prefix + '-'));
  try {
    const copy = join(dir, 'lab.jar');
    copyFileSync(jar, copy);
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(copy)) digest.update(chunk);
    console.error('Creating isolated Docker services on loopback…');
    return await run({
      ...(await provision(kafkaBackup, multiBroker, nodeCluster)),
      jarSha256: digest.digest('hex'),
    });
  } finally {
    const results = await Promise.allSettled([...processes].map((app) => app.stop()));
    cleanup();
    containers.length = 0;
    dir = network = undefined;
    delete jvmEnv.LAB_KAFKA_BOOTSTRAP;
    delete jvmEnv.LAB_DB_PASSWORD;
    delete jvmEnv.LAB_ACCESS_KEY;
    delete jvmEnv.LAB_SECRET_KEY;
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
    console.error('Removed test containers, anonymous volumes, network and temporary files.');
  }
}
