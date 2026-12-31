import Integrity from './Integrity.tsx';
import handoff from '../../../docs/evidence/fleet/kafka/handoff.json';
import disk from '../../../docs/evidence/fleet/kafka/replacement.json';
import durability from '../../../docs/evidence/fleet/kafka/durability.json';
import { useState } from 'react';
import failover from '../../../docs/evidence/fleet/kafka/failover.json';
import baseline from '../../../docs/evidence/fleet/kafka/baseline.json';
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
type Step = { label: string; state: Cluster; metric: string; note: string; incident?: boolean };

function leaderSteps(scenario: number): Step[] {
  const test = failover.cases[scenario];
  const item = scenario === 0 ? '작업 리더' : '소비 위치 리더';
  return [
    {
      label: '종료 직전',
      state: test.before,
      metric: '리더 ' + test.target + '번',
      note: `실제로 조회한 ${item}는 ${test.target}번입니다. 작업과 소비 위치를 각각 세 곳에 복제한 뒤 이 브로커를 강제 종료했습니다.`,
    },
    {
      label: '장애 중 처리',
      incident: true,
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
          ? '복제가 끝난 뒤 원래 리더를 다시 지정해 장애 중 쓴 메시지도 읽었습니다.'
          : '복귀 전후의 메시지와 판정, 완료 시각이 모두 일치했습니다.'),
    },
  ];
}

const { controller, blocked } = durability;
const unavailable = (state: Cluster) => state.data.replicas.find((id) => !state.brokers.includes(id));
const firstStopped = unavailable(durability.firstLoss);
const lastStopped = unavailable(durability.resumed);
const minimum: Step[] = [
  {
    label: '한 대 중단',
    state: durability.firstLoss,
    metric: '쓰기 가능',
    note: `컨트롤러가 모두 복귀한 뒤 브로커 ${firstStopped}번을 중단했습니다. 두 토픽 모두 복제본이 두 개 남아 쓰기 조건을 충족합니다.`,
  },
  {
    label: '두 대 중단',
    state: blocked,
    metric: '쓰기 거부',
    incident: true,
    note: `${lastStopped}번도 중단하자 Kafka가 확인용 쓰기를 거절했습니다. 오류는 ${blocked.rejection}입니다. 실제 워커는 ${blocked.workerState} 상태로 원본을 보존하고, 새 판정은 ${blocked.newOutcomes}건이었습니다. 이때 워커의 지연 값은 알 수 없습니다.`,
  },
  {
    label: '한 대 복귀',
    state: durability.resumed,
    metric: sec(durability.workResumedAfterMs),
    note: `${firstStopped}번 재기동 요청 후 ${sec(durability.workResumedAfterMs)} 만에 같은 워커가 보류된 20,000건을 처리했습니다. 다시 접수하지 않았고, ${lastStopped}번은 계속 꺼져 있었습니다.`,
  },
  {
    label: '모두 복귀',
    state: durability.recovered,
    metric: sec(durability.fullIsrAfterMs),
    note: `${lastStopped}번 재기동 요청 후 ${sec(durability.fullIsrAfterMs)}에 두 토픽 모두 동기화됐습니다. 메시지 순서와 입력 지문, 원래 작업의 시작 시각을 확인했습니다.`,
  },
];

const replacement: Step[] = [
  {
    label: '종료 직전',
    state: disk.before,
    metric: '기준 작업 완료',
    note: `작업 리더 ${disk.target}번을 중단했습니다. 원래 컨테이너와 볼륨은 실험이 끝날 때까지 연결하지 않았습니다.`,
  },
  {
    label: '기존 볼륨 격리',
    state: disk.whileDown,
    metric: '작업 1건 추가',
    incident: true,
    note: `작업 리더가 ${disk.whileDown.data.leader}번으로 바뀌자 남은 두 대에서 센서 입력 20,000건을 처리했습니다. 원래 브로커가 없는 상태에서 두 메시지의 순서와 입력 지문을 남겼습니다.`,
  },
  {
    label: '새 볼륨 복구',
    state: disk.rebuilt,
    metric: sec(disk.provisionAndSyncMs),
    note: `원래 브로커 ID로 새 컨테이너와 빈 볼륨을 만들었습니다. 생성 요청 후 ${sec(disk.provisionAndSyncMs)}에 작업과 소비 위치가 모두 동기화됐습니다. 새 브로커가 리더가 된 뒤 이전 두 메시지를 다시 읽어 지문을 대조했습니다.`,
  },
  {
    label: '새 리더 쓰기',
    state: disk.afterWrite,
    metric: '20,000건 처리',
    note: `새 브로커 ${disk.target}번이 리더인 상태에서 20,000건을 추가로 처리했습니다. 세 작업의 메시지 순서, 판정과 원래 완료 시각, 객체 지문을 확인했습니다.`,
  },
];

const scenarios = [
  { label: '작업 리더', stages: leaderSteps(0), at: failover.recordedAt },
  { label: '소비 위치 리더', stages: leaderSteps(1), at: failover.recordedAt },
  { label: '두 대 중단', stages: minimum, at: durability.recordedAt },
  { label: '빈 볼륨', stages: replacement, at: disk.recordedAt },
];

