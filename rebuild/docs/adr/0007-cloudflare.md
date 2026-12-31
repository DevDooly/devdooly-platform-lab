# 0007. Cloudflare 데모의 배포 범위

공개 데모는 정적 HTML과 합성 데이터만 필요하다. 개인 Wrangler 로그인에 의존한 수동 게시를 없애고, 자동 배포 권한은 해당 저장소의 main에서 만든 공개 파일로 제한한다.

GitHub Actions가 검증한 파일을 일회성 [OIDC 신원](https://docs.github.com/en/actions/reference/security/oidc)과 함께 전달한다. Worker는 고정된 GitHub 발급자의 공개 키로 서명을 확인한다. 대상 주소와 공개 파일 목록의 해시를 토큰의 audience에 묶고 저장소 및 소유자 ID, 워크플로 경로, 브랜치, 환경을 확인한다. 권한이 없는 요청은 저장소에 닿기 전에 거부한다.

SQLite 기반 Durable Object 한 개가 현재 버전과 직전 JS·CSS를 보관한다. 읽기 경로에는 파일별 Worker 호출과 저장소 조회 비용이 든다. 포트폴리오 규모에서 파일 전체의 원자적 전환과 이전 실행 차단을 우선했다. 웹 브라우저가 읽는 파일에는 관리용 정보가 없다. [배포 절차](../CLOUDFLARE.md)에 복구 방법과 제한을 기록한다.
