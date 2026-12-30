// All destructive operations are restricted to the Kafka container created for this run.
// The cold image stays in memory. A file, volume name or caller-provided archive cannot be restored.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const backups = new WeakMap();
const digest = (data) => createHash('sha256').update(data).digest('hex');
const directory = '/var/lib/kafka/data';

export function clusterId(backup) {
  if (backup === undefined) return randomBytes(16).toString('base64url');
  assert.ok(backups.has(backup), 'Expected a backup from this process');
  return backups.get(backup).cluster;
}

export function controlBroker({ id, cluster, docker, label, image, idle }) {
  const inspect = (field) => docker(['inspect', '--type', 'container', '--format', field, id]);
  function owned() {
    assert.equal(inspect('{{.Id}}'), id);
    assert.equal('devdooly.rebuild.it=' + inspect('{{index .Config.Labels "devdooly.rebuild.it"}}'), label);
    assert.equal(inspect('{{.Config.Image}}'), image);
  }
  function volume() {
    const found = JSON.parse(inspect('{{json .Mounts}}')).filter((m) => m.Destination === directory);
    assert.equal(found.length, 1);
    assert.equal(found[0].Type, 'volume');
    assert.match(found[0].Name, /^[a-f0-9]{64}$/);
    return found[0].Name;
  }
  function helper(script, input) {
    owned();
    assert.ok(idle(), 'No application process may run during backup or restore');
    assert.equal(inspect('{{.State.Running}}'), 'false');
    return docker(
      [
        'run',
        '--rm',
        '--pull=never',
        '--network=none',
        '--label',
        label,
        '--volumes-from',
        id + (input ? ':rw' : ':ro'),
        '--interactive',
        '--entrypoint',
        '/bin/sh',
        image,
        '-ec',
        'cd ' + directory + '\n' + script,
      ],
      { binary: true, input, timeout: 60000 },
    );
  }

  return {
    crash() {
      owned();
      assert.equal(inspect('{{.State.Running}}'), 'true');
      docker(['kill', '--signal=KILL', id]);
      assert.equal(inspect('{{.State.ExitCode}}'), '137');
      assert.equal(inspect('{{.State.OOMKilled}}'), 'false');
    },
    restart() {
      owned();
      assert.equal(inspect('{{.State.Status}}'), 'exited');
      assert.equal(docker(['start', id]), id);
    },
    identity() {
      owned();
      const description = docker([
        'exec',
        id,
        '/opt/kafka/bin/kafka-topics.sh',
        '--bootstrap-server',
        '127.0.0.1:19092',
        '--describe',
        '--topic',
        'lab-rebuild-v1',
      ]);
      const topic = description.match(/TopicId:\s*([a-zA-Z0-9_-]{22})\s/);
      assert.ok(topic, 'Expected the Kafka topic ID');
      const storage = docker(['exec', id, 'cat', directory + '/meta.properties']);
      assert.ok(storage.split(/\r?\n/).includes('cluster.id=' + cluster));
      const uuid = storage.match(/^directory\.id=([a-zA-Z0-9_-]{22})$/m);
      assert.ok(uuid, 'Expected the formatted storage directory ID');
      return digest([cluster, uuid[1], topic[1]].join('/'));
    },
    coldBackup() {
      owned();
      assert.ok(idle());
      docker(['stop', '--time', '45', id], { timeout: 60000 });
      assert.ok(['0', '143'].includes(inspect('{{.State.ExitCode}}')), 'Shutdown was not clean');
      const bytes = helper(
        [
          'test -s meta.properties',
          'test -d __cluster_metadata-0',
          'test -d __consumer_offsets-0',
          'test -d lab-rebuild-v1-0',
          'tar -czf - .',
        ].join('\n'),
      );
      assert.equal(bytes.readUInt16LE(), 0x8b1f, 'Expected a gzip archive');
      const handle = Object.freeze({ bytes: bytes.length, sha256: digest(bytes) });
      backups.set(handle, { cluster, bytes, source: volume(), id });
      return handle;
    },
    restore(handle) {
      owned();
      const backup = backups.get(handle);
      assert.ok(backup && backup.cluster === cluster);
      assert.notEqual(backup.id, id);
      assert.notEqual(backup.source, volume());
      assert.equal(
        docker(['volume', 'ls', '--filter', 'name=' + backup.source, '--format', '{{.Name}}']),
        '',
        'The original anonymous volume must already be gone',
      );
      assert.equal(inspect('{{.State.Status}}'), 'created');
      assert.equal(digest(backup.bytes), handle.sha256);
      helper('test -z "$(ls -A .)"\ntar -xzf -\ntest -s meta.properties', backup.bytes);
      backups.delete(handle);
    },
  };
}
