# 처음 실험하는 순서

[데모 첫 화면](https://devdooly-platform-lab.devdooly.workers.dev/#lab)에는 센서 1만 대가 두 번씩 보낸 **20,000건**이 열린다. `sensor-9999`를 검색하면 10,000번과 20,000번이 같은 ID를 쓴 것을 볼 수 있다. 그래프 센서 입력란에서 `sensor-0000`과 `sensor-0007`을 차례로 선택한다. 두 번째 값이 범위를 넘은 센서에는 첫 점만 남는다.

## 1. 실패 원인 추적

[실행 방법](../README.md#기본-실행)에 따라 기동한 후 **실험실 → 기준 데이터**를 연다. 화면 상단의 곡선은 표지 그림이다. 측정값 그래프에는 성공 7건만 표시하며 분포와 표는 입력 12건 전체를 기준으로 한다.

1. 분포의 **실패**를 누른다. 표에서 5번은 시각 문자열을 읽을 수 없고, 6번은 센서 A의 마지막 성공 시각보다 30초 이르다. 7번의 측정값 120은 허용 범위 0~100을 벗어난다.
2. **전체**로 바꾼 뒤 `evt-003`을 검색한다. 3번과 4번의 ID가 같지만 입력 순번은 유지된다. 4번의 중복 판정이 이후 성공 시각을 바꾸지 않는다.
3. **센서 100개**를 선택한다. 센서마다 10행이 있고 5행만 차트에 표시된다. 표의 페이지를 늘리지 않아도 검색 결과 전체를 저장할 수 있다.

## 2. 교정 전후 비교

**실행 비교**의 A는 기준 데이터, B는 교정본이다. 각 센서의 건수와 비율 차이는 B에서 A를 뺀 값이다. 전체 실패는 3건 감소한다. 4·5·6·7·11번만 입력과 판정이 함께 바뀐다. **비교 보고서 저장**은 선택한 검색 조건에 맞는 모든 순번을 담는다.

| 어디서 저장했는가 | 어떻게 다시 읽는가 |
| --- | --- |
| 실험실 위쪽의 JSON 저장 | **실행 비교 → 저장한 JSON**에서 전체 실행 2개를 연다. |
| 이벤트 상세 아래의 이벤트 JSON | **실행 비교 → 이벤트 파일**에서 파일 하나를 탐색하거나 A·B를 비교한다. 정확한 센서 조건이 있으면 v2, 없으면 v1이다. |
| 검색 결과 CSV | 분석 도구에서 연다. 첫 데이터 행은 조회 조건이며 이벤트는 그 다음부터 시작한다. |
| 비교 보고서 | 비교 결과 보관용이다. 입력 파일로 다시 사용할 수 없다. |

파일의 크기는 각각 8 MiB, 이벤트는 20,000행까지다. 읽기와 비교는 브라우저 메모리에서 처리한다. 파일에 적힌 시각·출처는 파일 작성자의 기록이다. 부분 저장으로 없는 순번은 미관측으로 남긴다. 같은 순번이 반복되면 가능한 모든 후보를 보여 준다.

## 3. 파일과 처리 기록 대조

**플랫폼**에서 기준 데이터의 상세를 펼친다. 기본 실행의 저장 위치는 `.local/objects/synthetic-v1-seed-42/`이다. `raw.ndjson`은 입력 원문, `result.json`은 전체 판정, `failures.json`은 실패 세 건만 담는다. 각 파일의 SHA-256을 화면과 비교할 수 있다.

```powershell
Get-FileHash -Algorithm SHA256 -Path .local/objects/synthetic-v1-seed-42/*
```

앱을 재시작하면 원본과 파일을 다시 대조한다. 같은 ID의 입력이나 기존 파일 내용이 다르면 자동 덮어쓰기를 중단한다. 원인을 조사할 때 기존 디렉터리를 보존하고 별도 빈 폴더에서 JAR의 절대 경로로 새 실행을 시작한다. 파일 모드에서는 하드 링크를 지원하는 로컬 파일시스템이 필요하다.

## 4. API로 조회

| GET 경로 | 내용 |
| --- | --- |
| `/api/demo/runs` | 완료한 실행을 최근 시작순으로 최대 20개 반환한다. |
| `/api/demo/runs/synthetic-v1-seed-42` | 저장된 시각, 입력 순서 전체 판정, 성공 차트와 실패 사유별 건수 |
| `/api/jobs/observation` | 이 앱의 `lab-batch` v1 형식으로 처리·저장 시각과 지문을 조회한다. 원본 상시 worker 관측 DTO와 구분한다. |
| `/api/worker/observation` | 현재 세대와 단계, heartbeat, Kafka lag와 측정 시각, 활성 슬롯과 최근 작업. 기본 일괄 실행에서는 `enabled=false` |
| `/api/platform/summary` | 실제 DB 조회 확인과 연동 설정 범위. Kafka·S3 설정 표시는 가용성 점검을 뜻하지 않는다. |
| `/api/platform/releases` | 현재 JVM의 버전과 시작 시각 |
| `/actuator/health` | 앱과 DB 상태 |

없는 실행 ID는 404, 실행 생성 POST는 405로 응답한다. HTTP 시각은 UTC이며 화면의 작업 시각은 브라우저 시간대다. 화면은 최초 진입과 다시 조회 때 데이터를 가져온다. 갱신 실패 시 마지막으로 확인한 응답과 시각을 유지한다.

## 5. 두 워커로 작업 인계하기

[실행 준비](../tests/integration/README.md)를 마친 뒤 `rebuild/`에서 `node tests/integration/live.mjs`를 실행한다. **플랫폼**의 상시 워커 영역은 5초마다 독립적으로 갱신한다. 30초 넘게 갱신되지 않은 신호와 지연 수치는 만료 표시한다. 아래 저장 기록은 상단에서 직접 다시 조회한다.

시연은 [전용 브로커 3대와 컨트롤러 3대](../tests/integration/ha/README.md)를 시작한다. `cluster`로 작업과 소비 위치의 리더, 동기화된 복제본을 확인한다. 웹의 저장된 실험과 터미널의 현재 상태는 실행 시점이 다르다.

1. `submit 43`을 입력하면 새 ID로 교정 데이터를 처리한다. 같은 시나리오를 별도로 반복하려면 `submit 43`을 다시 실행한다.
2. `handoff` 후 `status`로 다음 세대가 처리 권한을 받았는지 확인한다. 이 명령은 정상 인계 시연이다.
3. `exit`로 종료하고 `node tests/integration/recovery.mjs`를 실행하면 세 가지 실제 강제 종료와 자동 인계를 검증한다.

[실측치](evidence/worker-recovery.json) · [워커 동작 원리](adr/0002-worker.md) · [공개 실험 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)

## 네트워크가 끊겨도 쓰기를 확정할 수 있는 쪽 찾기

[플랫폼](https://devdooly-platform-lab.devdooly.workers.dev/#platform)에서 **노드 사이의 통신만 끊기면**을 연다. 격리한 VM을 바꾸며 단절 중에도 연결된 두 노드와 새 활성 워커를 찾는다. 재연결 단계에서 판정 건수와 커밋 위치가 유지되는지 확인한다. 다시 쓰기를 선택하면 같은 작업 ID를 재접수하고 새 작업을 추가한 결과가 보인다. [측정 근거](evidence/fleet/partition/)

## 6. K3s 배포와 롤백 구분하기

[공개 플랫폼](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)의 **준비 검사 실패**와 **기준 A 복귀**를 번갈아 누른다. Git 동기화 상태가 같아도 앱 상태와 엔드포인트 수는 다르다. 두 버전의 이미지 지문을 대조하고, 요청 실패를 감지한 순간과 롤백을 요청한 순간이 어떻게 다른지 [실제 실행](DELIVERY.md)에서 찾는다.

## 7. 리더 전환과 소비 위치 복원 구분하기

[플랫폼](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)의 **활성 워커가 있는 노드를 끄면**에서 VM 1~3을 고르고 단계별로 담당 워커와 세대 번호를 비교한다. 노드 중단 중에는 두 API, 두 Galera 멤버와 두 Garage 노드가 응답한다. 복구 뒤에도 워커 세대가 그대로인지, 다시 접수하면 작업 수만 한 건 늘어나는지 확인한다. [원본 측정값](evidence/k3s-service/service.json)에는 클라이언트의 개별 실패와 최종 요청 실패가 따로 있다.

[플랫폼](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)의 **K3s 노드가 한 대 멈추면**에서 1차에서 3번 VM을 선택한다. **종료 전**의 작업·소비 위치·KRaft·etcd 리더를 찾고 **단절 확인**에서 어느 노드가 이어받았는지 읽는다. **재합류**를 눌러 두 ISR이 3으로 돌아와도 커밋 위치는 그대로인지 확인한다. **다시 쓰기**에서는 복귀한 브로커가 리더가 되고 커밋이 한 칸 전진해야 한다. 같은 단계에서 다른 VM을 선택해 결과를 비교할 수 있다.

[측정 조건과 원본 검사](../tests/nodes/README.md)에서 첫 작업 완료와 노드 단절 감지의 차이를 살핀다. 여기서는 동일 호스트의 KVM 게스트를 한 대씩 종료했다. 아래는 같은 Docker 엔진에서 Kafka 프로세스를 개별 중단하는 실험이다.

[플랫폼](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)의 **Kafka 장애와 복제 복구**에서 작업 리더와 소비 위치 리더를 번갈아 선택한다. 장애 중에도 커밋이 늘어나는지 확인한다. [실험 절차](../tests/integration/ha/README.md)에서 자동 선출과 복제 완료 후의 선호 리더 지정이 어떻게 다른지 확인한다.

**두 대 중단**을 선택하고 쓰기가 차단된 상태와 한 대가 돌아온 뒤의 커밋을 비교한다. [판정 기준](../tests/integration/ha/README.md)에 따라 콘솔에서 `node tests/integration/ha/durability.mjs`를 실행한다. KRaft 리더와 토픽 리더가 담당하는 일을 구분한다.

**빈 볼륨**에서 기존 볼륨 격리, 새 볼륨 복구, 새 리더 쓰기를 순서대로 선택한다. `node tests/integration/ha/replacement.mjs`를 실행하고 [실측 원본](evidence/kafka-ha-replacement.json)의 `beforeHash`와 `rebuiltHash`를 대조한다. 살아 있는 복제본에서 로그를 받아오는 경우다.

**작업 리더와 처리 워커가 함께 멈추면 누가 마무리할까?** 항목을 펼친다. 대기 워커가 이어받아 처리한 뒤 브로커 수가 2대인 상태에서 커밋 3/3을 확인한다. [브로커 3대](evidence/kafka-ha-handoff.json)와 [브로커 1대](evidence/combined-recovery.json)의 차이는 재기동 전에 남은 처리를 끝낼 수 있는지다.

같은 화면의 **Kafka 중단과 소비 위치 복원**에서 브로커 중단과 재처리 완료를 비교한다. 미관측과 0의 차이를 확인한다. [격리 재현 절차](../tests/integration/KAFKA.md)를 따라 `node tests/integration/kafka-recovery.mjs`를 실행한다. 최종 3/3을 보기 전에 `beforeStop`과 `beforeWorker`가 모두 2/3인지 확인한다.

## 8. SQL과 저장 파일 확인하기

[분석](https://devdooly.github.io/devdooly-platform-lab/rebuild/#analysis)에서 첫 12행, 파일 병합 전후와 스냅샷 만료 후를 비교한다. [Spark SQL](../tests/lakehouse/classify.sql)의 두 창 함수가 각각 어떤 행을 세고 어떤 시각을 보존하는지 확인한다. [재현 절차](../tests/lakehouse/README.md)를 실행하면 실제 Trino가 읽은 네 결과를 대조한다.

## 9. 구간 계산 직접 예측하기

[기술 노트](https://devdooly.github.io/devdooly-platform-lab/rebuild/#guide)에서 네 질문을 풀고 **구간 수 64개**를 선택한다. 16묶음을 이어 붙이면 144ms와 최대 2건, 같은 시각에 놓으면 9ms와 최대 32건이 예상된다. 독립 기대값을 먼저 맞춘 뒤 [JMH 측정 절차](../benchmarks/README.md)에서 정렬 비용과 입력 분포가 결과에 어떤 영향을 주는지 살핀다.

## 개발 중 빠른 확인

루트에서 `node lab.mjs run`으로 앱을 실행하고 다른 터미널의 `apps/lab-web`에서 `npm run dev`를 실행한다. 개발 서버는 [4321 포트](http://127.0.0.1:4321/)에서 열리며 `/api`를 8080으로 연결한다. Java 소스 변경 후에는 실행 중인 앱을 종료하고 다시 빌드한다. 로컬 기본 모드와 Docker 통합 모드는 저장소를 공유하지 않는다.
