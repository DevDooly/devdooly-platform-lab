# Git이 동기화됐는데 서비스는 왜 응답하지 않을까?

[실험 화면](https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform) · [실행 52724313793](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52724313793) · [측정 JSON](evidence/k3s-rollback.json) · [설계](adr/0003-delivery.md)

2026-12-30 UTC에 GitHub 호스팅 Ubuntu 24.04 러너에서 단일 노드 K3s v1.37.4+k3s1, Argo CD Core 3.6.7, Jenkins 2.580.3을 기동했다. 기존 미니 PC와 분리한 실험이다. 단일 앱과 PVC에 H2 데이터와 파일을 저장했다.

## 확인 결과

| 변경 | Git 동기화 | 앱 상태 | 준비된 엔드포인트 | 상태 확인까지 |
| --- | --- | --- | ---: | ---: |
| A 첫 배포 | Synced | Healthy | 1 | 12.876초 |
| B 교체 | Synced | Healthy | 1 | 9.774초 |
| B 준비 포트 변경 | Synced | Degraded | 0 | 62.091초 |
| A 복귀 | Synced | Healthy | 1 | 6.674초 |

세 번째 단계에서 Git에 기록한 준비 검사 포트가 잘못됐지만 Argo CD는 그 기록대로 앱을 배포했다. Kubernetes가 준비된 엔드포인트를 제외하고 배포의 진행 제한 시간을 넘기자 `ProgressDeadlineExceeded`를 확인했다. 복귀 커밋은 이전 변경 두 개를 취소해 A의 Git 트리와 완전히 같았다.

각 행은 Argo CD 갱신 요청부터 해당 Git 리비전·앱 상태·실제 Pod 확인까지의 경과 시간이다. 대조와 폴링 시간이 포함된다. 별도로 서비스에 반복 요청한 결과 첫 응답 실패부터 A의 정상 응답을 관찰하기까지 **66.939초**였다. 실패 62회, 판별 불가 0회, 최대 표본 간격 1.125초였다. 단일 실험의 관측값이다.

| 확인한 버전 | 앱 소스 | 레지스트리 이미지 지문 앞 12자 | JAR 지문 앞 12자 |
| --- | --- | --- | --- |
| A | [5233534830](https://github.com/DevDooly/devdooly-platform-lab/tree/5233534830f80bebcc20cae2e59ad6f1f3dc7c7c) | ac9d483da129 | fe54eeaf3711 |
| B | [e0b95d22f2](https://github.com/DevDooly/devdooly-platform-lab/tree/e0b95d22f29e29511548ca1f608088076691212a) | a3ee1628b1e2 | 4036796f14e8 |

보고서의 `gitRevision`은 러너 안에서 생성한 배포 저장소의 커밋이다. GitHub 앱 소스와는 별개다. Pod는 네 번 교체됐고 PVC 식별자는 유지됐다. A와 B, 복귀한 A에서 작업 시작·처리·저장 시각과 판정 1,024건의 지문이 일치했다. 세 작업의 입력·결과·실패 파일 9개는 Pod 안에서 계산한 SHA-256을 DB와 대조했다.

## 재현하기

1. [Rehearse K3s delivery](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-delivery.yml)에서 **Run workflow**를 선택하고 대상 브랜치를 지정한다. 기준 커밋과 다른 앱 소스가 필요하다.
2. [빌드 단계](../../.github/workflows/rebuild-delivery.yml)는 각 소스에서 JAR을 만든다. [Jenkins](../tests/delivery/jenkins.groovy)는 올바른 두 파일의 기동과 잘못된 기대 지문에 대한 실패를 확인한다. 오류가 있는 입력이 통과하거나 정상 기동이 실패하면 이미지 생성 전에 중단한다.
3. [이미지 생성](../tests/delivery/images.py)과 [클러스터 준비](../tests/delivery/cluster.sh)가 끝나면 [실험 코드](../tests/delivery/rehearse.py)가 [배포 선언](../gitops/lab.yaml.in)의 지문과 준비 포트를 변경한다. 실제 서비스 설정을 직접 수정하지 않는다.
4. 완료된 실행에서 `delivery-실행번호-시도번호` 아티팩트의 JSON을 내려받는다. `stages`의 첫 행과 마지막 행에서 이미지와 JAR을 대조한다. 정상 단계의 데이터 지문 세 개가 같은지 확인한다. 두 번째와 세 번째 단계는 같은 이미지여도 상태가 달라진다.

각 러너는 독립적인 레지스트리와 새 저장 볼륨을 쓰며 종료 시 폐기된다. 외부 서비스로 트래픽을 보내지 않는다. 이 결과는 운영 배포, 무중단 전환, 다중 노드 가용성이나 영구 볼륨의 재해 복구를 보장하지 않는다.

[Argo CD 지원 조합과 설치](https://argo-cd.readthedocs.io/en/stable/operator-manual/installation/) · [K3s 오프라인 이미지 적재](https://docs.k3s.io/installation/airgap) · [Jenkins 기동 스크립트](https://www.jenkins.io/doc/book/managing/groovy-hook-scripts/)
