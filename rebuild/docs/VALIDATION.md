# 로컬 검증 기록

2026-12-30 KST · Windows · OpenJDK 21.0.9 · Maven Wrapper 3.10.0 · Node 24.13.0 · Docker Desktop Linux 엔진 29.8.2

[원본 커밋](https://github.com/DevDooly/devdooly-platform-lab/tree/c7540354fca2bd65d4cdcb576e7fba9ddd483928)과 별도 브랜치에서 새 구현을 검증했다. 원본의 과거 운영 성공 기록은 아래 결과에 포함하지 않았다.

## 실행 결과

| 검증 | 결과 | 재현 위치 |
| --- | --- | --- |
| 원본과 Java 판정 비교 | 12 + 1,000 + 10,000행의 순번·ID·시각·측정값·판정·사유가 일치했다. | [원본 대조](../tests/parity/Parity.java) |
| 규칙·저장·HTTP | Java 35개 통과. 센서 규칙 9, HTTP·DB·복구 7, 파일 3, Kafka 모형 11, 로컬 S3 HTTP 모형 5 | [Java 테스트](../apps/api/src/test/java/io/github/devdooly/lab/) |
| 웹 모델 | 15개 통과. 실행·센서·순번 비교, v1·v2 파일, 잘못된 입력과 크기 제한, CSV 및 필터 조건 확인 | [웹 테스트](../apps/lab-web/tests/) |
| 빌드 | Astro 검사 21개 파일 오류·경고·힌트 0, 정적 웹 빌드 및 Spring Boot 패키징 성공 | [실행 스크립트](../lab.mjs) |
| 브라우저 | Chromium에서 화면 4개를 폭 320·390·768·1,440px로 확인했다. 문서 폭 넘침이 없었고 검색·다운로드·오프라인 파일 열기·보고서·조회 오류 후 이전 결과 보존을 확인했다. | [브라우저 시험](../apps/lab-web/tests/browser.mjs) · [실제 화면](lab.png) |
| 실제 통합 | 단일 MariaDB 11.8.9, Kafka 4.1.2, Garage에서 앱을 두 번 기동했다. 3개 작업, 판정 1,024개, 객체 9개, Kafka offset/end 3/3, lag 0을 대조했다. 재시작 후 기존 처리·저장 시각과 객체 해시가 같았다. | [자동화 코드](../tests/integration/restart.mjs) · [실행 절차](../tests/integration/README.md) |

## 재현 명령

저장소 루트에서 시작한다. 브라우저 검증은 임시 작업 폴더와 임의 포트에서 JAR을 실행한다. 여기서는 이미 설치된 Chromium 실행 파일을 `LAB_BROWSER`로 지정했다. 별도 경로가 없으면 아래 명령으로 Playwright에 맞는 Chromium을 설치한다.

```sh
node lab.mjs build
node tests/parity/check.mjs
cd apps/lab-web
npx --no-install playwright install chromium
npm run browser
cd ../..
node tests/integration/restart.mjs
```

원본 대조는 로컬 Git 객체에 `c754035`가 있어야 한다. 지정된 원본 Java 파일 세 개를 읽고 임시 폴더에 새 판정기와 함께 컴파일한다. 현재 브랜치의 앱 빌드에는 원본 코드가 들어가지 않는다. Docker 통합은 [고정 이미지 세 개](../tests/integration/README.md)를 먼저 준비해야 한다.

## 실패 주입과 검증 한계

- H2에서는 같은 순번을 두 번 쓰는 배치의 롤백, 결과 변조 거부, DB 커밋 직후 중단과 두 번째 파일 확인 실패 후 복구를 확인했다. Kafka 모형에서는 잘못된 선행 메시지와 offset 저장 예외를 검증했다.
- 실제 Docker 시험에서는 처리를 끝낸 JVM만 종료한 뒤 다시 기동했다. 작업 중 전원 차단, 서비스 컨테이너 재시작, 다중 worker 경합과 장기 가용성은 확인하지 않았다.
- 로컬 빌드에서 Flyway가 선언한 일부 별도 저장소의 메타데이터 조회에 401 경고가 발생했다. 필요한 패키지는 확보했고 Maven 온라인·오프라인 검증이 모두 성공했다.
- GitHub Actions 설정은 작성했으나 원격 실행하지 않았다. 기존 Pages·미니 PC·GitOps·실제 운영 DB와 저장소에는 변경을 적용하지 않았다.
