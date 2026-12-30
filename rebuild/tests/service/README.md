# K3s 전체 서비스 장애 실험

[워크플로 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-service-nodes.yml) · [구성 결정](../../docs/adr/0006-service-ha.md)

## 1. 저장소부터 검증하기

[기존 세 VM](../nodes/README.md)을 새로 기동한다. 일회용 GitHub 호스팅 러너의 전용 네트워크에서만 실행한다. 워크플로의 Run workflow로 같은 실험을 반복할 수 있다. 운영 클러스터 설정은 입력받지 않는다.

- [배치](storage_spec.py)에서 노드마다 MariaDB와 Garage에 서로 다른 로컬 PV를 할당한다. 각 서비스가 노드의 고정 주소를 사용하므로 파드 재기동 후에도 다른 멤버가 다시 연결할 수 있다.
- [실험](storage_loss.py)은 etcd 리더 VM을 강제 종료하고 Kubernetes가 단절을 감지한 뒤 두 생존 노드 각각에서 Galera의 Primary·Synced와 Garage의 구성원 상태를 읽는다. 실행 중에 새 SQL 행과 무작위 384 KiB 객체를 기록하고 두 노드에서 지문을 대조한다.
- 같은 디스크로 재부팅한 뒤 세 노드에서 이전 행과 객체를 읽는다. [검사 코드](storage.py)는 노드별 로컬 데이터 디렉터리의 큰 블록 목록까지 대조한다. 복귀한 노드를 통해 새 값을 쓴 뒤 세 곳에서 확인한다. 앱·Kafka 동작은 별도로 검증한다.
