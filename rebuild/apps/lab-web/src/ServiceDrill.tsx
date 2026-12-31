import Integrity from './Integrity.tsx';
import { useState } from 'react';
import report from '../../../docs/evidence/fleet/k3s-service/service.json';
import { repo } from './KafkaCluster.tsx';
import './drills.css';
import './node-drill.css';
import './service-drill.css';

const stages = [
  ['before', '종료 전'],
  ['during', '노드 중단'],
  ['recovered', '데이터 복구'],
  ['newWrite', '다시 접수'],
] as const;
const final = report.cycles[report.cycles.length - 1].newWrite;
const sec = (n: number) => (n / 1000).toFixed(3) + '초';

export default function ServiceDrill() {
  const [round, pick] = useState(0);
  const [phase, show] = useState(1);
  const cycle = report.cycles[round];
  const { target, client, node, during, before } = cycle;
  const state = cycle[stages[phase][0]];
  const { storage, kafka, worker, apis } = state;
  const notes = [
    target +
      '번 VM이 작업을 담당했습니다. etcd와 두 Kafka 토픽의 리더도 이곳에 모은 다음 VM을 강제 종료했습니다.',
    during.worker.owner +
      '번 워커가 인계했습니다. 두 노드에서 새 작업 2건을 접수해 판정 ' +
      (during.events - before.events).toLocaleString('ko-KR') +
      '건과 객체 6개를 추가했습니다.',
    '같은 디스크로 부팅한 뒤 세 API와 DB, S3에서 중단 중 처리한 결과를 대조했습니다. Kafka의 두 토픽도 복제본 세 개가 모두 따라잡았습니다.',
    '돌아온 ' +
      target +
      '번 VM에서 작업을 접수했습니다. ' +
      worker.owner +
      '번 워커가 같은 세대를 유지하며 결과를 저장했습니다.',
  ];
  const facts = [
    ['API 응답', apis.length + '대'],
    ['Galera 동기화', storage.synced.length + '대'],
    ['Garage 연결', storage.garageUp.length + '대'],
    ['Kafka ISR', kafka.data.isr.length + ' / 3'],
    ['작업 완료', state.records + '건'],
    ['커밋 / 로그 끝', kafka.position.committed + ' / ' + kafka.position.end],
    ['S3 해시 일치', state.verifiedObjects + '개'],
    ['Kafka 미처리', kafka.position.lag + '건'],
  ];
  return (
    <section className="panel rehearsal service-drill" aria-labelledby="service-title">
      <div className="panel-top">
        <h2 id="service-title">활성 워커가 있는 노드를 끄면</h2>
        <small>실험 기록 · {report.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        한 호스트의 K3s VM 세 대에 API, 워커, MariaDB, Garage, Kafka 브로커와 KRaft 컨트롤러를 한 세트씩
        배치했습니다. 활성 워커가 있는 VM을 한 대씩 껐습니다. 마지막 작업까지 판정{' '}
        {final.events.toLocaleString('ko-KR')}건과 객체 {final.verifiedObjects}개를 대조했습니다.
      </p>
      <div className="node-rounds" role="group" aria-label="서비스 장애 실험 선택">
        {report.cycles.map((c, i) => (
          <button
            type="button"
            key={c.target}
            aria-pressed={i === round}
            onClick={() => {
              pick(i);
              show(1);
            }}
          >
            <span>{i + 1}회</span> VM {c.target}
          </button>
        ))}
      </div>
      <div className="node-steps" role="group" aria-label="서비스 복구 단계">
        {stages.map(([key, label], i) => (
          <button
            type="button"
            key={key}
            data-loss={i === 1}
            aria-pressed={phase === i}
            onClick={() => show(i)}
          >
            <i aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        <div className="service-owner">
          <b>
            활성 워커 {worker.owner}번 · {worker.generation}세대
          </b>
          <span>{phase === 1 ? 'VM ' + target + ' 전원 꺼짐' : 'VM 3대 가동'}</span>
        </div>
        <p>{notes[phase]}</p>
        <dl className="drill-facts">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <Integrity proof={state} />
      </div>
      <div className="service-times">
        <div>
          <small>종료 → 인계 확인</small>
          <strong>{sec(cycle.promotionObservedMs)}</strong>
        </div>
        <div>
          <small>종료 → 첫 작업 완료</small>
          <strong>{sec(cycle.firstJobMs)}</strong>
        </div>
        <div>
          <small>전원 중단 시간</small>
          <strong>{sec(node.offThroughBothJobsMs)}</strong>
        </div>
        <div>
          <small>재부팅 → 전체 대조</small>
          <strong>{sec(cycle.restoredMs)}</strong>
        </div>
      </div>
      <p>
        작업 제출은 종료 직후 {cycle.submitAttempts[0]}회, 단절 확인 후 {cycle.submitAttempts[1]}회, 복귀 후{' '}
        {cycle.submitAttempts[2]}회 시도했습니다.
      </p>
      <p>
        작업 목록 조회는 꺼진 VM에서 시작해 접속에 실패하면 다음 주소로 전환했습니다. 조회마다 약 12초의
        재시도 시간을 뒀습니다. 개별 접속 시도 {client.failedAttempts}회가 실패했습니다. 최종적으로 조회{' '}
        {client.successful}건이 성공하고 {client.failed}건이 실패했습니다. 중단 중 성공 응답이 없던 가장 긴
        구간은 {sec(client.maxGapMs)}였습니다.
      </p>
      <p className="drill-links">
        <a href={repo + '/tests/service/README.md'}>재현 절차</a>{' '}
        <a href={repo + '/docs/evidence/fleet/k3s-service/service.json'}>측정값</a>{' '}
        <a href="https://github.com/DevDooly/devdooly-platform-lab/actions/runs/52891438515">실행 기록</a>
      </p>
    </section>
  );
}
