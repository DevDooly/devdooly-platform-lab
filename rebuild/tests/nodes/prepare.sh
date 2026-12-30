#!/usr/bin/env bash
# Dedicated GitHub-hosted Linux runner. Nothing is installed on a user's existing cluster.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
[[ $(uname -m) == x86_64 && -z ${KUBECONFIG:-} && ! -e /etc/rancher/k3s ]]
[[ -c /dev/kvm && -c /dev/net/tun ]] || { echo 'KVM and TAP required. No process-only fallback.'; exit 1; }
df -h "$RUNNER_TEMP"
free -h
sudo apt-get -qq -o Acquire::Retries=3 update
sudo env DEBIAN_FRONTEND=noninteractive apt-get -qq -o Acquire::Retries=3 install --no-install-recommends -y qemu-system-x86 qemu-utils cloud-image-utils genisoimage acl
qemu-system-x86_64 --version | head -1
umask 077
mkdir "$RUNNER_TEMP/node-images"
cd "$RUNNER_TEMP/node-images"
fetch() {
  curl --retry 4 --max-time 280 --fail --show-error --silent -L --proto '=https' --proto-redir '=https' "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
}
fetch https://cloud-images.ubuntu.com/releases/24.04/release-20261213/ubuntu-24.04-server-cloudimg-amd64.img base.img ce8aacfc51dca2628edf87901336f21d0443bb9961d8523e727f33d76c2c77e2
origin=https://github.com/k3s-io/k3s/releases/download/v1.37.4%2Bk3s1
fetch "$origin/k3s" k3s ad6b0a993104a25431e33689048daa021c446e0dbe084da22ab3efe4cea65107
fetch "$origin/k3s-airgap-images-amd64.tar.zst" images.tar.zst 9bd1081c012605c23abab108706f6b6e6a21901018c7525ae189893dbfe7dc08
qemu-img info --output=json --force-share base.img | jq -e '.format=="qcow2" and (has("backing-filename")|not)'
fetch https://github.com/etcd-io/etcd/releases/download/v3.7.5/etcd-v3.7.5-linux-amd64.tar.gz etcd.tar.gz c94423a71b2fd7ce4f291968ae7d7bc76194ee16b99d2d8a83001f25f64712b4
tar -xzf etcd.tar.gz --strip-components=1 etcd-v3.7.5-linux-amd64/etcdctl
