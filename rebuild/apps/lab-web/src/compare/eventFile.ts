import { maxEvents, maxFileBytes } from '../limits.ts';
import type { Outcome } from '../model.ts';

export type SavedRow = Outcome & { sensorId: string; eventId: string; eventTime: string };
export type Selection = { query: string; status: string; reason: string | null; sensorId?: string };
type Document = {
  schemaVersion: 1 | 2;
  source: {
    runId: string;
    mode: 'live' | 'fixture' | 'recorded';
    observedAt: string | null;
    capturedAt: string | null;
  };
  filters: Selection;
  counts: { reportedInputCount: number; availableOutcomes: number; matchedOutcomes: number };
  outcomes: SavedRow[];
};
export type EventFile = Document & { name: string; bytes: number };
const statuses = ['SUCCESS', 'FAILED', 'DUPLICATE', 'PENDING'];
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const time = (t: unknown) => t === null || (typeof t === 'string' && Number.isFinite(Date.parse(t)));

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('이벤트 파일 형식이 올바르지 않습니다.');
}

function exact(value: unknown, keys: string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  check(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}

export function parseUniqueJson(text: string): unknown {
  // Valid JSON has one colon outside strings per property. Duplicate keys, including
  // escaped spellings, leave fewer properties in the decoded object tree.
  let properties = 0;
  const parsed: unknown = JSON.parse(text, (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) properties += Object.keys(value).length;
    return value;
  });
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"') inString = !inString;
    else if (!inString && text[i] === ':') properties--;
  }
  check(properties === 0);
  return parsed;
}

export function selectRows(rows: SavedRow[], filters: Selection) {
  const q = filters.query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (filters.status === 'ALL' || row.status === filters.status) &&
      (filters.reason === null || row.reason === filters.reason) &&
      (filters.sensorId === undefined || row.sensorId === filters.sensorId) &&
      (!q || row.eventId.toLowerCase().includes(q) || row.sensorId.toLowerCase().includes(q)),
  );
}

export async function readEventFile(file: File): Promise<EventFile> {
  const max = maxFileBytes;
  check(file.size <= max);
  const data = await file.arrayBuffer();
  check(data.byteLength <= max);
  const doc = parseUniqueJson(new TextDecoder('utf-8', { fatal: true }).decode(data)) as Document;
  exact(doc, ['schemaVersion', 'source', 'counts', 'filters', 'outcomes']);
  const { schemaVersion: v, source: s, filters: f, counts: c, outcomes } = doc;
  check(v === 1 || v === 2);
  exact(s, ['runId', 'mode', 'observedAt', 'capturedAt']);
  check(typeof s.runId === 'string' && ['live', 'recorded', 'fixture'].includes(s.mode));
  check(time(s.observedAt) && time(s.capturedAt));
  exact(f, ['status', 'query', 'reason', ...(v === 2 ? ['sensorId'] : [])]);
  check((f.status === 'ALL' || statuses.includes(f.status)) && typeof f.query === 'string');
  check((f.reason === null || typeof f.reason === 'string') && (v === 1 || typeof f.sensorId === 'string'));
  exact(c, ['reportedInputCount', 'matchedOutcomes', 'availableOutcomes']);
  check(count(c.reportedInputCount) && count(c.availableOutcomes) && count(c.matchedOutcomes));
  check(Array.isArray(outcomes) && outcomes.length <= maxEvents);
  check(c.matchedOutcomes === outcomes.length && c.matchedOutcomes <= c.availableOutcomes);
  for (const row of outcomes) {
    exact(row, ['sequence', 'eventId', 'sensorId', 'eventTime', 'value', 'status', 'reason']);
    check(count(row.sequence) && statuses.includes(row.status));
    check([row.eventId, row.sensorId, row.eventTime, row.reason].every((x) => typeof x === 'string'));
    check(row.value === null || Number.isFinite(row.value));
  }
  check(selectRows(outcomes, f).length === outcomes.length);
  return { ...doc, name: file.name, bytes: data.byteLength };
}
