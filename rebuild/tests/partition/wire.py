"""Only forward traffic between the three disposable TAPs. Management stays reachable."""
from contextlib import contextmanager
import json

from machine import BRIDGE, NODES, check, ip, run, runner
from storage import fanout

TABLE = 'lab_vm_partition'
DIRECTIONS = [(i, j) for i in NODES for j in NODES if i != j]


def links(lab, isolated=None):
    # TCP from inside each guest, not from the host. The same listeners are used
    # before, during and after the split and are also probed by management SSH.
    def edges(i):
        targets = [ip(j) for j in NODES if j != i]
        observed = lab.ssh(i, 'python3', '-c', """
import socket, sys
for host in sys.argv[1:]:
    with socket.socket() as s:
        s.settimeout(1.25)
        print(int(s.connect_ex((host, 22)) == 0))
""", *targets)
        return [int(line) for line in observed.splitlines()]

    samples = fanout(edges)
    result = [bit for i in NODES for bit in samples[i]]
    check(result == [int(isolated not in pair) for pair in DIRECTIONS], 'Unexpected guest reachability')
    return result


def rules(target):
    check(type(target) is int and target in NODES, 'Invalid TAP selector')
    lines = [f'create table bridge {TABLE}',
             f'add chain bridge {TABLE} cut {{ type filter hook forward priority -200; policy accept; }}']
    for a, b in DIRECTIONS:
        if target in (a, b):
            lines.append(f'add rule bridge {TABLE} cut iifname "labk3stap{a}" '
                         f'oifname "labk3stap{b}" counter drop')
    return ('\n'.join(lines) + '\n').encode()


def drops():
    snapshot = json.loads(run('sudo', 'nft', '-j', 'list', 'chain', 'bridge', TABLE, 'cut'))
    counts = [expr['counter']['packets'] for x in snapshot['nftables']
              for expr in x.get('rule', {}).get('expr', []) if 'counter' in expr]
    check(len(counts) == 4 and min(counts) > 0, 'All four isolated paths must drop traffic')
    return counts


@contextmanager
def partition(lab, target):
    check(lab.root == runner() / 'lab-machines' and lab.bridge_created, 'Wrong lab')
    check(lab.taps == [f'labk3stap{i}' for i in NODES], 'Unexpected interfaces')
    for i in NODES:
        lab.verify_pid(i)
    ports = json.loads(run('ip', '-j', 'link', 'show', 'master', BRIDGE))
    check(sorted(p['ifname'] for p in ports) == lab.taps, 'Foreign bridge member')
    run('sudo', 'nft', '-f', '-', data=rules(target))
    try:
        yield
    finally:
        run('sudo', 'nft', 'delete', 'table', 'bridge', TABLE)
