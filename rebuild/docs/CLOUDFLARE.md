# Platform Lab을 Cloudflare에서 보기

[Cloudflare 데모](https://devdooly-platform-lab.devdooly.workers.dev/)는 공개용으로 저장한 합성 센서 데이터와 실험 기록을 표시한다. 로그인 없이 [입력 비교](https://devdooly-platform-lab.devdooly.workers.dev/#compare), [노드 장애와 복구](https://devdooly-platform-lab.devdooly.workers.dev/#platform), [데이터 분석](https://devdooly-platform-lab.devdooly.workers.dev/#analysis), [기술 노트와 실습](https://devdooly-platform-lab.devdooly.workers.dev/#guide)을 열 수 있다. K3s와 Kafka는 GitHub 호스팅 러너의 가상 머신에서 실험했다. 데모에서는 그때 측정한 결과를 읽는다.

## 빌드와 검증

Node.js 24 환경에서 `rebuild/apps/lab-web` 디렉터리로 이동한다. 아래 절차는 Cloudflare 계정을 사용하지 않는다.

```sh
npm ci
npx --no-install playwright install chromium
npm run build:cloudflare
npm run test:cloudflare
```

- [빌드 스크립트](../apps/lab-web/scripts/cloudflare.mjs)가 도메인 루트용 `dist-cloudflare/`를 만든다. HTML, 로고, 번들, 검증한 [공개 JSON](../apps/lab-web/scripts/recording.mjs)과 파일별 SHA-256을 담은 `release.json`을 허용한다.
- [브라우저 검사](../apps/lab-web/tests/recorded.mjs)는 외부 요청과 `/api/` 요청을 차단하고 각 시나리오를 원본과 대조한다. GitHub Actions의 Verify local lab에서도 두 공개 경로를 각각 검사한다.
- [GitHub Pages](https://devdooly.github.io/devdooly-platform-lab/rebuild/)는 기존 하위 경로와 빌드 방식을 유지한다. 기본 로컬 빌드는 Spring Boot API에 연결한다. 이 두 빌드의 `dist/`는 Cloudflare에 업로드하지 않는다.

## main 자동 배포

[Deploy Cloudflare demo](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/cloudflare-demo.yml)는 경로 필터 없이 main의 모든 push에서 실행한다. PR 검사에서는 배포 권한을 요청하지 않는다.

1. Node.js 24에서 잠금 파일 기준으로 의존성을 설치하고 배포 규칙 테스트와 브라우저 검사를 통과한 정적 파일을 보관한다.
2. `cloudflare-demo` 환경은 main 브랜치만 허용한다. 게시 작업이 최신 main을 다시 확인하고 [GitHub OIDC](https://docs.github.com/en/actions/reference/security/oidc)로 해당 파일 목록의 SHA-256에 한정된 단기 토큰을 발급받는다.
3. [Worker](../apps/lab-web/worker/index.mjs)는 서명과 저장소, 워크플로, 브랜치, 환경, 실행 유형을 확인한다. Cloudflare의 [Durable Object](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)에서 커밋과 각 파일을 검증하고 한 트랜잭션으로 전환한다. 직전 버전의 번들도 한 세대 유지한다.
4. [공개 배포 정보](https://devdooly-platform-lab.devdooly.workers.dev/release.json)의 커밋, HTML과 모든 정적 파일의 SHA-256, API 경로의 404를 [검사](../apps/lab-web/scripts/check-cloudflare.mjs)한다.

빌드나 업로드가 실패하면 이전 파일을 계속 제공한다. 검증 실패 시 Actions 로그를 확인한 뒤 최신 main의 워크플로를 다시 실행한다. 이미 게시한 변경을 되돌리려면 해당 커밋을 revert해 main에 병합한다. 더 오래된 실행 번호로는 덮어쓸 수 없다.

## 배포 기반을 변경할 때

앱과 데이터 갱신은 위 과정으로 끝난다. Worker 코드나 바인딩을 변경할 때만 로그인된 관리자 환경에서 아래 명령으로 배포 기반을 갱신한다. 계정 로그인 정보와 Cloudflare API 토큰은 저장소에 등록하지 않는다. 처음 게시하기 전에는 Wrangler와 함께 올린 정적 파일을 제공한다.

```sh
npx wrangler@4.177.0 deploy --config wrangler.jsonc --dry-run
npx wrangler@4.177.0 deploy --config wrangler.jsonc
```

파일은 한 개당 7 MiB, 요청은 전체 20 MiB까지 허용한다. 인증 정책이나 경로 규칙을 바꿀 때는 [결정 기록](adr/0007-cloudflare.md)을 확인한다.

## 자동 게시 확인 기록

[첫 main 배포](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52883512475)에서 커밋 `4e7f4a8`과 공개 파일 13개의 SHA-256을 대조했다. API 요청은 404, 인증이 없는 게시 요청은 401을 반환했고 배포 커밋은 유지됐다. 이후 서울과 뉴욕 브라우저에서 정적 HTML의 기록 시각이 달라지는 현상을 재현해 저장 시각을 UTC로 명시하고 시간대 회귀 검사를 추가했다.
