import { capturedAt, recorded, type Run, type Outcome } from './model.ts';

export function save(filename: string, data: string, mime: string) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = recorded ? filename.replace(/^lab-events-live-/, 'lab-events-recorded-') : filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Search = { status: string; query: string; reason: string | null; sensorId?: string };
export function eventFile(run: Run, filters: Search, rows: Outcome[]) {
  return {
    schemaVersion: filters.sensorId === undefined ? 1 : 2,
    source: { runId: run.id, mode: recorded ? 'recorded' : 'live', observedAt: run.observedAt, capturedAt },
    filters,
    counts: {
      reportedInputCount: run.inputCount,
      availableOutcomes: run.outcomes.length,
      matchedOutcomes: rows.length,
    },
    outcomes: rows.map(({ sequence, eventId, sensorId, eventTime, value, status, reason }) => ({
      sequence,
      eventId,
      sensorId,
      eventTime,
      value,
      status,
      reason,
    })),
  };
}

type Cell = string | number | boolean | null;
const line = (cells: Cell[]) =>
  cells
    .map((v) => {
      const protect = typeof v === 'string' && /^(?:[\t\r\n]|\s*[=@+\-])/.test(v);
      const text = (protect ? "'" : '') + (v ?? '');
      return '"' + text.replaceAll('"', '""') + '"';
    })
    .join(',');

export function csv(file: ReturnType<typeof eventFile>) {
  const { source, counts, filters: f } = file;
  const fields = {
    schemaVersion: file.schemaVersion,
    runId: source.runId,
    sourceMode: source.mode,
    observedAt: source.observedAt,
    capturedAt: source.capturedAt,
    ...counts,
    filterStatus: f.status,
    filterQuery: f.query,
    filterReasonIsAll: f.reason === null,
    filterReason: f.reason,
    ...(f.sensorId === undefined ? {} : { filterSensorIsAll: false, filterSensorId: f.sensorId }),
  };
  const columns = [
    'sequence',
    'eventId',
    'sensorId',
    'eventTime',
    'value',
    'valueIsNull',
    'status',
    'reason',
  ];
  const prefix = Object.values(fields);
  const lines = [
    line(['recordType', ...Object.keys(fields), ...columns]),
    line(['context', ...prefix, ...columns.map(() => null)]),
    ...file.outcomes.map((o) =>
      line([
        'event',
        ...prefix,
        o.sequence,
        o.eventId,
        o.sensorId,
        o.eventTime,
        o.value,
        o.value === null,
        o.status,
        o.reason,
      ]),
    ),
  ];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
