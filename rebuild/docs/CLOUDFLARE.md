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

- [빌드 스크립트](../apps/lab-web/scripts/cloudflare.mjs)가 도메인 루트용 `dist-cloudflare/`를 만든다. HTML, 로고, 번들, 검증한 [공개 JSON](../apps/lab-web/scripts/recording.mjs) 7개만 허용한다.
- [브라우저 검사](../apps/lab-web/tests/recorded.mjs)는 외부 요청과 `/api/` 요청을 차단하고 각 시나리오를 원본과 대조한다. GitHub Actions의 Verify local lab에서도 두 공개 경로를 각각 검사한다.
- [GitHub Pages](https://devdooly.github.io/devdooly-platform-lab/rebuild/)는 기존 하위 경로와 빌드 방식을 유지한다. 기본 로컬 빌드는 Spring Boot API에 연결한다. 이 두 빌드의 `dist/`는 Cloudflare에 업로드하지 않는다.

## 게시

검증한 산출물이 있는 같은 디렉터리에서 [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/get-started/)를 사용한다. [설정](../apps/lab-web/wrangler.jsonc)의 이름은 이 프로젝트 전용이다. 별도 계정에서 재현할 때는 해당 계정에서 사용할 이름을 지정한다.

```sh
npx wrangler@4.177.0 deploy --config wrangler.jsonc --dry-run
npx wrangler@4.177.0 deploy --config wrangler.jsonc
```

게시 명령은 로그인된 계정의 Worker를 갱신한다. 배포할 때마다 공개 URL에서 HTML과 정적 파일을 대조하고 두 데모 링크를 새 브라우저에서 연다. 배포 권한은 로컬 Wrangler가 관리한다. GitHub Actions는 검사만 수행하며 Cloudflare 자격 증명을 사용하지 않는다.
