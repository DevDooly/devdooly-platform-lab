import { useMemo, useState } from 'react';
import type { SubmitEvent } from 'react';
import { validateRun, type Run } from '../model.ts';
import { EventDiff, displayText } from './EventDiff.tsx';
import EventFiles from './EventFiles.tsx';
import {
  compareSensors,
  comparisonReport,
  metrics,
  readRun,
  type Counts,
  type Metric,
} from './comparison.ts';
import './compare.css';

type Pair = [Run, Run];
const pageSize = 20;
const signed = (n: number) => (n > 0 ? '+' : '') + n;
const rate = (n: number, total: number) => (total ? (100 * n) / total : null);

function Measure({ a, b, metric }: { a: Counts | null; b: Counts | null; metric: Metric }) {
  const showRate = metric === 'failureCount' || metric === 'successCount';
  const ratio = (side: Counts | null) => (side && showRate ? rate(side[metric], side.inputCount) : null);
  const x = ratio(a),
    y = ratio(b);
  const cell = (side: Counts | null, percent: number | null) =>
    side ? (
      <>
        {side[metric]}
        {percent !== null && <small>{percent.toFixed(1)}%</small>}
      </>
    ) : (
      '미관측'
    );
  return (
    <>
      <td>{cell(a, x)}</td>
      <td>{cell(b, y)}</td>
      <td>
        {a && b ? signed(b[metric] - a[metric]) : '—'}
        {x !== null && y !== null && <small>{signed(Number((y - x).toFixed(1)))}%p</small>}
      </td>
    </>
  );
}

