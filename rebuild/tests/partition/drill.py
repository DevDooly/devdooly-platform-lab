"""Repeated live network splits of the active worker, both Kafka leaders and the etcd leader."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
import re
import time

from app_spec import JAVA, ServiceLab, build
from audit import BASE, SAMPLE, Probe, evidence, term
from cluster import (align_etcd, boot_cluster, elapsed, inspect_nodes, online, quorum, read,
                     status, write_read)
from kafka_lab import Kafka
from machine import NODES, VERSION, check, run, runner, wait_for
from outage import align
from service import deploy, submit
from storage import Storage, diagnose, fanout, sql, sync
from storage_spec import NS
from probes import isolated_put, no_marker, refuse_broker, refuse_etcd, voter
from observers import check_guards, install, receipt, signal
from verify_partition import validate
from wire import drops, links, partition


def check_owner(lab, alive, owner, generation):
    expected = {'owner': owner, 'generation': generation}
    return all(term(lab, i) == expected for i in alive)


def split(store, probe, ids, known, target, blocks):
    lab, kafka = store.lab, probe.kafka
    alive = online(target)
    owner = target % 3 + 1
    marker = f'partition-majority-{target}'
    forbidden = f'/lab-partition-{target}'
    first = SAMPLE + f'-job-aftercut{target}'
    second = SAMPLE + f'-job-unreachable{target}'
    before = inspect_nodes(lab, target)
    signal(lab, target, 'control')
    receipt(lab, target, 'control', ['ACCEPTED'])
    check_guards(lab, NODES)
    wait_for('leader alignment', lambda: align(probe, target))
    pre = evidence(store, probe, NODES, ids, target, target, target)
    align_etcd(lab, target, known)
    full = links(lab)
    isolated_put(store, target, read=True)
    # Withdraw only the observation tunnels. Workers use their internal K3s listeners.
    for i in alive:
        kafka.disconnect(i)
    print('Isolating VM', target, 'with both partition leaders and active worker')
    with partition(lab, target):
        start = time.monotonic()
        with ThreadPoolExecutor(max_workers=4) as pool:
            old_leader = pool.submit(refuse_broker, probe, target)
            cut = links(lab, target)
            signal(lab, target, 'cut')
            receipt(lab, target, 'fenced', ['OK'])
            fenced_ms = elapsed(start)
            print('Isolated DB non-primary at', fenced_ms, 'ms')
            # An explicit rejection at the DB, then the same real submit ID on both sides.
            signal(lab, target, 'early')
            sql_error = int(receipt(lab, target, 'early', ['1047']))
            signal(lab, target, 'submit')
            denied = pool.submit(receipt, lab, target, 'submit', ['DB_UNAVAILABLE', 'WSREP'])
            first_voter = wait_for('isolated etcd state', lambda: voter(lab, target), 40)
            no_ack = pool.submit(refuse_etcd, lab, target, forbidden)
            put = pool.submit(isolated_put, store, target)
            broker_error = old_leader.result()
            print('Isolated producer no ack', broker_error)
            kafka.disconnect(target)
            for i in alive:
                kafka.connect(i)
            wait_for('two synced Primary members', lambda: all(
                sync(lab, i, 2)[0] == store.cluster for i in alive))
            wait_for('single replicated successor', lambda: check_owner(lab, alive, owner, target + 1))
            promoted_ms = elapsed(start)
            first_attempts = submit(lab, owner, ids, first)
            first_ms = elapsed(start)
            denial, etcd_failed, put_status = denied.result(), no_ack.result(), put.result()
            print('Minority probes', sql_error, denial, broker_error, put_status, 'first job ms', first_ms)
        print('Checking K3s taint and majority writes')
        wait_for('unreachable taint', lambda: inspect_nodes(lab, owner, target))
        unknown_ms = elapsed(start)
        control = quorum(lab, alive, known)
        value = write_read(lab, alive, marker)
        floor = status(lab, alive[1])['raftAppliedIndex']
        no_marker(lab, owner, forbidden)
        meta = wait_for('majority metadata write', lambda: probe.call('node-write-' + str(target), alive))
        check(meta['markerReplicas'] == 2, 'Expected two marker replicas')
        second_attempts = submit(lab, next(i for i in alive if i != owner), ids, second)
        blocks.append(store.write(owner, target))
        store.read(alive, blocks)
        during = evidence(store, probe, alive, ids, owner, target + 1)
        # Repeat the minority checks *after* majority work, while the rules are still active.
        signal(lab, target, 'late')
        second_error = int(receipt(lab, target, 'late', ['1047']))
        check_guards(lab, alive)
        last_voter = voter(lab, target)
        print('Isolated voter observations', first_voter, last_voter)
        check(links(lab, target) == cut, 'Network changed mid-test')
        dropped = drops()
        check(all(lab.boot_id(i) == before[i][1] for i in NODES), 'Guest rebooted during split')
        held = elapsed(start)
    heal = time.monotonic()
    print('Forwarding restored after', held, 'ms. Dropped frames', dropped)
    restored_links = wait_for('guest paths', lambda: links(lab))
    wait_for('same Ready nodes and boots', lambda: inspect_nodes(lab, target) == before, 240)
    final = wait_for('original voters and applied index', lambda: quorum(lab, NODES, known, floor))
    check(read(lab, target, marker) == value, 'Majority write missing')
    print('All three members rejoined and read back the majority marker')
    for i in NODES:
        no_marker(lab, i, forbidden)
    wait_for('same broker identities', kafka.verify, 240)
    kafka.connect(target)
    wait_for('rejoined SQL and Garage', lambda: store.health(NODES), 300)
    print('Storage and broker membership restored')
    store.repair(target)
    store.read(NODES, blocks)
    after = evidence(store, probe, NODES, ids, owner, target + 1)
    restored_ms = elapsed(heal)
    # Re-submit through the former minority. The completed run must stay immutable.
    def retry():
        result = lab.k(target, '-n', NS, 'exec', f'api-{target}-0', '--', *JAVA, '--lab.role=submit',
                       '--spring.flyway.enabled=false', '--lab.run-id=' + first, timeout=75)
        return 'LAB_SUBMITTED' in result
    wait_for('completed ID retry through returned node', retry, 120, 3)
    returned_attempts = submit(lab, target, ids, SAMPLE + f'-job-return{target}')
    last = evidence(store, probe, NODES, ids, owner, target + 1)
    check(inspect_nodes(lab, 1) == before, 'Changed node UID or boot')
    store.read(NODES, blocks)
    check_guards(lab, NODES)
    absent = fanout(lambda i: isolated_put(store, i, read=True))
    print('Rejoined without reboot. All ledgers and bytes match after retry and fresh work.')
    return {
        'target': target, 'before': pre, 'during': during, 'recovered': after, 'newWrite': last,
        'paths': [full, cut, restored_links], 'drops': dropped, 'sameBootsAndNodes': True,
        'fencedMs': fenced_ms, 'successorObservedMs': promoted_ms, 'firstJobMs': first_ms,
        'unknownObservedMs': unknown_ms, 'partitionMs': held, 'reconciledMs': restored_ms,
        'submitAttempts': [first_attempts, second_attempts, returned_attempts], 'retriedRunId': first,
        'minority': {'sqlErrors': [sql_error, second_error], 'submitRejected': denial,
                     'brokerNoAck': broker_error, 'etcdNoAck': bool(etcd_failed),
                     'etcdError': etcd_failed, 'voterStates': [first_voter, last_voter],
                     'etcdMarkerAbsent': True, 'garagePut': put_status, 'garageReads': list(absent.values())},
        'majority': {'etcdLeader': control['leader'], 'applied': floor,
                     'markerReadBack': True, 'returnedApplied': final['indexes'][target],
                     'metadataReplicas': meta['markerReplicas'], 'blocks': len(blocks)}}


def exercise(lab, kafka):
    _, initial = boot_cluster(lab)
    store = Storage(lab)
    storage_images = store.deploy()
    layout = kafka.deploy()
    probe = Probe(kafka)
    run('javac', '-cp', probe.cp, '-d', lab.root / 'audit', 'tests/partition/MinorityWriter.java')
    app = build(lab)
    deploy(store, kafka)
    install(lab)
    ids, blocks = [], []
    for i, key in zip(NODES, BASE, strict=True):
        submit(lab, i, ids, key)
    sql(lab, 1, 'CREATE DATABASE proof; CREATE TABLE proof.objects '
                '(id int PRIMARY KEY, digest varchar(64) NOT NULL) ENGINE=InnoDB')
    cycles = [split(store, probe, ids, initial['ids'], i, blocks) for i in NODES]
    return {'kind': 'k3s-network-partition', 'schemaVersion': 1, 'k3s': VERSION,
            'storageImages': storage_images, 'kafkaLayout': layout, 'app': app, 'cycles': cycles}


def main():
    sha = os.environ['SOURCE']
    check(re.fullmatch('[0-9a-f]{40}', sha), 'Expected commit')
    lab = ServiceLab()
    kafka = Kafka(lab)
    try:
        report = exercise(lab, kafka)
    except Exception:
        diagnose(lab)
        raise
    finally:
        try:
            kafka.close()
        finally:
            lab.close()
    report.update(commit=sha, recordedAt=datetime.now(timezone.utc).isoformat())
    validate(report)
    out = runner() / 'partition-proof'
    out.mkdir()
    (out / 'partition.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
