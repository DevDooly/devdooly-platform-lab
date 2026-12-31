# ADR 0001. 고정 입력을 한 번 처리하고 같은 결과를 재검증한다

## 배경과 결정

한 사람이 로컬에서 한 명령으로 실행하고, 실제 저장소와 메시지 브로커를 연동해 동작을 대조할 수 있게 한다. [원본 설계](../ORIGINAL.md)의 데이터 규칙과 재처리 경계를 유지한다. 런타임과 접근 권한은 개발 환경에 맞춰 줄였다.

| 원본에서 출발한 선택 | 새 구현과 대가 |
| --- | --- |
| Java 21, Spring Boot, JPA와 JDBC 혼용 | Spring Boot 4.1.1의 JDBC와 Flyway만 사용한다. 실행 하나의 잠금, 배치 삽입, 완료 시각 변경을 짧은 SQL 트랜잭션에 넣었다. SQL과 응답 매핑을 직접 관리한다. |
| 공개 Pages와 별도 조회 API | Astro 7.3.8과 React 19.3.0으로 빌드한 정적 파일을 JAR에 포함한다. 로컬에서는 한 포트와 동일 출처로 실행한다. Pages용 저장 관측본은 제공하지 않는다. |
| API와 독립적인 상시 worker, outbox 두 종류, 접수 슬롯 | 고정 실행 세 개에 한해 기동 시 일괄 처리한다. 완료 시각이 없는 행이 처리 대상이며 저장 시각이 없는 완료 행이 파일 확인 대상이다. 임의 작업 접수와 다중 worker 조정이 필요해지면 이 모델을 확장해야 한다. |
| MariaDB, Kafka, Garage S3 | 기본 실행은 H2 파일 DB, 직접 호출, 디스크를 사용한다. 통합 프로필은 임시 MariaDB, 단일 Kafka 파티션, Garage로 같은 흐름을 실행한다. 모드와 DB 종류가 다르면 작업을 시작하지 않는다. |
| 원본 GitOps와 CI 게이트 | 이 브랜치의 [워크플로](../../.github/workflows/verify.yml)는 빌드와 브라우저 시험만 맡는다. 외부 게시·이미지 교체·배포 권한이 없다. |

도구 선택은 기존 빌드 버전을 출발점으로 삼았다. [Spring Boot 4.1 실행 요건](https://docs.spring.io/spring-boot/4.1/system-requirements.html)과 [Node.js 릴리스](https://nodejs.org/en/about/previous-releases)를 참고했다. Java 의존성은 [Maven 설정](../../apps/api/pom.xml), 웹 의존성은 [잠금 파일](../../apps/lab-web/package-lock.json), 컨테이너는 [통합 스크립트](../../tests/integration/restart.mjs)에 고정한다.

## 처리와 복구

1. [Scenario](../../apps/api/src/main/java/io/github/devdooly/lab/Scenario.java)가 실행 ID와 고정 이벤트를 연결한다. [Pipeline](../../apps/api/src/main/java/io/github/devdooly/lab/Pipeline.java)은 원본을 NDJSON으로 직렬화해 SHA-256을 계산한다. DB의 기존 ID에 다른 원본을 연결할 수 없다. 저장소에서 원본 전체를 다시 읽어 일치해야 다음 단계로 넘어간다.
2. 통합 모드에서 [KafkaDispatch](../../apps/api/src/main/java/io/github/devdooly/lab/transport/KafkaDispatch.java)는 기존 미커밋 구간을 먼저 처리한다. 현재 대기 목록에서 완료한 ID와 해시 쌍만 제외한다. 불량 메시지에서 멈추면 뒤에 대기 작업을 계속 발행하지 않는다.
3. Kafka 메시지는 ID와 원본 해시만 운반한다. 이번에 확인한 고정 입력과 일치하면 메모리의 같은 입력을 판정한다. [RunLedger](../../apps/api/src/main/java/io/github/devdooly/lab/RunLedger.java)는 실행 행에 잠금을 잡고 결과와 완료 시각을 함께 커밋한다. 재전달된 완료 작업은 원래 시각을 유지한다. 이후에만 Kafka offset을 커밋한다.
4. 파일 생성과 조회는 DB 트랜잭션 밖에서 수행한다. DB에 저장한 모든 행을 고정 입력의 판정과 대조한다. 기존 객체에 다른 내용이 들어 있으면 중단한다. 두 파일의 전체 바이트를 확인한 후에만 저장 완료 시각과 해시 두 개를 함께 기록한다.
5. 재시작 시 기존 파일도 다시 검사한다. 누락 파일은 같은 내용으로 생성할 수 있다. 기존 파일이 충돌하면 보존하고 운영자가 원인을 조사한다. `exportedAt`은 최초 저장 확인 시각이다.

## 해석의 한계

- 기동 시점에 한 JVM만 실행한다. 배타적 상시 worker, 외부 작업의 동시 접수, 장기간 재전달과 로그 보존 정책은 이 구조의 검증 범위를 벗어난다.
- 기존 실행을 새 규칙으로 조용히 바꾸지 않는다. 시나리오 버전을 함께 올려야 한다. 내용 대조는 손상이나 불일치 탐지 목적이며 발급자의 신원 인증을 제공하지 않는다.
- [웹 검사](../../apps/lab-web/src/model.ts)는 네 실행의 ID와 판정 합계, 성공 시계열, 실패 이유를 확인한다. 지원하는 실행을 늘릴 때 Java의 목록과 웹의 식별자·계약 시험을 같이 갱신한다.
