# 재개발 진행 목록

[원본 c754035 분석](ORIGINAL.md) · [검증 결과](VALIDATION.md) · [설계 결정](adr/0001-rebuild.md)

다섯 단계의 검증을 완료했다. [공개 실험실](https://devdooly.github.io/devdooly-platform-lab/rebuild/)에는 각 시험에서 확인한 수치를 표시한다. 이 목록의 완료 범위는 합성 입력과 격리된 실험 환경이다.

## 새 구현에서 동작하는 범위
- [x] [전원을 유지한 K3s 네트워크 단절과 재합류](evidence/fleet/partition/) · 격리한 노드의 쓰기 시도, 다수 노드의 처리, 복구 후 전수 대조
- [x] [센서 2만 건씩 Kafka와 K3s에서 재검증](evidence/fleet/) · VM 전원 중단부터 복귀 후 쓰기까지 실행별 누락·중복 대조
- [x] V1·V2 합성 입력, 교정본, Java 판정과 원본 회귀 대조
- [x] Flyway 스키마, H2·MariaDB 저장, 조회 전용 API와 완료 시각 보존
- [x] 로컬 파일 및 Garage S3 저장과 전체 재검증, Kafka 수동 커밋 및 재전달 처리
- [x] 실행·센서·이벤트 비교, 실패 사유 확인, 검색 결과 저장, v1·v2 오프라인 이벤트 탐색
- [x] 기술 노트와 원본 검증 근거 분리, 한 JAR로 실행, 브라우저·Docker 검증 자동화
- [x] DB 접수·슬롯·전달·저장 상태 분리, 상시 워커 두 대와 단일 작업 인계
- [x] [처리 중 JVM 강제 종료 세 지점](evidence/worker-recovery.json), API 독립 재시작, 추가 선점 거부
- [x] 워커 세대·heartbeat·Kafka lag를 개별 조회하고 만료와 통신 실패를 구분
- [x] [GitHub Pages](https://devdooly.github.io/devdooly-platform-lab/rebuild/)에 합성 실행과 실험 기록 게시
- [x] [완료 작업의 DB와 객체 백업·복원](evidence/batch-restore.json) 후 시각, 판정, 파일 지문 대조
- [x] [실제 Jenkins 검증과 K3s·Argo CD 롤백](DELIVERY.md) 후 소스·이미지·JAR·저장 결과 대조
- [x] [Kafka 브로커 중단 시 재시도, 로그와 소비 위치를 포함한 별도 환경 복원](../tests/integration/KAFKA.md)
- [x] [브로커와 처리 JVM이 함께 멈출 때 대기 워커 인계와 미완료 한 건 처리](../tests/integration/COMBINED.md)
- [x] [독립 Spark SQL 대조, Iceberg 병합·만료와 Trino 시점별 조회](../tests/lakehouse/README.md)
- [x] [공개 실습과 기술별 재현 절차](START_HERE.md), [고정 입력의 Java 비교와 JMH 측정](../benchmarks/README.md)

## 추가 검증 · Kafka 고가용성

- [x] [브로커 3대와 별도 컨트롤러 3대](adr/0004-kafka-ha.md) 구성, 두 토픽의 실제 동기화 조건 확인과 [로그·결과 대조](evidence/kafka-ha-baseline.json)
- [x] [작업·소비 위치 리더 중단 중 작업 완료와 복귀 후 복제본 재동기화](evidence/kafka-ha-failover.json)
- [x] [KRaft 리더 재선출과 메타데이터 복구, 동기화 수 미달 시 쓰기 차단과 보류 작업 재개](evidence/kafka-ha-durability.json)
- [x] [기존 볼륨 접근 없이 빈 저장소에서 누락된 복제본을 재구축하고 새 리더로 읽기·쓰기](evidence/kafka-ha-replacement.json)
- [x] [DB 저장 뒤 작업 리더와 처리 워커 강제 종료, 브로커 복귀 전 대기 워커의 처리 확인](evidence/kafka-ha-handoff.json)

[실험 다섯 가지와 측정 기준](../tests/integration/ha/README.md) · [검증 워크플로](../../.github/workflows/rebuild-kafka-ha.yml) · [복구 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)

브로커와 컨트롤러는 한 Docker 호스트에 있다. 이 결과는 해당 환경에서의 프로세스 장애와 한 복제본의 저장소 교체에 한정한다.

## 추가 검증 · K3s 노드 단위 장애

- [x] [K3s 서버 3대에서 내장 etcd 리더 VM 강제 종료, 남은 API 두 곳에서 쓰기·읽기와 같은 노드의 복귀](evidence/k3s-node-quorum.json)
- [x] [노드별 브로커와 컨트롤러 배치, 워커가 기록한 결과와 기준 비교](evidence/k3s-node-placement.json)
- [x] [Kafka 가동 중 세 VM을 한 대씩 중단하고 살아남은 노드에서 처리한 작업과 복귀한 디스크의 읽기·쓰기 확인](evidence/k3s-nodes/outage.json)
- [x] [첫 작업, 단절 관측과 복귀 시각을 구분한 공개 실험](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)과 [원본 검증](../tests/nodes/README.md)

## 추가 검증 · 전체 서비스

- [x] [세 노드에서 MariaDB와 Garage 복제·장애·복귀](../tests/service/)
- [x] [API·워커·Kafka와 저장소를 함께 배치하고 세 노드의 처리 결과 대조](../tests/service/)
- [x] [활성 워커 VM 세 대의 순차 종료·작업 인계·복구와 공개 결과 검증](evidence/k3s-service/service.json)

## 단계별 판단 기준

| 순서 | 해결할 문제 | 완료 판단 기준 |
| --- | --- | --- |
| 1. 독립 worker ✓ | API 재기동과 무관하게 작업을 처리하고, 처리 중 중단 지점을 관측한다. | 별도 DB 접수·dispatch·export 상태와 슬롯을 둔다. 두 worker의 소유권 충돌, DB 커밋 전후와 파일 두 개 사이의 실제 프로세스 강제 종료를 격리 실험으로 재현한다. |
| 2. 관측 ✓ | 조회 가능한 마지막 결과와 현재 worker 상태를 구분한다. | heartbeat, Kafka lag, 저장 확인 시각, 관측 실패와 데이터 만료를 구분한다. 운영 주소·관리자 응답·자격증명 노출은 회귀 시험으로 차단한다. |
| 3. 배포와 복구 ✓ | 검증된 소스와 배포한 이미지가 같은지 증명한다. | 격리 환경의 Jenkins·Actions 검증, 이미지 digest와 Argo CD의 K3s 배포, 실패 차단과 롤백, DB·객체·Kafka의 정지 백업과 별도 환경 복원 전후를 대조한다. |
| 4. 분석 계층 ✓ | 같은 입력을 배치 처리해 Java 판정과 대조한다. | 별도 warehouse에서 Spark → Iceberg → Trino를 연결한다. 판정 7·3·2, compaction 전후 행, 과거 시점 조회와 공유 파일 보존을 다시 검증한다. |
| 5. 학습 공개 ✓ | 구현·실험·측정의 범위를 누구나 확인하도록 한다. | 공개용 읽기 전용 관측본과 기술별 실습을 만든다. JMH는 고정 입력·독립 기대값과 함께 비교하고 결과에 측정 환경을 붙인다. |

각 단계의 확인 범위는 [검증 기록](VALIDATION.md)에 남긴다. 기존 서비스는 유지하고 새 구현은 `rebuild/`에서 관리한다. 실험은 로컬 Docker와 일회용 GitHub 호스팅 러너에서 수행한다. 기존 미니 PC의 운영 배포와 새 구현의 검증 이력을 구분한다.
