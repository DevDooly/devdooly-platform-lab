// Node 24, JDK 21, Docker, curl with AWS SigV4. No npm dependencies.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const images = {
  kafka: 'apache/kafka:4.1.2@sha256:5cc2a2fd93fa2687b44015eee04fb2c3edd9e526bd64bf8bec5ff1e268772e0e',
  db: 'mariadb:11.8.9@sha256:6422478cb8e159f080fb1d8ccf65101e26fe51385787fde7d16c3b165a331f15',
  garage: 'dxflrs/garage@sha256:0d7c74fc8ca6fef68a5a941c0e7558c8b1e92ba3588fa7505400e1350456c796',
};
const jar = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(import.meta.dirname, '../../apps/api/target/lab.jar');
const nonce = randomBytes(12).toString('hex');
const prefix = 'lab-it-' + nonce;
const label = 'devdooly.rebuild.it=' + nonce;
const dir = mkdtempSync(join(tmpdir(), prefix + '-'));
const bucket = 'lab-rebuild';
const containers = [];
const jvmEnv = {};
for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG']) {
  if (process.env[name]) jvmEnv[name] = process.env[name];
}
jvmEnv.LAB_DB_PASSWORD = randomBytes(24).toString('hex');
let network,
  dockerHost,
  interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    interrupted = true;
  });

