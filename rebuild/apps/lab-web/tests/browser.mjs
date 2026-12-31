import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const dir = await mkdtemp(join(tmpdir(), 'devdooly-browser-'));
const jar = resolve(import.meta.dirname, '../../api/target/lab.jar');
const child = spawn(
  'java',
  ['-jar', jar, '--server.port=0', '--management.endpoint.health.probes.enabled=true'],
  {
    cwd: dir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
const stopped = once(child, 'close');
let browser, port;
child.stdout.on('data', (chunk) => {
  const match = /Tomcat started on port (\d+)/.exec(chunk.toString());
  if (match) port = match[1];
});
async function ready() {
  for (let n = 0; n < 120 && child.exitCode === null; n++) {
    if (port) {
      const url = 'http://127.0.0.1:' + port;
      const health = await fetch(url + '/actuator/health/readiness').catch(() => null);
      if (health?.ok && (await health.json()).status === 'UP') return url;
    }
    await delay(250);
  }
  throw new Error('Packaged application did not become ready');
}
try {
  const url = await ready();
  browser = await chromium.launch({ executablePath: process.env.LAB_BROWSER || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(7000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.getByRole('link', { name, exact: true }).click();
  const rows = page.locator('.events tr.data');
  const download = async (name) => {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()]);
    const buffer = await readFile(await file.path());
    return { name: file.suggestedFilename(), buffer, mimeType: 'application/json' };
  };
  await page.goto(url);
  await rows.first().waitFor();
  assert.equal(await rows.count(), 20);
  assert.equal(await page.getByLabel('실행 선택').getAttribute('title'), 'synthetic-v3-seed-42');
  const large = await download('JSON 저장');
  const fleet = JSON.parse(large.buffer);
  assert.deepEqual(
    [fleet.inputCount, fleet.successCount, fleet.failureCount, fleet.duplicateCount],
    [20000, 15000, 3000, 2000],
  );
  const { readRun } = await import('../src/compare/comparison.ts');
  const { validateRun } = await import('../src/model.ts');
  const { readEventFile } = await import('../src/compare/eventFile.ts');
  assert.equal((await readRun(new Blob([large.buffer]), validateRun)).outcomes.length, 20000);
  const allEvents = await download('이벤트 JSON');
  assert.equal((await readEventFile(new File([allEvents.buffer], allEvents.name))).outcomes.length, 20000);
  await page.getByLabel('그래프 센서').fill('sensor-9999');
  await page.getByLabel('센서 선택').fill('sensor-9999');
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.last().locator('td').first().innerText(), '20000');
  await button('중복').click();
  assert.equal(await rows.count(), 1);
  assert.equal((await page.locator('.legend option').count()) <= 24, true);
  await page.getByLabel('실행 선택').selectOption('0');
  assert.equal(await rows.count(), 12);
  const first = await download('JSON 저장');
  await button('실패').click();
  assert.equal(await rows.count(), 3);
  await button('evt-004').click();
  await page.getByText('INVALID_TIMESTAMP', { exact: true }).waitFor();
  await page.getByLabel('센서 선택').selectOption('sensor-a');
  const subset = await download('이벤트 JSON');
  assert.equal(JSON.parse(subset.buffer).counts.matchedOutcomes, 2);
  assert.equal((await download('CSV')).buffer.toString().trim().split('\r\n').length, 4);
  await page.getByLabel('실행 선택').selectOption('1');
  const second = await download('JSON 저장');
  assert.equal(JSON.parse(second.buffer).successCount, 12);
  await page.getByLabel('실행 선택').selectOption('2');
  await page.getByLabel('그래프 센서').selectOption('max-sensor-099');
  await page.getByRole('searchbox').fill('max-099');
  assert.equal(await rows.count(), 10);
  await tab('실행 비교');
  const report = JSON.parse((await download('비교 보고서 저장')).buffer);
  assert.deepEqual(
    report.groups.map((g) => g.sequence),
    [4, 5, 6, 7, 11],
  );
  await button('저장한 JSON').click();
  const a = page.locator('input[name=a]'),
    b = page.locator('input[name=b]');
  await a.setInputFiles(first);
  await b.setInputFiles(second);
  await button('파일 비교').click();
  await page.locator('.cmp-row').first().waitFor();
  assert.equal(await page.locator('.cmp-row').count(), 5);
  await a.setInputFiles({ ...first, buffer: Buffer.from('{}') });
  await button('파일 비교').click();
  await page.getByText(/이전 비교를 유지/).waitFor();
  assert.equal(await page.locator('.cmp-row').count(), 5);
  await button('이벤트 파일').click();
  await a.setInputFiles(subset);
  await button('선택한 파일 열기').click();
  await page.getByText('저장된 이벤트', { exact: true }).waitFor();
  assert.equal(await page.locator('.cmp-single').count(), 2);
  await a.setInputFiles('tests/fixtures/offline-events-a-v1.json');
  await b.setInputFiles('tests/fixtures/offline-events-b-v2.json');
  await button('선택한 파일 열기').click();
  await page.getByText('입력 순서별 차이', { exact: true }).waitFor();
  assert.equal(await page.locator('.cmp-row').count(), 5);
  await tab('플랫폼');
  await page.locator('details summary').first().click();
  await page.getByText('raw.ndjson', { exact: true }).first().waitFor();
  await tab('분석');
  for (const [index, count] of [2, 4, 3, 3].entries()) {
    await page.locator('[aria-controls="lake-detail"]').nth(index).click();
    assert.equal(await page.locator('.lake-files > div').count(), count);
    assert.equal(await page.locator('.lake-version b').innerText(), index ? 'Trino 1,024행' : 'Trino 12행');
  }
  await tab('기술 노트');
  assert.equal(
    await page.getByRole('link', { name: '실측 화면 보기' }).getAttribute('href'),
    'https://devdooly.github.io/devdooly-platform-lab/rebuild/#platform',
  );
  await page.locator('.guide fieldset label').last().click();
  assert.ok(await page.getByRole('radio').last().isChecked());
  for (const width of [390, 320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ['실험실', '실행 비교', '플랫폼', '분석', '기술 노트']) {
      await tab(name);
      await page.locator('nav a[aria-current=page]').filter({ hasText: name }).waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, name + ' overflow ' + overflow + 'px at ' + width);
    }
  }
  await tab('실험실');
  await page.route('**/api/demo/runs', (route) => route.fulfill({ status: 503 }));
  await button('다시 조회').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await rows.count(), 20);

  // A failed first read must not hide a healthy worker.
  const refresh = page.locator('header').getByRole('button', { name: '다시 조회' });
  const worker = page.locator('.worker');
  let activeRunId = null;
  await page.route('**/api/worker/observation', (route) => {
    const now = new Date().toISOString();
    return route.fulfill({
      json: {
        kind: 'lab-worker',
        schemaVersion: 1,
        enabled: true,
        state: activeRunId ? 'WORKING' : 'IDLE',
        stage: activeRunId ? 'DISPATCH' : 'IDLE',
        generation: 1,
        heartbeatAt: now,
        observedAt: now,
        lag: 0,
        lagObservedAt: now,
        activeRunId,
        items: activeRunId
          ? [
              {
                id: activeRunId,
                admission: 'ACTIVE',
                dispatch: 'PENDING',
                exportStatus: 'PENDING',
                submittedAt: now,
              },
            ]
          : [],
      },
    });
  });
  await page.reload();
  await page.getByRole('alert').waitFor();
  await tab('플랫폼');
  await worker.getByText('작업 대기', { exact: true }).waitFor();
  await worker.getByText('아직 접수된 작업이 없습니다.').waitFor();
  assert.equal(await page.locator('.journal').count(), 0);

  // Simulate integration mode before the first completion and on subsequent refreshes.
  const detail = JSON.parse(first.buffer);
  const journal = await (await page.request.get(url + '/api/jobs/observation')).json();
  const job = journal.items.find((item) => item.id === detail.id);
  const list = await (await page.request.get(url + '/api/demo/runs')).json();
  const summary = list.items.find((item) => item.id === detail.id);
  let ids = [];
  await page.unroute('**/api/demo/runs');
  await page.route('**/api/jobs/observation', (route) =>
    route.fulfill({ json: { ...journal, mode: 'integration', items: ids.map((id) => ({ ...job, id })) } }),
  );
  await page.route('**/api/demo/runs', (route) =>
    route.fulfill({ json: { ...list, items: ids.map((id) => ({ ...summary, id })) } }),
  );
  await page.route('**/api/demo/runs/*', (route) =>
    route.fulfill({ json: { ...detail, id: new URL(route.request().url()).pathname.split('/').at(-1) } }),
  );
  await refresh.click();
  await page.getByText('완료된 실행이 없습니다.', { exact: false }).waitFor();
  await tab('실험실');
  const emptyLab = page.getByText('최근 작업 중 처리가 끝난 실행이 없습니다.');
  await emptyLab.waitFor();
  assert.equal(await rows.count(), 0);
  const runA = detail.id + '-job-' + 'a'.repeat(20);
  const runB = detail.id + '-job-two';
  activeRunId = runA;
  await button('워커 상태 보기').click();
  await worker.getByText('처리 중', { exact: true }).waitFor();
  await worker.getByText('커밋 대기').waitFor();
  await worker.getByText('검증 대기').waitFor();
  await page.setViewportSize({ width: 320, height: 900 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await tab('실험실');
  activeRunId = null;
  ids = [runA, runB];
  await button('목록 새로고침').click();
  const selector = page.getByLabel('실행 선택');
  await selector.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await selector.selectOption('1');
  assert.equal(await selector.getAttribute('title'), runB);
  ids.reverse();
  await refresh.click();
  await page.waitForFunction(() => document.querySelector('select[aria-label="실행 선택"]')?.value === '0');
  assert.equal(await selector.getAttribute('title'), runB);
  ids = [runA];
  await refresh.click();
  await page.locator('select[title="' + runA + '"]').waitFor();
  assert.equal(JSON.parse((await download('JSON 저장')).buffer).id, runA);
  ids = [];
  await refresh.click();
  await emptyLab.waitFor();
  assert.deepEqual(problems, []);
  console.log(
    'Browser OK: filters, downloads, A/B, offline files, worker, empty runs, refresh and four viewport widths.',
  );
} finally {
  await browser?.close();
  if (child.exitCode === null) child.kill();
  await stopped;
  await rm(dir, { recursive: true, force: true });
}
