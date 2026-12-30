#!/usr/bin/env bash
set -Eeuo pipefail
# This lab owns a brand new VM. Never use a desktop kubeconfig or an existing server.
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
[[ $(uname -m) == x86_64 && -z ${KUBECONFIG:-} && ! -e /usr/local/bin/k3s ]]
sudo test ! -e /etc/rancher/k3s
sudo test ! -e /var/lib/rancher/k3s
cd "$RUNNER_TEMP"
version=v1.37.4%2Bk3s1
origin=https://github.com/k3s-io/k3s/releases/download/$version
fetch() {
  curl --retry 4 --fail --show-error --silent -L --proto '=https' --proto-redir '=https' --max-time 180 "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
}
fetch "$origin/k3s" k3s ad6b0a993104a25431e33689048daa021c446e0dbe084da22ab3efe4cea65107
bundle=k3s-airgap-images-amd64.tar.zst
fetch "$origin/$bundle" "$bundle" 9bd1081c012605c23abab108706f6b6e6a21901018c7525ae189893dbfe7dc08
fetch https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.7/manifests/core-install.yaml core.yaml 4ef58c3726ada9932de025ac6891cf473e2aefacfbf4d70b63a44f287947094f
sed -i \
  -e 's|image: quay.io/argoproj/argocd:v3.6.7$|image: quay.io/argoproj/argocd:v3.6.7@sha256:a7a33ec4006a976e962585ba7333777e5c065ba92e7860b4d5f8a91f6e826910|' \
  -e 's|image: public.ecr.aws/docker/library/redis:8.10.1-alpine$|image: public.ecr.aws/docker/library/redis:8.10.1-alpine@sha256:ef216d85ec44f4fdf7c0e6df2d1757a4734ed32fbb278cabd3181b5a27353b79|' core.yaml
if grep -E '^[[:space:]]+image: [^@]+$' core.yaml; then exit 1; fi
sudo install -m 755 k3s /usr/local/bin/k3s
sudo install -D -m 600 "$bundle" "/var/lib/rancher/k3s/agent/images/$bundle"
cat >registries.yaml <<'YAML'
mirrors:
  "127.0.0.1:5001":
    endpoint:
      - "http://127.0.0.1:5001"
YAML
sudo install -D -m 600 registries.yaml /etc/rancher/k3s/registries.yaml
sudo systemd-run --unit=lab-k3s --property=Delegate=yes --property=LimitNOFILE=1048576 \
  /usr/local/bin/k3s server --disable=traefik,servicelb,metrics-server --write-kubeconfig-mode=600
k() { sudo /usr/local/bin/k3s kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml "$@"; }
diagnose() {
  sudo systemctl is-active lab-k3s || true
  k get pods -A -o custom-columns=KIND:.metadata.namespace,NAME:.metadata.name,STATE:.status.phase,WAIT:.status.containerStatuses[0].state.waiting.reason || true
}
trap diagnose ERR
for attempt in {1..75}; do
  if k get nodes -o name 2>/dev/null | grep -q '^node/'; then break; fi
  sleep 2
done
k wait --for=condition=Ready node --all --timeout=120s
# Node Ready may precede the K3s add-on controller creating these Deployments.
for addon in coredns local-path-provisioner; do
  k wait -n kube-system --for=create "deployment/$addon" --timeout=120s
  k rollout status -n kube-system "deployment/$addon" --timeout=120s
done
k create namespace argocd
k create namespace recovery-lab
k -n argocd apply --server-side -f core.yaml
# A freshly applied CRD can have a null status.conditions before the API server establishes it.
established() {
  k get crd applications.argoproj.io appprojects.argoproj.io -o json |
    jq -e '.items | length == 2 and all(.[]; any(.status.conditions[]?; .type == "Established" and .status == "True"))' >/dev/null
}
for attempt in {1..30}; do
  if established; then break; fi
  sleep 2
done
established
k -n argocd rollout status deployment/argocd-redis --timeout=180s
k -n argocd rollout status deployment/argocd-repo-server --timeout=180s
k -n argocd rollout status statefulset/argocd-application-controller --timeout=180s
