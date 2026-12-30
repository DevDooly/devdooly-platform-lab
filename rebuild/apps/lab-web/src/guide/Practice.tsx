import { useState } from 'react';
import { recorded } from '../model.ts';

const repo = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild/';
const drills = [
  {
    label: '배포',
    title: 'Argo CD에 Synced가 보입니다. 서비스가 요청을 받을 수 있을까요?',
    choices: ['Git이 동기화됐으니 받을 수 있다', '준비된 엔드포인트와 실제 응답을 본다'],
    answer: 1,
    detail:
      '준비 검사 포트도 Git 설정의 일부입니다. 잘못된 포트를 정확하게 적용한 단계에서 상태는 Degraded였고 준비된 엔드포인트가 0개였습니다.',
    source: 'docs/DELIVERY.md',
    page: 'platform',
  },
  {
    label: '워커',
    title: 'Kafka lag가 0이 됐습니다. 두 결과 파일도 저장됐을까요?',
    choices: ['객체와 저장 완료 상태를 더 확인한다', '남은 메시지가 없으니 저장도 끝났다'],
    answer: 0,
    detail:
      '첫 파일 저장 직후 워커를 종료했을 때 lag는 이미 0이었습니다. 대기 워커가 빠진 파일을 만들고 지문을 대조한 뒤에야 작업 슬롯을 풀었습니다.',
    source: 'tests/integration/README.md',
    page: 'platform',
  },
  {
    label: '복원',
    title: '새 브로커에서 복원한 소비 위치를 언제 확인해야 할까요?',
    choices: ['워커를 켜기 전에 확인한다', '모든 재처리가 끝난 뒤에만 본다'],
    answer: 0,
    detail:
      '워커가 시작되기 전의 커밋 위치 2와 로그 끝 3을 원래 값과 맞춰야 합니다. 최종 3/3만 보면 원래 소비 위치를 이어받았는지 판단할 수 없습니다.',
    source: 'tests/integration/KAFKA.md',
    page: 'platform',
  },
  {
    label: '분석',
    title: '작은 파일 두 개를 합쳤습니다. 이전 파일을 바로 지워도 될까요?',
    choices: ['현재 조회가 되면 바로 지운다', '어떤 스냅샷이 참조하는지 먼저 본다'],
    answer: 1,
    detail:
      '병합 후에도 이전 시점 조회에는 과거 파일이 필요했습니다. 전용 실험에서 이전 스냅샷을 만료시킨 뒤 현재와 공유하는 두 파일이 남았는지 확인했습니다.',
    source: 'tests/lakehouse/README.md',
    page: 'analysis',
  },
];

export default function Practice() {
  const [index, select] = useState(0);
  const [choice, choose] = useState<number>();
  const drill = drills[index];
  const destination =
    drill.page === 'platform' && !recorded
      ? 'https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform'
      : '#' + drill.page;
  return (
    <section className="guide-panel practice" aria-labelledby="practice-title">
      <h3 id="practice-title">장애 기록 읽어 보기</h3>
      <p>실제 실험에서 얻은 단서로 다음에 확인할 항목을 골라 보세요.</p>
      <div role="group" aria-label="실습 주제" className="practice-topics">
        {drills.map((d, i) => (
          <button
            key={d.label}
            type="button"
            aria-pressed={index === i}
            onClick={() => {
              select(i);
              choose(undefined);
            }}
          >
            {d.label}
          </button>
        ))}
      </div>
      <strong id="practice-question">{drill.title}</strong>
      <div className="practice-choices" role="group" aria-labelledby="practice-question">
        {drill.choices.map((label, i) => (
          <button key={label} type="button" aria-pressed={i === choice} onClick={() => choose(i)}>
            {label}
          </button>
        ))}
      </div>
      <div aria-live="polite" id="practice-feedback">
        {choice !== undefined && (
          <>
            <b>{choice === drill.answer ? '맞습니다.' : '다시 살펴보세요.'}</b> {drill.detail}
          </>
        )}
      </div>
      <div className="guide-result">
        <a href={destination}>실측 화면 보기</a>
        <a href={repo + drill.source}>재현 순서 ↗</a>
      </div>
    </section>
  );
}
