import { useMemo, useState } from 'react';
import type { Outcome } from '../model.ts';
import { categories, compareEvents, filterGroups, type Filter } from './comparison.ts';

const pageSize = 20;

export function displayText(value: string | null) {
  return value === null || value === '' || value.trim() !== value || value === 'null'
    ? JSON.stringify(value)
    : value;
}

const states: Record<string, string> = {
  SUCCESS: '성공',
  FAILED: '실패',
  DUPLICATE: '중복',
  PENDING: '대기',
};
const fields = {
  eventId: '이벤트 ID',
  sensorId: '센서',
  eventTime: '시각',
  value: '측정값',
  status: '상태',
  reason: '사유',
};

export function Candidates({ rows, side }: { rows: Outcome[]; side: string }) {
  return (
    <div className="cmp-side">
      <b>{side}</b>
      {!rows.length && '미관측'}
      {rows.map((row, i) => (
        <div key={i} className="cmp-event">
          <div>
            {displayText(row.eventId)} · {displayText(row.sensorId)} · {String(row.value)}
          </div>
          <span>{displayText(row.eventTime)}</span>
          <div data-state={row.status}>
            {states[row.status]} · {row.reason}
          </div>
        </div>
      ))}
    </div>
  );
}

type Props = {
  a: Outcome[];
  b: Outcome[];
  busy: boolean;
  onReport?: (filter: Filter, query: string) => void;
};

export function EventDiff({ a, b, busy, onReport }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>(onReport ? 'changed' : 'all');
  const [limit, setLimit] = useState(pageSize);
  const groups = useMemo(() => compareEvents(a, b), [a, b]);
  const matches = filterGroups(groups, filter, query);
  return (
    <section className="cmp-box">
      <div className="cmp-head">
        <h3>입력 순서별 차이</h3>
        {onReport && (
          <button type="button" onClick={() => onReport(filter, query)} disabled={busy}>
            비교 보고서 저장
          </button>
        )}
      </div>
      {onReport ? (
        <p>같은 순번끼리 비교합니다. 보고서에는 전체 집계와 현재 조건에 맞는 모든 순번의 원문이 담깁니다.</p>
      ) : (
        <p>
          같은 순번끼리 비교합니다. 원래 검색 조건에 따라 한쪽만 보일 수 있습니다. 같은 순번이 반복되면 모든
          후보를 표시합니다.
        </p>
      )}
      <div className="cmp-controls">
        <input
          aria-label="이벤트 또는 센서 ID 검색"
          type="search"
          placeholder="이벤트 또는 센서 ID 검색"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(pageSize);
          }}
        />
        <select
          value={filter}
          aria-label="차이 분류"
          onChange={(e) => {
            setFilter(e.target.value as Filter);
            setLimit(pageSize);
          }}
        >
          {Object.entries(categories).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <span role="status">
          총 {groups.length}개 중 {matches.length}개
        </span>
      </div>
      {matches.slice(0, limit).map((group) => {
        const changed = [...(group.inputDiff ?? []), ...(group.decisionDiff ?? [])];
        return (
          <div className="cmp-row" key={group.sequence}>
            <div>
              <strong>
                #{group.sequence} · {categories[group.kind]}
              </strong>
              <span>{changed.map((key) => fields[key]).join(' · ')}</span>
            </div>
            <Candidates side="A" rows={group.a} />
            <Candidates side="B" rows={group.b} />
          </div>
        );
      })}
      {!matches.length && <p>조건에 맞는 순번이 없습니다.</p>}
      {matches.length > limit && <button onClick={() => setLimit(limit + pageSize)}>순번 더 보기</button>}
    </section>
  );
}
