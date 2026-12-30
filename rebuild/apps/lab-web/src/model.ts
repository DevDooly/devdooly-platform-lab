export type Outcome = {
  sequence: number;
  eventId: string | null;
  sensorId: string | null;
  eventTime: string | null;
  value: number | null;
  status: string;
  reason: string;
};
export type Run = {
  id: string;
  name: string;
  seed: number;
  status: string;
  synthetic: boolean;
  scenario: string;
  description: string;
  startedAt: string;
  completedAt: string;
  observedAt: string;
  inputCount: number;
  successCount: number;
  duplicateCount: number;
  failureCount: number;
  pendingCount: number;
  outcomes: Outcome[];
  failureReasons: { reason: string; count: number }[];
  series: { sensorId: string; eventTime: string; value: number }[];
};
export const reasons: Record<string, string> = {
  ACCEPTED: '정상 범위',
  DUPLICATE_EVENT_ID: '이벤트 ID 중복',
  OUT_OF_ORDER: '시간 역순',
  OUT_OF_RANGE: '범위 초과',
  INVALID_TIMESTAMP: '시각 형식 오류',
  INVALID_INPUT: '입력 형식 오류',
};
export const labels: Record<string, string> = { SUCCESS: '성공', FAILED: '실패', DUPLICATE: '중복' };
const validTime = (s: unknown) => typeof s === 'string' && s.endsWith('Z') && Number.isFinite(Date.parse(s));
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('데이터 형식 또는 합계가 일치하지 않습니다.');
}

export function validateRun(input: unknown): Run {
  const r = input as Run;
  check(r && r.synthetic === true && r.status === 'COMPLETED' && Number.isSafeInteger(r.seed));
  check(
    [r.name, r.scenario, r.description, r.id].every(
      (v) => typeof v === 'string' && v.length > 0 && v.length <= 512,
    ),
  );
  check(/^[A-Za-z0-9_-]{1,96}$/.test(r.id) && [r.startedAt, r.completedAt, r.observedAt].every(validTime));
  check(
    Array.isArray(r.outcomes) &&
      r.outcomes.length === r.inputCount &&
      r.inputCount > 0 &&
      r.inputCount <= 1000,
  );
  check(Array.isArray(r.series) && r.series.length === r.successCount && Array.isArray(r.failureReasons));
  let accepted = 0,
    duplicates = 0,
    failures = 0;
  const totals = new Map<string, number>();
  for (const o of r.outcomes) {
    check(o && Number.isInteger(o.sequence) && o.sequence > 0 && o.sequence <= 1000);
    check(
      [o.eventId, o.sensorId, o.eventTime].every(
        (v) => v === null || (typeof v === 'string' && v.length <= 128),
      ),
    );
    check(o.value === null || Number.isFinite(o.value));
    check(typeof o.reason === 'string' && Object.hasOwn(reasons, o.reason));
    if (o.status === 'SUCCESS') {
      const point = r.series[accepted++];
      check(
        o.reason === 'ACCEPTED' &&
          !!o.sensorId &&
          !!o.eventId &&
          validTime(o.eventTime) &&
          Number.isFinite(o.value),
      );
      check(
        point && point.sensorId === o.sensorId && point.eventTime === o.eventTime && point.value === o.value,
      );
    } else if (o.status === 'DUPLICATE') {
      check(o.reason === 'DUPLICATE_EVENT_ID');
      duplicates++;
    } else {
      check(o.status === 'FAILED' && o.reason !== 'DUPLICATE_EVENT_ID' && o.reason !== 'ACCEPTED');
      totals.set(o.reason, (totals.get(o.reason) ?? 0) + 1);
      failures++;
    }
  }
  check(
    r.pendingCount === 0 &&
      accepted === r.successCount &&
      duplicates === r.duplicateCount &&
      failures === r.failureCount,
  );
  for (const f of r.failureReasons) check(f && totals.get(f.reason) === f.count && totals.delete(f.reason));
  check(totals.size === 0);
  return r;
}

export type Job = {
  id: string;
  startedAt: string;
  completedAt: string | null;
  exportedAt: string | null;
  resultHash: string | null;
  failuresHash: string | null;
  sourceHash: string;
};
export type Snapshot = { runs: Run[]; mode: string; observedAt: string; jobs: Job[] };
const order = ['synthetic-v1-seed-42', 'synthetic-v1-seed-43', 'synthetic-v2-seed-42'];

declare const __LAB_CAPTURED_AT__: string | null;
export const capturedAt = typeof __LAB_CAPTURED_AT__ === 'undefined' ? null : __LAB_CAPTURED_AT__;
export const recorded = capturedAt !== null;
export const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/');

export function endpoint(path: string) {
  const fixed = ['demo/runs', 'jobs/observation', 'platform/summary', 'platform/releases'];
  if (!recorded) fixed.push('worker/observation');
  check(fixed.includes(path) || order.some((id) => path === 'demo/runs/' + id));
  return recorded ? base + 'snapshots/' + path + '.json' : '/api/' + path;
}

async function get(path: string, signal: AbortSignal) {
  const response = await fetch(endpoint(path), {
    cache: 'no-store',
    signal,
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}
export async function load(signal: AbortSignal): Promise<Snapshot> {
  const [list, jobs] = await Promise.all([get('demo/runs', signal), get('jobs/observation', signal)]);
  check(Array.isArray(list.items) && list.items.length === order.length);
  check(
    jobs.kind === 'lab-batch' &&
      jobs.schemaVersion === 1 &&
      jobs.synthetic === true &&
      ['local', 'integration'].includes(jobs.mode) &&
      validTime(jobs.observedAt) &&
      Array.isArray(jobs.items),
  );
  const runs = await Promise.all(
    order.map(async (id) => {
      const item = list.items.find((r: Run) => r.id === id);
      const job = jobs.items.find((j: Job) => j.id === id);
      check(item && job && validTime(job.startedAt) && validTime(job.completedAt));
      const sha = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
      check(
        sha(job.sourceHash) &&
          (job.exportedAt === null
            ? job.resultHash === null && job.failuresHash === null
            : validTime(job.exportedAt) && sha(job.resultHash) && sha(job.failuresHash)),
      );
      const run = validateRun(await get('demo/runs/' + id, signal));
      check(run.id === id && run.inputCount === item.inputCount && run.completedAt === job.completedAt);
      check(run.outcomes.every((row, i) => row.sequence === i + 1));
      return run;
    }),
  );
  return { runs, mode: jobs.mode, jobs: jobs.items, observedAt: jobs.observedAt };
}
