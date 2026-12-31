import { useState, type SubmitEvent } from 'react';
import { Candidates, EventDiff } from './EventDiff.tsx';
import { readEventFile, selectRows, type EventFile, type SavedRow, type Selection } from './eventFile.ts';

function Origin({ file, side }: { file: EventFile; side: string }) {
  const { source, counts, filters } = file;
  return (
    <div className="cmp-box">
      <strong>
        {side} · {file.name}
      </strong>
      <span>
        v{file.schemaVersion} · {file.bytes.toLocaleString('ko-KR')} bytes · {source.mode} ·{' '}
        {JSON.stringify(source.runId)}
      </span>
      <span>
        관측 {source.observedAt ?? 'null'} · 기록 {source.capturedAt ?? 'null'}
      </span>
      <span>
        보고 입력 {counts.reportedInputCount} · 당시 조회 {counts.availableOutcomes} · 저장{' '}
        {counts.matchedOutcomes}
      </span>
      <span>원래 조건 · {JSON.stringify(filters)}</span>
    </div>
  );
}

const initial: Selection = { query: '', status: 'ALL', reason: null };
function Rows({ rows }: { rows: SavedRow[] }) {
  const [filters, setFilters] = useState(initial);
  const [limit, setLimit] = useState(20);
  const result = selectRows(rows, filters);
  function update(change: Partial<Selection>) {
    setLimit(20);
    setFilters({ ...filters, ...change });
  }
  const labels = { status: '상태', reason: '사유', sensorId: '센서' };
  return (
    <section className="cmp-box">
      <div className="cmp-head">
        <h3>저장된 이벤트</h3>
        <button
          onClick={() => {
            setFilters(initial);
            setLimit(20);
          }}
        >
          조건 초기화
        </button>
      </div>
      <div className="cmp-controls cmp-event-filters">
        <input
          type="search"
          aria-label="이벤트 또는 센서 ID 검색"
          placeholder="이벤트 또는 센서 ID 검색"
          value={filters.query}
          onChange={(e) => update({ query: e.target.value })}
        />
        {(['status', 'reason', 'sensorId'] as const).map((key) => {
          const values = [...new Set(rows.map((row) => row[key]))];
          const selected = values.findIndex((value) => value === filters[key]);
          return (
            <select
              key={key}
              aria-label={labels[key]}
              value={selected}
              onChange={(e) => update({ [key]: values[Number(e.target.value)] ?? initial[key] })}
            >
              <option value={-1}>전체 {labels[key]}</option>
              {values.map((v, i) => (
                <option key={i} value={i}>
                  {JSON.stringify(v)}
                </option>
              ))}
            </select>
          );
        })}
        <span role="status">
          저장 {rows.length}건 중 {result.length}건
        </span>
      </div>
      {result.slice(0, limit).map((row) => (
        <div className="cmp-row cmp-single" key={rows.indexOf(row)}>
          <strong>
            파일 {rows.indexOf(row) + 1}행 · 순번 #{row.sequence}
          </strong>
          <Candidates rows={[row]} side="A" />
        </div>
      ))}
      {result.length > limit && <button onClick={() => setLimit(limit + 20)}>20건 더 보기</button>}
    </section>
  );
}

export default function EventFiles({ busy, setBusy }: { busy: boolean; setBusy: (value: boolean) => void }) {
  const [loaded, setLoaded] = useState<{ a: EventFile; b?: EventFile; version: number }>();
  const [notice, setNotice] = useState('');

  async function open(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const second = data.get('b') as File;
    setBusy(true);
    setNotice('이벤트 파일을 확인하고 있습니다.');
    try {
      const a = await readEventFile(data.get('a') as File);
      const b = second.name ? await readEventFile(second) : undefined;
      setLoaded({ a, b, version: (loaded?.version ?? 0) + 1 });
      setNotice('');
    } catch {
      setNotice(
        '파일을 열 수 없습니다. v1·v2 형식, 크기, 저장 조건과 건수를 확인하세요.' +
          (loaded ? ' 이전 결과를 유지합니다.' : ''),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="cmp-offline" disabled={busy} aria-label="이벤트 파일 탐색">
      <form
        className="cmp-files"
        onSubmit={open}
        onReset={() => {
          setLoaded(undefined);
          setNotice('');
        }}
        onChange={() => setNotice(loaded ? '다시 열기 전까지 이전 결과를 표시합니다.' : '')}
      >
        <p>
          기존 검색 결과 JSON(v1·v2)을 브라우저에서만 읽습니다. A 한 개를 열거나 B를 추가해 비교하세요. 파일당
          UTF-8, 최대 8 MiB · 20,000건
        </p>
        <div className="cmp-controls">
          <label>
            A<input type="file" name="a" accept=".json,application/json" required />
          </label>
          <label>
            B (선택)
            <input type="file" name="b" accept=".json,application/json" />
          </label>
          <button type="submit">선택한 파일 열기</button>
          <button type="reset">비우기</button>
        </div>
        <span role="status">{notice}</span>
      </form>
      {loaded && (
        <>
          <div className="cmp-grid cmp-sources">
            <Origin side="A" file={loaded.a} />
            {loaded.b && <Origin side="B" file={loaded.b} />}
          </div>
          <p>
            출처와 시각은 파일에 적힌 값입니다. 저장된 행은 전체 실행의 일부일 수 있어 한쪽에 없는 순번은
            미관측으로 표시합니다.
          </p>
          {loaded.b ? (
            <EventDiff key={loaded.version} a={loaded.a.outcomes} b={loaded.b.outcomes} busy={busy} />
          ) : (
            <Rows key={loaded.version} rows={loaded.a.outcomes} />
          )}
        </>
      )}
    </fieldset>
  );
}
