"""One isolated, disposable L2 for three KVM guests. No caller-supplied host or kubeconfig."""
import ipaddress
import json
import os
from pathlib import Path
import secrets
import shlex
import signal
import subprocess as sp
import time
import uuid

NODES = (1, 2, 3)
BRIDGE = 'labk3sbr0'
LAN = ipaddress.ip_network('192.0.2.0/28')
QEMU = '/usr/bin/qemu-system-x86_64'
VERSION = 'v1.37.4+k3s1'


def check(value, why):
    if not value:
        raise RuntimeError(why)
    return value


def runner():
    check(os.environ.get('GITHUB_ACTIONS') == 'true'
          and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted'
          and os.environ.get('RUNNER_OS') == 'Linux' and not os.environ.get('KUBECONFIG')
          and os.getuid() != 0, 'Disposable GitHub Linux runner required')
    base = Path(os.environ['RUNNER_TEMP']).resolve(strict=True)
    check((base / 'node-images' / 'base.img').is_file(), 'Missing verified images')
    return base


def run(*args, data=None, timeout=35):
    # In particular do not print raw kubectl objects, guest logs, keys or kubeconfigs.
    p = sp.run(args, input=data, stdout=sp.PIPE, stderr=sp.PIPE, timeout=timeout)
    if p.returncode:
        raise RuntimeError(f'{Path(args[0]).name} exited {p.returncode}')
    return p.stdout.decode().strip()


def wait_for(what, poll, timeout=180, pause=2):
    until = time.monotonic() + timeout
    last = None
    while True:
        try:
            result = poll()
            if result:
                return result
        except (RuntimeError, sp.TimeoutExpired, ValueError) as exc:
            last = exc
        if time.monotonic() >= until:
            raise RuntimeError(f'Timeout waiting for {what}') from last
        time.sleep(pause)


def ip(i):
    check(i in NODES, 'Guest index')
    return str(LAN[i + 10])


def name(i):
    check(i in NODES, 'Guest index')
    return f'lab-{i}'


