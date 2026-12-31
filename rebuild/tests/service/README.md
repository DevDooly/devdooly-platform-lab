# K3s 전체 서비스 장애 실험

[워크플로 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-service-nodes.yml) · [구성 결정](../../docs/adr/0006-service-ha.md)

## 1. 저장소부터 검증하기

[기존 세 VM](../nodes/README.md)을 새로 기동한다. 일회용 GitHub 호스팅 러너의 전용 네트워크에서만 실행한다. 워크플로의 Run workflow로 같은 실험을 반복할 수 있다. 운영 클러스터 설정은 입력받지 않는다.

- [배치](storage_spec.py)에서 노드마다 MariaDB와 Garage에 서로 다른 로컬 PV를 할당한다. 각 서비스가 노드의 고정 주소를 사용하므로 파드 재기동 후에도 다른 멤버가 다시 연결할 수 있다.
- [실험](storage_loss.py)은 etcd 리더 VM을 강제 종료하고 Kubernetes가 단절을 감지한 뒤 두 생존 노드 각각에서 Galera의 Primary·Synced와 Garage의 구성원 상태를 읽는다. 실행 중에 새 SQL 행과 무작위 384 KiB 객체를 기록하고 두 노드에서 지문을 대조한다.
- 같은 디스크로 재부팅한 뒤 세 노드에서 이전 행과 객체를 읽는다. [검사 코드](storage.py)는 노드별 로컬 데이터 디렉터리의 큰 블록 목록까지 대조한다. 복귀한 노드를 통해 새 값을 쓴 뒤 세 곳에서 확인한다. 앱·Kafka 동작은 별도로 검증한다.

첫 [실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52861493666)에서 복귀한 노드가 S3 요청에 정상 응답했지만 300초 동안 로컬 블록이 일치하지 않았다. 다른 노드가 객체를 제공할 수 있어서 GET만으로는 복제 완료를 판단할 수 없다. 따라서 세 노드가 다시 연결되면 Garage의 `repair tables`와 `repair blocks`를 순서대로 요청하고 복귀 노드의 블록까지 대조한다. 복구 시간에는 이 조치가 포함된다.
## 2. 서비스 전체 배치와 기준값

기본 실행은 [기존 Kafka 배치](../nodes/)에 저장소와 [Spring Boot 파드](app_spec.py)를 더한다. 각 VM에 컨트롤러·브로커 한 쌍, MariaDB·Garage 한 쌍, API·워커 한 쌍이 있다. 게스트당 2 vCPU와 3,584 MiB를 할당한다. 같은 JAR을 [기존 Dockerfile](../delivery/Dockerfile)로 빌드하고 세 게스트에서 이미지 설정 지문을 대조한다.

- 같은 VM의 DB와 S3는 루프백으로 접속한다. 워커는 로컬 socat에서 첫 브로커 주소를 얻고 Kafka 내부 Service로 통신한다. S3 키는 워커만 받는다. API는 게스트 전용망에서 읽기만 제공한다.
- API 하나가 Flyway를 실행한 뒤 두 API와 세 워커를 시작한다. [Galera의 멤버 목록과 복제한 담당 주소](../../docs/adr/0006-service-ha.md)로 활성 워커를 한 대 정한다.
- [실행기](service.py)가 세 VM에서 차례로 submit CLI를 실행한다. [대조 코드](audit.py)는 API별 작업 목록과 상세 판정, 각 DB의 행 수와 해시, 각 S3 주소에서 받은 객체 바이트, Kafka 레코드와 두 토픽의 ISR·복제 지연·소비 위치를 확인한다. 기준 입력은 3건, 판정은 1,024건, 서로 다른 객체는 9개다.
