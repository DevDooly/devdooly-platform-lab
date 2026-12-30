# 원본에서 보존할 동작과 검증 근거

[원본 `main`의 c754035](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/README.md) 버전을 기준으로 Java 소스, 테스트, 배포 설정과 실험 기록을 대조했다. 아래 링크는 모두 그 커밋의 파일을 가리킨다. 실험 결과는 프로젝트에서 각 시점에 확인한 범위다. 이번 분석에서는 외부 시스템을 호출하거나 과거 실험을 재실행하지 않았다.

## 포트폴리오의 출발점

채용 담당자와 개발자가 작은 합성 입력으로 두 가지 질문을 따라간다.

- **이 센서 값은 왜 실패했는가?** Java 판정 순서와 DB에 남은 입력 행을 확인한다.
- **처리 도중 프로세스가 종료되면 결과는 어떻게 되는가?** 중단 직후 남는 상태와 복구 뒤의 상태를 비교한다.

[기술 목차와 재구성 안내](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/features/technology-guide.md), [기술 문서](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/pages/handbook/index.astro)와 TIL은 이 과정을 직접 따라 할 수 있도록 코드·설정·검증 방법을 연결한다. 회사 데이터와 내부 알고리즘은 사용하지 않는다.

## 한 가지 판정 규칙을 쓰는 두 경로

| 경로 | 어떻게 시작하는가 | 무엇을 확인할 수 있는가 |
| --- | --- | --- |
| [샘플](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/demo/SampleBootstrap.java) | API 시작 시 고정 ID가 없을 때만 seed 42를 처리한다. worker·admin 프로필은 제외한다. | [DB에 저장한 실행과 이벤트](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/demo/DemoService.java)를 반복 조회한다. Kafka와 S3를 거치지 않는다. |
| [비공개 작업](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/SourceStagingService.java) | 내부 명령으로 지정한 합성 원본을 검증하고 접수한다. 별도 worker가 메시지를 발행하고 소비한다. | 원본과 작업의 일치 여부, 재전달 후 결과 보존, 파일 두 개의 검증과 슬롯 해제까지 추적한다. |

[Java 판정기](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/demo/SensorProcessor.java)는 한 실행 안에서 **입력 구조 → eventId 중복 → 시각 파싱 → 값 범위 → 센서별 시각 순서**로 판정한다. 식별자가 비었거나 측정값이 없거나 유한수가 아니면 ID를 소비하지 않는다. 구조를 통과한 ID는 이후 판정에 실패해도 이미 등장한 것으로 센다. 0과 100은 허용하고 같은 센서의 마지막 성공 시각과 같은 시각도 허용한다. 실패와 중복은 기준 시각을 전진시키지 않는다.

- [V1 독립 기대값](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/tests/scenarios/sensor-validation-v1.json)은 12건 중 성공 7, 실패 3, 중복 2, 대기 0이다. 4·11번은 중복이고 5·6·7번은 각각 시각 파싱, 시간 역순, 값 범위 오류다. 차트에는 성공 7건만 넣고 원래 12행은 입력 순서로 남긴다.
- [V2 입력 계약](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/adr/0010-versioned-bounded-input.md)은 센서 100개에 각 10건이다. 성공 500, 실패 300, 중복 200, 대기 0이다. 내부에서 정해진 내용과 순서를 검사한다. 원본 NDJSON은 최대 1 MiB, Kafka 메시지는 1,024바이트, 결과·실패 문서는 각각 4 MiB로 제한한다.
- 두 경로 모두 입력 수는 성공·실패·중복·대기 수의 합과 같아야 한다. [HTTP 회귀 테스트](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/test/java/io/github/devdooly/platformlab/demo/ApiIntegrationTest.java)는 반복 초기화에 따른 중복 방지, 상세 404, 생성 POST 거부, DB 상태와 차트 개수를 확인한다.

## 작업의 각 완료 시점

