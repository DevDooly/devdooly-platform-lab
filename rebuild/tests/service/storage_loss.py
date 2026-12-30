"""One real guest outage with a three-member SQL and S3 deployment."""
from datetime import datetime, timezone
import json
import os
import re
import time

from machine import Lab, NODES, check, runner, wait_for
from cluster import boot_cluster, down, elapsed, interrupted, online, rejoin
from storage import Storage, diagnose, sql


def exercise(lab, nodes, initial):
    store = Storage(lab)
    images = store.deploy()
    target = initial['leader']
    alive = online(target)
    sql(lab, target, 'CREATE DATABASE proof; CREATE TABLE proof.objects '
                     '(id int PRIMARY KEY, digest varchar(64) NOT NULL) ENGINE=InnoDB')
    probes = [store.write(target, 1)]
    store.read(NODES, probes)
    before = store.health(NODES)
    print('Verified first SQL row and local block on all three servers')
    started = time.monotonic()
    lab.kill(target)
    loss, value = interrupted(lab, target, initial, 'storage-test', started)
    wait_for('two surviving Galera and Garage members', lambda: store.health(alive))
    probes.append(store.write(alive[0], 2))
    store.read(alive, probes)
    during = store.health(alive)
    down(lab, target)
    print('SQL write and S3 upload verified with one guest off')
    restart = time.monotonic()
    recovery = rejoin(lab, target, nodes, initial, 'storage-test', loss, value)
    after = wait_for('three synced storage nodes', lambda: store.health(NODES), 240)
    check(min(after['applied']) >= min(during['applied']), 'SQL writes not applied')
    store.repair(target)
    store.read(NODES, probes)
    recovered = elapsed(restart)
    probes.append(store.write(target, 3))
    store.read(NODES, probes)
    print('Recovered SQL rows and local blocks, then verified new writes through returned guest')
    return {'kind': 'k3s-storage-loss', 'schemaVersion': 1, 'target': target, 'images': images,
            'before': before, 'during': during, 'after': after, 'node': {**loss, **recovery},
            'garageRepair': ['tables', 'blocks'], 'recoveredMs': recovered, 'rows': len(probes), 'objects': len(probes),
            'localBlocksPerNode': len(store.blocks(target)), 'sameVolumes': True, 'returnedWrite': True}


def main():
    sha = os.environ['SOURCE']
    check(re.fullmatch('[0-9a-f]{40}', sha), 'Expected commit')
    lab = Lab()
    try:
        nodes, initial = boot_cluster(lab)
        report = exercise(lab, nodes, initial)
    except Exception:
        diagnose(lab)
        raise
    finally:
        lab.close()
    report.update(commit=sha, recordedAt=datetime.now(timezone.utc).isoformat())
    out = runner() / 'service-proof'
    out.mkdir()
    (out / 'storage.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
