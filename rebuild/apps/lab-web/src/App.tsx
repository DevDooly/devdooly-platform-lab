import { useEffect, useState } from 'react';
import { save } from './export.ts';
import { Icon } from './Icon.tsx';
import { base, capturedAt, load, recorded, runLabel, type Run, type Snapshot } from './model.ts';
import { Distribution, Plot } from './Charts.tsx';
import Signal from './Signal.tsx';
import Events from './Events.tsx';
import Platform, { stamp } from './Platform.tsx';
import Compare from './compare/Compare.tsx';
import Guide from './guide/Guide.tsx';
import Lakehouse from './Lakehouse.tsx';

const repo = 'https://github.com/DevDooly/devdooly-platform-lab';
const pages: Record<string, string> = {
  lab: '실험실',
  compare: '실행 비교',
  platform: '플랫폼',
  analysis: '분석',
  guide: '기술 노트',
};

function download(run: Run) {
  const document = recorded ? { ...run, source: { mode: 'recorded', capturedAt } } : run;
  save(run.id + '.json', JSON.stringify(document), 'application/json');
}

function Lab({ runs, run, select }: { runs: Run[]; run: Run; select: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const [revision, reset] = useState(0);
  return (
    <>
      <div className="hero">
        <Signal />
        <div className="copy">
          <div className="kicker">
            <span /> SYNTHETIC DATA <b>/</b> SEED {run.seed}
          </div>
          <h1>센서 데이터 검증</h1>
          <p>{run.description}</p>
          <div className="actions">
            <label>
              <Icon name="stack" />
              <select
                value={runs.indexOf(run)}
                aria-label="실행 선택"
                title={run.id}
                onChange={(e) => select(runs[e.target.selectedIndex].id)}
              >
                {runs.map((r, i) => (
                  <option key={r.id} value={i}>
                    {runLabel(r)} · {r.inputCount.toLocaleString('ko')}건
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </label>
            <button title="실행 상세 전체를 JSON 파일로 저장" onClick={() => download(run)}>
              <Icon name="download" />
              JSON 저장
            </button>
          </div>
        </div>
      </div>
      <div className="graphs">
        <Plot run={run} key={run.id} />
        <Distribution
          run={run}
          select={(key) => {
            setFilter(key);
            reset((n) => n + 1);
            document.getElementById('events')?.scrollIntoView({ block: 'start' });
          }}
        />
      </div>
      <Events key={run.id + revision} run={run} filter={filter} change={setFilter} />
    </>
  );
}

export default function App() {
  const [snapshot, save] = useState<Snapshot>();
  const [selectedId, select] = useState<string | undefined>('synthetic-v3-seed-42');
  const selected = snapshot?.runs.find((run) => run.id === selectedId) ?? snapshot?.runs[0];
  const [page, go] = useState('lab');
  const [tick, refresh] = useState(0);
  const [error, fail] = useState(false);
  const [busy, wait] = useState(true);

  useEffect(() => {
    const route = () => {
      const key = location.hash.slice(1);
      go(Object.hasOwn(pages, key) ? key : 'lab');
      window.scrollTo(0, 0);
    };
    route();
    window.addEventListener('hashchange', route);
    return () => window.removeEventListener('hashchange', route);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    wait(true);
    load(signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        select((id) => (result.runs.some((run) => run.id === id) ? id : result.runs[0]?.id));
        save(result);
        fail(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false);
      });
    return () => controller.abort();
  }, [tick]);

  return (
    <>
      <header>
        <div className="shell bar">
          <a className="brand" href="#lab">
            <img src={base + 'logo.svg'} alt="" width="35" height="35" />
            DevDooly <span>Platform Lab</span>
          </a>
          <nav>
            {Object.entries(pages).map(([key, text]) => (
              <a key={key} href={'#' + key} aria-current={page === key ? 'page' : undefined}>
                {text}
              </a>
            ))}
          </nav>
          <div className="status">
            <span className={error ? 'bad' : busy ? 'busy' : ''}>
              <i />
              {busy
                ? '조회 중'
                : error
                  ? '조회 실패'
                  : recorded
                    ? '저장된 기록'
                    : snapshot?.mode === 'integration'
                      ? '통합 환경'
                      : '로컬 API'}
            </span>
            <button
              disabled={busy}
              aria-label="다시 조회"
              title="다시 조회"
              onClick={() => refresh((v) => v + 1)}
            >
              <Icon name="refresh" />
            </button>
            <a href={repo} target="_blank" rel="noreferrer" aria-label="원본 GitHub 저장소">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 1a11 11 0 0 0-3.48 21.43c.55.1.75-.24.75-.53v-2.07c-3.06.67-3.7-1.3-3.7-1.3-.5-1.27-1.22-1.61-1.22-1.61-1-.68.08-.67.08-.67 1.1.08 1.68 1.14 1.68 1.14.98 1.68 2.57 1.2 3.2.92.1-.71.38-1.2.7-1.47-2.45-.28-5.02-1.22-5.02-5.44 0-1.2.43-2.2 1.13-2.97-.11-.28-.49-1.41.11-2.93 0 0 .92-.3 3.03 1.13a10.6 10.6 0 0 1 5.5 0c2.1-1.43 3.02-1.13 3.02-1.13.6 1.52.22 2.65.11 2.93a4.3 4.3 0 0 1 1.13 2.97c0 4.23-2.57 5.16-5.02 5.43.4.34.75 1.02.75 2.06v3.01c0 .3.2.64.76.53A11 11 0 0 0 12 1Z" />
              </svg>
            </a>
          </div>
        </div>
      </header>
      <main className="shell">
        {page !== 'lab' && <h1>{pages[page]}</h1>}
        {error && (
          <div role="alert">
            실행 결과를 불러오지 못했습니다.{' '}
            {snapshot
              ? '마지막 조회 결과를 유지합니다.'
              : recorded
                ? '게시된 기록을 다시 불러오세요.'
                : 'API 기동이 끝나면 다시 조회하세요.'}
            <button onClick={() => refresh((v) => v + 1)}>다시 조회</button>
          </div>
        )}
        {page === 'lab' &&
          snapshot &&
          (selected ? (
            <Lab key={selected.id} runs={snapshot.runs} run={selected} select={select} />
          ) : (
            <section className="hero">
              <Signal />
              <div className="copy">
                <h1>센서 데이터 검증</h1>
                <p role="status">최근 작업 중 처리가 끝난 실행이 없습니다.</p>
                <div className="actions">
                  <button
                    onClick={() => {
                      location.hash = 'platform';
                    }}
                  >
                    워커 상태 보기
                  </button>
                  <button disabled={busy} onClick={() => refresh((v) => v + 1)}>
                    목록 새로고침
                  </button>
                </div>
              </div>
            </section>
          ))}
        {page === 'compare' && (
          <Compare
            runs={snapshot?.runs.map((run) => ({ ...run, name: runLabel(run) })) ?? []}
            source={
              recorded
                ? '저장된 기록 · ' + capturedAt
                : snapshot?.mode === 'integration'
                  ? '통합 API'
                  : '로컬 API'
            }
          />
        )}
        {page === 'platform' && <Platform snapshot={snapshot} />}
        {page === 'analysis' && <Lakehouse />}
        {page === 'guide' && <Guide />}
        {!snapshot && busy && page !== 'guide' && page !== 'analysis' && (
          <p role="status">실행 결과를 읽고 있습니다.</p>
        )}
      </main>
      <footer className="shell">
        <span>
          DevDooly Platform Lab
          {capturedAt
            ? ' · Java 실행 기록 저장 ' + capturedAt.slice(0, 19).replace('T', ' ') + ' UTC'
            : snapshot && ' · 조회 ' + stamp(snapshot.observedAt)}
        </span>
        <a href="https://devdooly.github.io/TIL/" target="_blank" rel="noreferrer">
          학습 기록 <Icon name="open" size={15} />
        </a>
      </footer>
    </>
  );
}