[작업 서비스](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/LabJobService.java)는 짧은 DB 트랜잭션 안에 상태와 다음 할 일(outbox)을 함께 저장한다. Kafka·S3 통신은 트랜잭션 밖에서 진행한다. [스키마](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/resources/db/migration/V2__create_lab_job_outbox.sql)는 작업 하나당 `DISPATCH`와 `EXPORT`를 각각 하나만 허용한다.

| 단계 | 저장하는 상태와 재시도 기준 |
| --- | --- |
| 접수 | 원본 바이트·크기·SHA-256과 `STAGING`을 기록하고 단일 슬롯을 점유한다. 같은 ID·같은 원본은 재사용하고 충돌은 거부한다. [V4의 기본 30초 승인 간격](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/adr/0011-durable-admission-cooldown.md)은 새 작업에만 DB 시계로 적용한다. |
| 원본 확인 | Garage S3에 원본을 저장하고 다시 읽어 검증한 뒤 `QUEUED`와 `DISPATCH`를 기록한다. 업로드 실패 시에는 같은 ID로 다시 시도할 수 있도록 `STAGING`을 유지한다. |
| [발행](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/messaging/DispatchPublisher.java) | Kafka에 실행 ID·시나리오 버전·원본 지문을 보낸다. 브로커 ACK 이후 DB에 확인을 기록하기 전에 중단되면 같은 작업이 다시 발행될 수 있다. |
| [소비](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/messaging/DispatchWorker.java) | 메시지·DB·S3를 대조한다. 판정 결과, `COMPLETED / PENDING`, `EXPORT`를 함께 커밋한 뒤 Kafka의 다음 offset을 수동 커밋한다. 재전달 시 이미 완료한 결과와 시각을 보존한다. |
| [파일 확인](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/exporting/ResultExportService.java) | DB에서 결과와 실패 문서를 다시 만들고 두 객체를 각각 저장·재조회해 검증한다. 정상 경로에서는 이때 DB에 `EXPORTED`와 완료 시각을 기록하고 슬롯을 해제한다. 명시적 작업 종료는 별도 경로다. |

같은 실행에서 구조를 통과한 **eventId가 반복**되면 중복 건수가 늘어난다. Kafka가 같은 작업을 재전달하면 기존 실행을 보존한다. 또 offset 커밋과 파일 검증은 따로 진행하므로 lag가 0이어도 파일 검증은 대기 중일 수 있다.

### 장애를 넣었을 때 확인할 것

[상시 실행기](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/runtime/ContinuousJobRunner.java)는 MariaDB 전용 연결의 named lock을 보유하고, 미완료 export → 발행 → 한 건 수신 순으로 반복한다. 기록 가능한 오류는 `PAUSED_OPERATOR`로 남긴다. 원인을 해소한 뒤 내부 `resume`과 `run`을 별도로 수행한다.

| 중단 지점 | 원본이 검증한 결과 |
| --- | --- |
| 발행 ACK 직후, 업무 SQL 도중, DB 커밋 직후 | [재전달 통합 테스트](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/test/java/io/github/devdooly/platformlab/jobs/messaging/KafkaRedeliveryIT.java)는 중복 발행과 미커밋 롤백, 완료 결과 보존을 각각 다룬다. [격리 Kafka 중지 실험](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/offset-commit-recovery/README.md)은 offset 저장 실패 후 명시 재개도 확인했다. |
| 잘못된 메시지가 정상 메시지 앞에 도착 | [격리 실험](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/invalid-message-runtime/README.md)에서는 뒤의 정상 메시지까지 건너뛰어 커밋하지 않았다. 수리 없이 재개하면 다시 정지했다. |
| 파일 하나 또는 둘을 확인한 뒤 DB 완료 직전 | [통합 테스트](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/test/java/io/github/devdooly/platformlab/jobs/exporting/VerifiedResultExportIT.java)는 남은 객체를 재검증하고 후속 작업의 슬롯을 보호한다. [같은 크기의 손상 객체](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/export-integrity-runtime/README.md)는 자동 덮어쓰기를 막고 시험용 객체를 명시적으로 수리한 뒤 복구했다. |
| 실행 잠금 연결 유실 | [격리 실험](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/runtime-lease-loss/README.md)에서 다음 소유권 검사로 후속 발행과 수신을 막았다. DB에 과거 `RUNNING`이 남을 수 있다. 이미 시작한 외부 I/O의 취소나 다중 노드 고가용성은 보장하지 않는다. |