function RunTables({ a, b }: { a: Run; b: Run }) {
  const sensors = useMemo(() => compareSensors(a.outcomes, b.outcomes), [a, b]);
  const [metric, setMetric] = useState<Metric>('failureCount');
  const [limit, setLimit] = useState(pageSize);
  const headings = (
    <>
      <th scope="col">A</th>
      <th scope="col">B</th>
      <th scope="col">B − A</th>
    </>
  );
  return (
    <div className="cmp-grid">
      <section className="cmp-box">
        <div className="cmp-head">
          <h3>전체 건수</h3>
          <span>비율은 전체 입력 기준</span>
        </div>
        <table aria-label="전체 건수와 입력 대비 성공 및 실패 비율">
          <thead>
            <tr>
              <th scope="col">항목</th>
              {headings}
            </tr>
          </thead>
          <tbody>
            {(Object.keys(metrics) as Metric[]).map((key) => (
              <tr key={key}>
                <th scope="row">{metrics[key]}</th>
                <Measure a={a} b={b} metric={key} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="cmp-box">
        <div className="cmp-head">
          <h3>센서별 건수</h3>
          <select
            value={metric}
            aria-label="센서별 비교 항목"
            onChange={(e) => setMetric(e.target.value as Metric)}
          >
            {(Object.keys(metrics) as Metric[]).map((key) => (
              <option key={key} value={key}>
                {metrics[key]}
              </option>
            ))}
          </select>
        </div>
        <table aria-label={`센서별 ${metrics[metric]} 건수`}>
          <thead>
            <tr>
              <th scope="col">센서 ID</th>
              {headings}
            </tr>
          </thead>
          <tbody>
            {sensors.slice(0, limit).map((sensor) => (
              <tr key={JSON.stringify(sensor.sensorId)}>
                <th scope="row" className="cmp-id">
                  {displayText(sensor.sensorId)}
                </th>
                <Measure a={sensor.a} b={sensor.b} metric={metric} />
              </tr>
            ))}
          </tbody>
        </table>
        {sensors.length > limit && <button onClick={() => setLimit(limit + pageSize)}>센서 더 보기</button>}
        <p>
          각 센서의 관측 건수를 기준으로 비율을 계산합니다. 한쪽에만 기록된 센서는 차이를 계산하지 않습니다.
        </p>
      </section>
    </div>
  );
}

function saveReport(report: unknown) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'devdooly-comparison.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Results({ pair: [a, b], source, busy }: { pair: Pair; source: string; busy: boolean }) {
  return (
    <>
      <div className="cmp-grid cmp-sources">
        {[a, b].map((run, i) => (
          <div key={i}>
            <strong>
              {i === 0 ? 'A' : 'B'} · {run.id}
            </strong>
            <span>
              {source} · {run.observedAt}
            </span>
          </div>
        ))}
      </div>
      <RunTables a={a} b={b} />
      <EventDiff
        a={a.outcomes}
        b={b.outcomes}
        busy={busy}
        onReport={(filter, query) => saveReport(comparisonReport(a, b, source, filter, query))}
      />
    </>
  );
}

export default function Compare({ runs, source = '실행 목록' }: { runs: Run[]; source?: string }) {
  const [mode, setMode] = useState<'list' | 'files' | 'events'>('list');
  const [ids, setIds] = useState<string[]>([]);
  const [saved, setSaved] = useState<Pair>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [revision, setRevision] = useState(0);

  const a =
    runs.find((run) => run.id === ids[0]) ?? runs.find((run) => run.id === 'synthetic-v1-seed-42') ?? runs[0];
  const others = runs.filter((run) => run.id !== a?.id);
  const b = others.find((run) => run.id === ids[1]) ?? others.find((run) => run.seed === 43) ?? others[0];
  const files = mode === 'files' || !a || !b;
  const pair: Pair | undefined = files ? saved : [a, b];

  async function load(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage('파일을 확인하고 있습니다.');
    try {
      const result = await Promise.all(['a', 'b'].map((key) => readRun(form.get(key) as File, validateRun)));
      const [first, second] = result;
      if (!first || !second) throw new Error('missing');
      setSaved([first, second]);
      setRevision((n) => n + 1);
      setMessage('');
    } catch {
      setMessage(
        '두 파일을 불러오지 못했습니다. 실행 상세 JSON 형식과 크기를 확인하세요.' +
          (saved ? ' 이전 비교를 유지합니다.' : ''),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="compare">
      <div className="cmp-head">
        <h3>두 실행 비교</h3>
        <div className="cmp-switch">
          <button
            aria-pressed={!files && mode === 'list'}
            disabled={busy || !a || !b}
            onClick={() => setMode('list')}
          >
            실행 목록
          </button>
          <button aria-pressed={files && mode !== 'events'} disabled={busy} onClick={() => setMode('files')}>
            저장한 JSON
          </button>
          <button aria-pressed={mode === 'events'} disabled={busy} onClick={() => setMode('events')}>
            이벤트 파일
          </button>
        </div>
      </div>
      {mode === 'events' ? (
        <EventFiles busy={busy} setBusy={setBusy} />
      ) : files ? (
        <form
          className="cmp-files"
          onSubmit={load}
          onChange={() => {
            setMode('files');
            setMessage(saved ? '파일 비교를 누르기 전까지 이전 비교를 표시합니다.' : '');
          }}
        >
          <p>실행 상세 JSON 두 개를 이 브라우저에서만 읽습니다. 파일당 UTF-8, 최대 8 MiB · 20,000건</p>
          <div className="cmp-controls">
            {['a', 'b'].map((key) => (
              <label key={key}>
                {key.toUpperCase()}
                <input type="file" disabled={busy} accept=".json,application/json" required name={key} />
              </label>
            ))}
            <button type="submit" disabled={busy}>
              파일 비교
            </button>
          </div>
          <span role="status">{message}</span>
        </form>
      ) : (
        <div className="cmp-grid">
          {[a, b].map((run, i) => (
            <label key={i}>
              {i ? 'B' : 'A'}
              <select
                value={run.id}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id === (i ? a.id : b.id)) setIds([b.id, a.id]);
                  else setIds(i ? [a.id, id] : [id, b.id]);
                }}
              >
                {runs.map((item) => (
                  <option value={item.id} key={item.id}>
                    Seed {item.seed} · {item.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {mode !== 'events' && pair && (
        <Results
          key={JSON.stringify([files, revision, pair[0].id, pair[1].id])}
          pair={pair}
          source={files ? '로컬 파일 기록' : source}
          busy={busy}
        />
      )}
    </div>
  );
}
