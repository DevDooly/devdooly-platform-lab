# 합성 센서 테스트

실제 업무 자료를 사용하지 않는다. [Samples](../../apps/api/src/main/java/io/github/devdooly/lab/sensor/Samples.java)의 입력과 [SensorRules](../../apps/api/src/main/java/io/github/devdooly/lab/sensor/SensorRules.java)의 판정을 독립적으로 점검한다.

| 입력 | 전체 | 성공 | 실패 | 중복 | 대기 |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 원본, seed 42 | 12 | 7 | 3 | 2 | 0 |
| 교정본, seed 43 | 12 | 12 | 0 | 0 | 0 |
| v2, 센서 100개 | 1,000 | 500 | 300 | 200 | 0 |

원본은 기존 v1 시나리오의 ID·시각·측정값을 고정했다. [기대 결과](sensor-validation-v1.json)는 입력 순서별 상태와 사유를 담는다. 교정본은 원본에서 성공한 일곱 행을 그대로 두고, 4·11번의 반복 ID를 새 ID로 바꾸고 5·6번의 시각과 7번의 범위 초과 값을 바로잡은 비교용 합성 입력이다. 변경한 다섯 행의 시각과 값은 각 센서의 정상 측정을 가정했다. 이 비교는 입력 교정의 효과를 보여준다.

판정은 구조, 실행 전체의 이벤트 ID 중복, 시각 형식, 0~100 범위, 센서별 시각 순서로 진행한다. 구조 오류는 ID를 사용하지 않는다. 이후 단계에서 실패한 ID가 다시 들어오면 중복으로 기록한다. 각 센서의 기준 시각은 성공할 때만 갱신하며 같은 시각을 허용한다.

[회귀 테스트](../../apps/api/src/test/java/io/github/devdooly/lab/sensor/SensorRulesTest.java)는 원본을 JSON의 12개 기대 결과와 대조하고, 교정된 행과 v2 센서마다 열 건씩 반복하는 판정 순서를 확인한다.
