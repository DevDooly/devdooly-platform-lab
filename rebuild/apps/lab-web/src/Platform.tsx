import { endpoint, type Snapshot } from './model.ts';
import { Icon } from './Icon.tsx';

export const stamp = (iso: string) => new Date(iso).toLocaleString('ko-KR', { hour12: false });

export default function Platform({ snapshot }: { snapshot: Snapshot }) {
  const external = snapshot.mode === 'integration';
  return (
    <div className="platform">
      <div className="pipeline panel">
        {[
          '합성 입력',
          external ? 'Apache Kafka' : '로컬 호출',
          external ? 'MariaDB' : 'H2',
          external ? 'Garage S3' : '로컬 파일',
        ].map((title, i) => (
          <div key={title}>
            <small>0{i + 1}</small>
            <strong>{title}</strong>
            <p>{['고정 원본 확인', '작업 전달', '판정 결과 저장', '파일 2개 대조'][i]}</p>
          </div>
        ))}
      </div>
      <section className="panel journal">
        <h2>작업별 저장 기록</h2>
        <p>DB 처리와 파일 확인 시각을 따로 기록합니다. 지문은 저장 당시의 SHA-256 값입니다.</p>
        {snapshot.runs.map((run) => {
          const job = snapshot.jobs.find((j) => j.id === run.id)!;
          return (
            <details key={run.id}>
              <summary>
                <b>{run.name}</b>
                <span>{run.id}</span>
                <em>{job.exportedAt ? '저장 확인' : '확인 대기'}</em>
              </summary>
              <p>
                처리 완료 {stamp(run.completedAt)} · 파일 확인{' '}
                {job.exportedAt ? stamp(job.exportedAt) : '대기'}
              </p>
              <dl>
                {[
                  ['raw.ndjson', job.sourceHash],
                  ['result.json', job.resultHash],
                  ['failures.json', job.failuresHash],
                ].map(([name, hash]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{hash ?? '대기'}</dd>
                  </div>
                ))}
              </dl>
            </details>
          );
        })}
      </section>
      <section className="panel journal">
        <h2>조회 API</h2>
        <p>링크에서 응답 원문을 확인할 수 있습니다. 작업을 시작하는 API는 제공하지 않습니다.</p>
        {[
          'demo/runs',
          ...snapshot.runs.map((r) => 'demo/runs/' + r.id),
          'jobs/observation',
          'platform/summary',
          'platform/releases',
        ].map((path) => (
          <a key={path} href={endpoint(path)} target="_blank" rel="noreferrer">
            <b>GET</b> /api/{path} <Icon name="open" />
          </a>
        ))}
      </section>
    </div>
  );
}
