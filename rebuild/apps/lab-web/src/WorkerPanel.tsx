import { useEffect, useState } from 'react';
import { recorded as staticPage } from './model.ts';
import {
  freshness,
  pollWorker,
  stages,
  states,
  workerLabel,
  type Observation,
  type WorkerRead,
} from './worker.ts';
import Recovery from './Recovery.tsx';
import './worker.css';

const stamp = (time: string | number) => new Date(time).toLocaleString('ko-KR', { hour12: false });
const admission = { QUEUED: '차례 대기', ACTIVE: '슬롯 점유', RELEASED: '슬롯 해제' };
const dispatch = { PENDING: '커밋 대기', COMMITTED: '커밋 완료' };
const exported = { WAITING: '판정 대기', PENDING: '검증 대기', EXPORTED: '저장 확인' };

function Age({ at, now }: { at: string | null; now: number }) {
  if (!at) return <>미관측</>;
  const state = freshness(at, now);
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  return (
    <span data-age={state}>
      {state === 'clock' ? '시계 확인 필요' : seconds.toLocaleString('ko-KR') + '초 전'}
      {state === 'expired' && ' · 만료'}
    </span>
  );
}

function Progress({ data, now }: { data: Observation; now: number }) {
  return (
    <>
      <dl className="worker-stats">
        <div>
          <dt>마지막 처리 단계</dt>
          <dd>{stages[data.stage]}</dd>
          <small>
            {data.state} / {data.stage} · 세대 {data.generation}
          </small>
        </div>
        <div>
          <dt>생존 신호 · heartbeat</dt>
          <dd>
            <Age at={data.heartbeatAt} now={now} />
          </dd>
          <small>{data.heartbeatAt ? stamp(data.heartbeatAt) : '아직 기록 없음'}</small>
        </div>
        <div>
          <dt>Kafka lag</dt>
          <dd>{data.lag === null ? '미관측' : data.lag.toLocaleString('ko-KR') + '건'}</dd>
          <small>
            {data.lagObservedAt ? (
              <>
                {stamp(data.lagObservedAt)} · <Age at={data.lagObservedAt} now={now} />
              </>
            ) : (
              '아직 기록 없음'
            )}
          </small>
        </div>
      </dl>
      <p>신호와 lag는 각각 30초가 지나면 만료됩니다. lag가 0이어도 파일 검증은 남아 있을 수 있습니다.</p>
      {data.items.length ? (
        <table aria-label="워커 작업별 접수, 메시지 전달과 파일 저장">
          <thead>
            <tr>
              <th>작업 ID · 접수 시각</th>
              <th>접수</th>
              <th>전달 · dispatch</th>
              <th>저장 · export</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((job) => (
              <tr key={job.id}>
                <th scope="row">
                  {job.id}
                  <small>{stamp(job.submittedAt)}</small>
                </th>
                <td data-label="접수">{admission[job.admission]}</td>
                <td data-label="전달">{dispatch[job.dispatch]}</td>
                <td data-label="저장">{exported[job.exportStatus]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>아직 접수된 작업이 없습니다.</p>
      )}
    </>
  );
}

export default function WorkerPanel() {
  const [read, show] = useState<WorkerRead>({});
  const [now, tick] = useState(Date.now);

  useEffect(() => {
    if (staticPage) return;
    const controller = new AbortController();
    let previous: WorkerRead = {};
    let pending = false;
    async function update() {
      if (pending) return;
      pending = true;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]);
      previous = await pollWorker(previous, signal);
      if (!controller.signal.aborted) {
        show(previous);
        tick(Date.now());
      }
      pending = false;
    }
    void update();
    const timer = window.setInterval(update, 5000);
    const clock = window.setInterval(() => tick(Date.now()), 1000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.clearInterval(clock);
    };
  }, []);

  const { data, receivedAt, failedAt } = read;
  const label = staticPage ? '정적 게시본' : workerLabel(read, now);
  const live = data?.enabled && label === states[data.state] && ['IDLE', 'WORKING'].includes(data.state);
  return (
    <section className="panel worker">
      <div className="panel-top">
        <h2>
          상시 워커{' '}
          <span role="status" data-live={!!live}>
            {label}
          </span>
        </h2>
        {!staticPage && (
          <small>5초마다 조회{receivedAt !== undefined && ' · 마지막 정상 수신 ' + stamp(receivedAt)}</small>
        )}
      </div>
      {staticPage && <Recovery />}
      {failedAt !== undefined && (
        <p className="worker-error">
          {stamp(failedAt)} 조회 실패 ·{' '}
          {data ? '마지막 정상 응답을 표시합니다.' : '다음 조회에서 다시 확인합니다.'}
        </p>
      )}
      {data && !data.enabled && (
        <p>이 환경에서는 앱이 시작될 때 한 번 처리합니다. 상시 워커는 사용하지 않습니다.</p>
      )}
      {data?.enabled && (
        <>
          <p>서버 관측 {stamp(data.observedAt)} · API와 별도로 실행하는 워커의 기록입니다.</p>
          <Progress data={data} now={now} />
        </>
      )}
    </section>
  );
}