class Lab:
    def __init__(self):
        self.root = runner() / 'lab-machines'
        self.images = self.root.parent / 'node-images'
        self.ssh_key = self.root / 'key'
        self.bridge_created = self.rule_installed = False
        self.taps = []
        self.rule = ['FORWARD', '-i', BRIDGE, '-o', BRIDGE, '-s', str(LAN), '-d', str(LAN), '-j', 'ACCEPT']

    def setup(self):
        os.umask(0o077)
        self.root.mkdir(mode=0o700)
        run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', self.ssh_key)
        (self.root / 'join').write_text(secrets.token_hex(32))
        for rec in json.loads(run('ip', '-j', '-4', 'route', 'show')):
            net = rec.get('dst', 'default')
            if net != 'default':
                check(not ipaddress.ip_network(net, strict=False).overlaps(LAN), 'Guest network overlap')
        run('sudo', 'ip', 'link', 'add', BRIDGE, 'type', 'bridge')
        self.bridge_created = True
        run('sudo', 'ip', 'addr', 'add', str(LAN[1]) + '/28', 'dev', BRIDGE)
        run('sudo', 'ip', 'link', 'set', BRIDGE, 'up')
        # Docker can set FORWARD to DROP. Permit guest-to-guest frames only on this bridge.
        run('sudo', 'iptables', '-w', '5', '-I', *self.rule)
        self.rule_installed = True
        for i in NODES:
            tap = f'labk3stap{i}'
            run('sudo', 'ip', 'tuntap', 'add', 'dev', tap, 'mode', 'tap', 'user', str(os.getuid()))
            self.taps.append(tap)
            run('sudo', 'ip', 'link', 'set', tap, 'master', BRIDGE)
            run('sudo', 'ip', 'link', 'set', tap, 'up')
            d = self.root / name(i)
            d.mkdir()
            mac = f'52:54:00:07:03:0{i}'
            network = {'version': 2, 'ethernets': {'lan0': {
                'match': {'macaddress': mac}, 'set-name': 'lan0', 'dhcp4': False, 'dhcp6': False,
                'addresses': [ip(i) + '/28'],
                # The gateway is deliberately unassigned. The guests need no Internet.
                'routes': [{'to': 'default', 'via': str(LAN[14])}],
            }}}
            cfg = {'ssh_authorized_keys': [self.ssh_key.with_suffix('.pub').read_text().strip()],
                   'ssh_pwauth': False, 'manage_etc_hosts': True,
                   'package_update': False, 'package_upgrade': False}
            (d / 'network').write_text(json.dumps(network))
            (d / 'user').write_text('#cloud-config\n' + json.dumps(cfg))
            (d / 'meta').write_text(json.dumps({'instance-id': str(uuid.uuid4()), 'local-hostname': name(i)}))
            run('cloud-localds', '--network-config=' + str(d / 'network'), d / 'seed.iso', d / 'user', d / 'meta')
            run('qemu-img', 'create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', self.images / 'base.img',
                d / 'disk.qcow2', '12G')
            self.boot(i)

    def command(self, i):
        d = self.root / name(i)
        return [QEMU, '-name', name(i), '-enable-kvm', '-cpu', 'host', '-smp', '2', '-m', '3072',
                '-display', 'none', '-serial', f'file:{d}/console', '-monitor', 'none', '-no-reboot',
                '-drive', f'file={d}/disk.qcow2,format=qcow2,if=virtio,cache=none',
                '-drive', f'file={d}/seed.iso,format=raw,if=virtio,readonly=on',
                '-netdev', f'tap,id=guest,ifname=labk3stap{i},script=no,downscript=no',
                '-device', f'virtio-net-pci,netdev=guest,mac=52:54:00:07:03:0{i}',
                '-device', 'virtio-rng-pci', '-pidfile', str(d / 'pid'), '-daemonize']

    def boot(self, i):
        d = self.root / name(i)
        check(not (d / 'pid').exists(), 'Already running')
        # Run QEMU as the normal runner. If needed grant only that user KVM access
        # for this open, and put the device ACL back immediately after launch.
        previous = None
        if not os.access('/dev/kvm', os.R_OK | os.W_OK):
            previous = run('getfacl', '-cpn', '/dev/kvm')
            run('sudo', 'setfacl', '-m', f'u:{os.getuid()}:rw', '/dev/kvm')
        try:
            sp.run(self.command(i), check=True, timeout=30)
        finally:
            if previous is not None:
                run('sudo', 'setfacl', '--set-file=-', '/dev/kvm', data=(previous + '\n').encode())
        self.verify_pid(i)
        print(name(i), 'KVM guest started', flush=True)

    def verify_pid(self, i):
        pid = int((self.root / name(i) / 'pid').read_text())
        proc = Path('/proc') / str(pid)
        check(pid > 1 and proc.stat().st_uid == os.getuid(), 'Unexpected VM user')
        check((proc / 'exe').resolve() == Path(QEMU).resolve(), 'Unexpected executable')
        check((proc / 'cmdline').read_bytes().decode().rstrip('\0').split('\0') == self.command(i),
              'Unexpected guest arguments')
        return pid

    def kill(self, i):
        pid = self.verify_pid(i)
        fd = os.pidfd_open(pid)
        try:
            check(self.verify_pid(i) == pid, 'Guest identity changed')
            signal.pidfd_send_signal(fd, signal.SIGKILL)
            import select
            check(select.select([fd], [], [], 12)[0], 'Guest still running')
        finally:
            os.close(fd)
        (self.root / name(i) / 'pid').unlink(missing_ok=True)
        print(name(i), 'whole guest stopped with SIGKILL', flush=True)

    def ssh_args(self, i):
        return ['ssh', '-F', '/dev/null', '-i', str(self.ssh_key),
                '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4',
                '-o', 'StrictHostKeyChecking=accept-new', '-o', 'UpdateHostKeys=no',
                '-o', 'UserKnownHostsFile=' + str(self.root / 'known_hosts'),
                '-o', 'ServerAliveInterval=3', '-o', 'ServerAliveCountMax=2',
                '-o', 'LogLevel=ERROR', 'ubuntu@' + ip(i)]

    def ssh(self, i, *args, **kwargs):
        return run(*self.ssh_args(i), shlex.join(args), **kwargs)

    def boot_id(self, i):
        self.verify_pid(i)
        return str(uuid.UUID(self.ssh(i, 'cat', '/proc/sys/kernel/random/boot_id')))

    def k(self, i, *args, data=None, timeout=30):
        return self.ssh(i, 'sudo', '-n', '/usr/local/bin/k3s', 'kubectl',
                        '--kubeconfig=/etc/rancher/k3s/k3s.yaml', '--request-timeout=15s',
                        *args, data=data, timeout=timeout)

    def install(self, i):
        wait_for(name(i) + ' SSH', lambda: self.boot_id(i), 180)
        print(name(i), 'SSH and kernel boot ID verified', flush=True)
        self.ssh(i, 'sudo', '-n', 'cloud-init', 'status', '--wait', timeout=120)
        with (self.images / 'k3s').open('rb') as f:
            self.upload(i, f, '/usr/local/bin/k3s', '755')
        with (self.images / 'etcdctl').open('rb') as f:
            self.upload(i, f, '/usr/local/bin/etcdctl', '755')
        with (self.images / 'images.tar.zst').open('rb') as f:
            self.upload(i, f, '/var/lib/rancher/k3s/agent/images/k3s-airgap-images-amd64.tar.zst')
        with (self.root / 'join').open('rb') as f:
            self.upload(i, f, '/etc/rancher/k3s/cluster-token')
        flags = ['server', '--token-file=/etc/rancher/k3s/cluster-token',
                 '--node-name=' + name(i), '--node-ip=' + ip(i), '--advertise-address=' + ip(i),
                 '--flannel-backend=host-gw', '--flannel-iface=lan0', '--write-kubeconfig-mode=600',
                 '--disable=traefik,servicelb,metrics-server,local-storage,coredns',
                 '--prefer-bundled-bin', '--disable-network-policy']
        flags += ['--cluster-init'] if i == 1 else ['--server=https://' + ip(1) + ':6443']
        unit = ('[Unit]\nAfter=network-online.target\nWants=network-online.target\n'
                '[Service]\nType=notify\nDelegate=yes\nLimitNOFILE=1048576\nRestart=on-failure\n'
                'RestartSec=5s\nTimeoutStartSec=0\nKillMode=process\n'
                'ExecStart=/usr/local/bin/k3s ' + ' '.join(flags) +
                '\n[Install]\nWantedBy=multi-user.target\n')
        self.ssh(i, 'sudo', '-n', 'tee', '/etc/systemd/system/lab-k3s.service', data=unit.encode())

    def upload(self, i, fileobj, path, mode='600'):
        dest = shlex.quote(path)
        # install -D with stdin would seek on a pipe. Stream the bytes instead.
        command = f'umask 077; mkdir -p {shlex.quote(str(Path(path).parent))} && cat > {dest} && chmod {mode} {dest}'
        p = sp.run([*self.ssh_args(i), shlex.join(['sudo', '-n', 'sh', '-ec', command])],
                   stdin=fileobj, stdout=sp.DEVNULL, timeout=180)
        check(p.returncode == 0, 'Upload failed')

    def close(self):
        problems = []
        for i in NODES:
            if (self.root / name(i) / 'pid').exists():
                try:
                    self.kill(i)
                except (OSError, RuntimeError, ValueError):
                    problems.append(name(i))
        if self.rule_installed:
            run('sudo', 'iptables', '-w', '5', '-D', *self.rule)
        for tap in self.taps:
            run('sudo', 'ip', 'link', 'del', tap)
        if self.bridge_created:
            run('sudo', 'ip', 'link', 'del', BRIDGE)
        check(not problems, 'Unexpected guest identity during cleanup')
