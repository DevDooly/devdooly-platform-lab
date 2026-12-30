# 로컬 통합 검증

동일한 MariaDB·Kafka·Garage에서 애플리케이션 JVM을 두 번 기동한다. 매번 새 컨테이너와 격리된 네트워크를 만들고, 같은 테스트의 두 JVM만 저장 상태를 공유한다. 두 실행 사이에 JVM을 종료하므로 앱이 저장된 결과로부터 다시 시작하는지 확인할 수 있다.

## 실행

JDK 21, Node 24, 로컬 Linux 컨테이너를 실행할 Docker, AWS SigV4를 지원하는 curl이 필요하다. Docker에서 아래 세 이미지를 먼저 준비한다. 테스트 자체는 로컬에 있는 고정 이미지로만 실행한다.

```sh
docker pull apache/kafka:4.1.2@sha256:5cc2a2fd93fa2687b44015eee04fb2c3edd9e526bd64bf8bec5ff1e268772e0e
docker pull mariadb:11.8.9@sha256:6422478cb8e159f080fb1d8ccf65101e26fe51385787fde7d16c3b165a331f15
docker pull dxflrs/garage@sha256:0d7c74fc8ca6fef68a5a941c0e7558c8b1e92ba3588fa7505400e1350456c796
```

프로젝트 루트에서 API를 빌드한 뒤 실행한다. 별도 JAR은 마지막 인자로 경로를 넘긴다.

```sh
node tests/integration/restart.mjs
```

기본 JAR은 `apps/api/target/lab.jar`다. 테스트는 JAR을 임시 디렉터리로 복사한다. DB 암호와 Garage 키는 매번 새로 발급하고 출력하지 않는다. 기존 서비스에 영향을 주지 않도록 `127.0.0.1`의 13306·13900·19092 중 사용 중인 포트가 있으면 중단한다. API 포트는 비어 있는 번호를 자동으로 고른다.

## 확인하는 항목

1. 두 JVM에서 각각 `/actuator/health/readiness`가 `UP`이 될 때까지 기다린다. 웹 서버가 먼저 열려도 시작 작업이 끝나기 전에는 결과를 비교하지 않는다.
2. `/api/jobs/observation`과 `/api/demo/runs`에서 세 작업의 처리·저장 완료와 [시나리오별 건수](../scenarios/README.md)를 확인한다.
3. Garage에서 세 작업의 원본·결과·실패 파일 9개를 직접 읽어 SHA-256을 DB에 기록된 값과 비교한다. 원본 행 수와 API 상세의 판정 1,024건, 실패 배열도 확인한다.
4. Kafka 토픽 `lab-rebuild-v1`의 0번 파티션에서 그룹 `lab-rebuild-worker-v1`이 커밋한 위치와 로그 끝이 모두 3이고, 남은 메시지가 0건인지 확인한다.
5. 재기동 전후 작업의 시작·완료·저장 시각, 요약, 객체 해시, Kafka 위치를 비교한다.

일반적인 성공·실패 시에는 이번 실행에서 만든 컨테이너 ID와 그 익명 볼륨, 네트워크 ID, 임시 파일만 정리한다. 강제 프로세스 종료나 Docker 자체 장애 시에는 정리가 중단될 수 있다. 테스트는 로컬 단일 브로커와 단일 worker에 한정한다. 서비스 컨테이너 재시작, 처리 도중의 강제 종료, 다중 worker의 동시 실행은 이 절차에서 시험하지 않는다.
