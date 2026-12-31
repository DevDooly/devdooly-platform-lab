"""Run the real integration JAR inside the three K3s guests."""
from datetime import datetime, timezone
import json
import os
import re

from app_spec import JAVA, ServiceLab, application, build, credentials
from audit import BASE, Probe, applications, done, evidence, summary, term
from cluster import boot_cluster
from kafka_lab import Kafka
from machine import NODES, VERSION, check, runner, wait_for
from storage import Storage, create, diagnose
from storage_spec import NS


def deploy(store, kafka):
    lab = store.lab
    credentials(store)
    # Migrate once on the first member, before starting the other readers and candidates.
    create(lab, [application('api', 1, None)])
    wait_for('API with Flyway migrations', lambda: summary(1))
    create(lab, [application('api', i, None) for i in (2, 3)] +
           [application('worker', i, kafka.addresses[f'broker-{i}']) for i in NODES])
    wait_for('three APIs and worker candidates', lambda: applications(lab, NODES))
    wait_for('first worker generation', lambda: term(lab, 1) == {'owner': 1, 'generation': 1})
    print('Three APIs read the target revision. Three local sessions, one replicated owner.')


def submit(lab, via, ids, key):
    check(key not in ids, 'Duplicate test ID')
    # Keep the HTTP surface read-only. Use the existing non-web submit process on a live VM.
    output = lab.k(via, '-n', NS, 'exec', f'api-{via}-0', '--', *JAVA,
                   '--lab.role=submit', '--spring.flyway.enabled=false', '--lab.run-id=' + key,
                   timeout=75)
    check('LAB_SUBMITTED' in output, 'No submission confirmation')
    ids.append(key)
    wait_for('worker release ' + key, lambda: done(via, ids), 180)
    print('Processed', key, 'submitted on', via)


def exercise(lab, kafka, nodes, initial):
    store = Storage(lab)
    storage_images = store.deploy()
    layout = kafka.deploy()
    probe = Probe(kafka)
    image = build(lab)
    deploy(store, kafka)
    ids = []
    for i, key in zip(NODES, BASE):
        submit(lab, i, ids, key)
    baseline = evidence(store, probe, NODES, ids, 1, 1)
    return {'kind': 'k3s-service', 'schemaVersion': 1, 'k3s': VERSION,
            'storageImages': storage_images, 'kafkaLayout': layout, 'app': image,
            'baseline': baseline}


def main():
    sha = os.environ['SOURCE']
    check(re.fullmatch('[0-9a-f]{40}', sha), 'Expected commit')
    lab = ServiceLab()
    kafka = Kafka(lab)
    try:
        nodes, initial = boot_cluster(lab)
        report = exercise(lab, kafka, nodes, initial)
    except Exception:
        diagnose(lab)
        raise
    finally:
        try:
            kafka.close()
        finally:
            lab.close()
    report.update(commit=sha, recordedAt=datetime.now(timezone.utc).isoformat())
    out = runner() / 'service-proof'
    out.mkdir()
    (out / 'service.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
