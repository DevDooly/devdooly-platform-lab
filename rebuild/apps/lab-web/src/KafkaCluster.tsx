import { useState } from 'react';
import failover from '../../../docs/evidence/kafka-ha-failover.json';
import baseline from '../../../docs/evidence/kafka-ha-baseline.json';
import './drills.css';
import './kafka.css';

export const repo = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild';

type Partition = Pick<typeof baseline.stage.data, 'leader' | 'replicas' | 'isr' | 'minIsr'>;
export type Cluster = {
  brokers: number[];
  voters: number[];
  controller: number;
  data: Partition;
  offsets: Partition;
  position?: typeof baseline.stage.position;
};

export function ClusterView({ state }: { state: Cluster }) {
  const { brokers, data, offsets, position, controller, voters } = state;
  const topics = [
    ['작업', data],
    ['소비 위치', offsets],
  ] as const;
  return (
    <>
      <div className="ha-summary">
        <strong>
          브로커 {brokers.length} / {data.replicas.length}대
        </strong>
        <span>
          KRaft 컨트롤러 {voters.length}대 · 리더 {controller}
        </span>
      </div>
      <table className="ha-nodes" aria-label="토픽별 리더와 복제본">
        <thead>
          <tr>
            <th scope="col">토픽</th>
            {data.replicas.map((id) => (
              <th key={id} scope="col" data-offline={!brokers.includes(id)}>
                브로커 {id}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {topics.map(([name, topic]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {data.replicas.map((id) => (
                <td key={id} data-leader={id === topic.leader} data-offline={!brokers.includes(id)}>
                  {!brokers.includes(id)
                    ? '중단'
                    : !topic.isr.includes(id)
                      ? '동기화 중'
                      : id === topic.leader
                        ? '리더'
                        : '팔로워'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="drill-facts">
        <div>
          <dt>작업 ISR</dt>
          <dd>
            {data.isr.length} / {data.replicas.length}
          </dd>
        </div>
        <div>
          <dt>소비 위치 ISR</dt>
          <dd>
            {offsets.isr.length} / {offsets.replicas.length}
          </dd>
        </div>
        <div>
          <dt>쓰기 최소 조건</dt>
          <dd>각 {data.minIsr}개</dd>
        </div>
        <div>
          <dt>커밋 / 로그 끝</dt>
          <dd>{position ? position.committed + ' / ' + position.end : '미측정'}</dd>
        </div>
      </dl>
    </>
  );
}

const sec = (ms: number) => (ms / 1000).toFixed(3) + '초';
const modes = ['작업 리더', '소비 위치 리더'];

export default function KafkaCluster() {
  const [scenario, selectScenario] = useState(0);
  const [step, selectStep] = useState(1);
  const test = failover.cases[scenario];
  const item = modes[scenario];
  const stages = [
    {
      label: '종료 직전',
      state: test.before,
      metric: '리더 ' + test.target + '번',
      note: `실제로 조회한 ${item}는 ${test.target}번입니다. 작업과 소비 위치를 각각 세 곳에 복제한 뒤 이 브로커를 강제 종료했습니다.`,
    },
    {
      label: '장애 중 처리',
      state: test.whileDown,
      metric: '리더 ' + test.target + ' → ' + test.replacement,
      note: `${test.target}번이 꺼져 있는 동안 ${item}는 ${test.replacement}번으로 바뀌었습니다. 종료 요청 후 ${sec(test.workCompletedAfterMs)}에 같은 워커의 새 작업 처리와 파일 저장, 미처리 0건을 확인했습니다.`,
    },
    {
      label: '복제 완료',
      state: test.recovered,
      metric: sec(test.fullIsrAfterMs),
      note:
        `재기동 요청 후 ${sec(test.fullIsrAfterMs)}에 두 토픽 모두 복제본 3개가 동기화됐습니다. ` +
        (test.preferredElectionRequested
          ? '복제가 끝난 뒤 원래 리더를 다시 지정해 장애 중 기록까지 직접 읽었습니다.'
          : '복귀 전후의 메시지와 판정, 완료 시각이 모두 일치했습니다.'),
    },
  ];
  const current = stages[step];
  return (
    <section className="panel rehearsal kafka-ha" aria-labelledby="ha-title">
      <div className="panel-top">
        <h2 id="ha-title">Kafka 리더가 멈추면</h2>
        <small>단일 호스트 · {failover.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        작업과 소비 위치는 서로 다른 토픽에 저장합니다. 각 토픽의 리더를 한 대씩 종료하고, 복귀를 기다리지
        않고 새 작업을 넣었습니다. 같은 실행의 두 장애를 순서대로 살펴보세요.
      </p>
      <div className="ha-modes" role="group" aria-label="장애 대상">
        {modes.map((label, i) => (
          <button
            key={label}
            aria-pressed={scenario === i}
            onClick={() => {
              selectScenario(i);
              selectStep(1);
            }}
          >
            {i + 1}. {label}
          </button>
        ))}
      </div>
      <div className="drill-steps ha-steps" role="group" aria-label="브로커 복제 단계">
        {stages.map(({ label, metric, state }, i) => (
          <button
            key={label}
            aria-controls="ha-detail"
            aria-pressed={i === step}
            data-incident={i === 1}
            onClick={() => selectStep(i)}
          >
            <span>
              0{i + 1} · ISR {state.data.isr.length}/{state.data.replicas.length}
            </span>
            <strong>{label}</strong>
            <small>{metric}</small>
          </button>
        ))}
      </div>
      <div id="ha-detail" aria-live="polite">
        <p>{current.note}</p>
        <ClusterView state={current.state} />
      </div>
      <p>
        ISR은 리더와 동기화된 복제본입니다. 쓰기에는 토픽마다 최소 {baseline.stage.data.minIsr}개가
        필요합니다. 두 번의 장애를 마치고 메시지 {failover.records}건, 판정{' '}
        {failover.events.toLocaleString('ko-KR')}건과 파일 {failover.verifiedObjects}개를 대조했습니다.
      </p>
      <p className="drill-links">
        <a href={repo + '/tests/integration/ha/README.md'}>직접 실행하기</a>
        <a href={repo + '/docs/evidence/kafka-ha-failover.json'}>리더 장애 기록</a>
        <a href={repo + '/docs/evidence/kafka-ha-baseline.json'}>기준 실행 원본</a>
      </p>
    </section>
  );
}