## 방문자가 결과를 검토하는 방법

[Astro 첫 화면](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/pages/index.astro)은 안내와 실험 기록을 정적으로 제공하고 React에서 조회·탐색을 처리한다. [브라우저가 허용하는 API](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/lib/public-api-base.ts)는 아래 여섯 GET 경로다. 관리자 자격증명, 원본 업로드와 실행·재개 명령은 공개 화면에 두지 않는다.

| `/api` 아래 경로 | 읽을 때 주의할 점 |
| --- | --- |
| `/demo/runs`, `/demo/runs/{id}` | 최근 시작 순으로 최대 20개를 반환한다. [상세 응답](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/lib/api.ts)의 ID가 요청과 같아야 한다. `observedAt`은 조회 시각이고 `completedAt`은 처리 시각이다. |
| `/platform/summary`, `/platform/releases` | [실행 중인 API와 DB 상태](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/contracts/demo-api.md), 현재 JVM의 버전·소스를 읽는다. [컨트롤러](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/platform/PlatformController.java)가 Kafka·S3에 고정으로 반환하는 `PLANNED`는 이 요약 API의 한계다. 실제 배포와 CI 성공은 별도 근거로 확인한다. |
| `/jobs/observation` | [DB의 실행 기록·슬롯·최근 작업](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/contracts/job-observation.md)을 한 시점 기준으로 읽는다. 파일 크기와 지문은 DB에서 재생성한 기대값이다. 마지막 저장 확인과 현재 객체의 무결성은 따로 검증한다. |
| `/kafka/observation` | [대상과 offset을 순서대로 조회](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/api/src/main/java/io/github/devdooly/platformlab/jobs/observation/KafkaObservationService.java)한다. lag는 read-committed 끝 위치에서 커밋 위치를 뺀 값이다. 커밋을 관측하지 못한 경우에는 null로 남긴다. |

- **탐색과 비교** — [실행 A·B](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/features/run-comparison.md)에서 집계, 사유, 센서, 개별 입력까지 좁힌다. [이벤트 비교](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/lib/event-comparison.ts)는 `sequence`를 기준으로 중복 위치의 모호성, 한쪽 미관측, 입력 차이, 판정 차이, 관측 필드 일치를 구분한다. 동일한 `eventId`도 행을 합치지 않는다.
- **파일과 공유** — [검색 결과 CSV·JSON](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/features/event-export.md)은 현재 페이지와 관계없이 일치한 모든 행을 담는다. JSON은 출처, 검색 조건, 보고된 입력 수, 수신한 행 수와 검색 결과 수를 보존한다. 공유 링크는 다시 조회하며, [오프라인 도구](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/lib/offline-event-file.ts)는 파일당 1 MiB·1,000행 한도로 브라우저 안에서 검증한다. 파일 한 개를 보거나 두 개를 비교해 [별도 보고서](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/features/offline-comparison-report.md)를 저장한다.
- **관측 실패** — [실시간 응답과 게시 기록](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/apps/lab-web/src/lib/public-observation-source.ts)을 따로 보관한다. 실시간 조회 실패 시 게시 기록을 쓰더라도 원래 출처·시각과 실패를 표시한다. 합성 기대값, 이전 관측, 방금 읽은 결과를 구분한다.

## 원본 검증의 범위

