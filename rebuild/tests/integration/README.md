# 로컬 통합 검증

각 시험은 새 MariaDB·Kafka·Garage 컨테이너와 전용 네트워크를 만든다. `restart.mjs`는 처리 완료 후 앱 JVM을 다시 기동한다. `recovery.mjs`는 API와 worker를 분리하고 처리 중인 worker JVM을 강제로 종료한다. 한 시험의 여러 JVM은 동일한 저장 상태를 공유한다.

[상시 시연](LIVE.md)과 [다중 브로커 검증](ha/README.md)은 브로커 3대와 KRaft 컨트롤러 3대를 사용한다. 아래 기존 복원 시험은 단일 브로커를 계속 사용한다.

두 환경 사이의 [DB·객체 복원 시험](RESTORE.md)과 [대기 worker 인계 시연](LIVE.md)은 별도 절차를 따른다.

## 실행

JDK 21, Node 24, 로컬 Linux 컨테이너를 실행할 Docker, AWS SigV4를 지원하는 curl이 필요하다. Docker에서 아래 세 이미지를 먼저 준비한다. 테스트 자체는 로컬에 있는 고정 이미지로만 실행한다.

```sh
docker pull apache/kafka:4.1.2@sha256:5cc2a2fd93fa2687b44015eee04fb2c3edd9e526bd64bf8bec5ff1e268772e0e
docker pull mariadb:11.8.9@sha256:6422478cb8e159f080fb1d8ccf65101e26fe51385787fde7d16c3b165a331f15
docker pull dxflrs/garage@sha256:0d7c74fc8ca6fef68a5a941c0e7558c8b1e92ba3588fa7505400e1350456c796
```

`rebuild/`에서 앱을 빌드한 뒤 시험을 하나씩 실행한다. [복원 시험](RESTORE.md)은 원본과 복원 대상을 별도 환경에서 검증한다. 별도 JAR은 마지막 인자로 경로를 넘긴다.

```sh
node tests/integration/restart.mjs
node tests/integration/recovery.mjs
node tests/integration/restore.mjs
node tests/integration/kafka-recovery.mjs
node tests/integration/combined.mjs
```

기본 JAR은 `apps/api/target/lab.jar`다. 테스트는 JAR을 임시 디렉터리로 복사한다. DB 암호와 Garage 키는 매번 새로 발급하고 출력하지 않는다. 기존 서비스에 영향을 주지 않도록 `127.0.0.1`의 13306·13900·19092 중 사용 중인 포트가 있으면 중단한다. 세 브로커를 실행할 때는 29092와 39092도 비워 둔다. API 포트는 비어 있는 번호를 자동으로 고른다.

## 처리 완료 후 재기동

1. 두 JVM에서 각각 `/actuator/health/readiness`가 `UP`이 될 때까지 기다린다. 웹 서버가 먼저 열려도 시작 작업이 끝나기 전에는 결과를 비교하지 않는다.
2. `/api/jobs/observation`과 `/api/demo/runs`에서 네 작업의 처리·저장 완료와 [시나리오별 건수](../scenarios/README.md)를 확인한다.
3. Garage에서 네 작업의 원본·결과·실패 파일 12개를 직접 읽어 SHA-256을 DB에 기록된 값과 비교한다. 원본 행 수와 API 상세의 판정 21,024건, 실패 배열도 확인한다.
4. Kafka 토픽 `lab-rebuild-v1`의 0번 파티션에서 그룹 `lab-rebuild-worker-v1`이 커밋한 위치와 로그 끝이 모두 4이고, 남은 메시지가 0건인지 확인한다.
5. 재기동 전후 작업의 시작·완료·저장 시각, 요약, 객체 해시, Kafka 위치를 비교한다.

## 처리 중 worker 강제 종료와 대기 worker의 자동 인계

API는 조회를 담당하고, 별도 `submit` 프로세스가 고정된 합성 입력을 한 건씩 접수한다. 두 역할에는 Garage 키를 전달하지 않는다. 먼저 `--lab.standby=false`로 띄운 두 번째 worker의 `LAB_WORKER_BUSY`와 비정상 종료를 확인한다. API만 재기동해도 처음 worker가 MariaDB 잠금을 유지하고 같은 세대의 heartbeat가 갱신되는지 확인한다. 별도로 5초 이상 작업이 없었던 구간에서 MariaDB의 원래 잠금 세션이 최근 3초 안에 활동했는지 검사한다. 풀 연결로 상태를 기록하는 것만으로는 잠금을 가진 연결의 유휴 시간이 초기화되지 않는다.

각 단계에서 `integration,fault-test` 프로필의 worker가 소유권을 확보하면 기본 설정의 대기 worker를 먼저 띄운다. 대기 JVM의 `LAB_WORKER_STANDBY` 출력을 확인한 후 작업을 접수한다. 실행 중인 worker가 지정된 지점에서 `LAB_BARRIER`와 실행 ID를 출력하고 멈추면 API·SQL·Kafka·Garage를 대조한다.

