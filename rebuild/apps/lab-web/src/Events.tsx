import { Fragment, useState } from 'react';
import { labels, reasons, type Outcome, type Run } from './model.ts';
import { save, csv, eventFile } from './export.ts';
import { Icon } from './Icon.tsx';

const explain = (run: Run, row: Outcome) => {
  const earlier = run.outcomes.slice(0, row.sequence - 1);
  const first = earlier.find((p) => p.eventId === row.eventId);
  const last = earlier.findLast((p) => p.sensorId === row.sensorId && p.status === 'SUCCESS');
  switch (row.reason) {
    case 'DUPLICATE_EVENT_ID':
      return (
        '같은 ID를 ' +
        first?.sequence +
        '번 입력에서 이미 사용했습니다. 측정값과 시각은 다시 검사하지 않습니다.'
      );
    case 'INVALID_TIMESTAMP':
      return '입력 시각을 날짜와 시간으로 읽을 수 없습니다. 이 센서의 마지막 성공 시각은 유지됩니다.';
    case 'OUT_OF_ORDER':
      return (
        '직전 성공 기록인 ' +
        last?.sequence +
        '번의 시각(' +
        last?.eventTime?.slice(11, 19) +
        ')보다 이른 입력입니다. 같은 시각은 허용됩니다.'
      );
    case 'OUT_OF_RANGE':
      return '측정값 ' + row.value + '은 허용 범위인 0에서 100 사이를 벗어났습니다.';
    case 'INVALID_INPUT':
      return '이벤트 ID, 센서 ID와 숫자 형식의 측정값이 필요합니다.';
    default:
      return '처음 등장한 ID입니다. 시각과 측정값이 유효해 이 센서의 마지막 성공 시각을 갱신했습니다.';
  }
};
export default function Events({
  run,
  filter,
  change,
}: {
  run: Run;
  filter: string;
  change: (s: string) => void;
}) {
  const [term, search] = useState('');
  const [reason, setReason] = useState('');
  const [sensor, setSensor] = useState('');
  const [limit, show] = useState(20);
  const [open, expand] = useState(0);
  const allReasons = [...new Set(run.outcomes.map((o) => o.reason))];
  const sensors = [...new Set(run.outcomes.map((o) => o.sensorId).filter((s): s is string => !!s))];
  const rows = run.outcomes.filter(
    (o) =>
      (!filter || o.status === filter) &&
      (!reason || reason === o.reason) &&
      (!sensor || sensor === o.sensorId) &&
      [o.eventId, o.sensorId].some((s) => s?.toLowerCase().includes(term.toLowerCase().trim())),
  );
  const exportRows = (format: 'csv' | 'json') => {
    const data = eventFile(
      run,
      {
        status: filter || 'ALL',
        query: term,
        reason: reason || null,
        ...(sensor ? { sensorId: sensor } : {}),
      },
      rows,
    );
    const name = 'lab-events-live-' + run.id + '.' + format;
    if (format === 'csv') save(name, csv(data), 'text/csv;charset=utf-8');
    else save(name, JSON.stringify(data, null, 2), 'application/json');
  };
  return (
    <section className="events panel" id="events">
      <div className="panel-top">
        <h2>
          <Icon name="rows" size={19} />
          이벤트 상세 <small>{rows.length.toLocaleString('ko')}건</small>
        </h2>
        <div className="filters">
          {['', ...Object.keys(labels)].map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                change(key);
                setReason('');
                show(20);
              }}
            >
              {labels[key] || '전체'}
            </button>
          ))}
        </div>
      </div>
      <div className="controls">
        <label>
          <Icon name="search" />
          <input
            type="search"
            aria-label="이벤트 또는 센서 ID"
            value={term}
            placeholder="이벤트 또는 센서 ID 검색"
            onChange={(e) => {
              search(e.target.value);
              show(20);
            }}
          />
        </label>
        <select
          aria-label="센서 선택"
          value={sensor}
          onChange={(e) => {
            setSensor(e.target.value);
            show(20);
          }}
        >
          <option value="">모든 센서</option>
          {sensors.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select
          aria-label="판정 사유"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            show(20);
          }}
        >
          <option value="">모든 사유</option>
          {allReasons
            .filter((r) => !filter || run.outcomes.some((o) => o.reason === r && o.status === filter))
            .map((r) => (
              <option key={r} value={r}>
                {reasons[r]}
              </option>
            ))}
        </select>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {['순번', '이벤트 ID', '센서', '입력 시각 (UTC)', '측정값', '판정', '사유', ''].map((s) => (
                <th key={s}>{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((row) => (
              <Fragment key={row.sequence}>
                <tr className="data" onClick={() => expand(open === row.sequence ? 0 : row.sequence)}>
                  <td>{String(row.sequence).padStart(2, '0')}</td>
                  <td>
                    <button aria-expanded={open === row.sequence}>{row.eventId}</button>
                  </td>
                  <td>{row.sensorId}</td>
                  <td>{row.eventTime?.endsWith('Z') ? row.eventTime.slice(11, 19) : row.eventTime}</td>
                  <td>{row.value?.toFixed(1) ?? '—'}</td>
                  <td>
                    <span className={'state ' + row.status}>
                      <i className={row.status} />
                      {labels[row.status]}
                    </span>
                  </td>
                  <td>{reasons[row.reason]}</td>
                  <td>
                    <Icon name={open === row.sequence ? 'down' : 'next'} size={15} />
                  </td>
                </tr>
                {open === row.sequence && (
                  <tr>
                    <td className="explain" colSpan={8}>
                      <strong>
                        #{row.sequence} · {row.eventTime} · {row.sensorId} · {row.value}
                      </strong>
                      <br />
                      <code>{row.reason}</code> {explain(run, row)}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="empty">
          조건에 맞는 입력이 없습니다.{' '}
          <button
            onClick={() => {
              search('');
              setReason('');
              setSensor('');
              change('');
            }}
          >
            필터 초기화
          </button>
        </p>
      )}
      {limit < rows.length && (
        <button className="more" onClick={() => show(limit + 50)}>
          다음 {Math.min(rows.length - limit, 50)}건 보기
        </button>
      )}
      <div className="row-export">
        검색 결과 {rows.length.toLocaleString('ko')}건 저장
        <button onClick={() => exportRows('csv')}>
          <Icon name="download" size={15} />
          CSV
        </button>
        <button onClick={() => exportRows('json')}>
          <Icon name="download" size={15} />
          이벤트 JSON
        </button>
      </div>
    </section>
  );
}