function command(bin, args, { env = process.env, timeout = 30000, input, binary = false } = {}) {
  const result = spawnSync(bin, args, { timeout, env, input, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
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

function create(role, port, env, options = []) {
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
      '--publish',
      '127.0.0.1:' + port,
      ...Object.keys(env).flatMap((name) => ['--env', name]),
      ...options,
      images[role],
    ],
    { env: { ...process.env, ...env } },
  );
  assert.match(id, /^[a-f0-9]{64}$/);
  containers.push(id);
  return id;
}

async function until(description, probe, seconds = 70) {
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

async function provision() {
  dockerHost = command('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  assert.match(
    dockerHost,
    /^(npipe:\/\/\/\/[.]\/pipe\/docker(DesktopLinuxEngine|_engine)|unix:\/\/\/[^:]+)$/,
  );
  for (const port of [13306, 13900, 19092]) await reservePort(port);
  for (const image of Object.values(images)) docker(['image', 'inspect', '--format', '{{.Id}}', image]);
  const created = docker(['network', 'create', '--label', label, prefix]);
  assert.match(created, /^[a-f0-9]{64}$/);
  network = created;
  const kafka = create('kafka', '19092:19092', {
    CLUSTER_ID: randomBytes(16).toString('base64url'),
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
  const api = (op, payload) => JSON.parse(run('json-api', op, JSON.stringify(payload)));
  const store = api('CreateBucket', { globalAlias: bucket });
  const key = api('CreateKey', { name: prefix });
  api('AllowBucketKey', {
    bucketId: store.id,
    accessKeyId: key.accessKeyId,
    permissions: { read: true, write: true, owner: false },
  });
  if (!/^[a-zA-Z0-9]+$/.test(key.accessKeyId) || !/^[a-zA-Z0-9]+$/.test(key.secretAccessKey)) {
    throw new Error('Garage credentials missing or malformed');
  }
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
  await until('Kafka', () => {
    docker([
      'exec',
      kafka,
      '/opt/kafka/bin/kafka-topics.sh',
      '--bootstrap-server',
      '127.0.0.1:19092',
      '--list',
    ]);
    return true;
  });
  return kafka;
}

function readObject(key) {
  const user = jvmEnv.LAB_ACCESS_KEY + ':' + jvmEnv.LAB_SECRET_KEY;
  return command(
    'curl',
    [
      '-q',
      '--silent',
      '--fail',
      '--max-time',
      '5',
      '--noproxy',
      '*',
      '--aws-sigv4',
      'aws:amz:us-east-1:s3',
      '--config',
      '-',
      'http://127.0.0.1:13900/' + bucket + '/' + key,
    ],
    { input: 'user = "' + user + '"\n', binary: true },
  );
}

function offsets(broker) {
  const output = docker([
    'exec',
    broker,
    '/opt/kafka/bin/kafka-consumer-groups.sh',
    '--bootstrap-server',
    '127.0.0.1:19092',
    '--group',
    'lab-rebuild-worker-v1',
    '--describe',
  ]);
  const rows = output
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter((row) => row[0] === 'lab-rebuild-worker-v1');
  assert.equal(rows.length, 1, 'Kafka partition count');
  const position = rows[0].slice(1, 6);
  assert.deepEqual(position, ['lab-rebuild-v1', '0', '3', '3', '0']);
  return position;
}

const expected = {
  'synthetic-v1-seed-42': [12, 7, 3, 2, 0],
  'synthetic-v1-seed-43': [12, 12, 0, 0, 0],
  'synthetic-v2-seed-42': [1000, 500, 300, 200, 0],
};

async function snapshot(api, broker) {
  const jobs = await api('/api/jobs/observation');
  const runs = await api('/api/demo/runs');
  assert.equal(jobs.mode, 'integration');
  for (const list of [jobs.items, runs.items]) {
    assert.deepEqual(list.map((row) => row.id).sort(), Object.keys(expected).sort());
  }
  for (const run of runs.items) {
    assert.equal(run.status, 'COMPLETED');
    assert.deepEqual(
      [run.inputCount, run.successCount, run.failureCount, run.duplicateCount, run.pendingCount],
      expected[run.id],
    );
    const job = jobs.items.find((item) => item.id === run.id);
    assert.ok(job.completedAt && job.exportedAt);
    const detail = await api('/api/demo/runs/' + run.id);
    assert.equal(detail.outcomes.length, run.inputCount);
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
  return { jobs: jobs.items, runs: runs.items, offsets: offsets(broker) };
}

async function boot(broker) {
  const port = await reservePort(0);
  const app = spawn(
    'java',
    [
      '-jar',
      'lab.jar',
      '--spring.profiles.active=integration',
      '--server.port=' + port,
      '--management.endpoint.health.probes.enabled=true',
    ],
    { cwd: dir, env: jvmEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let logs = '',
    exited = false;
  const closed = new Promise((ok) =>
    app.on('close', () => {
      exited = true;
      ok();
    }),
  );
  app.on('error', () => {
    exited = true;
  });
  for (const stream of [app.stdout, app.stderr]) {
    stream.on('data', (chunk) => {
      logs = (logs + chunk.toString()).slice(-32768);
    });
  }
  const api = async (path) => {
    const response = await fetch('http://127.0.0.1:' + port + path, {
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
    return response.json();
  };
  try {
    await until(
      'ApplicationRunner',
      async () => exited || (await api('/actuator/health/readiness')).status === 'UP',
      140,
    );
    if (exited) {
      const failures = logs
        .split(/\r?\n/)
        .filter((line) => /^(Caused by: |[a-z]+\.[a-z.]+[A-Z]\w*Exception)/.test(line));
      const types = failures.map((line) => line.replace(/^Caused by: /, '').split(':')[0]);
      throw new Error('JVM stopped: ' + types.filter((name) => /^[a-zA-Z0-9.$]+$/.test(name)).join(' → '));
    }
    return await snapshot(api, broker);
  } finally {
    if (!exited) app.kill('SIGKILL');
    await closed;
  }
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
  rmdirSync(dir);
  if (failed.length) throw new Error('Cleanup incomplete for ' + failed.join(', '));
  console.log('Removed test containers, anonymous volumes, network and temporary files.');
}

try {
  copyFileSync(jar, join(dir, 'lab.jar'));
  console.log('Creating isolated Docker services on loopback…');
  const broker = await provision();
  console.log('Starting integration profile…');
  const before = await boot(broker);
  console.log('First boot: 3 runs, 1024 outcomes, 9 verified objects, Kafka offset/end 3/3.');
  const after = await boot(broker);
  assert.deepEqual(after, before);
  console.log('Restart: job timestamps, run summaries, object hashes and Kafka offsets unchanged.');
} catch (error) {
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  cleanup();
}
