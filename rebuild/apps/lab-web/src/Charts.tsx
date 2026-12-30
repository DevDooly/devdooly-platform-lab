import { useState } from 'react';
import { Icon } from './Icon.tsx';
import { labels, type Run } from './model.ts';

export function Distribution({ run, select }: { run: Run; select: (s: string) => void }) {
  const data = [
    ['SUCCESS', run.successCount, '#0aab89'],
    ['FAILED', run.failureCount, '#ed755e'],
    ['DUPLICATE', run.duplicateCount, '#efa938'],
  ] as const;
  let angle = 0;
  return (
    <section className="panel distribution">
      <h2>
        <Icon name="circle" size={19} />
        판정 분포
      </h2>
      <div className="breakdown">
        <div className="ring">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            {data.map(([key, count, color]) => {
              const part = (count * 100) / run.inputCount;
              const width = Math.max(0, part - (part === 100 ? 0 : 0.8));
              const start = angle;
              angle += part;
              return (
                <circle
                  key={key}
                  cx="60"
                  cy="60"
                  r="51"
                  fill="none"
                  stroke={color}
                  strokeWidth="13"
                  pathLength="100"
                  strokeDasharray={width + ' ' + (100 - width)}
                  strokeDashoffset={-start}
                />
              );
            })}
          </svg>
          <div>
            전체 입력<strong>{run.inputCount.toLocaleString('ko')}</strong>
          </div>
        </div>
        <div className="key-list">
          {data.map(([key, count]) => (
            <button key={key} onClick={() => select(key)} title={labels[key] + ' 이벤트 보기'}>
              <i className={key} />
              {labels[key]}
              <b>{count}</b>
              <span>{((100 * count) / run.inputCount).toFixed(1)}%</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

const ink = ['#079879', '#6075dc'];
export function Plot({ run }: { run: Run }) {
  const all = [...new Set(run.series.map((p) => p.sensorId))];
  const [selected, setSelected] = useState(all[0]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [focus, setFocus] = useState<number>();
  const sensors = all.length > 2 ? [selected] : all;
  const points = run.series.filter((p) => sensors.includes(p.sensorId));
  const times = [...new Set(points.map((p) => p.eventTime))].sort();
  const max = Math.max(...points.map((p) => p.value));
  const min = Math.min(...points.map((p) => p.value));
  const step = Math.max(1, Math.ceil((max - min + 1) / 4));
  const lo = Math.floor((max + min) / 2 - step * 2);
  const start = Date.parse(times[0]);
  const duration = Date.parse(times.at(-1)!) - start;
  const ticks = duration % 60000 === 0 ? 3 : 4;
  const x = (index: number) => (duration ? (100 * (Date.parse(times[index]) - start)) / duration : 50);
  const y = (value: number) => 100 - ((value - lo) / (step * 4)) * 100;
  return (
    <section className="panel plot">
      <div className="panel-top">
        <h2>
          <Icon name="chart" size={20} />
          센서 측정값
        </h2>
        <div className="legend">
          {all.length > 2 ? (
            <select aria-label="그래프 센서" value={selected} onChange={(e) => setSelected(e.target.value)}>
              {all.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          ) : (
            sensors.map((sensor, i) => (
              <button
                key={sensor}
                aria-pressed={!hidden.includes(sensor)}
                onClick={() => setHidden(hidden.includes(sensor) ? [] : [sensor])}
              >
                <i style={{ background: ink[i] }} />
                {sensor}
              </button>
            ))
          )}
        </div>
      </div>
      <div
        className="canvas"
        onPointerLeave={() => setFocus(undefined)}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const at = (100 * (event.clientX - box.left)) / box.width;
          setFocus(
            times.reduce((best, _, i) => (Math.abs(x(i) - at) < Math.abs(x(best) - at) ? i : best), 0),
          );
        }}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="gridline" style={{ bottom: i * 25 + '%' }}>
            <span>{lo + step * i}</span>
          </div>
        ))}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const ratio = i / ticks;
          const time = new Date(start + duration * ratio).toISOString();
          return (
            <span className="time" key={i} style={{ left: ratio * 100 + '%' }}>
              {time.slice(11, 19)}
            </span>
          );
        })}
        {sensors.map((sensor, i) => {
          if (hidden.includes(sensor)) return null;
          const coords = points
            .filter((p) => p.sensorId === sensor)
            .map((p) => ({
              x: x(times.indexOf(p.eventTime)),
              y: y(p.value),
              value: p.value,
              t: p.eventTime,
            }));
          const path = coords.map((p) => p.x + ',' + p.y).join(' ');
          return (
            <div key={sensor}>
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id={'tone' + i} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={ink[i]} stopOpacity=".13" />
                    <stop offset="1" stopColor={ink[i]} stopOpacity=".01" />
                  </linearGradient>
                </defs>
                <polygon
                  points={coords[0].x + ',100 ' + path + ' ' + coords.at(-1)!.x + ',100'}
                  fill={'url(#tone' + i + ')'}
                />
                <polyline
                  points={path}
                  vectorEffect="non-scaling-stroke"
                  stroke={ink[i]}
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                  fill="none"
                />
              </svg>
              {coords.map((p, n) => (
                <button
                  key={n}
                  className="point"
                  onFocus={() => setFocus(times.indexOf(p.t))}
                  onBlur={() => setFocus(undefined)}
                  onClick={() => setFocus(times.indexOf(p.t))}
                  aria-label={sensor + ' ' + p.t + ' ' + p.value}
                  style={{ left: p.x + '%', top: p.y + '%', borderColor: ink[i] }}
                />
              ))}
            </div>
          );
        })}
        {focus !== undefined && (
          <div className="tip" style={{ left: 'clamp(0px, calc(' + x(focus) + '% - 68px), 100% - 136px)' }}>
            <b>{times[focus]?.slice(11, 19)} UTC</b>
            {points
              .filter((p) => p.eventTime === times[focus] && !hidden.includes(p.sensorId))
              .map((p, i) => (
                <div key={i}>
                  {p.sensorId} <strong>{p.value.toFixed(1)}</strong>
                </div>
              ))}
          </div>
        )}
      </div>
      <p className="note">성공한 측정값만 표시 · UTC</p>
    </section>
  );
}
