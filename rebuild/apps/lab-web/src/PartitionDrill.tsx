import { useState } from 'react';
import report from '../../../docs/evidence/fleet/partition/partition.json';
import Integrity from './Integrity.tsx';
import { repo } from './KafkaCluster.tsx';
import './drills.css';
import './node-drill.css';
import './partition.css';

const phases = [
  ['before', '분리 전'],
  ['during', '통신 단절'],
  ['recovered', '재연결'],
  ['newWrite', '다시 쓰기'],
] as const;
const sec = (ms: number) => (ms / 1000).toFixed(3) + '초';
const fmt = (n: number) => n.toLocaleString('ko-KR');
const peers = [1, 2, 3];
const points = [
  [45, 109],
  [149, 34],
  [253, 109],
];
const pairs = [
  [1, 2],
  [2, 3],
  [1, 3],
];

function Network({ paths, owner }: { paths: number[]; owner: number }) {
  // Edges in the report run 1→2, 1→3, 2→1, 2→3, 3→1 and 3→2.
  const connected = (a: number, b: number) => paths[2 * (a - 1) + (b > a ? b - 2 : b - 1)] === 1;
  return (
    <svg viewBox="0 0 298 150" role="img" aria-label={'노드 간 통신과 활성 워커 위치 · VM ' + owner}>
      {pairs.map(([a, b]) => {
        const [x, y] = points[a - 1],
          [u, v] = points[b - 1];
        const cut = !(connected(a, b) && connected(b, a));
        return (
          <g key={a + '-' + b} data-cut={cut}>
            <line
              x1={x}
              y1={y}
              x2={u}
              y2={v}
              stroke={cut ? '#b3452a' : '#26816b'}
              strokeWidth="2"
              strokeDasharray={cut ? '5 4' : undefined}
            />
            {cut && (
              <g transform={'translate(' + (x + u) / 2 + ' ' + (y + v) / 2 + ')'}>
                <circle r="10" fill="white" />
                <path d="M-5 -5L5 5M-5 5L5 -5" stroke="#b3452a" strokeWidth="2.5" strokeLinecap="round" />
              </g>
            )}
          </g>
        );
      })}
      {peers.map((i) => {
        const [x, y] = points[i - 1];
        const off = !peers.some((j) => i !== j && connected(i, j));
        const ink = off ? '#a3381e' : '#155d50';
        return (
          <g transform={'translate(' + x + ' ' + y + ')'} key={i}>
            <rect
              x="-41"
              y="-25"
              width="82"
              height="50"
              rx="9"
              fill={off ? '#fff5ef' : '#effaf6'}
              stroke={ink}
            />
            <text textAnchor="middle" fontWeight="700" fontSize="14" fill={ink} y="-4">
              VM {i}
            </text>
            <text textAnchor="middle" fontSize="12" fill={ink} y="14">
              {off ? '격리' : owner === i ? '활성 워커' : '연결'}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function PartitionDrill() {
  const [round, select] = useState(0);
  const [phase, show] = useState(1);
  const c = report.cycles[round];
  const { target, minority, majority } = c;
  const state = c[phases[phase][0]];
  const { kafka, worker } = state;
  const cut = phase === 1;
  const paths = c.paths[Math.min(phase, 2)];
  const peersUp = state.apis.join('·');
  const s3 = minority.garagePut === 'timeout' ? '응답 시간 초과' : 'HTTP ' + minority.garagePut;
  const stats = [
    ['워커 세대', worker.generation + '세대'],
    ['Kafka 동기화 복제본', kafka.data.isr.length + ' / 3'],
    ['커밋 / 로그 끝', kafka.position.committed + ' / ' + kafka.position.end],
    ['S3 해시 일치', state.verifiedObjects + '개'],
  ];
  return (
    <section className="panel rehearsal partition-drill" aria-labelledby="partition-heading">
      <div className="panel-top">
        <h2 id="partition-heading">노드 사이의 통신만 끊기면</h2>
        <small>실험 기록 · {report.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        VM 세 대를 켜 둔 채 활성 워커가 있는 노드를 한 대씩 격리했습니다. 세 번 모두 연결된 두 대에서만 작업이
        확정됐고, 양쪽이 동시에 쓰기를 확정하는 스플릿 브레인은 관측되지 않았습니다. 최종 판정{' '}
        {fmt(report.cycles[report.cycles.length - 1].newWrite.events)}건을 대조했습니다.
      </p>
      <div className="node-rounds" role="group" aria-label="격리한 노드">
        {report.cycles.map(({ target: i }, j) => (
          <button
            key={i}
            aria-pressed={round === j}
            onClick={() => {
              select(j);
              show(1);
            }}
          >
            <span>{j + 1}차</span> VM {i}
          </button>
        ))}
      </div>
      <div className="node-steps" role="group" aria-label="네트워크 복구 단계">
        {phases.map(([key, label], j) => (
          <button
            key={key}
            aria-pressed={phase === j}
            data-loss={j === 1}
            aria-controls="partition-state"
            onClick={() => show(j)}
          >
            <i aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div aria-live="polite" id="partition-state">
        <div className="partition-map">
          <Network paths={paths} owner={worker.owner} />
          <div>
            <strong>
              활성 워커 VM {worker.owner} · 연결 {paths.reduce((a, b) => a + b, 0)} / 6방향
            </strong>
            {cut ? (
              <>
                <p>
                  <b>VM {target} 격리</b> · DB가 쓰기를 거부했고 작업 접수는 DB 연결 오류로 실패했습니다.
                  Kafka와 etcd에서 쓰기 확인 응답을 받지 못했습니다. Garage PUT은 {s3}였습니다.
                </p>
                <p>
                  <b>VM {peersUp} 연결</b> · 두 노드가 새 작업 2개를 완료했습니다. 판정{' '}
                  {fmt(state.events - c.before.events)}건을 추가했습니다. 두 번째 작업은 {c.submitAttempts[1]}
                  회 시도해 접수됐습니다.
                </p>
              </>
            ) : (
              <p>
                {
                  [
                    'VM ' +
                      target +
                      '에 작업과 소비 위치의 리더, etcd 리더와 활성 워커를 모았습니다. 모든 VM 사이에서 양방향 통신을 확인했습니다.',
                    '',
                    '세 노드가 재부팅 없이 다시 연결됐습니다. 분리 중 처리한 작업의 순서, 판정, 시각과 저장 파일을 대조했습니다.',
                    'VM ' +
                      target +
                      '에서 완료된 작업 ID를 다시 제출한 뒤 새 작업 하나를 보냈습니다. Kafka 로그는 한 건만 늘었고 복귀 전의 워커가 처리를 이어갔습니다.',
                  ][phase]
                }
              </p>
            )}
          </div>
        </div>
        <dl className="drill-facts">
          {stats.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <Integrity proof={state} />
      </div>
      <div className="partition-times">
        {[
          ['DB 쓰기 중단 확인', c.fencedMs],
          ['워커 인계 확인', c.successorObservedMs],
          ['첫 작업 완료', c.firstJobMs],
          ['재연결 후 전체 대조', c.reconciledMs],
        ].map(([title, ms]) => (
          <div key={title}>
            <small>{title}</small>
            <strong>{sec(Number(ms))}</strong>
          </div>
        ))}
      </div>
      <details className="partition-proof">
        <summary>VM {target}의 양쪽 쓰기와 복구 근거</summary>
        <p>
          차단 시간 {sec(c.partitionMs)} · 연결 복원 후 대조 완료까지 {sec(c.reconciledMs)} · VM 사이에서
          차단한 프레임 {fmt(c.drops.reduce((a, b) => a + b, 0))}개
        </p>
        <p>
          격리된 DB는 두 차례 오류 {minority.sqlErrors[0]}로 쓰기를 거부했습니다. 기존 Kafka 리더에 보낸
          쓰기는 {minority.brokerNoAck} 오류로 끝났습니다. 복구 후 로그를 처음부터 읽었고 추가 메시지는
          없었습니다.
        </p>
        <p>
          격리된 etcd 쓰기 결과는 {minority.etcdError}였습니다. 다수 쪽의 etcd 리더는 VM {majority.etcdLeader}
          였습니다. 복귀한 노드에서 다수 쪽 기록을 다시 읽었습니다. 격리 중 시도한 별도 쓰기는 세 노드의
          etcd와 Garage에 남지 않았습니다.
        </p>
        <p>
          한 호스트의 K3s VM 세 대를 사용했습니다. Garage 테이블과 블록 복구를 요청한 시간이 포함됩니다.
          단방향 단절이나 호스트 전체 장애는 실험 범위 밖입니다.
        </p>
      </details>
      <p className="drill-links">
        <a href={repo + '/tests/partition/README.md'}>실험 절차</a>
        <a href={repo + '/docs/evidence/fleet/partition/partition.json'}>노드별 측정값</a>
        <a href="https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52908053961">
          Actions 실행 기록
        </a>
      </p>
    </section>
  );
}
