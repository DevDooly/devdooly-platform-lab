"""Start fixed local probes before the cut, independent of the Kubernetes exec stream."""
import re

from app_spec import APP, JAVA
from audit import SAMPLE
from machine import NODES, check, wait_for
from storage import create, sql
from storage_spec import IMAGES, placement, resource

ROOT = '/var/lib/lab-partition'
# Only fixed flags are read from the VM. No command, SQL, ID or credentials are read from a file.
START = r"""
set -eu
umask 077
await_signal() {
    while [ ! -f "/checks/$1.start" ]; do sleep 0.5; done
}
finish() {
    printf '%s\n' "$2" > "/checks/$1.tmp"
    mv "/checks/$1.tmp" "/checks/$1.done"
}
"""

SQL = START + r"""
export MYSQL_PWD=$LAB_DB_PASSWORD
db() {
    mariadb --protocol=tcp -h 127.0.0.1 --port=13306 -u lab_rebuild --connect-timeout=5 \
           --batch --skip-column-names -e "$1"
}
view() {
    status=$(db "SHOW GLOBAL STATUS WHERE Variable_name IN ('wsrep_cluster_status','wsrep_ready')") || return 1
    printf '%s\n' "$status" | grep -iq "wsrep_cluster_status[[:space:]]$1$" &&
    printf '%s\n' "$status" | grep -q "wsrep_ready[[:space:]]$2$"
}
view Primary ON
db "INSERT INTO lab_rebuild.partition_guard VALUES ($VM)"
finish primary OK
await_signal cut
until view non-primary OFF; do sleep 0.5; done
finish fenced OK
for phase in early late; do
    await_signal "$phase"
    result=NO_VIEW
    if view non-primary OFF; then
        if db "INSERT INTO lab_rebuild.partition_guard VALUES ($((100+VM)))" > /tmp/reply 2>&1; then
            result=ACCEPTED
        elif grep -qi 'ERROR 1047.*WSREP' /tmp/reply; then
            result=1047
        else
            result=UNKNOWN
        fi
    fi
    finish "$phase" "$result"
done
exec sleep infinity
"""

SUBMIT = START + r"""
for phase in control submit; do
    await_signal "$phase"
    key=synthetic-v3-seed-42
    if [ "$phase" = submit ]; then key="$key-job-aftercut$VM"; fi
    if "$@" --lab.role=submit --spring.flyway.enabled=false "--lab.run-id=$key" > /tmp/job 2>&1; then
        if grep -q LAB_SUBMITTED /tmp/job; then result=ACCEPTED; else result=UNKNOWN; fi
    elif grep -q LAB_SUBMITTED /tmp/job; then
        result=AMBIGUOUS
    elif grep -Eiq 'WSREP|1047|08S01|not yet prepared' /tmp/job; then
        result=WSREP
    elif grep -Eiq 'SQL[A-Za-z]*Exception|CannotCreateTransactionException|CannotGetJdbcConnectionException|connection is not available|failed to obtain JDBC connection|could not open JDBC connection|PoolInitializationException' /tmp/job; then
        result=DB_UNAVAILABLE
    else
        result=UNKNOWN
    fi
    finish "$phase" "$result"
done
exec sleep infinity
"""


def observer(i):
    check(i in NODES, 'Invalid guest')
    pod = placement('partition-probe', i)
    containers = []
    for role, image, command in [('dbcheck', IMAGES['sql'], [SQL]),
                                 ('submitcheck', APP, [SUBMIT, 'submit', *JAVA])]:
        containers.append({
            'name': role, 'image': image, 'imagePullPolicy': 'Never',
            'envFrom': [{'secretRef': {'name': 'db-login'}}],
            'env': [{'name': 'VM', 'value': str(i)}],
            'command': ['/bin/sh', '-c', *command],
            'resources': {'limits': {'memory': '400Mi' if role == 'submitcheck' else '64Mi'}},
            'securityContext': {'allowPrivilegeEscalation': False, 'capabilities': {'drop': ['ALL']}},
            'volumeMounts': [{'name': 'receipts', 'mountPath': '/checks'}]})
    pod['spec'].update(containers=containers, restartPolicy='Never',
                       volumes=[{'name': 'receipts', 'hostPath': {'path': ROOT, 'type': 'Directory'}}])
    item = resource('Pod', f'partition-probe-{i}', pod['spec'])
    item['metadata'].update(pod['metadata'])
    return item


def signal(lab, i, phase):
    check(phase in ('cut', 'early', 'late', 'control', 'submit'), 'Unknown action')
    lab.ssh(i, 'sudo', '-n', 'touch', f'{ROOT}/{phase}.start')


def receipt(lab, i, phase, expected, timeout=90):
    check(re.fullmatch('[a-z]+', phase), 'Invalid phase')
    result = wait_for('observer ' + phase, lambda: lab.ssh(
        i, 'sudo', '-n', 'cat', f'{ROOT}/{phase}.done'), timeout, 1)
    check(result in ('OK', 'ACCEPTED', 'AMBIGUOUS', '1047', 'UNKNOWN', 'WSREP',
                     'DB_UNAVAILABLE', 'NO_VIEW'), 'Unexpected local response')
    print('Guest', i, phase, result)
    check(result in expected, 'Unexpected local result for ' + phase)
    return result


def install(lab):
    sql(lab, 1, 'CREATE TABLE lab_rebuild.partition_guard (id int PRIMARY KEY) ENGINE=InnoDB')
    for i in NODES:
        lab.ssh(i, 'sudo', 'install', '-d', '-m', '750', '-o', '999', '-g', '999', ROOT)
        create(lab, [observer(i)])
        receipt(lab, i, 'primary', ['OK'])


def check_guards(lab, active):
    for i in active:
        ids = sql(lab, i, 'SELECT id FROM lab_rebuild.partition_guard ORDER BY id')
        check(ids.splitlines() == ['1', '2', '3'], 'Unexpected minority SQL marker')
