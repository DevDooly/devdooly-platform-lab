# 0005. 세 K3s 서버에 Kafka 복제본과 메타데이터를 분산한다

## 풀어야 할 문제

[앞선 실험](0004-kafka-ha.md)에서는 하나의 Docker 엔진에서 프로세스를 개별 중단했다. 한 노드에서 커널·런타임·브로커·컨트롤러와 K3s 서버가 함께 사라질 때의 동작을 따로 검증한다. 기존 K3s 배포·롤백 경로는 그대로 유지한다.

## 결정

- [K3s 내장 etcd](https://docs.k3s.io/datastore/ha-embedded) 서버를 독립적으로 부팅한 가상 머신 세 대에서 실행한다. 기존에 검증한 K3s v1.37.4+k3s1과 오프라인 이미지를 사용한다. [etcdctl](https://etcd.io/docs/v3.7/tasks/operator/how-to-check-cluster-status/)로 직접 조회한 투표자와 리더를 Kafka의 KRaft 상태와 구분한다.
- [Kafka 4.1.2](https://kafka.apache.org/41/operations/kraft/)의 브로커와 컨트롤러를 별도의 JVM과 파드로 분리한다. 여섯 개의 단일 복제본 StatefulSet으로 번호와 디스크의 대응 관계를 고정한다. 노드별 선택과 역할별 필수 파드 분산 규칙을 같이 사용한다.
- [로컬 PersistentVolume](https://kubernetes.io/docs/concepts/storage/volumes/#local)은 실제 소유 노드로 제한하고 PVC를 미리 지정한다. 재기동 시 메타데이터가 다른 디스크를 거부한다. 저장 공간이 비어 있을 때만 처음 포맷한다. 노드가 응답하지 않을 때 파드를 다른 노드에 중복 생성하지 않도록 이 실험의 파드만 [NoExecute 정책](https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/)으로 바인딩을 유지한다.
- K3s의 파드 네트워크는 전용 L2에서 host-gw를 사용한다. 최초 다수결을 만들기 위해 파드가 준비되기 전에도 서로 통신해야 한다. 브로커마다 하나인 내부 서비스의 주소를 사용해 연결한다. Kafka 초기 구성 시점의 컨트롤러 주소와 각 로그 디렉터리 식별자를 함께 고정한다. 격리 환경에서만 평문 리스너를 사용한다.

## 장애와 복구를 구분하는 방법

현재 KRaft 리더가 있는 노드부터 끈다. 노드 종료 전 전체 ISR을 확인하고 업무·소비 위치의 두 파티션 리더와 etcd 리더를 같은 노드로 옮긴다. 첫 장애에서 네 리더를 함께 잃는다. 남은 두 노드가 직접 선출을 끝내야 한다. [Kubernetes의 노드 상태](https://kubernetes.io/docs/reference/node/node-status/)는 Kafka 작업과 독립적으로 관측한다.

제어 영역은 두 API를 통한 새 기록과 KRaft의 새 메타데이터로, 데이터는 그룹 커밋과 독립 소비자의 실제 로그 읽기로 확인한다. 복귀 때는 먼저 기존 디스크의 동기화를 기다린다. 복제가 끝난 뒤에만 리더를 다시 지정한다. [실행 결과](../evidence/k3s-nodes/outage.json)의 `recovered`는 자동 재합류, `readFromReturned`는 복귀한 브로커를 통한 읽기, `newWrite`는 그 이후 새 쓰기다.

## 운영 경계

하나의 GitHub 호스트에 세 가상 머신이 있다. 각 VM은 고유 커널과 쓰기 디스크를 갖지만 물리 호스트와 하이퍼바이저는 공통이다. 두 VM 동시 상실, 물리 호스트 정지, 디스크 전체 유실은 범위 밖이다. API·워커·MariaDB·Garage는 장애 대상 밖의 러너에서 실행한다. 영구적인 노드 상실은 디스크 교체와 재할당을 별도로 계획해야 한다. 재기동과 [빈 로그 볼륨 재구축](../../tests/integration/ha/README.md)은 조건이 다르다.