| 분야 | 확인된 사실과 한계 |
| --- | --- |
| 빌드와 배포 | [Jenkins](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/Jenkinsfile)가 Java·웹을 검증한다. [Actions](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/.github/workflows/publish-images.yml)는 같은 main SHA의 Jenkins 상태와 컨테이너 CI 성공을 확인한 뒤 GHCR 이미지를 게시한다. [Argo CD](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/gitops/bootstrap/application.yaml)가 Helm 차트와 두 values 파일을 K3s에 반영한다. [배포·실패 차단·롤백 사례](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/features/cicd-delivery-case.md)와 [Pages 게시](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/.github/workflows/pages.yml)는 별개의 기록이다. |
| 실제 미니 PC | [API와 웹](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/gitops/environments/home-lab/values.yaml), [worker](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/gitops/environments/home-lab/runtime.yaml)는 이미지 digest를 별도 고정한다. [V1 작업 실측](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/current-worker-fixture/README.md) 당시 API는 `245d61a`, worker는 `6f551a1`이었다. 처리·파일 검증과 슬롯 해제를 확인했다. [외부 HTTPS GET 6개](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/public-get/README.md)는 관측 당시의 응답 계약을 확인했다. |
| 백업과 보존 | [MariaDB 논리 복원](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/current-db-restore/README.md)은 격리 DB 내용 대조를 통과했지만 종료 증빙은 실패했다. [Kafka·Garage PVC 복원](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/runtime-pvc-restore/README.md)은 유휴 시점의 별도 검증이다. [운영 객체](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/adr/0012-reference-protection-and-isolated-gc.md)는 보존하고 물리 회수는 폐기 가능한 별도 Garage에서 시험했다. |
| 데이터 분석 | [격리 warehouse](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/cloud-lakehouse/FULL_SUCCESS.md)에서 Spark가 Iceberg Bronze 6→12행을 쓰고 파일 2개를 1개로 합쳤다. Silver 판정은 7·3·2·0이고 Trino가 같은 JDBC catalog로 시점별 결과를 읽었다. [메타데이터 보존 계획](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/iceberg-capture/ATTEMPT_9.md)은 20개 객체 전부 KEEP이었다. [별도 만료 실험](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/cloud-iceberg-expiration/README.md)에서는 snapshot 하나를 만료하고 tag와 공유 파일을 보존했다. |
| AI 활용 | [독립 합성 예제](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/examples/java-window-analysis/PROVENANCE.md)는 시간 구간의 합집합과 최대 동시 세션을 계산한다. 기준 구현과 정렬 기반 구현을 독립 기대값으로 검증하고 [Windows·Linux JMH](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/evidence/ai-window-analysis/hosted-linux-20261018/README.md)로 측정했다. 센서 처리 성능이나 실무 개선 수치로 옮길 수 없다. |

[원본이 보류한 작업](https://github.com/DevDooly/devdooly-platform-lab/blob/c7540354fca2bd65d4cdcb576e7fba9ddd483928/docs/AUTONOMOUS_WORK.md)은 Pages 토큰 교체, 별도 환경의 K3s·Jenkins 기동 복원, 자원 예산 확정, PR #102 자원 기반 접수 제한 활성화다. 이 제한은 앞서 설명한 승인 간격과 별개다. 인증서 자동 갱신과 재부팅 후 공개 경로 복구는 확인되지 않았으며, AI 예제의 소유자 검토도 대기 중이다.

## 다시 만들 때의 우선순위

1. **같은 입력을 다시 판단할 수 있게 한다.** V1의 독립 기대값과 경계 테스트를 먼저 두고, 재기동 뒤 DB 행·처리 시각 보존과 GET·오류 응답을 검증한다.
2. **결과를 화면에서 설명한다.** 실패 한 건을 원래 행까지 추적하고 두 실행의 차이를 확인한다. 잘못된 응답, 빈 목록, 조회 실패도 실제로 재현한다.
3. **외부 저장과 처리 중단을 분리한다.** 격리 MariaDB에서 슬롯·동시성·재시작을 확인한 후 Kafka와 S3를 연결한다. 위 장애 표를 통해 남는 DB 행, offset, 실제 객체를 함께 대조한다.
4. **배포와 분석을 각각 입증한다.** 소스와 이미지, 실제 배포와 복원, 별도 데이터 실험의 근거를 환경별로 기록한다. 원본의 운영 설정·자격증명·성공 기록은 새 환경으로 이월하지 않는다.
