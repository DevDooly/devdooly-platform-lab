# 센서 2만 건으로 Kafka 장애 재현

[Actions 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438568) · [검증한 변경](https://github.com/DevDooly/devdooly-platform-lab/commit/f115389e38744b1e7e9f85e6f1772f17524849cc) · [실험 코드](../../../../tests/integration/ha/)

각 실험은 독립된 환경에서 시작했다. `commit.txt`는 Actions가 체크아웃한 PR 병합 후보이고 `jar.sha256`은 해당 빌드의 JAR 지문이다. `rebuild`에서 `node tests/integration/ha/verify.mjs docs/evidence/fleet/kafka`를 실행하면 아래 다섯 파일과 지문을 검사한다.

| 실험 | 측정 결과 |
| --- | --- |
| [기준 실행](baseline.json) | 브로커 3대와 KRaft 컨트롤러 3대에서 로그를 처음부터 읽고 파일 9개를 대조했다. |
| [리더 중단](failover.json) | 작업 리더 1 → 2, 소비 위치 리더 2 → 3. 재기동 뒤 복제본 동기화에 각각 5.75초, 5.71초가 걸렸다. |
| [쓰기 차단](durability.json) | 컨트롤러 리더 교체 후 브로커 두 대를 중단했다. 복제본 1개에서 쓰기가 거절됐고 한 대를 재기동한 뒤 4.02초에 보류된 작업이 완료됐다. |
| [디스크 교체](replacement.json) | 빈 볼륨으로 교체하고 7.47초에 두 토픽의 복제를 확인했다. 새 리더로 이전 로그를 읽고 새 작업을 썼다. |
| [워커 인계](handoff.json) | DB 커밋과 소비 위치 커밋 사이에 작업 리더와 워커를 강제 종료했다. 워커 종료 요청 후 92ms에 인계했고 브로커 종료 요청 후 11.645초에 커밋이 2/3에서 3/3으로 전진했다. 완료 ID를 다시 접수해도 로그와 결과가 유지됐다. |

매번 작업 3개에서 성공 45,000건, 유효성 검사 실패 9,000건, 의도적 입력 중복 6,000건이었다. 실행별 순번 60,000개와 성공 이벤트 ID 45,000개가 각각 유일했다. 중복 여부는 저장된 결과를 기준으로 판단했다. 재전달 자체는 일어날 수 있다.
