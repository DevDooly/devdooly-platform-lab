import Integrity from './Integrity.tsx';
import { useState } from 'react';
import evidence from '../../../docs/evidence/fleet/k3s-nodes/outage.json';
import deployment from '../../../docs/evidence/fleet/k3s-nodes/placement.json';
import { repo } from './KafkaCluster.tsx';
import './drills.css';
import './node-drill.css';

const fmt = (n: number) => n.toLocaleString('ko-KR');
const seconds = (ms: number) => (ms / 1000).toFixed(3) + '초';
const stages = [
  ['before', '종료 전'],
  ['immediate', '첫 작업'],
  ['whileDown', '단절 확인'],
  ['recovered', '재합류'],
  ['newWrite', '다시 쓰기'],
] as const;

function Machine({ off }: { off: boolean }) {
  return (
    <svg
      width="26"
      height="25"
      viewBox="0 0 26 25"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      {[3, 14].map((y) => (
        <g key={y}>
          <rect x="1.5" y={y} width="23" height="8" rx="2" />
          <path d={'M5 ' + (y + 4) + 'h6'} strokeLinecap="round" />
          <circle cx="20" cy={y + 4} r="1.3" stroke="none" fill="currentColor" />
        </g>
      ))}
      {off && <path d="M2 1 24 24" strokeWidth="2" />}
    </svg>
  );
}

