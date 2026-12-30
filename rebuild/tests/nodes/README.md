# 노드 단위 장애와 복구

[GitHub Actions에서 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-kafka-nodes.yml) · [K3s의 내장 etcd 구성](https://docs.k3s.io/datastore/ha-embedded) · [QEMU의 TAP 네트워크](https://www.qemu.org/docs/master/system/devices/net.html)

## 1. 제어 기능

GitHub 호스팅 Ubuntu 24.04 x64 러너 하나에서 독립적인 KVM 게스트 세 대를 기동한다. 게스트마다 Ubuntu 24.04, vCPU 2개, 메모리 3GiB, 독립적인 쓰기 디스크와 Linux 커널을 사용한다. 각 서버는 K3s 제어 영역, kubelet, 내장 etcd 투표자를 함께 실행한다. 운영 설정이나 기존 kubeconfig는 받지 않는다. 게스트의 통신 범위는 러너 안의 전용 브리지다.

1. [준비 스크립트](prepare.sh)가 Ubuntu, K3s와 오프라인 이미지, etcdctl을 SHA-256으로 확인한다. KVM과 TAP이 없는 경우 중단한다.
2. [VM 관리 코드](machine.py)가 세 게스트에 각각 새 디스크와 키 기반 SSH 연결을 준비한다. K3s API 세 곳의 준비 상태와 노드 이름, 커널 부팅 ID, 서로 다른 etcd 멤버와 현재 리더를 직접 대조한다.
3. [시험 코드](cluster.py)가 실제 etcd 리더를 찾고 해당 VM의 소유자·실행 파일·실행 인자를 대조한다. PID 파일 디스크립터로 이 게스트의 QEMU에만 SIGKILL을 보낸다. 커널과 kubelet, 컨테이너 런타임과 etcd가 함께 정지한다.
4. Kubernetes가 해당 노드의 Ready를 Unknown으로 보고하고 unreachable taint를 붙일 때까지 확인한다. 남은 한 서버에서 새 ConfigMap을 만들고 다른 서버에서 값을 읽는다. 정지한 게스트의 SSH와 API에 연결할 수 없어야 한다.
5. 기존 디스크로 VM을 기동한다. 대상 커널만 새로 부팅되고 Kubernetes 노드와 etcd 멤버 ID가 유지되는지 확인한다. 복귀한 투표자가 중단 중 확인한 Raft 적용 위치를 따라잡고 복귀한 API에서 새 기록을 읽어야 통과한다.

워크플로의 **Run workflow**에서 확인할 브랜치를 선택한다. 검사가 끝나면 해당 실행의 보고서를 받는다. 부팅·상태 조회와 재시도가 관측 시간에 포함된다. 이 실험에서 호스트 전체가 중단되거나 물리 가용 영역을 잃는 경우는 다루지 않는다. 설치 대상은 일회용 러너이며 개인 PC나 운영 서버에서 이 스크립트를 실행하지 않는다.
