# 겹치는 장애 시간을 어떻게 셀까?

[측정값 탐색](https://devdooly.github.io/devdooly-platform-lab/rebuild/#guide) · [Windows 반복 측정](../docs/evidence/intervals-windows.json) · [구간 생성](src/main/java/io/github/devdooly/bench/Fixture.java) · [두 구현](src/main/java/io/github/devdooly/bench/Intervals.java) · [JMH 설정](src/main/java/io/github/devdooly/bench/IntervalBenchmark.java)

포트폴리오용 합성 구간을 사용한 Java 21 실습이다. 시작은 포함하고 끝은 제외하는 정수 밀리초 구간이 주어진다. 한 건이라도 장애가 있던 시간의 합과 최대 동시 건수를 구한다. 입력은 이미 같은 기준 시계로 정규화돼 있다. API, Kafka, K3s, Spark의 처리 성능은 측정하지 않는다.

## 먼저 답을 계산한다

한 묶음은 `[0,4)`, `[2,6)`, `[6,8)`, `[11,12)`이다. 0~8과 11~12의 길이를 합하면 9ms다. 마지막 두 구간 사이의 빈 시간은 합계에 들어가지 않는다. 2~4에 두 구간이 겹치고, 6에 끝과 시작이 맞닿은 두 구간은 겹치지 않는다.

| 고정 입력 | 묶음 수가 g일 때 총 시간 | 최대 동시 건수 |
| --- | ---: | ---: |
| spread · 12ms씩 이동해 잇기 | 9 × g ms | 2 |
| stacked · 모두 같은 시각에 쌓기 | 9 ms | 2 × g |

구간 64·512·4,096개를 생성한 뒤 시드 42로 섞는다. 각 JVM에서 측정 전에 두 구현을 위 식과 비교한다. [JUnit](src/test/java/io/github/devdooly/bench/IntervalsTest.java)은 별도로 64칸짜리 배열에서 매 밀리초를 직접 세어 3,000개 사례와 입력 순서 변경을 확인한다. 빈 입력, 잘못된 경계, 같은 구간, 64비트 정수의 끝도 검사한다.

## 무엇을 재는가

- `scan`은 경계를 정렬한 뒤 서로 다른 경계 사이마다 원본을 전부 살핀다. 구간이 n개, 서로 다른 경계가 u개라면 정렬과 함께 O(n log n + nu)의 시간이 든다.
- `sweep`은 시작과 끝을 따로 정렬하고 같은 시각의 변경을 모두 반영한다. 두 배열을 한 번 훑어 현재 겹친 수와 지속 시간을 계산한다. 정렬까지 O(n log n)이다.
- 두 방식 모두 배열 할당과 정렬을 포함한다. 입력 생성, 검증, 문자열 변환과 I/O는 측정 구간에서 제외한다. 반환한 두 수는 JMH가 소비한다.

## Windows 측정

2026-12-30 UTC · AMD Ryzen 7 7800X3D 8코어 16스레드 · OpenJDK 21.0.9 · JMH 1.37

입력 전체를 한 번 계산한 평균과 JMH가 출력한 오차다. 단위는 **µs/op**이다. 작은 값이 더 짧은 시간을 뜻한다. 각 조합을 3개 JVM에서 단일 스레드로 측정했다. 힙은 256 MiB로 고정했다. JVM마다 1초씩 준비 4회, 본 측정 5회를 수행했다. 조합당 15개 표본이며 실행 환경을 독점하지 않았다.

| 배치 | 구간 수 | 전체 검사 | 정렬 후 순회 |
| --- | ---: | ---: | ---: |
| 시간순으로 연결 | 64 | 4.96 ± 0.74 | 1.47 ± 0.07 |
| 시간순으로 연결 | 512 | 302.88 ± 43.31 | 15.13 ± 0.80 |
| 시간순으로 연결 | 4096 | 18188.23 ± 1600.93 | 167.63 ± 14.11 |
| 같은 시각에 겹침 | 64 | 0.77 ± 0.12 | 0.51 ± 0.05 |
| 같은 시각에 겹침 | 512 | 6.65 ± 0.80 | 3.33 ± 0.54 |
| 같은 시각에 겹침 | 4096 | 68.05 ± 5.95 | 26.77 ± 1.60 |

같은 4,096개라도 시간순으로 연결하면 경계가 늘고, 포개면 서로 다른 경계가 7개로 고정된다. 전체 검사 방식이 반복되는 횟수도 달라진다. 특정 입력에서 얻은 차이를 서비스 지연이나 용량 예측에 적용할 수 없다.

## Linux 측정

[Ubuntu 24.04 러너 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52729604295) · [Linux 반복 측정](../docs/evidence/intervals-linux.json)

2026-12-30 UTC · Intel(R) Xeon(R) 6975P-C · 논리 CPU 4개 · JDK 21.0.13.1 · JMH 1.37

동일한 Java 소스와 POM, 시드, 측정 옵션을 사용했다. 값의 단위는 µs/op이다. 프로세서와 JDK 빌드, 가상화와 실행 중인 다른 작업이 다를 수 있어 각 환경 안에서 입력과 구현에 따른 차이를 읽는다.

| 배치 | 구간 수 | 전체 검사 | 정렬 후 순회 |
| --- | ---: | ---: | ---: |
| 시간순으로 연결 | 64 | 4.93 ± 0.02 | 1.20 ± 0.01 |
| 시간순으로 연결 | 512 | 382.43 ± 0.72 | 11.66 ± 0.02 |
| 시간순으로 연결 | 4096 | 20363.08 ± 223.99 | 251.65 ± 5.86 |
| 같은 시각에 겹침 | 64 | 0.77 ± 0.01 | 0.42 ± 0.02 |
| 같은 시각에 겹침 | 512 | 6.74 ± 0.07 | 3.14 ± 0.02 |
| 같은 시각에 겹침 | 4096 | 150.66 ± 4.11 | 26.10 ± 0.48 |

## 다시 실행하기

`rebuild/`에서 시작한다. 앱의 Maven Wrapper를 사용하지만 별도 모듈이라 일반 앱 빌드에는 JMH가 포함되지 않는다. Python 3.11 이상과 JDK 21을 사용한다.

```sh
cd apps/api
sh mvnw -B -f ../../benchmarks/pom.xml verify
cd ../../benchmarks
python3 -B -m unittest -v test_measure
python3 -B measure.py > target/verified-jmh.json
```

PowerShell에서는 Maven 줄을 `.\mvnw.cmd -B -f ../../benchmarks/pom.xml verify`로, `python3`를 `py -3`로 바꾼다. [검사기](measure.py)는 서로 다른 옵션, 누락·중복 조합, 잘못된 단위, 유효하지 않은 표본과 평균 불일치를 거부한다. 소스 지문은 POM과 Java 파일의 상대 경로 및 줄바꿈을 통일한 내용으로 계산한다. 공개 파일에는 JVM 실행 경로와 사용자 이름을 넣지 않는다. 시간 자체는 CI 통과 기준으로 사용하지 않는다.

[OpenJDK JMH](https://github.com/openjdk/jmh/tree/1.37) · [JVM 분리 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_12_Forking.java) · [상수 접기 예제](https://github.com/openjdk/jmh/blob/master/jmh-samples/src/main/java/org/openjdk/jmh/samples/JMHSample_10_ConstantFold.java)
