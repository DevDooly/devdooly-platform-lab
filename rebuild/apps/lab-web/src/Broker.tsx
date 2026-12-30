import { useState } from 'react';
import combined from '../../../docs/evidence/combined-recovery.json';
import report from '../../../docs/evidence/kafka-recovery.json';
import './drills.css';

const repo = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild';
const { restart, coldRestore: restore } = report;
const seconds = (ms: number) => (ms / 1000).toFixed(3) + '초';
const stages = [
  [
    '브로커 중단',
    null,
    '브로커를 강제 종료한 뒤 새 작업을 접수했습니다. 워커가 전송을 재시도하는 동안 새 판정은 0건이었습니다. 브로커가 다시 켜지자 같은 워커가 작업을 마쳤습니다.',
  ],
  [
    '백업 직전',
    restore.beforeStop,
    '세 번째 작업이 DB에 판정을 쓴 직후 워커를 종료했습니다. Kafka에 처리를 확인해 주지 못해 메시지 한 건이 남았습니다. 쓰기를 멈춘 상태에서 세 저장소를 백업했습니다.',
  ],
  [
    '복원 직후',
    restore.beforeWorker,
    '원본 볼륨을 삭제하고 새 Kafka에 로그와 소비 위치를 복원했습니다. 워커를 띄우기 전에 브로커에서 직접 확인한 값입니다. DB와 객체도 새 환경에 복원했습니다.',
  ],
  [
    '재처리 완료',
    restore.afterWorker,
    '복원한 메시지 한 건을 다시 읽었습니다. Kafka에 새로 보낸 메시지 없이 소비 위치만 한 칸 옮겨졌습니다. DB의 기존 결과를 사용해 빠진 파일 두 개를 채웠습니다.',
  ],
] as const;

export default function Broker() {
  const [selected, setSelected] = useState(3);
  const [, position, explanation] = stages[selected];
  return (
    <section className="panel rehearsal" aria-labelledby="broker-title">
      <div className="panel-top">
        <h2 id="broker-title">Kafka 중단과 소비 위치 복원</h2>
        <small>단일 브로커 · {report.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        브로커를 다시 켠 경우와 저장 볼륨까지 교체한 경우를 시험했습니다. 각 단계에서 처리한 위치와 로그 끝의
        차이(lag)를 확인하세요.
      </p>
      <div className="drill-steps" role="group" aria-label="Kafka 복구 단계">
        {stages.map(([label, offset], i) => (
          <button
            key={label}
            type="button"
            aria-pressed={i === selected}
            aria-controls="broker-detail"
            data-incident={!offset}
            onClick={() => setSelected(i)}
          >
            <span>
              0{i + 1} · {offset ? 'lag ' + offset.lag : '측정 불가'}
            </span>
            <strong>{label}</strong>
            <small>
              {offset ? '커밋 ' + offset.committed + ' / 끝 ' + offset.end : restart.whileOffline.state}
            </small>
          </button>
        ))}
      </div>
      <div id="broker-detail" aria-live="polite">
        <p>{explanation}</p>
        {position ? (
          <dl className="drill-facts">
            <div>
              <dt>커밋 / 로그 끝</dt>
              <dd>
                {position.committed} / {position.end}
              </dd>
            </div>
            <div>
              <dt>남은 메시지</dt>
              <dd>{position.lag}건</dd>
            </div>
            <div>
              <dt>DB 판정</dt>
              <dd>{restore.events.toLocaleString('ko-KR')}건</dd>
            </div>
            <div>
              <dt>저장 객체</dt>
              <dd>{selected === 3 ? restore.verifiedObjects : restore.preservedObjects}개</dd>
            </div>
          </dl>
        ) : (
          <dl className="drill-facts">
            <div>
              <dt>워커</dt>
              <dd>{restart.whileOffline.state}</dd>
            </div>
            <div>
              <dt>멈춘 단계</dt>
              <dd>{restart.whileOffline.stage}</dd>
            </div>
            <div>
              <dt>새 작업의 판정</dt>
              <dd>{restart.whileOffline.persistedOutcomes}건</dd>
            </div>
            <div>
              <dt>남은 메시지</dt>
              <dd>측정 불가</dd>
            </div>
          </dl>
        )}
      </div>
      <p>
        브로커 재시작 요청부터 완료까지 {seconds(restart.recoveredAfterMs)}, 별도 복원 시험에서 워커를 시작한
        뒤 완료까지 {seconds(restore.resumedAfterMs)} 걸렸습니다. 백업과 환경 교체 시간은 제외했습니다.
      </p>
      <p className="drill-links">
        <a href={repo + '/tests/integration/KAFKA.md'}>두 실험 따라 하기</a>
        <a href={repo + '/docs/evidence/kafka-recovery.json'}>실측 JSON</a>
        <a href={repo + '/tests/integration/kafka-recovery.mjs'}>검증 코드</a>
      </p>
      <details className="broker-handoff">
        <summary>Kafka와 처리 워커가 함께 멈추면 어떻게 될까요?</summary>
        <p>
          세 번째 작업의 DB 커밋 직후 브로커를 강제 종료하고, 처리 중인 JVM도 종료했습니다. 미리 띄워 둔 대기
          워커가 DB 잠금을 얻었을 때 Kafka는 여전히 꺼져 있었습니다.
        </p>
        <dl className="drill-facts">
          <div>
            <dt>워커 세대</dt>
            <dd>
              {combined.originalGeneration} → {combined.finalGeneration}
            </dd>
          </div>
          <div>
            <dt>대기 워커 인계</dt>
            <dd>{combined.promotedAfterMs.toLocaleString('ko-KR')}ms</dd>
          </div>
          <div>
            <dt>Kafka 중단 중</dt>
            <dd>{combined.whileOffline.state}</dd>
          </div>
          <div>
            <dt>재기동 후 완료까지</dt>
            <dd>{seconds(combined.restartToReadyMs)}</dd>
          </div>
        </dl>
        <p>
          워커는 한 작업의 처리 권한을 유지하고 브로커를 기다렸습니다. 재기동 후 같은 워커가 기존 메시지를
          읽었습니다. 커밋 위치만 {combined.before.committed}에서 {combined.after.committed}으로 전진했고 로그
          끝은 {combined.after.end}에 머물렀습니다.
        </p>
        <p>
          브로커 종료 요청부터 복구 확인까지 {seconds(combined.crashToReadyMs)} 걸렸습니다. 판정{' '}
          {combined.events.toLocaleString('ko-KR')}건과 처리 시각이 같았고 기존 객체{' '}
          {combined.preservedObjects}개를 유지하고 누락된 두 개를 채웠습니다.
        </p>
        <p className="drill-links">
          <a href={repo + '/tests/integration/COMBINED.md'}>두 장애 함께 재현하기</a>
          <a href={repo + '/docs/evidence/combined-recovery.json'}>인계 실측 JSON</a>
        </p>
      </details>
    </section>
  );
}
