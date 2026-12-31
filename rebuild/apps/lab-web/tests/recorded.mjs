import partitionEvidence from '../../../docs/evidence/fleet/partition/partition.json' with { type: 'json' };
import serviceEvidence from '../../../docs/evidence/fleet/k3s-service/service.json' with { type: 'json' };
import nodeEvidence from '../../../docs/evidence/fleet/k3s-nodes/outage.json' with { type: 'json' };
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const cloudflare = process.argv.includes('--cloudflare');
const dist = resolve(import.meta.dirname, cloudflare ? '../dist-cloudflare' : '../dist');
const base = cloudflare ? 'http://127.0.0.1/' : 'http://127.0.0.1/devdooly-platform-lab/rebuild/';
const browser = await chromium.launch({ executablePath: process.env.LAB_BROWSER || undefined });
try {
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'America/New_York' });
  page.setDefaultTimeout(8000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    const name = url.slice(base.length).split('?')[0] || 'index.html';
    const path = resolve(dist, name);
    if (!url.startsWith(base) || !path.startsWith(dist + sep) || name.startsWith('api/')) {
      problems.push('Unexpected runtime request ' + new URL(url).pathname);
      return route.abort();
    }
    return route.fulfill({ path });
  });
  await page.goto(base + '#platform');
  await page.locator('.journal').first().waitFor();
  assert.ok((await page.locator('.status').innerText()).includes('저장된 기록'));
  const { capturedAt } = JSON.parse(
    await readFile(new URL('../scripts/recording.json', import.meta.url), 'utf8'),
  );
  assert.ok(
    (await page.locator('footer span').innerText()).endsWith(
      capturedAt.slice(0, 19).replace('T', ' ') + ' UTC',
    ),
  );
  const links = await page.locator('.journal a').evaluateAll((items) => items.map((a) => a.href));
  assert.equal(links.length, 8);
  for (const link of links) {
    assert.ok(link.startsWith(base + 'snapshots/'));
    JSON.parse(await readFile(resolve(dist, link.slice(base.length)), 'utf8'));
  }
  await page.getByRole('link', { name: '실험실', exact: true }).click();
  await page.locator('select[title="synthetic-v3-seed-42"]').waitFor();
  assert.deepEqual(await page.locator('.key-list b').allInnerTexts(), ['15,000', '3,000', '2,000']);
  await page.getByLabel('센서 선택').fill('sensor-9999');
  const last = page.locator('.events tr.data');
  assert.equal(await last.count(), 2);
  assert.equal(await last.last().locator('td').first().innerText(), '20000');
  await page.getByRole('link', { name: '플랫폼', exact: true }).click();
  console.log('Verified sensor 10,000 and event 20,000');
  const split = page.locator('.partition-drill');
  await split.waitFor();
  assert.match(await split.innerText(), /스플릿 브레인[\s\S]*240,000건/);
  const cases = split.getByRole('group', { name: '격리한 노드' }).getByRole('button');
  const stepsNetwork = split.getByRole('group', { name: '네트워크 복구 단계' }).getByRole('button');
  assert.equal(await cases.count(), 3);
  assert.equal(await stepsNetwork.count(), 4);
  assert.equal(await split.locator('a[href$="/fleet/partition/partition.json"]').count(), 1);
  assert.equal(await split.locator('a[href$="/52908053961"]').count(), 1);
  for (const [index, cycle] of partitionEvidence.cycles.entries()) {
    await cases.nth(index).click();
    assert.equal(await stepsNetwork.nth(1).getAttribute('aria-pressed'), 'true');
    for (const [phase, key] of ['before', 'during', 'recovered', 'newWrite'].entries()) {
      await stepsNetwork.nth(phase).click();
      const proof = cycle[key];
      const { kafka, worker } = proof;
      await checkIntegrity(split, proof.records);
      assert.equal(await split.locator('svg [data-cut="true"]').count(), phase === 1 ? 2 : 0);
      assert.equal(
        await split.locator('.partition-map strong').innerText(),
        '활성 워커 VM ' + worker.owner + ' · 연결 ' + (phase === 1 ? 2 : 6) + ' / 6방향',
      );
      assert.deepEqual(await split.locator('dd').allInnerTexts(), [
        worker.generation + '세대',
        kafka.data.isr.length + ' / 3',
        kafka.position.committed + ' / ' + kafka.position.end,
        proof.verifiedObjects + '개',
      ]);
      if (phase === 1) {
        assert.ok(
          (await split.locator('.partition-map').innerText()).includes('VM ' + cycle.target + ' 격리'),
        );
        assert.ok((await split.locator('.partition-map').innerText()).includes('40,000건'));
      }
    }
    assert.deepEqual(
      await split.locator('.partition-times strong').allInnerTexts(),
      [cycle.fencedMs, cycle.successorObservedMs, cycle.firstJobMs, cycle.reconciledMs].map(
        (n) => (n / 1000).toFixed(3) + '초',
      ),
    );
    await split.locator('summary').click();
    const notes = await split.locator('details').innerText();
    for (const value of [cycle.minority.brokerNoAck, '1047', (cycle.reconciledMs / 1000).toFixed(3) + '초']) {
      assert.ok(notes.includes(value));
    }
    await split.locator('summary').click();
  }
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 970 });
    for (const step of await stepsNetwork.all()) {
      await step.click();
      assert.ok(
        await split.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
    }
  }
  console.log('Verified all 12 states of the live-guest network split, worker terms and stored verdicts.');
  const service = page.locator('.service-drill');
  await service.waitFor();
  const guests = service.getByRole('group', { name: '서비스 장애 실험 선택' }).getByRole('button');
  const serviceSteps = service.getByRole('group', { name: '서비스 복구 단계' }).getByRole('button');
  assert.equal(await guests.count(), 3);
  assert.equal(await serviceSteps.count(), 4);
  assert.equal(await service.locator('a[href$="/fleet/k3s-service/service.json"]').count(), 1);
  for (const [index, cycle] of serviceEvidence.cycles.entries()) {
    await guests.nth(index).click();
    assert.equal(await serviceSteps.nth(1).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(
      await service.locator('.service-times strong').allInnerTexts(),
      [cycle.promotionObservedMs, cycle.firstJobMs, cycle.node.offThroughBothJobsMs, cycle.restoredMs].map(
        (ms) => (ms / 1000).toFixed(3) + '초',
      ),
    );
    for (const [i, key] of ['before', 'during', 'recovered', 'newWrite'].entries()) {
      await serviceSteps.nth(i).click();
      const state = cycle[key];
      const owner = state.worker;
      await checkIntegrity(service, state.records);
      assert.equal(
        await service.locator('.service-owner b').textContent(),
        '활성 워커 ' + owner.owner + '번 · ' + owner.generation + '세대',
      );
      assert.deepEqual(await service.locator('dd').allInnerTexts(), [
        state.apis.length + '대',
        state.storage.synced.length + '대',
        state.storage.garageUp.length + '대',
        state.kafka.data.isr.length + ' / 3',
        state.records + '건',
        state.kafka.position.committed + ' / ' + state.kafka.position.end,
        state.verifiedObjects + '개',
        state.kafka.position.lag + '건',
      ]);
    }
  }
  const nodes = page.locator('.node-drill');
  const rounds = nodes.getByRole('group', { name: '종료한 가상 머신' }).getByRole('button');
  const phases = nodes.getByRole('group', { name: '노드 장애 단계' }).getByRole('button');
  assert.equal(await rounds.count(), 3);
  assert.equal(await phases.count(), 5);
  assert.equal(await phases.nth(2).getAttribute('aria-pressed'), 'true');
  assert.equal(await nodes.locator('a[href$="/fleet/k3s-nodes/outage.json"]').count(), 1);
  await nodes.locator('summary').click();
  for (const [index, cycle] of nodeEvidence.cycles.entries()) {
    await rounds.nth(index).click();
    assert.equal(await rounds.nth(index).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(
      await nodes.locator('.node-time dd').allInnerTexts(),
      [cycle.firstJobMs, cycle.node.notReadyObservedMs, cycle.restoredMs].map(
        (n) => (n / 1000).toFixed(3) + '초',
      ),
    );
    for (const [i, key] of ['before', 'immediate', 'whileDown', 'recovered', 'newWrite'].entries()) {
      await phases.nth(i).click();
      const observed = cycle[key];
      const off = nodes.locator('[data-off=true]');
      const lost = i === 1 || i === 2;
      assert.equal(await phases.nth(i).getAttribute('aria-pressed'), 'true');
      assert.equal(await off.count(), lost ? 1 : 0);
      if (lost) assert.equal(await off.getAttribute('data-node'), String(cycle.target));
      assert.equal(await nodes.locator('.vm').count(), 3);
      const leader = nodes.locator('[data-leader=true]');
      assert.ok((await leader.innerText()).includes('KRaft ' + observed.controller));
      assert.deepEqual(
        await nodes.locator('.node-leaders strong').allInnerTexts(),
        [
          observed.data.leader,
          observed.offsets.leader,
          observed.controller,
          [cycle.node.leaderBefore, null, cycle.node.leaderDuring, cycle.node.leaderAfter, null][i],
        ]
          .filter((id) => id !== null)
          .map((id) => id + '번'),
      );
      const position = observed.position;
      assert.deepEqual(await nodes.locator('.drill-facts dd').allInnerTexts(), [
        observed.data.isr.length + ' / 3',
        observed.offsets.isr.length + ' / 3',
        position.committed + ' / ' + position.end,
        '0건',
      ]);
      const proof = [
        cycle.beforeProof,
        cycle.firstProof,
        cycle.outageProof,
        cycle.recoveredProof,
        cycle.newWriteProof,
      ][i];
      await checkIntegrity(nodes, proof.records);
      assert.equal(
        await nodes.locator('.node-progress strong').innerText(),
        proof.verifiedObjects + '개 일치',
      );
    }
  }
  for (const width of [320, 360, 390, 520, 620, 621, 768, 860, 861, 1440]) {
    await page.setViewportSize({ width, height: 930 });
    for (const stage of [0, 2, 4]) {
      await phases.nth(stage).click();
      assert.ok(
        await nodes.evaluate(
          (el) =>
            [
              el,
              ...el.querySelectorAll('button, .vm, .vm-roles, .node-leaders, .node-time, .node-progress'),
            ].every((item) => item.scrollWidth <= item.clientWidth + 1) &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
        'Node drill overflow at ' + width,
      );
    }
  }
  await nodes.locator('summary').click();
  console.log('Verified all 15 VM states, leadership, timings and results on the recorded Pages build.');
  const cluster = page.locator('.kafka-ha');
  await cluster.getByRole('heading', { name: 'Kafka 장애와 복제 복구' }).waitFor();
  const modes = cluster.getByRole('group', { name: '장애 대상' }).getByRole('button');
  const steps = cluster.locator('[aria-controls="ha-detail"]');
  assert.equal(await modes.count(), 4);
  for (const scenario of [0, 1]) {
    await modes.nth(scenario).click();
    assert.equal(await steps.nth(1).getAttribute('aria-pressed'), 'true');
    const offline = cluster.locator('.ha-nodes thead [data-offline=true]');
    const metrics = cluster.locator('.drill-facts dd');
    let target;
    for (const i of [0, 1, 2]) {
      await steps.nth(i).click();
      const rows = cluster.locator('tbody tr');
      assert.equal(await rows.count(), 2);
      const leader = rows.nth(scenario).locator('[data-leader=true]');
      const id = await leader.evaluate((cell) => cell.cellIndex);
      if (i === 0) target = id;
      assert.equal(await offline.count(), i === 1 ? 1 : 0);
      if (i === 1) {
        assert.notEqual(id, target);
        assert.equal(await offline.innerText(), '브로커 ' + target);
        assert.equal(await cluster.locator('td[data-offline=true]').count(), 2);
        assert.ok((await cluster.locator('#ha-detail').innerText()).includes('미처리 0건'));
      }
      for (const n of [0, 1]) assert.equal(await metrics.nth(n).innerText(), i === 1 ? '2 / 3' : '3 / 3');
      const count = scenario + (i === 0 ? 1 : 2);
      assert.equal(await metrics.last().innerText(), count + ' / ' + count);
    }
  }
  await modes.nth(2).click();
  const details = cluster.locator('#ha-detail');
  const dual = cluster.locator('.ha-transfer');
  await dual.locator('summary').click();
  assert.match(await dual.innerText(), /같은 작업 ID[\s\S]*60,000건/);
  const claims = dual.locator('dd');
  assert.deepEqual(await claims.locator('strong').allTextContents(), [
    '커밋 2 / 3',
    '커밋 3 / 3',
    '커밋 3 / 3',
  ]);
  for (const [i, [g, n, remaining]] of [
    [2, 3, 1],
    [3, 2, 0],
    [3, 3, 0],
  ].entries()) {
    const content = await claims.nth(i).innerText();
    assert.ok(
      content.includes('워커 ' + g + '세대 · 브로커 ' + n + '대') &&
        content.includes('미처리 ' + remaining + '건'),
    );
  }
  assert.equal(await dual.locator('a[href$="/fleet/kafka/handoff.json"]').count(), 1);
  for (const width of [320, 390, 600, 715, 716, 768, 1440]) {
    await page.setViewportSize({ width, height: 930 });
    assert.ok(await dual.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await dual.locator('summary').click();
  console.log('Verified the prior standby completed the pending offset while the data leader stayed down.');
  const controller = cluster.locator('.ha-control');
  for (const [n, [nodes, position]] of [
    [2, '2 / 2'],
    [1, '미측정'],
    [2, '3 / 3'],
    [3, '3 / 3'],
  ].entries()) {
    await steps.nth(n).click();
    assert.equal(await details.locator('td[data-offline=true]').count(), 2 * (3 - nodes));
    assert.equal(await details.locator('.drill-facts dd').last().innerText(), position);
    if (n === 1) {
      const text = await details.innerText();
      assert.ok(
        text.includes('NotEnoughReplicasException') && text.includes('RETRYING') && text.includes('0건'),
      );
    }
  }
  await controller.locator('summary').click();
  assert.ok((await controller.innerText()).includes('중단 중 확정된 위치'));
  await controller.locator('summary').click();
  await modes.nth(3).click();
  const newLeader = details.locator('.ha-nodes tbody tr').first().locator('[data-leader=true]');
  let original;
  for (const [i, count] of [1, 2, 2, 3].entries()) {
    await steps.nth(i).click();
    assert.equal(await details.locator('[data-offline=true]').count(), i === 1 ? 3 : 0);
    const cell = await newLeader.evaluate((el) => el.cellIndex);
    if (i === 0) original = cell;
    if (i === 1) assert.notEqual(cell, original);
    if (i > 1) assert.equal(cell, original);
    assert.equal(await details.locator('.drill-facts dd').last().innerText(), count + ' / ' + count);
  }
  for (const width of [320, 390, 600, 601, 768, 1440]) {
    await page.setViewportSize({ width, height: 1024 });
    for (const mode of [0, 1, 2, 3]) {
      await modes.nth(mode).click();
      for (const step of await steps.all()) {
        await step.click();
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          'Kafka overflow at width ' + width + ' in scenario ' + mode,
        );
      }
    }
  }
  console.log('Verified blank-volume recovery and a new write through the rebuilt leader.');
  await modes.first().click();
  await checkIntegrity(cluster, 3);
  console.log('Verified leader replacement, writes during each outage and full ISR recovery.');
  for (const [index, status] of ['Healthy', 'Healthy', 'Degraded', 'Healthy'].entries()) {
    await page.locator('[aria-controls="deployment-detail"]').nth(index).click();
    assert.ok((await page.locator('#deployment-detail').innerText()).includes(status));
  }
  const bu = page.locator('[aria-controls="broker-detail"]');
  await bu.nth(0).click();
  for (const [i, parts] of [
    ['0', ['RETRYING', 'DISPATCH', '측정 불가']],
    ['1', ['2 / 3', '7개']],
    ['2', ['2 / 3', '7개']],
    ['3', ['3 / 3', '9개', '1,024건']],
  ]) {
    await bu.nth(Number(i)).click();
    const labels = await page.locator('#broker-detail').innerText();
    for (const v of parts) assert.ok(labels.includes(v), labels);
  }
  const handoff = page.locator('.broker-handoff');
  await handoff.locator('summary').click();
  const detail = await handoff.innerText();
  assert.ok(detail.includes('RETRYING') && detail.includes('2 → 3') && detail.includes('1,024건'));
  await handoff.locator('summary').click();
  console.log('Verified combined outage and handoff.');
  console.log('Verified Kafka retry, consumption offsets and preserved objects.');
  await page.getByRole('link', { name: '분석', exact: true }).click();
  await page.locator('nav a[aria-current=page]').filter({ hasText: '분석' }).waitFor();
  for (const [index, count] of [2, 4, 3, 3].entries()) {
    await page.locator('[aria-controls="lake-detail"]').nth(index).click();
    assert.equal(await page.locator('.lake-files > div').count(), count);
    assert.equal(await page.locator('.lake-version b').innerText(), index ? 'Trino 1,024행' : 'Trino 12행');
  }
  for (const width of [320, 360, 390, 520, 721, 768, 940, 941, 1024, 1041, 1440]) {
    await page.setViewportSize({ width, height: 975 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
  }
  console.log('Verified historical reads, compaction and expiration on 11 viewport widths.');
  const jtab = page.getByRole('link', { name: '기술 노트', exact: true });
  await jtab.click();
  assert.equal(await page.getByRole('link', { name: '실측 화면 보기' }).getAttribute('href'), '#platform');
  const questions = page.locator('.practice-topics button');
  const options = page.locator('.practice-choices button');
  for (const [i, answer] of [1, 0, 0, 1].entries()) {
    await questions.nth(i).click();
    assert.equal(await page.locator('#practice-feedback').innerText(), '');
    await options.nth(1 - answer).click();
    assert.ok((await page.locator('#practice-feedback').innerText()).includes('다시 살펴보세요'));
    await options.nth(answer).click();
    assert.ok((await page.locator('#practice-feedback').innerText()).includes('맞습니다'));
  }
  console.log('Verified both choices in four hands-on exercises.');
  const intervals = await page.locator('.ticks i').evaluateAll((bars) =>
    bars.map((bar) => {
      const container = bar.parentElement.getBoundingClientRect();
      const rect = bar.getBoundingClientRect();
      return [
        Math.round(((rect.x - container.x) * 12) / container.width),
        Math.round((rect.width * 12) / container.width),
      ];
    }),
  );
  assert.deepEqual(intervals, [
    [0, 4],
    [2, 4],
    [6, 2],
    [11, 1],
  ]);
  const machines = page.getByRole('group', { name: '측정 환경' }).getByRole('button');
  assert.equal(await machines.count(), 2);
  const placements = page.getByRole('group', { name: '구간 배치' }).getByRole('button');
  const sizes = page.getByRole('group', { name: '구간 수' }).getByRole('button');
  for (let j = 0; j < Math.max(await machines.count(), 1); j++) {
    if (await machines.count()) {
      await machines.nth(j).click();
      assert.ok(
        (await page.locator('.measure-result small').first().innerText()).includes(
          await machines.nth(j).innerText(),
        ),
      );
    }
    for (const i of [0, 1]) {
      await placements.nth(i).click();
      for (const [k, n] of [64, 512, 4096].entries()) {
        await sizes.nth(k).click();
        const results = await page.locator('.measure-result strong').allInnerTexts();
        assert.deepEqual(results, [
          (i ? 9 : (n / 4) * 9).toLocaleString('ko-KR') + 'ms',
          (i ? n / 2 : 2).toLocaleString('ko-KR') + '건',
        ]);
        assert.equal(await page.locator('.measure-result dd').count(), 2);
      }
    }
  }
  console.log('Verified JMH results and closed-form expectations.');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ['기술 노트', '플랫폼', '분석', '실행 비교', '실험실']) {
      await page.getByRole('link', { name, exact: true }).click();
      await page.locator('nav a[aria-current=page]').filter({ hasText: name }).waitFor();
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + ' ' + width,
      );
    }
  }
  assert.deepEqual(problems, []);
  console.log('Recorded site verified without network access.');
} finally {
  await browser.close();
}

async function checkIntegrity(panel, jobs) {
  const box = panel.locator('.integrity');
  const count = (n) => (n * jobs).toLocaleString('ko-KR') + '건';
  assert.ok((await box.locator('strong').innerText()).includes('판정 ' + count(20_000)));
  assert.deepEqual(await box.locator('li b').allInnerTexts(), ['0건', '0건', '0건']);
  assert.equal(
    await box.locator('p').innerText(),
    '성공 ' + count(15_000) + ' · 검증 실패 ' + count(3_000) + ' · 입력 중복 ' + count(2_000),
  );
}
