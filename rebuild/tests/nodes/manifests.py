"""Generate static local volumes and one single-role StatefulSet per Kafka process."""
import ipaddress
from machine import NODES, check, name

NS = 'kafka-lab'
ROLES = ('controller', 'broker')
IMAGE = 'docker.io/library/lab-kafka:4.1.2'
PORTS = (19092, 29092, 39092)
ROOT = '/var/lib/kafka/data'
START = r'''
set -euo pipefail
conf=/tmp/node.properties
printf '%s\n' "$LAB_PROPERTIES" > "$conf"
meta=/var/lib/kafka/data/meta.properties
if [[ ! -e "$meta" ]]; then
  # An incomplete/foreign log must not be formatted during recovery.
  entries=$(ls -A /var/lib/kafka/data)
  test -z "$entries"
  if [[ -n "$LAB_VOTERS" ]]; then
    set -- --initial-controllers "$LAB_VOTERS"
  else
    set -- --no-initial-controllers
  fi
  /opt/kafka/bin/kafka-storage.sh format --config "$conf" --cluster-id "$CLUSTER_ID" "$@"
fi
grep -Fxq "cluster.id=$CLUSTER_ID" "$meta"
grep -Fxq "node.id=$LAB_ID" "$meta"
exec /opt/kafka/bin/kafka-server-start.sh "$conf"
'''


def uid(role, i):
    check(i in NODES and role in ROLES, 'Kafka placement')
    return i + (100 if role == 'controller' else 0)


def key(role, i):
    return f'{role}-{uid(role, i)}'


def disk(role, i):
    return '/var/lib/lab-kafka/' + key(role, i)


def labels(role, i):
    return {'app.kubernetes.io/name': 'kafka', 'lab-role': role, 'lab-id': str(uid(role, i))}


def obj(kind, title, spec, version='v1'):
    meta = {'name': title}
    if kind not in ('Namespace', 'PersistentVolume'):
        meta['namespace'] = NS
    return {'apiVersion': version, 'kind': kind, 'metadata': meta, 'spec': spec}


def service(role, i):
    ports = [('control', 9093)] if role == 'controller' else [('internal', 9092), ('client', 19092)]
    return obj('Service', key(role, i), {
        'type': 'ClusterIP', 'publishNotReadyAddresses': True, 'selector': labels(role, i),
        'ports': [{'name': label, 'port': port, 'targetPort': port} for label, port in ports],
    })


def objects(role, i, addresses, cluster, voter_ids):
    title = key(role, i)
    ctrl = role == 'controller'
    selector = {'kubernetes.io/hostname': name(i)}
    addr = {k: str(ipaddress.IPv4Address(v)) for k, v in addresses.items()}
    check(len(addr) == len(set(addr.values())) == 6, 'Six distinct service addresses')
    control = {n: addr[key('controller', n)] + ':9093' for n in NODES}
    voters = ','.join(f'{n+100}@{control[n]}:{voter_ids[n]}' for n in NODES)
    port = 9093 if ctrl else 9092
    volume = obj('PersistentVolume', title, {
        'capacity': {'storage': '1Gi'}, 'accessModes': ['ReadWriteOnce'], 'storageClassName': '',
        'persistentVolumeReclaimPolicy': 'Retain', 'local': {'path': disk(role, i)},
        'claimRef': {'namespace': NS, 'name': title},
        'nodeAffinity': {'required': {'nodeSelectorTerms': [{'matchExpressions': [
            {'key': 'kubernetes.io/hostname', 'operator': 'In', 'values': [name(i)]}
        ]}]}},
    })
    claim = obj('PersistentVolumeClaim', title, {
        'volumeName': title, 'storageClassName': '', 'accessModes': ['ReadWriteOnce'],
        'resources': {'requests': {'storage': '1Gi'}},
    })
    config = [
        f'node.id={uid(role, i)}', 'process.roles=' + role, 'log.dirs=' + ROOT,
        'controller.quorum.bootstrap.servers=' + ','.join(control.values()),
        'controller.listener.names=CONTROLLER', 'inter.broker.listener.name=INTERNAL',
        'listener.security.protocol.map=CONTROLLER:PLAINTEXT,INTERNAL:PLAINTEXT,HOST:PLAINTEXT',
        'default.replication.factor=3', 'min.insync.replicas=2', 'offsets.topic.replication.factor=3',
        'offsets.topic.num.partitions=1', 'transaction.state.log.replication.factor=3',
        'transaction.state.log.min.isr=2', 'unclean.leader.election.enable=false',
        'auto.create.topics.enable=false', 'auto.leader.rebalance.enable=false',
        'group.initial.rebalance.delay.ms=0', 'num.partitions=1',
    ]
    if ctrl:
        config += ['listeners=CONTROLLER://:9093', 'advertised.listeners=CONTROLLER://' + control[i]]
    else:
        config += ['listeners=INTERNAL://:9092,HOST://:19092',
                   f'advertised.listeners=INTERNAL://{addr[title]}:9092,HOST://127.0.0.1:{PORTS[i-1]}']
    env = {'CLUSTER_ID': cluster, 'LAB_ID': str(uid(role, i)), 'LAB_PROPERTIES': '\n'.join(config),
           'LAB_VOTERS': voters if ctrl else '',
           'KAFKA_HEAP_OPTS': '-Xms96m -Xmx256m' if ctrl else '-Xms128m -Xmx384m',
           'KAFKA_JVM_PERFORMANCE_OPTS': '-XX:ActiveProcessorCount=2 -XX:+UseG1GC'}
    container = {
        'name': role, 'image': IMAGE, 'imagePullPolicy': 'Never',
        'command': ['/bin/bash', '-ec', START],
        'env': [{'name': k, 'value': v} for k, v in env.items()],
        'securityContext': {'allowPrivilegeEscalation': False, 'capabilities': {'drop': ['ALL']}},
        'volumeMounts': [{'name': 'data', 'mountPath': ROOT}],
        'resources': {'requests': {'cpu': '150m', 'memory': '256Mi'},
                      'limits': {'memory': '640Mi' if ctrl else '832Mi'}},
        'readinessProbe': {'tcpSocket': {'port': port}, 'periodSeconds': 3, 'failureThreshold': 3},
    }
    pod = {
        'securityContext': {'runAsNonRoot': True, 'runAsUser': 1000, 'runAsGroup': 1000,
                            'seccompProfile': {'type': 'RuntimeDefault'}},
        'automountServiceAccountToken': False, 'enableServiceLinks': False,
        'nodeSelector': selector,
        'affinity': {'podAntiAffinity': {'requiredDuringSchedulingIgnoredDuringExecution': [
            {'topologyKey': 'kubernetes.io/hostname', 'labelSelector': {'matchLabels': {'lab-role': role}}}
        ]}},
        # These volumes cannot move. Keep the identity bound until its own guest is back.
        'tolerations': [{'key': 'node.kubernetes.io/' + t, 'operator': 'Exists', 'effect': 'NoExecute'}
                        for t in ('unreachable', 'not-ready')],
        'containers': [container],
        'volumes': [{'name': 'data', 'persistentVolumeClaim': {'claimName': title}}],
    }
    sts = obj('StatefulSet', title, {
        'serviceName': 'kafka-peers', 'replicas': 1, 'selector': {'matchLabels': labels(role, i)},
        'template': {'metadata': {'labels': labels(role, i)}, 'spec': pod}
    }, 'apps/v1')
    return volume, claim, sts
