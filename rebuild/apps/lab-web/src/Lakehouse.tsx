import { useState } from 'react';
import report from '../../../docs/evidence/lakehouse.json';
import './drills.css';
import './lakehouse.css';

const repo = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild';
const { compaction, history, expiration, rowsCompared, baseline } = report;
const phases = [
  {
    name: '첫 12행',
    rows: rowsCompared.trinoBaseline,
    snapshot: history[1],
    files: compaction.before.slice(0, 2),
    note: '기준 입력 12건을 6건씩 두 번 저장했습니다. 이후 작업까지 모두 적재한 뒤에도 Trino에서 이 시점을 지정해 12건만 읽을 수 있었습니다.',
  },
  {
    name: '병합 전',
    rows: rowsCompared.trinoBefore,
    snapshot: history[3],
    files: compaction.before,
    note: '교정 입력 12건과 확장 입력 1,000건을 추가했습니다. 기준 입력의 두 파일만 병합 대상으로 골랐습니다.',
  },
  {
    name: '병합 후',
    rows: rowsCompared.trinoAfter,
    snapshot: history[4],
    files: compaction.after,
    note: '기준 입력이 파일 하나로 합쳐졌습니다. 다른 두 파일은 이전 스냅샷과 공유합니다. 새 파일을 쓰더라도 과거 시점 조회에 필요한 파일은 아직 남아 있습니다.',
  },
  {
    name: '만료 후',
    rows: rowsCompared.trinoAfterExpiration,
    snapshot: expiration.remaining[0],
    files: compaction.after,
    note: '이전 스냅샷 네 개를 만료시켰습니다. 더 이상 쓰지 않는 파일 두 개만 사라졌고, 공유 파일 두 개를 포함한 현재 파일 세 개의 실제 존재와 내용을 확인했습니다.',
  },
];
const number = (count: number) => count.toLocaleString('ko-KR');

export default function Lakehouse() {
  const [selected, select] = useState(3);
  const phase = phases[selected];
  return (
    <div className="platform lake">
      <section aria-labelledby="lake-engine" className="panel rehearsal">
        <div className="panel-top">
          <h2 id="lake-engine">Java와 Spark의 판정 대조</h2>
          <small>로컬 Docker 실험 · {report.recordedAt.slice(0, 10)} UTC</small>
        </div>
        <p>
          같은 원본을 Java와 Spark SQL로 각각 검사했습니다. 실행 ID와 순번을 기준으로 원본 네 항목, 상태와
          사유를 한 행씩 맞춰 봤습니다.
        </p>
        <dl className="drill-facts">
          <div>
            <dt>세 실행의 일치 행</dt>
            <dd>
              {number(rowsCompared.spark)} / {number(rowsCompared.spark)}
            </dd>
          </div>
          <div>
            <dt>기준 입력 · 성공</dt>
            <dd>{baseline.SUCCESS}건</dd>
          </div>
          <div>
            <dt>기준 입력 · 실패</dt>
            <dd>{baseline.FAILED}건</dd>
          </div>
          <div>
            <dt>기준 입력 · 중복</dt>
            <dd>{baseline.DUPLICATE}건</dd>
          </div>
        </dl>
        <p>
          두 엔진이 서로의 판정을 참조하지 않습니다. 첫 12건은 코드와 별도로 적어 둔 예상 결과와도
          대조했습니다.
        </p>
      </section>
      <section className="panel rehearsal" aria-labelledby="lake-files">
        <div className="panel-top">
          <h2 id="lake-files">Iceberg 파일이 줄어도 행은 남을까?</h2>
          <small>
            Spark {report.spark} · Iceberg 1.12.0 · Trino {report.trino}
          </small>
        </div>
        <p>
          단계를 선택하면 당시의 스냅샷이 참조한 파일과 Trino가 읽은 행 수를 볼 수 있습니다. 아래 각 칸은
          데이터 파일 한 개입니다.
        </p>
        <div className="drill-steps" role="group" aria-label="Iceberg 조회 시점">
          {phases.map((step, i) => (
            <button
              key={step.name}
              type="button"
              aria-pressed={i === selected}
              aria-controls="lake-detail"
              onClick={() => select(i)}
            >
              <span>
                0{i + 1} · 파일 {step.files.length}개
              </span>
              <strong>{step.name}</strong>
              <small>Trino {number(step.rows)}행</small>
            </button>
          ))}
        </div>
        <div aria-live="polite" id="lake-detail">
          <div className="lake-files">
            {phase.files.map((rows, i) => {
              const shared = i >= phase.files.length - 2 && selected > 0;
              const label = !shared ? '기준 입력' : rows === 1000 ? '확장 입력' : '교정 입력';
              return (
                <div key={i} className={shared ? 'shared' : 'baseline'}>
                  <small>{label}</small>
                  <strong>{number(rows)}행</strong>
                  <span>{shared ? '병합 제외' : selected < 2 ? '병합 대상' : '병합 결과'}</span>
                </div>
              );
            })}
          </div>
          <p>{phase.note}</p>
          <p className="lake-version">
            <span>조회한 스냅샷</span> <code>{phase.snapshot}</code>
            <b>Trino {number(phase.rows)}행</b>
          </p>
        </div>
        <p>실험이 끝난 뒤 전용 저장소를 정리했습니다. 스냅샷 ID는 당시 조회 기록입니다.</p>
        <p className="drill-links">
          <a href={repo + '/tests/lakehouse/README.md'}>실험 따라 하기</a>
          <a href={repo + '/tests/lakehouse/classify.sql'}>판정 SQL</a>
          <a href={repo + '/docs/evidence/lakehouse.json'}>실측 JSON</a>
        </p>
      </section>
    </div>
  );
}
