const revision = 'c7540354fca2bd65d4cdcb576e7fba9ddd483928';
export const original = `https://github.com/DevDooly/devdooly-platform-lab/blob/${revision}/`;

export const stops = [
  {
    label: '발행 확인 직후',
    state: 'Kafka는 메시지를 받았지만 DB에는 발행할 작업이 PENDING으로 남았습니다.',
    restart:
      '발행기가 같은 작업을 다시 보냅니다. 소비자는 실행 ID로 완료된 작업을 찾아 기존 결과를 유지합니다.',
    result: 'Kafka 메시지 2개, DB 실행 1개, 판정 12건',
    link: 'kafka-redelivery',
  },
  {
    label: 'DB 커밋 전',
    state:
      'SQL로 판정 12건을 썼지만 커밋 전에 프로세스가 종료됐습니다. DB가 변경을 되돌렸고 소비 위치도 그대로입니다.',
    restart:
      '새 소비자가 같은 메시지를 받아 다시 판정합니다. 결과를 한 번에 커밋한 뒤 Kafka에 다음 위치를 기록합니다.',
    result: '재전달 후 DB 실행 1개, 판정 12건',
    link: 'kafka-redelivery',
  },
  {
    label: 'DB 커밋 직후',
    state:
      'DB에는 판정 12건과 완료 시각이 남았습니다. Kafka에는 다음에 읽을 위치인 offset을 아직 기록하지 못했습니다.',
    restart: '같은 메시지를 다시 받아도 완료된 작업은 다시 계산하지 않습니다. 소비 위치만 다음으로 옮깁니다.',
    result: '기존 판정과 처리 시각 유지, 최종 lag 0',
    link: 'kafka-redelivery',
  },
  {
    label: '파일 검증 직후',
    state:
      'Garage S3에 결과와 실패 파일이 모두 있지만 DB에 저장 완료를 기록하기 전에 프로세스가 종료됐습니다.',
    restart:
      '두 파일을 다시 읽어 전체 내용과 크기, SHA-256을 대조합니다. 일치하면 DB에 EXPORTED를 기록하고 다음 작업을 받습니다.',
    result: '기존 파일 2개 재사용, 작업 슬롯 해제',
    link: 'result-export',
  },
  {
    label: '손상 파일 발견',
    state:
      '파일의 크기는 같아도 한 바이트가 달랐습니다. 작업자는 덮어쓰기를 멈추고 PAUSED_OPERATOR 상태를 남겼습니다.',
    restart:
      '그대로 재개하면 다시 멈춥니다. 격리 실험에서 손상된 시험 객체만 제거하고 재개해 두 파일을 다시 검증했습니다.',
    result: '명시적으로 수리한 뒤 EXPORTED 확인',
    link: 'export-integrity-runtime',
  },
] as const;

export const notes = [
  {
    stack: 'Java · Spring Boot',
    question: '시각이 잘못된 행의 ID도 중복이 될까?',
    answer:
      '구조 검사를 통과하면 시각을 읽기 전에 ID를 기록합니다. 첫 행의 시각이 잘못돼도 같은 ID가 다시 오면 중복입니다. 반면 센서별 기준 시각은 성공한 행만 갱신합니다.',
    path: 'apps/api/src/main/java/io/github/devdooly/platformlab/demo/SensorProcessor.java',
    link: 'Java 판정 코드',
  },
  {
    stack: 'Jenkins · Actions · Argo CD',
    question: '실패한 빌드가 배포까지 갈 수 있을까?',
    answer:
      '성공 기대값을 7에서 8로 바꾸자 같은 커밋에서 두 CI가 모두 실패했고 이미지 게시가 차단됐습니다. 별도 롤백에서는 Git에 이전 이미지 digest를 지정하고 Argo CD의 A → B → A 전환을 확인했습니다.',
    path: 'docs/evidence/cicd-gate/README.md',
    link: '실패 차단과 롤백 기록',
  },
  {
    stack: 'Spark · Iceberg · Trino',
    question: '작은 파일을 합쳐도 같은 행을 읽을까?',
    answer:
      '격리 환경에서 Spark가 데이터를 6행씩 두 번 적재한 뒤 Iceberg의 현재 파일 2개를 하나로 합쳤습니다. Trino에서 합치기 전후의 스냅샷을 조회해 12행의 내용이 같은지 대조했습니다.',
    path: 'docs/evidence/cloud-lakehouse/FULL_SUCCESS.md',
    link: '시점별 조회 기록',
  },
  {
    stack: 'Java · JMH',
    question: '알고리즘을 바꾸면 무엇부터 확인할까?',
    answer:
      '합성 세션의 전체 점유 시간과 최대 동시 접속 수를 독립 기대값으로 검증했습니다. 이후 Linux에서 이중 반복과 정렬 방식 등 16개 조건을 측정했습니다. 측정 범위는 시간 구간 계산에 한정됩니다.',
    path: 'docs/evidence/ai-window-analysis/hosted-linux-20261018/README.md',
    link: 'JMH 조건과 측정 오차',
  },
] as const;
