# 0006. K3s 서비스의 저장소와 작업 처리 권한을 함께 검증한다

[Kafka 노드 시험](0005-kafka-k3s.md)에서 노드 밖에 있던 API, 워커와 저장소까지 같은 장애 대상에 포함한다. 물리 호스트 한 대 안의 KVM 게스트 세 대를 사용한다. 워크플로가 만든 게스트만 종료하고 실험 종료 시 모두 정리한다.

## 저장소

기존 통합 테스트와 동일한 MariaDB 11.8.9와 Garage 2.4.1 이미지 지문을 사용한다. 세 VM에 각 역할을 하나씩 고정한다. 격리된 브리지에서 복제 포트를 직접 사용한다. 이 설정을 운영 네트워크에 노출하지 않는다.

- [Galera](https://mariadb.com/docs/galera-cluster/reference/galera-cluster-system-variables)를 사용해 InnoDB 행을 세 곳에 복제한다. 첫 노드가 빈 저장소에서 처음 기동할 때만 클러스터를 시작한다. 재부팅 시 복구 위치를 읽고 기존 구성에 합류한다. 동기화된 다수 구성원에서만 새 쓰기를 확인한다.
- [Garage 설정](https://garagehq.deuxfleurs.fr/documentation/reference-manual/configuration/)에서 복제 수를 3으로 두고 일관성 모드를 사용한다. 세 VM을 별도 영역으로 지정한다. 원본 키와 비밀값은 보관하지 않는다.
- [Galera의 잠금 제약](https://mariadb.com/docs/galera-cluster/reference/mariadb-galera-cluster-known-limitations) 때문에 단일 MariaDB의 이름 기반 잠금으로는 여러 노드의 워커를 조정할 수 없다. 서비스 단계에서는 전역 처리 권한을 별도로 검증한다.

## 워커의 처리 권한

매 VM의 워커가 같은 VM의 MariaDB에서 세션 잠금을 획득한다. 일반 MariaDB에서는 기존 방식으로 운영한다. wsrep이 켜져 있으면 [GaleraView](../../apps/api/src/main/java/io/github/devdooly/lab/GaleraView.java)가 Primary 구성과 Synced 상태, 주소 목록을 확인한다. 첫 선출에는 3개 주소가 필요하다. 3개 중 하나가 사라지면 남은 2개 주소에서 기존 담당 주소 다음 순서를 고른다. 주소는 이 실험의 고정 IPv4 주소를 문자열 순으로 정렬한다.

[WorkQueue](../../apps/api/src/main/java/io/github/devdooly/lab/WorkQueue.java)는 같은 트랜잭션에서 담당 주소와 증가한 세대를 기록한다. 다른 DB에서 동시에 같은 행을 바꾸면 Galera가 인증 단계에서 충돌을 감지한다. 복귀한 노드는 현재 담당자가 멤버 목록에 남아 있는 동안 대기한다. 대기 중에는 복제 적용을 막지 않도록 담당 행을 읽기만 한다. 같은 노드 안에서 워커만 죽으면 새 프로세스가 로컬 잠금을 얻고 새 세대를 시작할 수 있다.

여기서는 노드 전원이 꺼져 이전 워커도 함께 사라지는 경우를 검증한다. 네트워크 분리로 이전 워커가 외부 시스템에 계속 쓸 수 있는 상황이나 멤버 전체를 다시 초기화하는 상황은 별도 검증이 필요하다. 데이터베이스의 행 잠금이 Kafka까지 보호한다고 가정하지 않는다.