| 종료 지점 | 입력 | DB 판정 | Kafka | 남아 있어야 할 객체 |
| --- | --- | ---: | --- | --- |
| `BEFORE_DB_COMMIT` | 기준 12건 | 0건 | 미커밋 | 원본 |
| `AFTER_DB_COMMIT` | 교정 12건 | 12건 | 미커밋 | 원본 |
| `BETWEEN_FILES` | 센서 100개의 1,000건 | 1,000건 | 커밋 | 원본·결과 |

중단 직후 세 작업 모두 자기 슬롯을 점유해야 한다. 첫 Kafka 커밋 전에는 그룹의 저장 위치와 lag가 아직 없어 `null`일 수 있다. 이 경우 그룹이 없음을 확인하고 토픽의 로그 끝 위치를 별도로 조회한다. 객체가 없다는 판단은 Garage GET의 HTTP 404와 `NoSuchKey` 응답이 함께 있어야 내린다.

원래 소유자 JVM에만 `SIGKILL`을 요청하고 실제 종료를 확인한다. 작업을 접수하기 전부터 대기하던 동일한 자식 JVM에서 `LAB_WORKER_ACTIVE`가 출력되고, DB 잠금 소유자가 바뀌며 세대가 1 증가하는지 확인한다. 이미 저장한 판정·처리 시각과 결과 파일의 해시를 대조한다. 매번 현재까지의 모든 파일을 직접 읽고, 작업이 `RELEASED`·`COMMITTED`·`EXPORTED`이며 worker가 `IDLE`이고 lag가 0일 때 다음 입력을 시험한다.

다음 중단 지점으로 넘어갈 때 승격된 worker를 종료하고 새 지점을 지정한 worker와 대기 worker를 한 쌍씩 다시 띄운다. 표준 오류에는 진행 상황을, 표준 출력에는 정리까지 성공한 뒤 세 지점의 관측·JAR SHA-256·기록 시각을 담은 JSON 한 개를 쓴다. [실제 검증 기록](../../docs/evidence/worker-recovery.json)의 `interrupted`는 강제 종료 직전 관측이며, `recovered.verifiedObjects`는 각 회차까지 읽어 대조한 누적 객체 수다.

두 시간은 모두 Node가 기존 JVM에 강제 종료를 요청하기 직전부터 잰다. `promotedAfterMs`는 대기 JVM의 승격 로그를 수신할 때까지, `recoveredAfterMs`는 승격 후 모든 작업이 해제되고 API에서 IDLE·lag 0을 관측할 때까지의 밀리초다. 후자는 조회 주기와 DB 잠금 확인 시간을 포함한다. 매 지점의 로컬 단일 관측값으로, 처리량과 가용성을 보장하지 않는다.

## 브로커 중단과 소비 위치 복원

[Kafka 복구 시험](KAFKA.md)은 SIGKILL로 브로커를 멈춘 상태에서 새 작업을 접수하고, 미처리 레코드가 남은 별도 시점에 데이터 저장소 세 개를 함께 교체한다. [실측 JSON](../../docs/evidence/kafka-recovery.json)에서 브로커 재기동과 전체 환경 복원을 구분한다.

## 브로커와 처리 워커를 함께 종료하기

[복합 장애 실험](COMBINED.md)은 DB 커밋 뒤 브로커와 처리 워커를 연달아 강제 종료한다. 브로커가 멈춘 상태에서 대기 워커가 잠금을 인계받고 슬롯을 유지하는지 확인한다. 브로커를 켠 뒤 같은 워커가 추가 발행 없이 소비 위치만 전진시키고 저장을 마치는지 확인한다.

## GitHub Actions에서 다시 확인하기

[Verify local lab](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/verify-rebuild.yml)에서 **Run workflow**를 선택한다. 동일 저장소의 재구현 PR과 수동 실행에서는 조립한 JAR로 브라우저 검사 후 Docker 시험 다섯 개를 차례로 실행한다. 작업이 모두 성공하면 해당 실행의 커밋, JAR 지문과 복구·복원 JSON을 아티팩트로 14일간 보관한다. 백업 원문이나 자격증명은 게시하지 않는다.

## 정리와 범위

일반적인 성공·실패 시에는 이번 실행에서 시작한 자식 JVM과 컨테이너, 해당 익명 볼륨, 네트워크, 임시 파일만 정리한다. Node 프로세스 자체를 강제로 종료하거나 Docker에 장애가 발생하면 정리가 중단될 수 있다. 위 다섯 명령은 로컬 단일 브로커와 단일 작업 슬롯의 시험이다. 브로커 중단과 저장소 교체는 별도로 검증한다. 다중 브로커 선출과 병렬 처리는 포함하지 않는다.
