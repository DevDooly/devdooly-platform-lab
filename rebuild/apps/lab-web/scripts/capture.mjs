import { gzipSync } from 'node:zlib';
import { maxFileBytes } from '../src/limits.ts';
// 로컬 H2 앱이 기동된 뒤 node --experimental-strip-types scripts/capture.mjs [포트]
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { parseUniqueJson } from '../src/compare/eventFile.ts';
import { validateRun } from '../src/model.ts';
import { paths, validateRecording, fleetPath } from './recording.mjs';

async function capture() {
  const port = process.argv[2] ?? '8080';
  assert(/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535);
  const responses = {};
  for (const path of paths) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    });
    assert(
      response.status === 200 && response.headers.get('content-type')?.split(';')[0] === 'application/json',
    );
    const bytes = await response.arrayBuffer();
    assert(bytes.byteLength <= maxFileBytes);
    const body = parseUniqueJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (path.startsWith('demo/runs/')) validateRun(body);
    responses[path] = body;
  }
  const record = validateRecording({ capturedAt: new Date().toISOString(), responses });
  const fleet = gzipSync(JSON.stringify(record.responses[fleetPath]), { level: 9 });
  writeFileSync(new URL('./fleet.json.gz', import.meta.url), fleet);
  delete record.responses[fleetPath];
  writeFileSync(new URL('./recording.json', import.meta.url), JSON.stringify(record) + '\n');
  console.log('검증된 합성 응답 ' + paths.length + '개를 저장했습니다. ' + record.capturedAt);
}

capture().catch(() => {
  console.error('기록을 저장하지 못했습니다. 로컬 서버와 합성 응답 계약을 확인하세요.');
  process.exitCode = 1;
});
