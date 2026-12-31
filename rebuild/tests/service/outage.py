"""Power off the active worker, SQL member, S3, API, broker and controller together."""
from concurrent.futures import ThreadPoolExecutor
import time

from audit import BASE, evidence, term
from cluster import (align_etcd, down, elapsed, inspect_nodes, interrupted, online, quorum, rejoin)
from machine import NODES, check, wait_for
from reader import Reader


def align(probe, target):
    view = probe.call(f'node-align-{target}')
    return all(view[k]['leader'] == target for k in ('data', 'offsets'))


def drill(store, probe, ids, known, submit, target, probes):
    lab = store.lab
    kafka = probe.kafka
    alive = online(target)
    successor = target % 3 + 1
    marker = f'service-failure-{target}'
    before = inspect_nodes(lab, 1)
    wait_for('Kafka leadership before failure', lambda: align(probe, target))
    pre = evidence(store, probe, NODES, ids, target, target, target)
    align_etcd(lab, target, known)
    initial = quorum(lab, NODES, known)
    check(initial['leader'] == target, 'Expected VM to lead etcd')
    reads = Reader(target, ids)
    started = time.monotonic()
    lab.kill(target)
    reads.start(started)
    try:
        kafka.disconnect(target)
        with ThreadPoolExecutor(max_workers=2) as pool:
            infra = pool.submit(interrupted, lab, target, initial, marker, started)

            def takeover():
                wait_for('next worker', lambda: term(lab, successor) == {
                    'owner': successor, 'generation': target + 1}, 150, .5)
                return elapsed(started)

            handoff = pool.submit(takeover)
            # A request is allowed to arrive while etcd or the database is electing.
            # The CLI's submit operation is idempotent for the same run ID and input hash.
            first = submit(lab, successor, ids, BASE[1] + f'-job-aftercut{target}')
            first_ms = elapsed(started)
            promoted = handoff.result()
            loss, value = infra.result()
        down(lab, target)
        second = submit(lab, next(i for i in alive if i != successor), ids,
                        BASE[2] + f'-job-unreachable{target}')
        # The synthetic input may deduplicate. A fresh large random block proves
        # that new bytes must actually arrive on the returning disk.
        probes.append(store.write(successor, target))
        store.read(alive, probes)
        during = evidence(store, probe, alive, ids, successor, target + 1)
        down(lab, target)
    finally:
        reads.close()
    held = elapsed(started)
    client = reads.report(loss['notReadyObservedMs'], held)
    restart = time.monotonic()
    recovery = rejoin(lab, target, before, initial, marker, loss, value)
    wait_for('same Kafka identities and disks', kafka.verify, 240)
    kafka.connect(target)
    wait_for('storage members restored', lambda: store.health(NODES), 240)
    store.repair(target)
    controls = store.read(NODES, probes)
    after = evidence(store, probe, NODES, ids, successor, target + 1)
    restored = elapsed(restart)
    returned = submit(lab, target, ids, BASE[0] + f'-job-return{target}')
    final = evidence(store, probe, NODES, ids, successor, target + 1)
    quorum(lab, NODES, known)
    print('Guest', target, 'recovered and accepted new work. Client', client)
    return {'target': target, 'before': pre, 'during': during, 'recovered': after, 'newWrite': final,
            'client': client, 'replicatedControlBlocks': controls,
            'submitAttempts': [first, second, returned],
            'promotionObservedMs': promoted, 'firstJobMs': first_ms, 'restoredMs': restored,
            'node': {'cut': 'KVM guest SIGKILL', 'leaderBefore': initial['leader'],
                     'offThroughBothJobsMs': held, 'samePodClaims': True, 'sameDirectories': True,
                     **loss, **recovery}}
