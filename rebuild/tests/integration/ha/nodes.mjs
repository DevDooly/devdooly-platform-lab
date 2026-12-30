import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const brokerPorts = [19092, 29092, 39092];
const bootstrap = brokerPorts.map((p) => '127.0.0.1:' + p).join(',');
const controllers = [101, 102, 103];
const brokers = [1, 2, 3];
const control = (n) => 'control' + n + ':9093';
const uuid = () => randomBytes(16).toString('base64url');
const storage = '/var/lib/kafka/data';

// Format the fresh anonymous volume exactly once. A restart must use the original log.
const start = `
set -eu
conf=/tmp/lab.properties
printf '%s\\n' "$LAB_PROPERTIES" > "$conf"
if [ ! -e /tmp/lab-formatted ]; then
  if [ -n "$LAB_VOTERS" ]; then
    set -- --initial-controllers "$LAB_VOTERS"
  else
    set -- --no-initial-controllers
  fi
  /opt/kafka/bin/kafka-storage.sh format --config "$conf" --cluster-id "$CLUSTER_ID" "$@"
  touch /tmp/lab-formatted
fi
test -s /var/lib/kafka/data/meta.properties
exec /opt/kafka/bin/kafka-server-start.sh "$conf"
`;

function properties(id, controller) {
  const common = [
    'node.id=' + id,
    'process.roles=' + (controller ? 'controller' : 'broker'),
    'log.dirs=' + storage,
    'controller.quorum.bootstrap.servers=' + controllers.map(control).join(','),
    'controller.listener.names=CONTROLLER',
    'listener.security.protocol.map=CONTROLLER:PLAINTEXT,INTERNAL:PLAINTEXT,HOST:PLAINTEXT',
    'inter.broker.listener.name=INTERNAL',
    'default.replication.factor=3',
    'min.insync.replicas=2',
    'offsets.topic.replication.factor=3',
    'offsets.topic.num.partitions=1',
    'transaction.state.log.replication.factor=3',
    'transaction.state.log.min.isr=2',
    'unclean.leader.election.enable=false',
  ];
  const settings = controller
    ? ['listeners=CONTROLLER://:9093', 'advertised.listeners=CONTROLLER://' + control(id)]
    : [
        'listeners=INTERNAL://:9092,HOST://:19092',
        'advertised.listeners=INTERNAL://broker' + id + ':9092,HOST://127.0.0.1:' + brokerPorts[id - 1],
        'auto.create.topics.enable=false',
        'auto.leader.rebalance.enable=false',
        'group.initial.rebalance.delay.ms=0',
        'num.partitions=1',
      ];
  return [...common, ...settings].join('\n');
}

// An independent Admin client uses exactly the Kafka libraries packaged in the tested JAR.
// Never pass the DB / bucket credentials, JVM tool overrides or raw command output to reports.
function observer(dir) {
  const env = {};
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const options = { cwd: dir, env, windowsHide: true, timeout: 35000, maxBuffer: 2 ** 21 };
  const cp = 'BOOT-INF' + delimiter + 'BOOT-INF/lib/*';
  async function compile() {
    await run('jar', ['xf', 'lab.jar', 'BOOT-INF/lib'], options);
    await run(
      'javac',
      [
        '-encoding',
        'UTF-8',
        '-proc:none',
        '-cp',
        cp,
        '-d',
        'BOOT-INF',
        join(import.meta.dirname, 'HaProbe.java'),
      ],
      options,
    );
  }
  async function probe(command = 'status') {
    const args = ['-Xmx160m', '-XX:ActiveProcessorCount=2', '-cp', cp, 'HaProbe', bootstrap, command];
    const { stdout } = await run('java', args, options).catch((error) => {
      const reason = /LAB_HA_ERROR ([a-zA-Z0-9.$]+)/.exec(error.stderr)?.[1] ?? 'probe unavailable';
      throw new Error(command + ': ' + reason);
    });
    const line = stdout.split(/\r?\n/).find((s) => s.startsWith('LAB_HA '));
    assert.ok(line, 'Missing Kafka observation');
    return JSON.parse(line.slice(7));
  }
  return { compile, probe };
}

export function verifyTopology(state, cluster, available = brokers) {
  assert.equal(state.cluster, cluster, 'Wrong cluster');
  assert.deepEqual(state.voters, controllers);
  assert.ok(controllers.includes(state.controller));
  assert.deepEqual(state.brokers, available);
  for (const topic of [state.data, state.offsets]) {
    assert.match(topic.id, /^[a-zA-Z0-9_-]{22}$/);
    assert.deepEqual(topic.replicas, brokers);
    assert.deepEqual(topic.isr, available);
    assert.ok(available.includes(topic.leader));
    assert.equal(topic.minIsr, 2);
    assert.equal(topic.unclean, 'false');
    assert.deepEqual(topic.replicaLag, Object.fromEntries(available.map((n) => [n, 0])));
  }
  assert.notEqual(state.data.id, state.offsets.id);
}

export function createCluster({ create, image, dir, until }) {
  const cluster = uuid();
  const voters = controllers.map((n) => n + '@' + control(n) + ':' + uuid()).join(',');
  for (const n of [...controllers, ...brokers]) {
    const ctrl = controllers.includes(n);
    const alias = (ctrl ? 'control' : 'broker') + n;
    const port = ctrl ? null : brokerPorts[n - 1] + ':19092';
    create(
      alias,
      port,
      {
        LAB_PROPERTIES: properties(n, ctrl),
        LAB_VOTERS: ctrl ? voters : '',
        CLUSTER_ID: cluster,
        KAFKA_HEAP_OPTS: ctrl ? '-Xms96m -Xmx256m' : '-Xms128m -Xmx384m',
        KAFKA_JVM_PERFORMANCE_OPTS: '-XX:ActiveProcessorCount=2 -XX:+UseG1GC',
      },
      ['--network-alias', alias, '--entrypoint', '/bin/bash'],
      image,
      ['-ec', start],
    );
  }
  const { compile, probe } = observer(dir);
  async function prepare() {
    await compile();
    const result = await probe('init');
    assert.equal(result.cluster, cluster);
    assert.deepEqual(result.brokers, brokers);
    assert.deepEqual(result.voters, controllers);
    await until('Full replication of both topics before first write', async () => {
      const state = await probe('topology');
      verifyTopology(state, cluster);
      return true;
    });
  }
  return { ha: { bootstrap, prepare, probe, cluster } };
}
