# DevDooly Platform Lab

[Cloudflare 데모](https://devdooly-platform-lab.devdooly.workers.dev/) · [센서 입력 비교](https://devdooly-platform-lab.devdooly.workers.dev/#compare) · [노드 장애와 복구](https://devdooly-platform-lab.devdooly.workers.dev/#platform) · [정적 배포 방법](docs/CLOUDFLARE.md)

**같은 데이터가 두 번 도착하면 무엇을 보존해야 할까?** 한 작업 안에서 센서가 같은 이벤트 ID를 보내면 중복으로 집계한다. Kafka가 이미 처리한 작업을 다시 보내면 최초 판정 결과와 처리 시각을 보존한다. 이 차이를 Java 코드와 실제 저장 결과로 확인하는 개인 개발 포트폴리오다.

[원본 분석](docs/ORIGINAL.md) · [직접 따라 하기](docs/START_HERE.md) · [설계 결정](docs/adr/0001-rebuild.md) · [검증 결과](docs/VALIDATION.md) · [로드맵과 구현 범위](docs/ROADMAP.md)

기본 실행은 센서 1만 대의 합성 이벤트 2만 건이다. [데모](https://devdooly-platform-lab.devdooly.workers.dev/#lab)에서 `sensor-9999`를 검색해 마지막 재전송을 확인하거나 **실행 선택**에서 아래의 기준 데이터로 전환할 수 있다.

![로컬 실험실에서 기준 센서 12건을 조회한 화면](docs/lab.png)

## K3s에 배포하고 같은 버전으로 복귀하기

[배포 실험](docs/DELIVERY.md)에서 Jenkins의 지문 검사, Argo CD 자동 동기화, 준비 실패와 Git 복귀를 확인한다. [실제 보고서](docs/evidence/k3s-rollback.json)의 `releases`에서 기준 이미지 A의 지문을 찾고 `stages`의 처음과 마지막 Pod가 사용한 지문과 비교한다. GitHub Pages [플랫폼 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)에서 네 단계를 선택해 당시 상태를 볼 수 있다.

## K3s 노드 간 네트워크 분할과 재합류

활성 워커가 있는 노드를 한 대씩 세 번 격리했습니다. 매번 격리된 DB가 쓰기를 거부했고, 연결된 두 노드 중 하나가 작업을 이어받았습니다. 세 VM 모두 재부팅 없이 합류했습니다. 각 작업에 센서 입력 20,000건을 보냈습니다. 작업 12개에서 판정 240,000건과 파일 36개가 일치했습니다. **유실 0건 · 중복 저장 0건 · 같은 이벤트의 중복 성공 0건 · 최종 Kafka 미처리 0건**이었습니다. [공개 화면](https://devdooly-platform-lab.devdooly.workers.dev/#platform) · [검증 근거](docs/evidence/fleet/partition/) · [실행 기록](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52908053961)

## API와 저장소까지 함께 끄고 복구하기

한 번에 한 대씩 세 차례 VM을 강제 종료했습니다. 매번 두 노드가 새 작업 두 건을 처리했고 원래 디스크로 복귀한 뒤 새 작업 한 건을 더 받았습니다. 최종 **작업 12건, 판정 240,000건, 객체 36개**를 대조했고 Kafka 미처리는 0건이었습니다. 중단 중 작업 목록을 조회할 때 개별 접속 시도 12회가 실패했습니다. 세 API 주소를 번갈아 재시도한 결과 조회 461건이 모두 성공했습니다. 종료 직후를 포함해 성공 응답이 없던 최장 구간은 6.235초였습니다. [재현 절차](tests/service/) · [측정값](docs/evidence/fleet/k3s-service/service.json) · [공개 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)

## K3s 노드 전체가 멈췄을 때 확인하기

[공개 실험](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform) · [구성 결정](docs/adr/0005-kafka-k3s.md) · [실행 순서](tests/nodes/README.md) · [세 노드의 실측](docs/evidence/fleet/k3s-nodes/outage.json)

독립적인 K3s 서버 세 대에 브로커와 전용 컨트롤러를 한 개씩 배치했다. 한 번에 VM 한 대를 강제 종료하고, 두 대가 새 작업을 처리한 뒤 같은 디스크로 복구했다. 복귀한 리더에서 이전 로그와 새 쓰기를 확인했다. 총 12개 작업의 판정 240,000건과 파일 36개를 대조했다. VM 셋은 하나의 호스트에서 동작하며, 워커·DB·객체 저장소는 중단 대상에 포함하지 않았다.

실제 노드 시험은 [GitHub Actions](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-kafka-nodes.yml)에서 실행한다. 저장한 기록만 다시 검증하려면 이 디렉터리에서 Python 3.11 이상으로 아래 명령을 사용한다.

```sh
python3 -B tests/nodes/verify.py docs/evidence/fleet/k3s-nodes
python3 -B -m unittest discover -s tests/nodes -v
```

## 세 브로커에서 작업과 소비 위치 확인하기

[구성 근거](docs/adr/0004-kafka-ha.md) · [재현 순서](tests/integration/ha/README.md) · [실측 원본](docs/evidence/fleet/kafka/baseline.json)

센서 20,000건을 한 작업으로 보내고 각 실험에서 작업 3개를 대조했다. [실행 기록](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438568)과 함께 저장한 결과는 `node tests/integration/ha/verify.mjs docs/evidence/fleet/kafka`로 검사한다.

상시 시연은 브로커 3대와 전용 KRaft 컨트롤러 3대를 사용한다. `node tests/integration/ha/baseline.mjs`로 두 토픽의 리더와 동기화된 복제본을 직접 확인한다. 결과와 파일 지문을 대조한 뒤 그룹에 참여하지 않는 별도 소비자가 로그의 순서와 내용까지 읽는다.

[리더 장애 실험](tests/integration/ha/README.md)은 `node tests/integration/ha/failover.mjs`로 실행한다. 브로커가 멈춘 채로 새 작업을 완료한 [두 기록](docs/evidence/fleet/kafka/failover.json)을 확인한다. 복구 후에는 첫 번째 브로커에서 장애 중 메시지를 다시 읽는다.

[쓰기 차단과 재개](docs/evidence/fleet/kafka/durability.json)는 `node tests/integration/ha/durability.mjs`로 시험한다. 컨트롤러 리더 재선출을 확인한 뒤 브로커 두 대를 중단한다. 복제본이 한 개뿐이면 새 판정이 없어야 하고, 두 개가 되면 대기하던 작업을 마쳐야 한다.

[빈 볼륨 복구](docs/evidence/fleet/kafka/replacement.json)는 `node tests/integration/ha/replacement.mjs`로 실행한다. 중단된 원래 브로커를 켜지 않고 새 로그 디렉터리를 만든 뒤, 살아 있는 복제본에서 이전 메시지를 복구한다. [공개 실험실](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)의 **빈 볼륨**을 선택하면 기존 기록 복구와 새 리더의 쓰기를 구분할 수 있다.

[리더와 처리 워커 동시 장애](docs/evidence/fleet/kafka/handoff.json)는 `node tests/integration/ha/handoff.mjs`로 재현한다. DB가 판정을 확정한 시점에 작업 리더와 처리 JVM을 차례로 종료한다. 브로커를 다시 켜기 전에 대기 워커가 마지막 메시지 한 건을 처리하고, 로그 끝과 기존 판정·완료 시각을 유지하는지 확인한다.

## 두 워커로 장애 복구 확인하기

[공개 실험 기록](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform) · [실측 JSON](docs/evidence/worker-recovery.json) · [설계 근거](docs/adr/0002-worker.md)

Kafka 파티션과 동시 처리 슬롯이 하나여서 한 워커가 처리하고 다른 한 대가 대기한다. DB 커밋 직전·직후와 결과 파일 저장 직후에 처리 JVM을 강제 종료했다. 미리 띄운 대기 워커가 세 번 모두 작업을 이어받았다. 판정 1,024건과 객체 9개를 대조했고 Kafka에 남은 메시지는 0건이었다.

`rebuild/`에서 아래 명령을 실행한다. [전용 Docker 이미지와 필수 도구](tests/integration/README.md)를 먼저 준비한다.

```sh
node lab.mjs build
node tests/integration/recovery.mjs
node tests/integration/live.mjs
```

마지막 명령은 API와 두 워커를 계속 실행한다. 출력된 주소에서 **플랫폼**을 열고 터미널에서 `submit 43`, `handoff`, `status`를 실행해 추가 접수와 세대 변경을 확인한다. `exit`로 시연을 종료하면 임시 데이터를 포함한 전용 환경이 정리된다. [시연 안내](tests/integration/LIVE.md)

## 브로커 중단과 정지 백업 따로 시험하기

`node tests/integration/kafka-recovery.mjs`는 단일 Kafka 브로커의 강제 종료와 재기동부터 검증한다. 이어서 새 환경에 KRaft 로그와 소비 위치, DB와 객체를 복원한다. [실제 기록](docs/evidence/kafka-recovery.json)에서 `beforeStop`과 `beforeWorker`가 같은지, `afterWorker`에서 커밋 위치만 전진했는지 확인한다. [준비 사항과 복구 절차](tests/integration/KAFKA.md)를 먼저 읽는다.

[복합 장애 실험](tests/integration/COMBINED.md)은 DB 커밋 직후 단일 Kafka 브로커와 처리 워커를 연달아 종료한다. 브로커가 없는 동안 대기 워커가 처리 권한을 인계받는지, 브로커를 다시 켠 뒤 미완료 작업을 마치는지 검증한다.

## 새 DB와 버킷에 복원하기

`node tests/integration/restore.mjs`는 이미 완료한 작업의 DB와 파일을 백업하고 원본 환경을 정리한 뒤 새 환경으로 복원한다. 네 실행의 시각과 판정 21,024건, 객체 12개의 바이트를 대조한다. Kafka 로그와 소비 위치는 복원하지 않는다.

[복원 절차](tests/integration/RESTORE.md) · [복원 결과](docs/evidence/batch-restore.json)

## 같은 원본을 Spark SQL로 다시 판정하기

[분석 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#analysis)에서 파일 병합 전후와 과거 시점의 조회 결과를 비교한다. [로컬 재현 절차](tests/lakehouse/README.md)는 Java와 Spark의 1,024행을 대조하고, 별도 Iceberg 저장소에 쓴 결과를 Trino로 검증한다.

## 기술별 실습과 측정 결과 보기

[기술 노트](https://devdooly.github.io/devdooly-platform-lab/rebuild/#guide)에서 장애 시점별로 확인할 항목을 고른다. 같은 화면의 [독립 Java 실습](benchmarks/README.md)에서는 구간 수와 배치를 바꿔 두 알고리즘의 실제 JMH 측정값을 비교한다.

## 기본 실행

JDK 21과 Node.js 24를 준비하고 이 문서가 있는 디렉터리에서 실행한다. 첫 빌드는 npm과 Maven 의존성을 받는다.

```sh
node lab.mjs
```

웹과 API가 한 프로세스에서 실행된다. [실험실](http://127.0.0.1:8080/)에서 **실패**를 선택하고 `evt-005`를 열면 시각이 이전 성공보다 30초 앞서 있다는 것을 확인할 수 있다. [실행 비교](http://127.0.0.1:8080/#compare)에서 교정 후 달라진 다섯 행을 나란히 본다.

- `node lab.mjs build`는 의존성 설치, 웹 테스트·타입 검사·빌드, Java 테스트와 JAR 패키징까지 실행한다.
- `node lab.mjs run` 또는 `java -jar apps/api/target/lab.jar`는 이미 빌드된 앱을 시작한다. 종료는 Ctrl+C다.
- 기본 모드는 로컬 H2와 파일을 사용한다. [실제 MariaDB·Kafka·Garage S3 재시작 시험](tests/integration/README.md)은 별도 Docker 환경을 생성해 자동으로 정리한다.

## 직접 확인할 수 있는 결과

| 합성 시나리오 | 입력 | 성공 | 실패 | 중복 | 대기 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 원본 v1 · seed 42 | 12 | 7 | 3 | 2 | 0 |
| 이번에 추가한 교정본 · seed 43 | 12 | 12 | 0 | 0 | 0 |
| 원본 v2 · 센서 100개 | 1,000 | 500 | 300 | 200 | 0 |
| v3 · 센서 1만 대 | 20,000 | 15,000 | 3,000 | 2,000 | 0 |

[합성 입력과 독립 기대값](tests/scenarios/README.md)으로 동일 판정을 검증한다. 교정본은 입력 다섯 건을 의도적으로 변경했다. 성공 건수 차이는 데이터 변화로 발생한다.

| 화면 | 확인할 내용 |
| --- | --- |
| 실험실 | 성공 측정값 그래프, 전체 판정 분포, 센서와 사유별 검색, 판정 설명, JSON·CSV 저장 |
| 실행 비교 | 실행·센서·입력 순번별 차이, 전체 실행 보고서 저장, 기존 이벤트 JSON v1·v2의 파일 탐색 및 비교 |
| 플랫폼 | 공개본의 K3s·Kafka 복구 기록, 워커 인계와 처리 시각, 결과 파일 지문 및 API 원문 |
| 분석 | 독립 Spark 판정, Iceberg 병합과 스냅샷 만료, Trino 시점별 조회 기록 |
| 기술 노트 | 네 가지 판단 연습, Java 구간 계산 JMH 측정, 원본의 별도 실험 기록 |

## 범위

[기존 프로젝트](https://github.com/DevDooly/devdooly-platform-lab/tree/c7540354fca2bd65d4cdcb576e7fba9ddd483928)의 개념과 합성 시나리오를 바탕으로 앱을 새로 구현했다. 기존 Maven Wrapper와 웹 의존성 기준, 비교 시험용 합성 JSON 두 개를 유지했다. 기본 실행은 시작 시 세 작업을 한 번 처리한 뒤 조회만 허용한다. 실험용 DB와 파일은 실행 디렉터리의 `.local/`에 보관한다.

API와 상시 워커는 로컬에서 실행할 수 있다. 별도 GitHub 호스팅 러너에서 새 K3s 클러스터에 앱을 배포해 검증한다. GitHub Pages는 합성 데이터와 검증 당시의 기록만 보여 준다. 기존 미니 PC 배포, 관측 게시, Jenkins·Argo CD와 Spark·Iceberg·Trino 실험의 과거 근거는 [원본 분석](docs/ORIGINAL.md)에서 추적한다. 회사 데이터나 내부 처리 코드를 사용하지 않는다.
