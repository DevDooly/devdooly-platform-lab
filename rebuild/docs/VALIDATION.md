# 재구현 검증 기록

2026-12-30 KST · Windows · OpenJDK 21.0.9 · Maven Wrapper 3.10.0 · Node 24.13.0 · Docker Desktop Linux 엔진 29.8.2

[원본 커밋](https://github.com/DevDooly/devdooly-platform-lab/tree/c7540354fca2bd65d4cdcb576e7fba9ddd483928)과 별도 브랜치에서 새 구현을 검증했다. 원본의 과거 운영 성공 기록은 아래 결과에 포함하지 않았다.

## K3s 네트워크 1대 대 2대 분할

한 호스트에 올린 세 KVM 게스트를 양방향으로 1대와 2대로 나눴습니다. 검사한 쓰기와 복구 기록에서 양쪽이 동시에 작업을 확정하는 스플릿 브레인은 관측되지 않았습니다. 각 작업에 센서 입력 20,000건을 보냈습니다. 작업 12개에서 판정 240,000건과 파일 36개가 일치했습니다. **유실 0건 · 중복 저장 0건 · 같은 이벤트의 중복 성공 0건 · 최종 Kafka 미처리 0건**이었습니다. 통신 차단 시간은 118.223초~145.193초, 연결 복원부터 세 노드의 데이터 대조 완료까지는 44.639초~58.073초였습니다. [공개 화면](https://devdooly-platform-lab.devdooly.workers.dev/#platform) · [검증 근거](evidence/fleet/partition/) · [실행 기록](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52908053961)

## 센서 20,000건을 한 작업으로 처리한 장애 실험

[새 실측값과 검증 방법](evidence/fleet/) · [Kafka 리더와 워커](evidence/fleet/kafka/) · [K3s 브로커 노드](evidence/fleet/k3s-nodes/outage.json) · [K3s 전체 서비스](evidence/fleet/k3s-service/service.json)

**두 가지 K3s 구성에서 총 여섯 차례 VM 전원을 차단했습니다.** [Kafka와 KRaft를 배치한 구성](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438514)과 [API·워커·MariaDB·Garage까지 함께 배치한 구성](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438515)에서 각각 VM 3대를 차례로 강제 종료했습니다. 각 실험에서 작업 12개, 판정 240,000건, 파일 36개를 확인했습니다. **누락 0건 · 중복 저장 0건 · 같은 이벤트의 중복 성공 0건 · 최종 Kafka 미처리 0건**이었습니다. 중단 중 작업 목록을 조회할 때 개별 접속 시도 12회가 실패했습니다. 세 API 주소를 번갈아 재시도한 결과 조회 461건이 모두 성공했습니다. 종료 직후를 포함해 성공 응답이 없던 최장 구간은 6.235초였습니다. 이하의 작은 입력으로 수행한 장애 실험은 이전 기록으로 보존했다.

## 센서 1만 대의 이벤트 2만 건

2026-12-31 KST · Windows · OpenJDK 21.0.9 · Node 24.13.0 · 로컬 H2

[시나리오 v3](../tests/scenarios/README.md)의 독립 기대값으로 실제 JAR가 반환한 20,000개의 순번, 센서 ID와 판정 사유를 대조했다. 서로 다른 센서는 10,000대, 성공은 15,000건, 실패는 3,000건, 중복은 2,000건이다. 기존 1,001행 조회 제한이 결과를 잘라내는 현상을 재현해 초과분 한 행을 포함한 20,001행까지 조회하도록 조정했다. Java 검사 51개와 웹 테스트 32개가 통과했다. 실험실 첫 화면에서 마지막 센서의 두 행을 검색하고 전체 실행과 이벤트 JSON을 내려받아 각각 2만 건을 다시 읽었다. 아래의 K3s·Kafka·분석 실험은 각 기록에 명시된 기존 입력 규모에서 수행했다.

[Cloudflare 자동 게시](CLOUDFLARE.md)는 [첫 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52883512475)과 [시각 표시 수정 후 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52884960473)에서 각각 배포 커밋과 정적 파일 13개의 SHA-256을 대조했다. 수정 후 UTC, 서울, 뉴욕의 브라우저에서 동일한 저장 시각을 확인했다.

## K3s 세 노드에서 서비스 전체 검증

2026-12-31 UTC · GitHub 호스팅 Ubuntu 러너 · K3s v1.37.4+k3s1 · MariaDB 11.8.9 · Garage 2.4.1 · Kafka 4.1.2

[저장소 실험](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52863605123) · [앱 배치](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52865623214) · [VM 순차 종료](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52867101934) · [재현 순서](../tests/service/) · [원본 결과](evidence/k3s-service/service.json)

한 번에 한 대씩 세 차례 VM을 강제 종료했습니다. 매번 두 노드가 새 작업 두 건을 처리했고 원래 디스크로 복귀한 뒤 새 작업 한 건을 더 받았습니다. 최종 **작업 12건, 판정 4,096건, 객체 36개**를 대조했고 Kafka 미처리는 0건이었습니다. VM 종료부터 워커 인계 확인까지 7.02초~7.70초, 첫 작업 완료까지 14.77초~77.73초가 걸렸습니다. 부팅 요청부터 세 노드의 데이터 대조까지는 66.18초~72.33초가 걸렸습니다.

| 종료 VM | 담당 워커 | 전원 중단 | 인계 확인 | 첫 작업 완료 | 복구 대조 | 조회 성공 / 실패 | 개별 실패 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 → 2 | 97.54초 | 7.09초 | 14.77초 | 66.52초 | 130 / 0 | 4 |
| 2 | 2 → 3 | 94.90초 | 7.02초 | 77.73초 | 72.33초 | 127 / 0 | 4 |
| 3 | 3 → 1 | 128.85초 | 7.70초 | 40.17초 | 66.18초 | 175 / 0 | 4 |

중단 중 API 조회에서 개별 접속 시도 12회가 실패했습니다. 세 주소를 재시도한 클라이언트의 최종 결과는 성공 432건, 실패 0건입니다. API 읽기의 첫 시도는 중단된 VM으로 보냈습니다. 세 차례에 걸쳐 제출한 새 작업 9건은 모두 첫 시도에 접수됐습니다. 응답 간격에는 전환 지연과 조회 주기가 포함됩니다. 첫 작업 시간은 제출 프로세스 시작부터 큐 처리, 저장 완료 확인까지 포함합니다. 전원 중단 시간은 검사하는 동안 재기동을 보류한 시간입니다.

한 호스트의 KVM 게스트 세 대에서 실험했습니다. Garage 복귀 시 테이블과 블록 복구를 실행했습니다. 물리 호스트 전체 장애나 네트워크 분리, 외부 로드밸런서의 가용성은 검증하지 않았습니다. 별도의 무작위 384 KiB 객체는 중단 중에만 썼고 표의 앱 객체 수에서 제외했습니다. [첫 실패](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52861493666)에서 S3 응답으로는 로컬 복제 완료를 판단할 수 없음을 확인했습니다. [복구 조치를 포함한 결과](evidence/k3s-service/storage.json)와 [세 노드 기준값](evidence/k3s-service/placement.json)을 함께 보관합니다.

기록을 다시 검사하려면 `rebuild/`에서 `PYTHONPATH=tests/nodes python3 -X utf8 tests/service/verify_service.py docs/evidence/k3s-service/service.json`을 실행합니다. PowerShell에서는 `$env:PYTHONPATH="tests/nodes"`를 먼저 설정한 뒤 `python -X utf8 tests/service/verify_service.py docs/evidence/k3s-service/service.json`을 실행합니다.

## K3s 세 노드에서 Kafka 가동 중 한 대씩 강제 종료

2026-12-30 UTC · GitHub 호스팅 Ubuntu 러너 1대 · KVM 게스트 3대 · v1.37.4+k3s1 · Apache Kafka 4.1.2

[실제 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52768339075) · [검증한 소스](https://github.com/DevDooly/devdooly-platform-lab/tree/9771a723a1c51f481a210660c8040e8ccd9a9b60/rebuild/tests/nodes) · [제어 시험](evidence/k3s-nodes/quorum.json) · [배치](evidence/k3s-nodes/placement.json) · [노드별 기록](evidence/k3s-nodes/outage.json) · [대화형 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform)

처음 종료한 2번 VM에서 작업 리더, 소비 위치 리더, KRaft 리더 102번과 etcd 리더가 동시에 중단됐다. 기존 세 작업의 판정과 처리 시각이 유지됐다. 멈춘 VM을 다시 켜기 전에 새 작업 두 개를 처리했다. 같은 디스크로 부팅한 후 두 토픽의 동기화 복제본(ISR)이 3개로 돌아왔다. 동기화를 확인한 뒤 복귀한 브로커가 두 토픽의 리더를 맡도록 지정했다. 이 브로커에서 기존 로그를 읽고 12건 분량의 입력을 추가했다. 나머지 두 VM에서도 같은 과정을 마쳤다.

| 중단 대상 | KRaft 리더 | etcd 리더 | 첫 작업 완료 | 단절 감지 | 재부팅 후 복제 확인 | 커밋 위치 변화 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 1차 · VM 2 | 102 → 103 | 2 → 1 | 13.225초 | 54.214초 | 59.199초 | 3 → 4 → 5 → 5 → 6 |
| 2차 · VM 1 | 103 → 103 | 1 → 3 | 10.695초 | 54.689초 | 51.632초 | 6 → 7 → 8 → 8 → 9 |
| 3차 · VM 3 | 103 → 101 | 3 → 2 | 16.789초 | 68.444초 | 55.211초 | 9 → 10 → 11 → 11 → 12 |

- 커밋 위치는 종료 전, 첫 작업 후, 단절 확인 후 두 번째 작업 완료, 복제 확인, 복귀한 브로커에 새 작업을 기록한 순서다. 복제 과정에서 로그가 늘어나지 않았다.
- 첫 작업은 VM 종료 확인 직후 접수용 프로세스를 시작하고 결과 파일 저장과 커밋을 확인할 때까지다. 단절 감지는 강제 종료 요청부터 서버의 Ready가 Unknown으로 바뀌고 도달 불가 표시를 관측할 때까지다. 복제 확인은 재부팅 요청부터 API, 파드, 브로커, 소비 위치와 컨트롤러 추격을 확인할 때까지다.
- 첫 작업 완료 뒤에는 별도의 클라이언트로 전체 로그와 파일을 다시 읽었다. 이 검사까지 포함한 시간은 순서대로 52.899초, 13.064초, 84.888초였다. 단절을 확인하고 추가한 작업은 접수부터 전체 확인까지 각각 6.898초, 7.050초, 7.164초가 걸렸다.
- 각 측정값은 시작 시각과 확인 대상이 다르다. 조회 간격과 클라이언트 시작·재시도가 포함된다. 단일 실행으로 서비스 중단 시간, 최대 지연, 처리량이나 가용률을 추정하지 않는다.

| 중단 대상 | KRaft 커밋 → 복귀 위치 | etcd 적용 → 복귀 위치 | 재부팅 전 관측 구간 | 단절 중 커밋 / 로그 끝 | 복귀 후 쓰기 |
| --- | ---: | ---: | ---: | ---: | ---: |
| VM 2 | 323 → 479 | 2635 → 2939 | 73.960초 | 5 / 5 | 6 / 6 |
| VM 1 | 616 → 841 | 3485 → 3786 | 74.618초 | 8 / 8 | 9 / 9 |
| VM 3 | 1110 → 1253 | 4364 → 4739 | 101.404초 | 11 / 11 | 12 / 12 |

두 생존 서버 중 하나에서 ConfigMap을 만들고 다른 서버에서 읽었다. Kafka에서도 두 생존 브로커에 확인 전용 토픽을 만들고 두 투표자가 새 메타데이터 위치를 따라잡았는지 확인했다. 복귀한 멤버는 각 기준 이상까지 도달했다. 업무와 소비 위치 토픽은 계속 복제 수 3, 최소 ISR 2를 유지했다.

같은 워커 세션과 최초 토픽 ID로 작업 12개를 끝냈다. [별도의 검증기](../tests/nodes/verify.py)가 합성 입력 지문으로 로그의 각 구간을 독립적으로 계산한다. 마지막 지문은 `b3e8f5571267eb486bb0093b09e0986ddba828c470ecc5e7689cbab38f121599`이다. DB 판정 4,096건, S3 호환 객체 36개를 대조했다. 작업 12개 중 6개는 VM이 꺼진 동안 제출했다. [오류 사례](../tests/nodes/test_evidence.py)는 리더, ISR, 저장소, 지문, 복제 위치 등을 변조한 사본이 거절되는지 확인한다.

**범위** · 개별 VM은 Linux 커널과 쓰기 디스크가 독립적이다. API·처리 및 대기 워커·MariaDB·Garage는 VM 밖에 있다. 물리 호스트 전체, 가용 영역, 두 노드 동시 상실, 영구 디스크 손실과 연속 부하는 이번 검증 범위에서 제외한다.

## 다중 브로커

2026-12-30 UTC · Apache Kafka 4.1.2 · 브로커 3대와 전용 컨트롤러 3대 · 동일 Docker 엔진

- [정상 상태](evidence/kafka-ha-baseline.json)에서 작업과 소비 위치 토픽은 각각 복제본 3개, 최소 동기화 수 2개, ISR 3개였다. 독립 소비자가 처음부터 메시지 3개의 위치·키·값을 검사했고, 판정 1,024건과 객체 9개를 대조했다.
- [상시 시연](../tests/integration/LIVE.md)은 첫 작업 후 교정본을 처리하고 대기 워커로 인계한 뒤 1,000건을 접수했다. 워커 세대 2에서 커밋 3/3과 lag 0을 관측했다.
- [리더 중단 기록](evidence/kafka-ha-failover.json)에서 작업 리더와 소비 위치 리더를 각각 SIGKILL로 종료했다. 남은 두 대가 각각 2/2, 3/3까지 커밋하고 내보내기를 마쳤다. 복귀 후 ISR 3과 지연 0, 같은 토픽·저장 디렉터리와 기존 판정·시각을 확인했다. [시간의 측정 기준](../tests/integration/ha/README.md)
- [컨트롤러와 최소 동기화 수 시험](evidence/kafka-ha-durability.json)에서 선출된 KRaft 리더가 확인용 토픽 생성을 처리했다. 별도 브로커 두 대 중단 시 확인용 발행은 `NotEnoughReplicasException`으로 거절됐다. 워커는 새 판정 없이 작업을 유지했고 한 대 재기동 후 같은 작업을 마쳤다. 최초 관리 요청 연결 오류와 재시도 방식은 [실행 안내](../tests/integration/ha/README.md)에 남겼다.
- [빈 볼륨 교체](evidence/kafka-ha-replacement.json)에서는 원래 볼륨을 다시 연결하지 않고 새 브로커를 만들었다. 기존 두 메시지의 지문이 복구 전후에 같았다. 새 리더가 처리한 1,000건을 포함해 최종 로그 지문은 정상 기준과 동일했다. [검증기와 오류 사례](../tests/integration/ha/verify.test.mjs)는 보고서의 모순과 지문 불일치를 검사한다.
- [작업 리더와 처리 워커 중단](evidence/kafka-ha-handoff.json)에서 소비 위치가 2/3으로 남은 시점에 두 프로세스를 강제 종료했다. 미리 실행한 대기 워커가 기존 파일 7개를 유지하고 나머지 2개를 저장했다. 브로커가 2대인 동안 3/3으로 커밋됐고, 처리 시각과 전체 메시지 지문은 그대로였다. [단일 브로커의 같은 중단 시점](evidence/combined-recovery.json)도 함께 비교할 수 있다.

## 공개 실습과 Java 측정

[구간 계산 실습](../benchmarks/README.md) · [Windows 측정 180개](evidence/intervals-windows.json) · [Linux 측정 180개](evidence/intervals-linux.json) · [기술 노트](https://devdooly.github.io/devdooly-platform-lab/rebuild/#guide)

Windows와 Ubuntu 러너에서 각각 측정했고 Java 소스와 POM의 지문, JMH 설정이 일치했다. 두 구현을 고정 입력의 식과 3,000개 독립 격자 사례로 대조했다. 조합별 3개 JVM에서 준비 4회와 측정 5회를 실행했다. Windows에서 구간 4,096개를 이어 붙이면 경계마다 전체 검사하는 방식이 평균 18,188.23µs, 정렬 후 순회하는 방식이 167.63µs였다. 같은 묶음을 포개면 각각 68.05µs와 26.77µs였다. 하나의 합성 입력 분포에서 얻은 차이를 워커 처리량에 적용할 수 없다.

## Spark·Iceberg·Trino

[Ubuntu 대조 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52728178668) · [측정 JSON](evidence/lakehouse.json) · [로컬 절차](../tests/lakehouse/README.md) · [분석 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#analysis)

합성 원본만 받은 Spark 4.1.4가 Java와 같은 판정 1,024건을 만들었다. 기준 입력의 성공·실패·중복은 7·3·2다. Iceberg 1.12.0에서 6행짜리 파일 두 개만 합쳤다. Trino 484에서 과거 12행, 병합 전과 후의 1,024행, 이전 스냅샷 만료 후 1,024행을 순번별로 비교했다. 공유 데이터 파일 두 개가 모두 남았고 병합 이전에만 필요했던 파일 두 개는 삭제됐다. Windows에서 실행한 보고서와 Ubuntu 러너의 원본 및 전체 판정 지문을 각각 대조해 일치를 확인했다.

## K3s·Argo CD 배포와 Git 복귀

[절차와 실제 실행](DELIVERY.md) · [배포와 복귀 보고서](evidence/k3s-rollback.json)

검증 대상은 새 클러스터의 단일 앱과 전용 PVC다. Jenkins에서 잘못된 지문을 가진 입력을 거부했다. A와 B 기동, 준비 실패, A 복귀에서 서로 다른 Pod 네 개를 확인했다. 정상 상태 세 번의 작업 시작·처리·저장 시각, 1,024개 판정과 파일 9개의 지문이 일치했다. 배포된 이미지 지문은 레지스트리에서 내려받은 매니페스트와 실제 Pod를 대조했다.

## 브로커 중단과 정지 백업 복원

[Ubuntu 대조 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52726079869) · [절차와 측정 기준](../tests/integration/KAFKA.md) · [실제 수치](evidence/kafka-recovery.json)

- Kafka를 강제 종료한 뒤 새 작업의 상태는 `RETRYING / DISPATCH`, 남은 양은 미관측이었다. 재기동 요청 후 같은 워커가 처리와 저장을 끝내고 새 lag 0을 확인하는 데 13.531초 걸렸다.
- DB 커밋 후 Kafka 처리 위치를 남기기 직전의 상태를 백업했다. 원본 볼륨을 삭제한 뒤 새 환경에 복원했다. 앱이 없는 상태에서 확인한 커밋 위치와 끝은 2/3이었다. 워커 시작 후 4.634초 만에 3/3이 됐다. 이전 처리 시각, 판정 1,024건과 기존 객체 7개의 바이트가 같았고 객체 두 개가 추가됐다.
- 위 수치는 [공개한 로컬 표본](evidence/kafka-recovery.json)의 값이다. 같은 시험을 웹 화면이 포함된 JAR과 Ubuntu에서도 반복했다. 두 실행에서도 워커 시작 직전 2/3과 처리 후 3/3을 확인했다. 정지 백업과 새 환경 준비에 걸린 시간은 제외했다. 단일 노드 실험이며 복제본 전환은 다루지 않는다. 이번 변경에서 Java 테스트 47개를 통과했다.

## DB 커밋 직후 Kafka와 처리 워커의 동시 장애

[복합 장애 순서](../tests/integration/COMBINED.md) · [실제 수치](evidence/combined-recovery.json)

브로커를 강제 종료한 뒤 처리 중인 JVM도 종료했다. 621ms 뒤 미리 대기한 워커가 3세대로 승격됐다. 브로커가 꺼진 동안 처리 슬롯 한 개가 유지됐고 남은 메시지 수는 미관측이었다. 브로커 재기동 요청 후 14.111초, 최초 강제 종료 요청 후 27.424초에 슬롯 해제와 lag 0을 확인했다. 기존 작업 처리 시각, 1,024행과 일곱 객체의 바이트가 유지됐다. 로그 끝은 3에 머물렀고 커밋 위치만 2에서 3으로 전진했다.

## 상시 워커와 대기 워커의 자동 인계

Windows에서 API와 두 대의 워커를 별도 Java 프로세스로 실행했다. 매 시험에서 대기 상태를 먼저 확인했다. 처리 JVM의 강제 종료 요청부터 승격 로그 수신, 이어서 API에서 저장 완료·슬롯 해제·lag 0을 확인하기까지의 경과 시간이다. 지점별 한 번의 측정이며 인계 시간 보장값은 아니다.

| 강제 종료 지점 | DB 판정 수 | Kafka 커밋 위치 | 세대 | 승격 | 복구 확인 |
| --- | --- | --- | --- | ---: | ---: |
| DB 커밋 직전 | 0 → 12 | 없음 → 1 | 1 → 2 | 373ms | 1,919ms |
| DB 커밋 직후 | 12 → 12 | 1 → 2 | 3 → 4 | 345ms | 1,830ms |
| 결과 저장 후 실패 파일 생성 전 | 1,000 → 1,000 | 3 → 3 | 5 → 6 | 281ms | 1,418ms |

별도 조회 API 재시작에도 소유권과 heartbeat가 유지됐다. 대기가 꺼진 추가 워커는 선점에 실패했다. 마지막 복구 뒤 MariaDB 1,024행, Garage 객체 9개의 내용과 지문, Kafka 커밋 위치와 끝 3/3을 대조했다. 과거 작업의 처리·저장 시각과 지문도 유지됐다. [실측 JSON](evidence/worker-recovery.json) · [재현 코드](../tests/integration/recovery.mjs) · [설계와 한계](adr/0002-worker.md)

상시 워커 추가 후 Java 44개, 웹 25개와 Astro 검사 26개 파일을 통과했다. Chromium에서 빈 작업 목록, 관측 요청 실패와 재시도, 반복 ID 표시를 점검했다.

## 원본 환경을 제거한 뒤 복원

로컬 Docker에서 완료한 세 작업을 백업한 뒤 원본 컨테이너와 익명 볼륨을 정리했다. 새 MariaDB와 빈 Garage 버킷에 논리 덤프 119,111바이트와 객체 9개를 복원했다. 조회 전용 API로 테이블 5개에 저장한 작업 3개와 판정 1,024개의 순서·내용, 시작·처리·저장 시각을 대조했다. 9개 파일은 각각 바이트와 SHA-256이 일치했다. 새 Kafka에는 작업 토픽이 없음을 확인했다. 로그·소비 위치와 진행 중인 작업은 복원 대상에서 제외했다.

[실측 JSON](evidence/batch-restore.json) · [복원 순서](../tests/integration/RESTORE.md) · [검증 코드](../tests/integration/restore.mjs)

같은 JAR로 [워커 강제 종료 시험도 다시 실행](evidence/worker-recheck.json)했다. 세 번 모두 자동 인계가 완료됐다. 두 JSON의 `jarSha256`이 일치한다. 재시험에서 승격은 131~338ms, API의 복구 확인은 1,267~1,814ms였다. 최초 표와 재시험은 각각 독립 실행 결과다.

## 최초 재구현 시 검증

| 검증 | 결과 | 재현 위치 |
| --- | --- | --- |
| 원본과 Java 판정 비교 | 12 + 1,000 + 10,000행의 순번·ID·시각·측정값·판정·사유가 일치했다. | [원본 대조](../tests/parity/Parity.java) |
| 규칙·저장·HTTP | Java 35개 통과. 센서 규칙 9, HTTP·DB·복구 7, 파일 3, Kafka 모형 11, 로컬 S3 HTTP 모형 5 | [Java 테스트](../apps/api/src/test/java/io/github/devdooly/lab/) |
| 웹 모델 | 15개 통과. 실행·센서·순번 비교, v1·v2 파일, 잘못된 입력과 크기 제한, CSV 및 필터 조건 확인 | [웹 테스트](../apps/lab-web/tests/) |
| 빌드 | Astro 검사 21개 파일 오류·경고·힌트 0, 정적 웹 빌드 및 Spring Boot 패키징 성공 | [실행 스크립트](../lab.mjs) |
| 브라우저 | Chromium에서 화면 4개를 폭 320·390·768·1,440px로 확인했다. 문서 폭 넘침이 없었고 검색·다운로드·오프라인 파일 열기·보고서·조회 오류 후 이전 결과 보존을 확인했다. | [브라우저 시험](../apps/lab-web/tests/browser.mjs) · [실제 화면](lab.png) |
| 실제 통합 | 단일 MariaDB 11.8.9, Kafka 4.1.2, Garage에서 앱을 두 번 기동했다. 3개 작업, 판정 1,024개, 객체 9개, Kafka offset/end 3/3, lag 0을 대조했다. 재시작 후 기존 처리·저장 시각과 객체 해시가 같았다. | [자동화 코드](../tests/integration/restart.mjs) · [실행 절차](../tests/integration/README.md) |

## 재현 명령

`rebuild/`에서 시작한다. 브라우저 검증은 임시 작업 폴더와 임의 포트에서 JAR을 실행한다. 여기서는 이미 설치된 Chromium 실행 파일을 `LAB_BROWSER`로 지정했다. 별도 경로가 없으면 아래 명령으로 Playwright에 맞는 Chromium을 설치한다.

```sh
node lab.mjs build
node tests/parity/check.mjs
cd apps/lab-web
npx --no-install playwright install chromium
npm run browser
cd ../..
node tests/integration/restart.mjs
node tests/integration/recovery.mjs
node tests/integration/restore.mjs
node tests/integration/kafka-recovery.mjs
node tests/integration/combined.mjs
python3 -B tests/lakehouse/run.py
```

원본 대조는 로컬 Git 객체에 `c754035`가 있어야 한다. 지정된 원본 Java 파일 세 개를 읽고 임시 폴더에 새 판정기와 함께 컴파일한다. 현재 브랜치의 앱 빌드에는 원본 코드가 들어가지 않는다. Docker 통합은 [고정 이미지 세 개](../tests/integration/README.md)를 먼저 준비해야 한다.

[저장한 공개 화면 검증](../apps/lab-web/tests/recorded.mjs)은 `apps/lab-web`에서 `LAB_PAGES=1`로 빌드하고 `node tests/recorded.mjs`로 실행한다. 네트워크 요청은 빌드 결과로만 응답하고 외부 요청과 API 호출을 거부한다.

## 실패 주입과 검증 한계

- H2에서는 같은 순번을 두 번 쓰는 배치의 롤백, 결과 변조 거부, DB 커밋 직후 중단과 두 번째 파일 확인 실패 후 복구를 확인했다. Kafka 모형에서는 잘못된 선행 메시지와 offset 저장 예외를 검증했다.
- 일괄 실행은 처리를 마친 JVM을 재기동하고, 상시 워커 시험은 실행 중인 JVM을 강제 종료한다. 물리 호스트 전원 차단, 네트워크 분할과 장기 가용성은 시험하지 않았다.
- 로컬 빌드에서 Flyway가 선언한 일부 별도 저장소의 메타데이터 조회에 401 경고가 발생했다. 필요한 패키지는 확보했고 Maven 온라인·오프라인 검증이 모두 성공했다.
- GitHub Actions에서 [첫 재구현 빌드와 브라우저 검증](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52716464878)을 통과했다. 새 워커는 미니 PC에 배포하지 않았고 운영 DB와 버킷은 사용하지 않았다.
