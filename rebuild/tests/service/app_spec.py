"""Spring Boot API and worker on each isolated guest, with a node-local Kafka seed."""
import hashlib
import ipaddress
import os
from pathlib import Path
import shutil

from machine import Lab, NODES, check, ip, run
from storage import create, install_image, secret, sql
from storage_spec import IMAGES, placement, resource

APP = 'docker.io/library/lab-service:test'
JAVA = ['java', '-XX:ActiveProcessorCount=1', '-XX:+UseSerialGC', '-Xmx192m',
        '-XX:TieredStopAtLevel=1', '-jar', '/app/lab.jar', '--spring.profiles.active=integration']
JAR = Path('apps/api/target/lab.jar')


class ServiceLab(Lab):
    def command(self, i):
        cmd = super().command(i)
        cmd[cmd.index('-m') + 1] = '3584'
        return cmd


def application(role, i, address):
    check(role in ('api', 'worker') and i in NODES, 'Application role')
    api = role == 'api'
    pod = placement(role, i)
    credentials = ['db-login'] if api else ['db-login', 's3-login']
    sandbox = {'allowPrivilegeEscalation': False, 'capabilities': {'drop': ['ALL']}}
    main = {
        'name': role, 'image': APP, 'imagePullPolicy': 'Never', 'securityContext': sandbox,
        'resources': {'requests': {'memory': '164Mi', 'cpu': '75m'},
                      'limits': {'memory': '736Mi' if api else '448Mi'}},
        'envFrom': [{'secretRef': {'name': key}} for key in credentials],
        'command': [*JAVA, '--lab.role=' + role,
                    '--spring.flyway.enabled=' + ('true' if api and i == 1 else 'false')]}
    containers = [main]
    if api:
        main['command'] += ['--server.address=' + ip(i), '--server.port=18080']
        main['readinessProbe'] = {'httpGet': {'path': '/actuator/health', 'port': 18080},
                                  'periodSeconds': 4, 'timeoutSeconds': 3}
    else:
        # Only the bootstrap connection uses this loopback forward. Advertised INTERNAL
        # listeners and subsequent Kafka traffic use per-broker Kubernetes Services.
        check(ipaddress.ip_address(address) in ipaddress.ip_network('10.43.0.0/16'), 'Kafka Service IP')
        containers.append({
            'name': 'seed', 'image': IMAGES['sql'], 'imagePullPolicy': 'Never',
            'securityContext': sandbox, 'resources': {'limits': {'memory': '32Mi'}},
            'command': ['/usr/bin/socat', 'TCP4-LISTEN:19092,bind=127.0.0.1,reuseaddr,fork',
                        f'TCP4:{address}:9092']})
    pod['spec']['containers'] = containers
    return resource('StatefulSet', f'{role}-{i}', {
        'serviceName': 'applications', 'replicas': 1,
        'selector': {'matchLabels': pod['metadata']['labels']}, 'template': pod}, 'apps/v1')


def build(lab):
    jar_sha = hashlib.sha256(JAR.read_bytes()).hexdigest()
    work = lab.root / 'build'
    work.mkdir()
    # Lab.setup sets umask 077 to protect SSH material. Only the public JAR
    # must also be readable by the unprivileged workload UID after Docker COPY.
    target = work / 'lab.jar'
    shutil.copyfile(JAR, target)
    target.chmod(0o644)
    shutil.copyfile('tests/delivery/Dockerfile', work / 'Dockerfile')
    run('docker', 'build', '--network=none', '--build-arg', 'REVISION=' + os.environ['SOURCE'],
        '--build-arg', 'JAR_SHA=' + jar_sha, '-t', APP, str(work), timeout=240)
    runtime_sha = run('docker', 'run', '--rm', '--network=none', '--user=999:999',
                      '--entrypoint', 'sha256sum', APP, '/app/lab.jar').split()[0]
    check(runtime_sha == jar_sha, 'Runtime UID cannot read the expected JAR')
    return {'jarSha256': jar_sha, 'imageConfig': install_image(lab, APP)}


def credentials(store):
    import secrets
    password = secrets.token_hex(32)
    sql(store.lab, 1, f"""CREATE DATABASE lab_rebuild;
        CREATE USER 'lab_rebuild'@'127.0.0.1' IDENTIFIED BY '{password}';
        GRANT ALL ON lab_rebuild.* TO 'lab_rebuild'@'127.0.0.1';""")
    create(store.lab, [
        resource('Service', 'applications', {'clusterIP': 'None', 'ports': [{'port': 18080}],
                                            'selector': {'lab-role': 'api'}}),
        secret('db-login', {'LAB_DB_PASSWORD': password}),
        secret('s3-login', dict(zip(('LAB_ACCESS_KEY', 'LAB_SECRET_KEY'), store.key)))])
