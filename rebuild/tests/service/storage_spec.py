"""Fixed storage layout on the isolated guest LAN. No externally provided addresses."""
from machine import NODES, ip, name, check

NS = 'service-lab'
DB = "mariadb:11.8.9@sha256:6422478cb8e159f080fb1d8ccf65101e26fe51385787fde7d16c3b165a331f15"
STORE = "dxflrs/garage@sha256:0d7c74fc8ca6fef68a5a941c0e7558c8b1e92ba3588fa7505400e1350456c796"
IMAGES = {'sql': 'docker.io/library/lab-galera:11.8.9', 'garage': 'docker.io/library/lab-garage:2.4.1'}
START = r"""
set -euo pipefail
root=/var/lib/mysql
dir=$root/data
socket=/tmp/galera.sock
export HOME=/tmp
args=(--datadir="$dir" --socket="$socket" --pid-file=/tmp/server.pid --port=13306
  --bind-address=0.0.0.0 --skip-name-resolve --innodb-buffer-pool-size=64M
  --max-connections=50 --performance-schema=OFF --innodb-autoinc-lock-mode=2
  --binlog-format=ROW --default-storage-engine=InnoDB --wsrep-on=ON
  --wsrep-provider=/usr/lib/galera/libgalera_smm.so
  --wsrep-cluster-name=lab --wsrep-cluster-address="gcomm://$PEERS"
  --wsrep-node-name="sql-$ORDINAL" --wsrep-node-address="$ADDRESS"
  --wsrep-sst-method=rsync --wsrep-sst-receive-address="$ADDRESS:4444"
  --wsrep-provider-options="gcache.size=32M;gcache.recover=yes" --wsrep-sync-wait=1)
if [[ ! -d "$dir/mysql" ]]; then
  test ! -e "$root/initialized"
  mkdir -p "$dir"
  mariadb-install-db --datadir="$dir" --auth-root-authentication-method=socket --auth-root-socket-user=mysql --skip-test-db
  touch "$root/initialized"
  if [[ "$ORDINAL" == 1 ]]; then args+=(--wsrep-new-cluster); fi
else
  test -e "$root/initialized"
  mariadbd "${args[@]}" --wsrep-recover 2>/tmp/position
  pos=$(sed -n 's/.*Recovered position: \([a-f0-9-]*:[-0-9]*\).*/\1/p' /tmp/position | tail -1)
  test -n "$pos"
  args+=(--wsrep-start-position="$pos")
fi
exec mariadbd "${args[@]}"
"""


def config(i, secret):
    return f'''metadata_dir="/state/meta"
data_dir="/state/blocks"
db_engine="sqlite"
replication_factor=3
consistency_mode="consistent"
rpc_secret="{secret}"
rpc_bind_addr="0.0.0.0:3901"
rpc_public_addr="{ip(i)}:3901"
[s3_api]
s3_region="us-east-1"
api_bind_addr="0.0.0.0:13900"
root_domain=".s3.invalid"
'''


def resource(kind, title, spec, version='v1'):
    meta = {'name': title}
    if kind != 'PersistentVolume':
        meta['namespace'] = NS
    return {'apiVersion': version, 'kind': kind, 'metadata': meta, 'spec': spec}


def placement(role, i):
    labels = {'lab-role': role, 'lab-vm': str(i)}
    return {'metadata': {'labels': labels}, 'spec': {
        'hostNetwork': True, 'nodeSelector': {'kubernetes.io/hostname': name(i)},
        'automountServiceAccountToken': False, 'enableServiceLinks': False,
        'affinity': {'podAntiAffinity': {'requiredDuringSchedulingIgnoredDuringExecution': [
            {'topologyKey': 'kubernetes.io/hostname',
             'labelSelector': {'matchLabels': {'lab-role': role}}}]}},
        'tolerations': [{'key': 'node.kubernetes.io/' + t, 'effect': 'NoExecute', 'operator': 'Exists'}
                        for t in ('unreachable', 'not-ready')],
        'securityContext': {'runAsNonRoot': True, 'runAsUser': 999, 'runAsGroup': 999,
                            'seccompProfile': {'type': 'RuntimeDefault'}}
    }}


def directory(role, i):
    check(role in IMAGES and i in NODES, 'Unexpected disk')
    return f'/var/lib/lab-state/{role}-{i}'


def objects(role, i):
    title = f'{role}-{i}'
    pv = resource('PersistentVolume', title, {
        'capacity': {'storage': '1Gi'}, 'accessModes': ['ReadWriteOnce'], 'storageClassName': '',
        'persistentVolumeReclaimPolicy': 'Retain', 'local': {'path': directory(role, i)},
        'claimRef': {'namespace': NS, 'name': title},
        'nodeAffinity': {'required': {'nodeSelectorTerms': [{'matchExpressions': [
            {'key': 'kubernetes.io/hostname', 'operator': 'In', 'values': [name(i)]}
        ]}]}}})
    claim = resource('PersistentVolumeClaim', title, {
        'volumeName': title, 'storageClassName': '', 'accessModes': ['ReadWriteOnce'],
        'resources': {'requests': {'storage': '1Gi'}}})
    pod = placement(role, i)
    sql = role == 'sql'
    mounts = [{'name': 'state', 'mountPath': '/var/lib/mysql' if sql else '/state'}]
    volumes = [{'name': 'state', 'persistentVolumeClaim': {'claimName': title}}]
    container = {
        'name': role, 'image': IMAGES[role], 'imagePullPolicy': 'Never',
        'securityContext': {'allowPrivilegeEscalation': False, 'capabilities': {'drop': ['ALL']}},
        'resources': {'requests': {'memory': '96Mi', 'cpu': '50m'},
                      'limits': {'memory': '448Mi' if sql else '288Mi'}},
        'volumeMounts': mounts, 'readinessProbe': {'tcpSocket': {'port': 13306 if sql else 13900},
                                                   'periodSeconds': 3}}
    if sql:
        container['command'] = ['/bin/bash', '-ec', START]
        container['env'] = [{'name': 'ORDINAL', 'value': str(i)}, {'name': 'ADDRESS', 'value': ip(i)},
                            {'name': 'PEERS', 'value': ','.join(map(ip, NODES))}]
    else:
        volumes.append({'name': 'config', 'secret': {'secretName': title}})
        mounts.append({'name': 'config', 'mountPath': '/config', 'readOnly': True})
        container['command'] = ['/garage', '-c', '/config/garage.toml', 'server']
        container['env'] = [{'name': 'GARAGE_LOG_LEVEL', 'value': 'warn'}]
    pod['spec'].update(containers=[container], volumes=volumes)
    sts = resource('StatefulSet', title, {'serviceName': 'storage', 'replicas': 1,
                   'selector': {'matchLabels': pod['metadata']['labels']}, 'template': pod}, 'apps/v1')
    return pv, claim, sts
