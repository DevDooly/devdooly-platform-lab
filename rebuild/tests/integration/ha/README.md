# Kafka 복제와 장애 대응

[실측 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform) · [구성 근거](../../../docs/adr/0004-kafka-ha.md) · [Linux 재실행](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-kafka-ha.yml)

## 먼저 정상 상태 확인하기

[통합 시험의 고정 이미지](../README.md#실행) 세 개를 준비한다. JDK 21, Node 24, Docker의 Linux 컨테이너, AWS SigV4를 지원하는 curl이 필요하다. `rebuild/`에서 한 번에 한 시험만 실행한다.

```sh
node lab.mjs build
node tests/integration/ha/baseline.mjs
```

하나의 Docker 엔진에서 Kafka 4.1.2 컨테이너 6개와 MariaDB·Garage를 띄운다. 워커·대기 워커·API는 별도의 JVM으로 실행한다. Kafka 로그·DB·버킷은 실행할 때마다 새로 만든다. 결과 JSON은 표준 출력으로, 진행 상황은 표준 오류로 보낸다. 정상 종료와 검사 실패 모두 해당 실행의 자원만 정리한다.

| 대상 | 실행 범위 | 확인 방법 |
| --- | --- | --- |
| KRaft 컨트롤러 101·102·103 | 전용 네트워크 안에서만 통신 | `voters`는 구성원 ID이고 `controller`는 현재 선출된 ID다. |
| 브로커 1·2·3 | 호스트에서는 루프백 19092·29092·39092, 복제는 내부 네트워크 | `brokers`와 토픽별 `leader`를 비교한다. |
| 작업 토픽과 소비 위치 토픽 | 각 파티션 1개, 복제본 3개, 최소 동기화 복제본 2개 | `replicas`는 할당된 복제본, `isr`은 동기화된 복제본이다. `replicaLag`는 브로커별 로그 디렉터리 관측값이다. |
| MariaDB·Garage | 루프백 13306·13900 | 각 작업의 원본·결과·실패 파일 지문을 DB와 대조한다. |

[기준 실행 원본](../../../docs/evidence/kafka-ha-baseline.json)에는 Windows Docker Desktop에서 실제로 처리한 세 작업이 들어 있다. 원본 이벤트 1,024건과 파일 9개를 대조했다. 별도 읽기 전용 소비자가 그룹에 참여하지 않고 처음부터 읽은 메시지의 위치·작업 ID·입력 지문을 확인했다. `position`에서 커밋 3, 로그 끝 3, 미처리 0을 확인한다. 워커 lag와 브로커 복제 지연은 서로 다른 값이다.

직접 작업을 더 넣으려면 [상시 시연](../LIVE.md)으로 전환하고 `cluster`를 입력한다. 독립 [관측기](HaProbe.java)가 앱과 같은 Kafka 클라이언트 라이브러리로 관리자 API를 조회한다. 웹 화면에는 당시의 정제된 기록만 제공한다.

실험 범위는 단일 호스트에서 프로세스와 저장 볼륨을 나눈 구성이다. 호스트·디스크 전체, 네트워크 구역, DB와 객체 저장소의 동시 장애는 검증 범위 밖이다. [단일 브로커 백업 복원](../KAFKA.md)과 [워커 동시 중단](../COMBINED.md)은 별도 조건에서 유지한다.
