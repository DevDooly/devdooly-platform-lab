import { useState } from 'react';
import linux from '../../../../docs/evidence/intervals-linux.json';
import windows from '../../../../docs/evidence/intervals-windows.json';

const reports = [windows, linux];
const source = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild/';
const sizes = [64, 512, 4096];
const format = (n: number) =>
  n.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function Measurements() {
  const [host, setHost] = useState(0);
  const [shape, setShape] = useState('spread');
  const [size, setSize] = useState(4096);
  const report = reports[host];
  const { environment: env, settings } = report;
  const selected = report.results.filter((r) => r.size === size && r.shape === shape);
  const groups = size / 4;
  const time = shape === 'spread' ? 9 * groups : 9;
  const peak = shape === 'spread' ? 2 : 2 * groups;
  return (
    <section className="guide-panel measure" aria-labelledby="measure-title">
      <h3 id="measure-title">시간 구간을 합칠 때 입력 모양이 왜 중요할까?</h3>
      <p>
        장애 기록이 겹치면 지속 시간을 단순히 더할 수 없습니다. 합성 구간을 사용해 하나라도 장애가 있던 시간과
        최대 동시 건수를 계산했습니다. 이 실험은 센서 처리와 분리한 Java 예제입니다.
      </p>
      <div className="interval-figure">
        <div
          className="ticks"
          role="img"
          aria-label="네 구간은 0에서 4, 2에서 6, 6에서 8, 11에서 12 밀리초입니다."
        >
          {[
            [0, 4],
            [2, 6],
            [6, 8],
            [11, 12],
          ].map(([start, end]) => (
            <div key={start}>
              <i style={{ gridColumn: start + 1 + ' / ' + (end + 1) }} />
            </div>
          ))}
          <div className="scale">
            <span>0</span>
            <span>4</span>
            <span>8</span>
            <span>12 ms</span>
          </div>
        </div>
        <div>
          <b>한 묶음의 독립 기대값</b>
          <p>
            0~8ms와 11~12ms를 합치면 총 9ms입니다. 2~4ms에 최대 두 건이 겹칩니다. 한 구간이 끝나는 순간에
            시작하는 다음 구간은 겹치지 않습니다.
          </p>
        </div>
      </div>
      <div className="measure-controls">
        {reports.length > 1 && (
          <div role="group" aria-label="측정 환경">
            {reports.map((r, i) => (
              <button
                type="button"
                key={r.environment.os}
                onClick={() => setHost(i)}
                aria-pressed={host === i}
              >
                {r.environment.os}
              </button>
            ))}
          </div>
        )}
        <div role="group" aria-label="구간 배치">
          {['spread', 'stacked'].map((name, i) => (
            <button type="button" key={name} aria-pressed={shape === name} onClick={() => setShape(name)}>
              {i ? '같은 시각에 겹치기' : '시간순으로 잇기'}
            </button>
          ))}
        </div>
        <div role="group" aria-label="구간 수">
          {sizes.map((n) => (
            <button type="button" key={n} aria-pressed={size === n} onClick={() => setSize(n)}>
              {n.toLocaleString('ko-KR')}개
            </button>
          ))}
        </div>
      </div>
      <div className="measure-result" aria-live="polite">
        <p>
          {groups.toLocaleString('ko-KR')}묶음의 기대값은 총 <strong>{time.toLocaleString('ko-KR')}ms</strong>
          , 최대 <strong>{peak.toLocaleString('ko-KR')}건</strong>입니다. 두 구현 모두 이 값과 일치했습니다.
        </p>
        <dl>
          {selected.map((r) => (
            <div key={r.algorithm}>
              <dt>{r.algorithm === 'scan' ? '경계마다 전체 검사' : '시작·끝을 정렬해 한 번 순회'}</dt>
              <dd>
                {format(r.mean)} <span>± {format(r.error)} µs</span>
              </dd>
            </div>
          ))}
        </dl>
        <p>
          {shape === 'spread'
            ? '새 묶음을 이어 붙이면 서로 다른 경계가 늘어납니다. 첫 방식은 경계 사이마다 모든 구간을 다시 검사합니다.'
            : '같은 시각에 쌓으면 구간이 많아져도 서로 다른 경계는 늘지 않습니다. 첫 방식이 전체를 다시 검사하는 횟수도 고정됩니다.'}
        </p>
        <small>
          {env.os} · {env.cpu} · JDK {env.jdkVersion} · JMH {settings.jmhVersion} ·{' '}
          {report.recordedAt.slice(0, 10)} UTC
        </small>
        <small>
          입력 전체를 한 번 계산한 평균 ± JMH 오차입니다. JVM {settings.forks}개에서 각각{' '}
          {settings.warmupIterations}회 준비 후 {settings.measurementIterations}회 측정했습니다. 각 회차는
          1초입니다.
        </small>
      </div>
      <div className="guide-result">
        <a href={source + 'benchmarks/README.md'}>입력과 측정 방법 ↗</a>
        <a href={source + 'docs/evidence/intervals-' + env.os.toLowerCase() + '.json'}>반복 측정값 ↗</a>
      </div>
    </section>
  );
}
