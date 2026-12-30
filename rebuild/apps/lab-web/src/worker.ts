import { parseUniqueJson } from './compare/eventFile.ts';
import { endpoint } from './model.ts';

export const states = {
  WAITING: '시작 대기',
  IDLE: '작업 대기',
  WORKING: '처리 중',
  RETRYING: '재시도 중',
  STOPPED: '정지',
};
export const stages = {
  IDLE: '대기',
  STAGE: '원본 확인',
  DISPATCH: '작업 전달',
  EXPORT: '파일 확인',
};

export type WorkerJob = {
  id: string;
  admission: 'QUEUED' | 'ACTIVE' | 'RELEASED';
  dispatch: 'PENDING' | 'COMMITTED';
  exportStatus: 'WAITING' | 'PENDING' | 'EXPORTED';
  submittedAt: string;
};

export type Observation = {
  kind: 'lab-worker';
  schemaVersion: 1;
  enabled: boolean;
  state: keyof typeof states;
  stage: keyof typeof stages;
  generation: number;
  heartbeatAt: string | null;
  observedAt: string;
  lag: number | null;
  lagObservedAt: string | null;
  activeRunId: string | null;
  items: WorkerJob[];
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('워커 관측 응답을 확인할 수 없습니다.');
}

function exact(data: unknown, keys: string[]) {
  check(data && typeof data === 'object' && !Array.isArray(data));
  check(Object.keys(data).length === keys.length && keys.every((key) => Object.hasOwn(data, key)));
}

function utc(value: unknown) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

export function validateWorker(value: unknown): Observation {
  exact(value, [
    'kind',
    'schemaVersion',
    'enabled',
    'state',
    'stage',
    'generation',
    'heartbeatAt',
    'observedAt',
    'lag',
    'lagObservedAt',
    'activeRunId',
    'items',
  ]);
  const data = value as Observation;
  check(data.kind === 'lab-worker' && data.schemaVersion === 1 && typeof data.enabled === 'boolean');
  check(typeof data.state === 'string' && Object.hasOwn(states, data.state));
  check(typeof data.stage === 'string' && Object.hasOwn(stages, data.stage));
  check(Number.isSafeInteger(data.generation) && data.generation >= 0);
  check(utc(data.observedAt) && (data.heartbeatAt === null || utc(data.heartbeatAt)));
  check(
    data.lag === null
      ? data.lagObservedAt === null
      : Number.isSafeInteger(data.lag) && data.lag >= 0 && utc(data.lagObservedAt),
  );
  check(Array.isArray(data.items) && data.items.length <= 20);
  if (!data.enabled) {
    check(
      data.state === 'WAITING' &&
        data.stage === 'IDLE' &&
        data.generation === 0 &&
        data.heartbeatAt === null &&
        data.lag === null &&
        data.items.length === 0,
    );
  }
  const ids = new Set<string>();
  let active: string | null = null;
  for (const job of data.items) {
    exact(job, ['id', 'admission', 'dispatch', 'exportStatus', 'submittedAt']);
    check(typeof job.id === 'string' && /^[a-z0-9-]{1,64}$/.test(job.id) && !ids.has(job.id));
    ids.add(job.id);
    check(utc(job.submittedAt));
    if (job.admission === 'QUEUED') {
      check(job.dispatch === 'PENDING' && job.exportStatus === 'WAITING');
    } else if (job.admission === 'ACTIVE') {
      check(active === null);
      active = job.id;
      // DB results can be ready for export before the Kafka offset is committed.
      check(
        (job.dispatch === 'PENDING' && ['WAITING', 'PENDING'].includes(job.exportStatus)) ||
          (job.dispatch === 'COMMITTED' && job.exportStatus === 'PENDING'),
      );
    } else {
      check(job.admission === 'RELEASED' && job.dispatch === 'COMMITTED' && job.exportStatus === 'EXPORTED');
    }
  }
  check(active === data.activeRunId);
  return data;
}

export async function loadWorker(signal: AbortSignal) {
  const response = await fetch(endpoint('worker/observation'), {
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
  check(
    response.status === 200 &&
      response.headers.get('content-type')?.split(';')[0].trim() === 'application/json',
  );
  const body = await response.text();
  check(body.length <= 65536);
  return validateWorker(parseUniqueJson(body));
}

export function freshness(at: string | null, now: number) {
  if (at === null) return 'unknown';
  const age = now - Date.parse(at);
  if (age < -5000) return 'clock';
  return age >= 30_000 ? 'expired' : 'fresh';
}

export type WorkerRead = { data?: Observation; receivedAt?: number; failedAt?: number };

export async function pollWorker(previous: WorkerRead, signal: AbortSignal): Promise<WorkerRead> {
  try {
    const data = await loadWorker(signal);
    return { data, receivedAt: Date.now() };
  } catch {
    return { ...previous, failedAt: Date.now() };
  }
}

export function workerLabel({ data, failedAt }: WorkerRead, now: number) {
  if (failedAt !== undefined) return '조회 실패';
  if (!data) return '조회 중';
  if (!data.enabled) return '단발 실행';
  if (data.state === 'STOPPED' || data.state === 'WAITING') return states[data.state];
  const signal = freshness(data.heartbeatAt, now);
  if (signal === 'unknown') return '신호 미관측';
  if (signal === 'clock' || freshness(data.observedAt, now) === 'clock') return '시계 확인 필요';
  if (signal === 'expired' || freshness(data.observedAt, now) === 'expired') return '관측 만료';
  return states[data.state];
}
