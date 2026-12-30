# 행 수가 같으면 판정도 같을까?

[공개 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#analysis) · [실제 측정](../../docs/evidence/lakehouse.json) · [고정 이미지와 라이브러리](versions.json) · [GitHub Actions](../../../.github/workflows/rebuild-lakehouse.yml)

## 실험을 다시 실행하기

JDK 21, Node 24, Python 3.11 이상, 로컬 Linux 컨테이너용 Docker가 필요하다. 검증한 PC는 Docker Desktop에 메모리 10GB를 할당했다. `rebuild/`에서 실행한다.

```sh
node lab.mjs build
python -B tests/lakehouse/run.py
```

첫 실행은 이미지 네 개와 Maven Central의 JAR 세 개를 받아 지문을 확인한다. Windows에서는 `python` 대신 `py -3`, Linux에서는 `python3`를 써도 된다. 진척은 표준 오류로, 모든 대조를 통과한 최종 JSON은 표준 출력으로 보낸다. 각 실행의 스냅샷 ID와 JAR 지문은 달라질 수 있다. 동일한 합성 입력이라면 `sourceSha256`과 `outcomesSha256`을 비교할 수 있다.

## 1. 판정 결과를 따로 만든다

[검증기](run.py)는 빈 임시 폴더에서 JAR을 실행한다. Java가 만든 원본 NDJSON에 실행 ID와 순번만 붙인다. Spark에는 이 여섯 열과 [SQL](classify.sql)만 넘긴다. 상태와 사유가 든 결과 파일은 호스트에 둔다.

- Java는 [이벤트 ID 집합과 센서별 최근 성공 시각](../../apps/api/src/main/java/io/github/devdooly/lab/sensor/SensorRules.java)을 사용한다.
- Spark는 입력 구조가 맞는 행에서 실행별 이벤트 ID의 누적 출현 횟수를 센다. ID를 사용한 뒤 시각이나 범위 검사에 실패해도 같은 ID를 재사용할 수 없다. 통과 후보의 앞선 시각 중 최댓값을 센서별로 구한다. 순서가 역전된 값은 최댓값을 높일 수 없다.
- 기준 12건은 [독립 기대값](../scenarios/sensor-validation-v1.json)의 순번·상태·사유와 비교한다. 전체 1,024건은 원본 네 필드와 실행 ID, 순번, 상태, 사유까지 비교한다. 순서나 값 하나가 달라도 실패한다.

실험은 세 가지 고정 입력과 그 시각 표기 형식에 한정한다. 임의 문자열에 대한 Spark 시각 변환과 Java `Instant.parse`의 동작이 모두 같은지는 다루지 않는다.

## 2. 파일을 합치고 과거를 읽는다

Spark와 Trino가 같은 PostgreSQL JDBC 카탈로그와 Garage의 전용 버킷을 사용한다. Trino의 객체 접근 키에는 읽기 권한만 준다. [Spark 작업](spark_job.py)은 전체 행을 먼저 판정한 뒤 실행 ID별로 나눠 Iceberg에 쓴다. 먼저 나누면 첫 파일의 ID 중복과 시각 역전을 놓칠 수 있다.

| 조회 시점 | 해당 버전이 읽는 데이터 파일의 행 수 | Trino 대조 행 수 |
| --- | --- | ---: |
| 두 번째 추가 직후 | 6, 6 | 12 |
| 네 번째 추가 직후 | 6, 6, 12, 1,000 | 1,024 |
| 기준 입력만 병합 | 12, 12, 1,000 | 1,024 |
| 과거 스냅샷 만료 | 12, 12, 1,000 | 1,024 |

첫 두 조회는 병합 뒤 `FOR VERSION AS OF`에 당시 스냅샷 ID를 넣어 실행한다. 그 다음 현재 버전을 조회한다. 스냅샷 ID는 큰 정수이므로 공개 JSON에는 문자열로 보관한다.

## 3. 만료된 데이터 파일과 공유 파일을 구분한다

만료 전에 실제 다섯 데이터 파일이 모두 존재하는지 확인한다. 전용 테이블의 위치와 이력을 다시 대조한 뒤 최신 스냅샷 하나만 남긴다. 이전에만 쓰던 두 파일은 사라지고, 이전과 현재에 공통인 두 파일과 새 파일 하나는 읽을 수 있어야 한다. Trino 메타데이터의 남은 스냅샷 ID와 전체 행도 다시 확인한다.

[일회용 환경](fixture.py)은 외부 포트를 열지 않고 호스트 디렉터리를 마운트하지 않는다. 저장소 주소나 운영 계정을 입력받지 않는다. 시험 종료 시 이번에 만든 컨테이너와 볼륨, 네트워크를 정리한다. 한 번 읽고 버리는 이력 보존 설정이므로 운영 보존 기간을 정하는 근거로 삼지 않는다. 처리량이나 비용을 측정한 실험도 아니다.

[Iceberg의 파일 병합과 스냅샷 만료](https://iceberg.apache.org/docs/latest/spark-procedures/) · [Trino Iceberg의 시점별 조회](https://trino.io/docs/current/connector/iceberg.html#time-travel-queries)
