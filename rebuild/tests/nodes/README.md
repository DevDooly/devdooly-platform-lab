# 노드 단위 장애와 복구

> **현재 재현 기준** · 보고서 버전 2는 [v3 센서 입력](../../tests/scenarios/README.md) 20,000건을 작업마다 사용한다. 최초 작업 3개와 VM별 3개씩 총 12개 작업을 처리한다. 마지막 대조 대상은 240,000행과 파일 36개다. 아래의 작은 입력 수치와 고정 보고서는 이전 실험을 설명한다. 현재 실행은 기존 결과 파일을 덮어쓰지 않는다.

[GitHub Actions에서 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/workflows/rebuild-kafka-nodes.yml) · [K3s의 내장 etcd 구성](https://docs.k3s.io/datastore/ha-embedded) · [QEMU의 TAP 네트워크](https://www.qemu.org/docs/master/system/devices/net.html)

## 1. 제어 기능

GitHub 호스팅 Ubuntu 24.04 x64 러너 하나에서 독립적인 KVM 게스트 세 대를 기동한다. 게스트마다 Ubuntu 24.04, vCPU 2개, 메모리 3GiB, 독립적인 쓰기 디스크와 Linux 커널을 사용한다. 각 서버는 K3s 제어 영역, kubelet, 내장 etcd 투표자를 함께 실행한다. 운영 설정이나 기존 kubeconfig는 받지 않는다. 게스트의 통신 범위는 러너 안의 전용 브리지다.

1. [준비 스크립트](prepare.sh)가 Ubuntu, K3s와 오프라인 이미지, etcdctl을 SHA-256으로 확인한다. KVM과 TAP이 없는 경우 중단한다.
2. [VM 관리 코드](machine.py)가 세 게스트에 각각 새 디스크와 키 기반 SSH 연결을 준비한다. K3s API 세 곳의 준비 상태와 노드 이름, 커널 부팅 ID, 서로 다른 etcd 멤버와 현재 리더를 직접 대조한다.
3. [시험 코드](cluster.py)가 실제 etcd 리더를 찾고 해당 VM의 소유자·실행 파일·실행 인자를 대조한다. PID 파일 디스크립터로 이 게스트의 QEMU에만 SIGKILL을 보낸다. 커널과 kubelet, 컨테이너 런타임과 etcd가 함께 정지한다.
4. Kubernetes가 해당 노드의 Ready를 Unknown으로 보고하고 unreachable taint를 붙일 때까지 확인한다. 남은 한 서버에서 새 ConfigMap을 만들고 다른 서버에서 값을 읽는다. 정지한 게스트의 SSH와 API에 연결할 수 없어야 한다.
5. 기존 디스크로 VM을 기동한다. 대상 커널만 새로 부팅되고 Kubernetes 노드와 etcd 멤버 ID가 유지되는지 확인한다. 복귀한 투표자가 중단 중 확인한 Raft 적용 위치를 따라잡고 복귀한 API에서 새 기록을 읽어야 통과한다.

워크플로의 **Run workflow**에서 확인할 브랜치를 선택한다. 검사가 끝나면 해당 실행의 보고서를 받는다. 부팅·상태 조회와 재시도가 관측 시간에 포함된다. 이 실험에서 호스트 전체가 중단되거나 물리 가용 영역을 잃는 경우는 다루지 않는다. 설치 대상은 일회용 러너이며 개인 PC나 운영 서버에서 이 스크립트를 실행하지 않는다.

[첫 실행 기록](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52762194290)과 [원본](../../docs/evidence/k3s-node-quorum.json)에서 리더는 1번에서 3번으로 바뀌었다. 종료 절차를 시작한 지 69.256초에 노드의 `Ready=Unknown`과 도달 불가 표시를 관측했다. 이 값은 Kubernetes의 감지와 조회에 걸린 시간이다. 기존 디스크로 재기동 요청 후 21.865초에 투표와 API 복구를 확인했다. 중단 중 읽은 Raft 위치 1,081을 복귀한 멤버가 따라잡아 1,234까지 적용했다. 새 실행의 번호와 시각은 달라질 수 있다.

## 2. Kafka 분산 배치

[배치 결정](../../docs/adr/0005-kafka-k3s.md) · [리소스 생성](manifests.py) · [실행 검사](kafka_lab.py) · [워커](work.mjs)

| K3s 서버 | Kafka 브로커 | 전용 KRaft 컨트롤러 | 데이터 위치 |
| --- | ---: | ---: | --- |
| lab-1 | 1 | 101 | 1번 VM의 로컬 볼륨 2개 |
| lab-2 | 2 | 102 | 2번 VM의 로컬 볼륨 2개 |
| lab-3 | 3 | 103 | 3번 VM의 로컬 볼륨 2개 |

- 노드마다 독립적인 두 파드가 동작한다. 파드·볼륨·Kafka 로그 디렉터리가 서로 맞는지 조회한다. 호스트 네트워크를 사용하지 않는다. 클러스터 내부의 각 서비스는 전용 파드 하나만 가리킨다.
- 일회용 러너에서 실행한 API, MariaDB, Garage, 처리 워커와 대기 워커가 같은 시험에 참여한다. 러너의 루프백 포트 세 개는 각각 해당 게스트의 SSH를 통해 해당 브로커의 클러스터 내부 서비스에 연결한다. 외부에 NodePort를 열지 않는다.
- 처리 중 워커가 바뀌거나 DB 잠금 소유자가 바뀌면 실패한다. 업무 토픽과 소비 위치 토픽은 모두 복제 수 3, 동기화 하한 2다. 독립적인 관리 클라이언트와 소비자로 그룹 위치·로그 순서·입력 지문을 확인한다. [Docker 정상 기준](../../docs/evidence/kafka-ha-baseline.json)의 메시지 세 건과 비교한다.
- 최초 제어 시험의 `quorum.json`과 Kafka 배치 시험의 `placement.json`은 순서가 다르다. 첫 시험에서 VM이 복귀하고 나서야 Kafka 파드를 만든다.

클러스터를 띄우지 않고 배치 규칙만 검사하려면 `rebuild/`에서 다음 명령을 실행한다.

```sh
python3 -B -m unittest discover -s tests/nodes -v
```

[분산 배치 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52763648672)의 [원본](../../docs/evidence/k3s-node-placement.json)에서 브로커는 1·2·3, KRaft 투표자는 101·102·103이다. 브로커 1이 작업, 3이 소비 위치의 리더였다. 두 토픽 모두 ISR은 세 개이고 소비 위치와 로그 끝은 3이다. 워커가 남긴 판정 1,024건과 객체 9개를 대조했다.

## 3. Kafka를 실행한 상태에서 한 대씩 중단

[노드 제어](cluster.py) · [작업과 장애 순서](drill.mjs) · [독립적인 관리·소비 클라이언트](../integration/ha/HaProbe.java) · [결과 검사](verify.py)

한 실행에서 처음 접수한 작업 세 건을 보존한다. 같은 API와 처리·대기 워커를 유지한 채 모든 VM을 한 차례씩 시험한다. 매번 아래 순서를 모두 통과해야 다음 노드로 넘어간다.

1. 먼저 현재 KRaft 리더가 있는 VM을 선택한다. 다른 두 VM도 이후 한 대씩 선택한다. 세 브로커가 모두 동기화된 상태에서 복제본 집합은 유지하고 작업·소비 위치 파티션의 선호 순서만 바꾼다. 선호 리더 선출과 etcd 리더 이전 후 실제 리더를 확인한다. 첫 중단에서 작업·소비 위치·KRaft·etcd 리더가 함께 사라진다.
2. 대상 VM에 전원 차단에 해당하는 강제 종료를 실시한다. SSH 전달 프로세스도 닫는다. 워커나 대기 워커를 재시작하지 않는다. Kubernetes의 상태 관측과 동시에 입력 12건을 담은 새 작업을 접수한다. 두 토픽의 ISR과 복제 지연을 조회하고 소비 위치 커밋, DB와 파일을 대조한다. 장애 중에는 선호 리더 선출을 요청하지 않는다.
3. 남은 두 브로커를 복제 대상으로 지정한 빈 확인용 토픽을 생성한다. 두 컨트롤러가 새 메타데이터 커밋 위치에 도달해야 한다. 업무와 소비 위치 토픽의 복제 수는 3으로 유지한다. KRaft 투표자 명단은 장애 중에도 세 명이다. 실제 활성 멤버는 두 명으로 구분해 기록한다.
4. K3s가 대상 노드를 `Unknown`으로 표시하고 두 API가 새 기록을 쓰고 읽으면 1,000건 분량의 작업을 추가로 보낸다. 대상 VM의 부재를 다시 확인한 뒤 같은 디스크로 부팅한다.
5. K3s의 노드·etcd 식별자, 로컬 PVC와 파드 식별자, Kafka 디렉터리 식별자를 대조한다. 복귀한 컨트롤러의 로그가 중단 중 관측한 메타데이터 위치를 따라잡고 두 ISR이 다시 3이어야 한다. 먼저 자동 복귀 상태를 기록한다.
6. 복귀한 브로커가 두 토픽을 이끌도록 지정하고 처음부터 로그를 다시 읽는다. 중단 중 기록한 값과 동기화 후 읽은 값의 지문이 같아야 한다. 입력 12건을 담은 작업을 하나 더 보내고 해당 브로커에서 커밋과 새 입력을 확인한다.

**검증 범위** · 각 접수는 한 개의 Kafka 레코드다. 총 12개 레코드의 순서·키·값을 재검사하고 판정 4,096건과 파일 36개의 내용을 대조한다. 애플리케이션의 기존 완료 시각과 판정이 바뀌거나 소비 지연·복제 지연이 0으로 돌아오지 않으면 실패한다. 중단 직후 한 건과 노드 단절 확인 후 한 건을 검사하는 방식으로, 연속 부하에서 모든 요청의 응답 시간을 보장하지 않는다.

### 보고서 읽기

- `firstJobMs`는 VM 종료 확인 응답부터 접수용 JVM을 띄워 워커의 결과 저장과 소비 위치 커밋을 확인할 때까지다. `immediateMs`는 뒤이은 전체 내용 대조를 포함한다.
- `notReadyObservedMs`는 강제 종료 시작부터 Kubernetes의 상태와 taint를 확인할 때까지다. 서비스 중단 시간과 구분한다. `offThroughBothJobsMs`는 두 작업을 검사한 뒤 재부팅 전까지의 구간이다.
- `restoredMs`는 재부팅 요청부터 노드, API, 파드, 기존 디스크, 양쪽 ISR, 그룹 위치와 KRaft 추격을 확인할 때까지다. 복귀한 브로커를 통한 읽기와 쓰기는 그 이후에 별도로 확인한다.
- `metadata.stoppedEnd`가 -1이면 새 리더가 정지한 컨트롤러의 위치를 모르는 상태다. 살아남은 두 컨트롤러와 복귀한 컨트롤러 각각의 위치를 커밋 기준과 비교한다.

Actions에서 내려받은 동일 실행의 `quorum.json`, `placement.json`, `outage.json`을 한 폴더에 둔다. `rebuild/`에서 다음과 같이 대조한다. 별도 Python 패키지는 필요 없다.

```sh
python3 -B tests/nodes/verify.py /path/to/unpacked-report
```

### 검증 클라이언트가 연결을 잃은 경우

[최초 세 노드 시험](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52765158135)에서는 3번과 1번의 전체 복구를 마친 뒤 마지막 2번 VM을 중단했다. 첫 작업의 커밋과 내용 대조는 완료했으나 메타데이터 기록 직전에 관리 클라이언트의 단발 조회가 `DisconnectException`으로 끊겼다. 이 실행은 실패로 남겨 뒀다.

기준 위치도 다른 상태 조회와 같은 제한 시간 안에 생존 브로커, 두 ISR, 기존 토픽과 커밋 위치를 모두 대조한 뒤 채택한다. 조회 실패 때문에 업무를 다시 접수하거나 VM을 먼저 켜지 않는다. [회귀 검사](drill.test.mjs)에서는 첫 조회가 끊기고 다음 조회에서 잘못된 소비 위치가 돌아와도 검증을 건너뛰지 않는지 확인한다.

### 저장한 실제 실행

워크플로의 요약 표는 파일로 저장한 세 보고서를 다시 읽어 검증한 뒤에만 작성한다. 실행마다 리더와 시간은 달라질 수 있다. 아래 보관본의 커밋은 화면의 원본과 일치한다.

[GitHub Actions 실행](https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52768339075) · [소스 커밋](https://github.com/DevDooly/devdooly-platform-lab/tree/9771a723a1c51f481a210660c8040e8ccd9a9b60/rebuild) · [관측 시간과 결과](../../docs/VALIDATION.md) · [세 보고서](../../docs/evidence/k3s-nodes/)

```sh
python3 -B tests/nodes/verify.py docs/evidence/k3s-nodes
python3 -B -m unittest discover -s tests/nodes -v
```

[검증기](verify.py)는 세 보고서의 커밋, 시각과 JAR을 대조하고 [기존 공개 입력](../../apps/lab-web/scripts/recording.json)의 파일 지문에서 각 단계의 로그를 독립적으로 계산한다. [오류 검증](test_evidence.py)에서는 동일 실행의 사본에만 잘못된 값 하나씩을 넣는다. 같은 대상을 두 번 끄거나, 복귀한 투표자가 중단 중 메타데이터를 따라잡지 못하거나, 저장 결과가 달라지면 거절해야 한다.
