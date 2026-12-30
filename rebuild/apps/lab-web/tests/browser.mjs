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
  await tab('기술 노트');
  await page.locator('.guide fieldset label').last().click();
  assert.ok(await page.getByRole('radio').last().isChecked());
  for (const width of [390, 320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ['실험실', '실행 비교', '플랫폼', '기술 노트']) {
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
  assert.deepEqual(problems, []);
  console.log(
    'Browser OK: filters, downloads, A/B, offline files, refresh failure and four viewport widths.',
  );
} finally {
  await browser?.close();
  if (child.exitCode === null) child.kill();
  await stopped;
  await rm(dir, { recursive: true, force: true });
}