export default function NodeDrill() {
  const [round, setRound] = useState(0);
  const [step, setStep] = useState(2);
  const cycle = evidence.cycles[round];
  const { target, node, metadata } = cycle;
  const stage = stages[step][0];
  const state = cycle[stage];
  const before = cycle.before;
  const lost = stage === 'immediate' || stage === 'whileDown';
  const returned = stage === 'recovered' || stage === 'newWrite';
  const proof = [
    cycle.beforeProof,
    cycle.firstProof,
    cycle.outageProof,
    cycle.recoveredProof,
    cycle.newWriteProof,
  ][step];
  const etcd = [node.leaderBefore, null, node.leaderDuring, node.leaderAfter, null][step];
  const facts = [
    ['작업 ISR', state.data.isr.length + ' / ' + state.data.replicas.length],
    ['소비 위치 ISR', state.offsets.isr.length + ' / ' + state.offsets.replicas.length],
    ['커밋 / 로그 끝', state.position.committed + ' / ' + state.position.end],
    ['미처리', state.position.lag + '건'],
  ];
  const note = [
    '작업과 소비 위치의 리더를 ' +
      target +
      '번으로 모았습니다. ' +
      (before.controller === target + 100
        ? 'KRaft와 etcd 리더도 이 VM에서 실행 중입니다.'
        : 'etcd 리더도 이 VM에 있고 KRaft 리더는 ' + before.controller + '번입니다.'),
    'VM 종료를 확인하자마자 입력 20,000건을 보냈습니다. 같은 워커가 파일 저장과 소비 위치 커밋을 마칠 때까지 ' +
      seconds(cycle.firstJobMs) +
      '가 걸렸습니다.',
    'Kubernetes가 연결 단절을 확인한 뒤 입력 20,000건을 더 보냈습니다. 두 노드에서 작업을 마치고 소비 위치를 기록했습니다.',
    '기존 디스크로 부팅했습니다. 재시작 요청 후 ' +
      seconds(cycle.restoredMs) +
      '에 두 토픽의 동기화 복제본(ISR) 3개와 컨트롤러의 복구를 확인했습니다.',
    target +
      '번을 다시 리더로 지정했습니다. 처음부터 읽은 ' +
      cycle.readFromReturned.position.end +
      '건의 로그 지문이 일치했습니다. 새 작업도 이 브로커를 통해 처리했습니다.',
  ][step];

  return (
    <section className="panel rehearsal node-drill" aria-labelledby="node-heading">
      <div className="panel-top">
        <h2 id="node-heading">K3s 노드가 한 대 멈추면</h2>
        <small>실험 기록 · {evidence.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        한 호스트의 VM 세 대를 한 번에 한 대씩 강제 종료했습니다. 브로커와 KRaft 컨트롤러가 한 쌍씩 멈춰도
        외부 워커가 남은 두 노드로 새 작업을 처리했습니다. 세 차례에 걸쳐 판정 {fmt(evidence.events)}건과 파일{' '}
        {evidence.verifiedObjects}개를 확인했습니다.
      </p>
      <div className="node-rounds" role="group" aria-label="종료한 가상 머신">
        {evidence.cycles.map((c, i) => (
          <button
            key={c.target}
            type="button"
            aria-pressed={i === round}
            onClick={() => setRound(i)}
            aria-controls="node-view"
          >
            <span>{i + 1}차</span> VM {c.target}
          </button>
        ))}
      </div>
      <div className="node-steps" role="group" aria-label="노드 장애 단계">
        {stages.map(([key, label], i) => (
          <button
            type="button"
            key={key}
            aria-pressed={i === step}
            aria-controls="node-view"
            data-loss={i === 1 || i === 2}
            onClick={() => setStep(i)}
          >
            <i aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div id="node-view" aria-live="polite" aria-atomic="true">
        <div className="node-map">
          {deployment.layout.nodes.map(({ node: id, broker, controller }) => {
            const off = !state.brokers.includes(broker);
            return (
              <div className="vm" key={id} data-off={off} data-node={id}>
                <div className="vm-title">
                  <Machine off={off} />
                  <strong>VM {id}</strong>
                  <span>{off ? '꺼짐' : returned && id === target ? '복귀' : '가동'}</span>
                </div>
                <div className="vm-roles">
                  <span>브로커 {broker}</span>
                  <span data-leader={controller === state.controller}>
                    KRaft {controller}
                    {controller === state.controller && <b>리더</b>}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
        <ul className="node-leaders">
          <li>
            작업 리더 <strong>{state.data.leader}번</strong>
          </li>
          <li>
            소비 위치 리더 <strong>{state.offsets.leader}번</strong>
          </li>
          <li>
            KRaft 리더 <strong>{state.controller}번</strong>
          </li>
          {etcd !== null && (
            <li>
              etcd 리더 <strong>{etcd}번</strong>
            </li>
          )}
        </ul>
        <dl className="drill-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className="node-note" data-loss={lost}>
          {note}
        </p>
        <div className="node-progress">
          <span>S3 파일 대조</span>
          <strong>{proof.verifiedObjects}개 일치</strong>
        </div>
        <Integrity proof={proof} />
      </div>
      <details className="node-time">
        <summary>VM {target}의 감지 시간과 복구 근거</summary>
        <dl>
          <div>
            <dt>첫 작업 완료</dt>
            <dd>{seconds(cycle.firstJobMs)}</dd>
          </div>
          <div>
            <dt>노드 단절 확인</dt>
            <dd>{seconds(node.notReadyObservedMs)}</dd>
          </div>
          <div>
            <dt>재부팅부터 복제 확인</dt>
            <dd>{seconds(cycle.restoredMs)}</dd>
          </div>
        </dl>
        <p>
          ISR은 리더와 동기화된 복제본입니다. 두 토픽 모두 쓰기에 최소 2개가 필요합니다. 첫 작업은 종료 확인
          후 접수용 JVM 실행부터 결과 저장과 커밋까지 측정했습니다. 단절 확인은 종료 시점부터 Kubernetes가
          Ready를 Unknown으로 표시한 것을 관측하기까지의 시간입니다. 서비스 중단 시간과 구분해 읽어 주세요.
        </p>
        <p>
          중단 중 새 토픽을 만들어 두 컨트롤러가 메타데이터를 기록했는지 확인했습니다. 커밋 기준은{' '}
          {fmt(metadata.committed)}, 복귀한 컨트롤러에서 확인한 위치는 {fmt(cycle.returnedEnd)}입니다. etcd도
          같은 멤버로 돌아와 중단 중 쓴 값을 읽었습니다.
        </p>
        <p>
          세 차례 모두 같은 워커가 동작했습니다. 마지막에는 로그 {evidence.records}건을 다시 읽고 판정{' '}
          {fmt(evidence.events)}건과 파일 {evidence.verifiedObjects}개를 확인했습니다. 각 VM의 커널과 디스크는
          독립적이며, 물리 호스트는 하나입니다. 워커·DB·객체 저장소는 중단 대상 밖에서 실행했습니다.
        </p>
      </details>
      <p className="drill-links">
        <a href={repo + '/tests/nodes/README.md'}>실험 절차</a>
        <a href={repo + '/docs/evidence/fleet/k3s-nodes/outage.json'}>노드별 원본</a>
        <a href="https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438514">
          Actions 실행 기록
        </a>
      </p>
    </section>
  );
}