export default function KafkaCluster() {
  const [scenario, selectScenario] = useState(0);
  const [step, selectStep] = useState(1);
  const { stages, at } = scenarios[scenario];
  const proof = [failover, failover, durability, disk][scenario];
  const current = stages[step];
  return (
    <section className="panel rehearsal kafka-ha" aria-labelledby="ha-title">
      <div className="panel-top">
        <h2 id="ha-title">Kafka 장애와 복제 복구</h2>
        <small>저장된 기록 · {at.slice(0, 10)} UTC</small>
      </div>
      <p>
        작업과 소비 위치는 서로 다른 토픽에 저장합니다. 한 호스트에서 브로커 3대와 컨트롤러 3대를 따로
        실행했습니다. Kafka 메시지 한 건이 센서 입력 20,000건을 담은 작업 하나를 가리킵니다. 두 대가 멈추면
        쓰기가 어떻게 달라지는지 비교해 보세요.
      </p>
      <div className="ha-modes" role="group" aria-label="장애 대상">
        {scenarios.map(({ label }, i) => (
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
      <div
        className={stages.length === 3 ? 'drill-steps ha-steps' : 'drill-steps'}
        role="group"
        aria-label="브로커 복제 단계"
      >
        {stages.map(({ label, metric, state, incident }, i) => (
          <button
            key={label}
            aria-controls="ha-detail"
            aria-pressed={i === step}
            data-incident={!!incident}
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
        필요합니다. 실험이 끝난 뒤 메시지 {proof.records}건과 파일 {proof.verifiedObjects}개를 대조했습니다.
      </p>
      <Integrity proof={proof} label={scenario < 2 ? '두 리더 실험 종료 후' : '실험 종료 후'} />
      <p className="drill-links">
        <a href={repo + '/tests/integration/ha/README.md'}>직접 실행하기</a>
        <a href="https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438568">
          Actions 실행 기록
        </a>
        <a href={repo + '/docs/evidence/fleet/kafka/failover.json'}>리더 장애 기록</a>
        <a href={repo + '/docs/evidence/fleet/kafka/durability.json'}>쓰기 거부 기록</a>
        <a href={repo + '/docs/evidence/fleet/kafka/replacement.json'}>빈 볼륨 복구</a>
        <a href={repo + '/docs/evidence/fleet/kafka/baseline.json'}>기준 실행 원본</a>
      </p>
      <details className="ha-transfer">
        <summary>작업 리더와 처리 워커가 함께 멈추면 누가 마무리할까?</summary>
        <p>
          세 번째 작업의 판정 20,000건이 DB에 저장됐지만 메시지 한 건이 아직 처리 대기 중이었습니다. 작업 리더{' '}
          {handoff.target}번과 처리 워커를 차례로 강제 종료했습니다.
        </p>
        <dl className="ha-transfer-stages">
          {(
            [
              ['종료 직전', handoff.before, handoff.originalGeneration],
              ['대기 워커 인계 후', handoff.whileDown, handoff.finalGeneration],
              ['브로커 복귀 후', handoff.recovered, handoff.finalGeneration],
            ] as const
          ).map(([label, state, generation]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <strong>
                  커밋 {state.position.committed} / {state.position.end}
                </strong>
                <span>
                  워커 {generation}세대 · 브로커 {state.brokers.length}대
                </span>
                <span>
                  작업 리더 {state.data.leader}번 · 미처리 {state.position.lag}건
                </span>
              </dd>
            </div>
          ))}
        </dl>
        <p>
          처리 워커 종료 요청 후 {handoff.promotedAfterMs.toLocaleString('ko-KR')}ms에 대기 워커가 처리 권한을
          받았습니다. 브로커 종료 절차를 시작한 뒤 {sec(handoff.workCompletedAfterMs)}에 커밋과 파일 저장을
          확인했습니다. 이때도 {handoff.target}번은 꺼져 있었습니다.
        </p>
        <p>
          대기 워커가 인계한 뒤 같은 작업 ID로 다시 접수했습니다. 로그 끝은 {handoff.before.position.end}에
          머물렀고 판정 {handoff.events.toLocaleString('ko-KR')}건과 완료 시각이 같았습니다. 기존 파일{' '}
          {handoff.preservedObjects}개를 그대로 둔 채 결과와 실패 목록을 채웠습니다. 브로커 한 대만 둔
          실험에서는 대기 워커가 인계 후 재기동을 기다렸습니다.
        </p>
        <p className="drill-links">
          <a href={repo + '/docs/evidence/fleet/kafka/handoff.json'}>브로커 3대 기록</a>
          <a href={repo + '/docs/evidence/combined-recovery.json'}>브로커 1대 기록</a>
          <a href={repo + '/tests/integration/ha/handoff.mjs'}>인계 검증 코드</a>
        </p>
      </details>
      <details className="ha-control">
        <summary>KRaft 리더가 멈춘 동안 메타데이터를 변경할 수 있었을까?</summary>
        <p>
          브로커 세 대를 모두 켠 상태에서 컨트롤러 {controller.target}번을 강제 종료했습니다.{' '}
          {controller.replacement}번이 새 리더가 됐고 선출 세대는 {controller.epochBefore} →{' '}
          {controller.epochAfter}로 바뀌었습니다. 새 토픽을 만들고 세 복제본이 동기화된 뒤 센서 입력
          20,000건을 처리했습니다.
        </p>
        <p>
          중단했던 컨트롤러의 재기동 요청 후 {sec(controller.catchUpMs)}에 중단 중 확정된 위치{' '}
          {controller.metadataCommittedWhileDown}까지 따라잡았음을 확인했습니다. 복귀 후 관측한 로그 끝은{' '}
          {controller.returnedVoterEnd}입니다.
        </p>
      </details>
    </section>
  );
}
