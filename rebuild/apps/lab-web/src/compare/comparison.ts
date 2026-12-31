import { maxEvents, maxFileBytes } from '../limits.ts';
import { parseUniqueJson } from './eventFile.ts';
import type { Outcome, Run } from '../model.ts';

const inputs = ['eventId', 'sensorId', 'eventTime', 'value'] as const;
const decisions = ['status', 'reason'] as const;

export const categories = {
  changed: '차이만 보기',
  all: '전체 보기',
  input: '입력 차이',
  decision: '판정만 다름',
  missing: '한쪽 미관측',
  ambiguous: '대응 모호',
  same: '관측 필드 일치',
} as const;
export type Filter = keyof typeof categories;
type Group = {
  sequence: number;
  a: Outcome[];
  b: Outcome[];
  kind: Exclude<Filter, 'changed' | 'all'>;
  inputDiff: (typeof inputs)[number][] | null;
  decisionDiff: (typeof decisions)[number][] | null;
};

function groupBy<K extends keyof Outcome>(rows: Outcome[], key: K) {
  const groups = new Map<Outcome[K], Outcome[]>();
  for (const row of rows) {
    const group = groups.get(row[key]);
    if (group) group.push(row);
    else groups.set(row[key], [row]);
  }
  return groups;
}

export function compareEvents(left: Outcome[], right: Outcome[]): Group[] {
  const first = groupBy(left, 'sequence');
  const second = groupBy(right, 'sequence');
  const order = [...new Set([...first.keys(), ...second.keys()])].sort((x, y) => x - y);
  return order.map((sequence): Group => {
    const a = first.get(sequence) ?? [];
    const b = second.get(sequence) ?? [];
    const [x] = a,
      [y] = b;
    if (a.length > 1 || b.length > 1 || !x || !y) {
      const kind = a.length > 1 || b.length > 1 ? 'ambiguous' : 'missing';
      return { sequence, a, b, kind, inputDiff: null, decisionDiff: null };
    }
    const inputDiff = inputs.filter((key) => x[key] !== y[key]);
    const decisionDiff = decisions.filter((key) => x[key] !== y[key]);
    const kind = inputDiff.length ? 'input' : decisionDiff.length ? 'decision' : 'same';
    return { sequence, a, b, kind, inputDiff, decisionDiff };
  });
}

export function filterGroups(groups: Group[], filter: Filter, query: string) {
  const term = query.trim().toLowerCase();
  const matches = (row: Outcome) =>
    [row.eventId, row.sensorId].some((id) => id?.toLowerCase().includes(term));
  return groups.filter((group) => {
    if (filter === 'changed' && group.kind === 'same') return false;
    if (filter !== 'all' && filter !== 'changed' && group.kind !== filter) return false;
    return !term || group.a.some(matches) || group.b.some(matches);
  });
}

export const metrics = {
  inputCount: '입력',
  successCount: '성공',
  failureCount: '실패',
  duplicateCount: '중복',
  pendingCount: '대기',
} as const;
export type Metric = keyof typeof metrics;
export type Counts = Pick<Run, Metric>;

function count(rows?: Outcome[]): Counts | null {
  if (!rows) return null;
  const total = (status: string) => rows.filter((row) => row.status === status).length;
  return {
    inputCount: rows.length,
    successCount: total('SUCCESS'),
    failureCount: total('FAILED'),
    duplicateCount: total('DUPLICATE'),
    pendingCount: total('PENDING'),
  };
}

export function compareSensors(left: Outcome[], right: Outcome[]) {
  const first = groupBy(left, 'sensorId');
  const second = groupBy(right, 'sensorId');
  return [...new Set([...first.keys(), ...second.keys()])].map((sensorId) => ({
    sensorId,
    a: count(first.get(sensorId)),
    b: count(second.get(sensorId)),
  }));
}

function reportSource(run: Run) {
  const {
    id,
    seed,
    observedAt,
    startedAt,
    completedAt,
    inputCount,
    successCount,
    failureCount,
    duplicateCount,
    pendingCount,
  } = run;
  return {
    id,
    seed,
    observedAt,
    startedAt,
    completedAt,
    inputCount,
    successCount,
    failureCount,
    duplicateCount,
    pendingCount,
    outcomeCount: run.outcomes.length,
  };
}

// Only include the reviewed response fields, even if an imported file has extra metadata.
function reportedRow({ sequence, eventId, sensorId, eventTime, value, status, reason }: Outcome) {
  return { sequence, eventId, sensorId, eventTime, value, status, reason };
}

export function comparisonReport(a: Run, b: Run, source: string, filter: Filter, query: string) {
  const groups = compareEvents(a.outcomes, b.outcomes);
  const matches = filterGroups(groups, filter, query);
  return {
    format: 'devdooly-run-comparison',
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    source,
    a: reportSource(a),
    b: reportSource(b),
    direction: 'B - A',
    sensors: compareSensors(a.outcomes, b.outcomes),
    view: { filter, query, totalGroups: groups.length, matchedGroups: matches.length },
    groups: matches.map((group) => ({ ...group, a: group.a.map(reportedRow), b: group.b.map(reportedRow) })),
  };
}

export async function readRun(blob: Blob, validate: (value: unknown) => Run): Promise<Run> {
  const limit = maxFileBytes;
  if (blob.size > limit) throw new Error('size');
  const buffer = await blob.arrayBuffer();
  if (buffer.byteLength > limit) throw new Error('size');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  const run = validate(parseUniqueJson(text));
  if (run.outcomes.length > maxEvents) throw new Error('rows');
  return run;
}
