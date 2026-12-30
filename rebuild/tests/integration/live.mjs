import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const observation = '/api/worker/observation';
const samples = new Map([
  ['submit 42', 'synthetic-v1-seed-42'],
  ['submit 43', 'synthetic-v1-seed-43'],
  ['submit max', 'synthetic-v2-seed-42'],
]);
const help =
  '명령어   submit 42  |  submit 43  |  submit max  |  status  |  cluster  |  fail data  |  fail offsets  |  recover  |  handoff  |  exit';

async function* terminal() {
  const lines = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
  const close = () => lines.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  try {
    yield* lines;
  } finally {
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
    close();
  }
}

// The session accepts commands, never shell text, credentials or caller-supplied job IDs.
export async function live({ startApi, launch, until }, commands, print = console.log, ha) {
  const api = await startApi();
  let active = launch('worker');
  let generation = 0;
  let offline;
  async function cluster() {
    const { publicState } = await import('./ha/checks.mjs');
    const { verifyTopology } = await import('./ha/nodes.mjs');
    const available = [1, 2, 3].filter((id) => id !== offline);
    const state = await until(
      'Kafka cluster ready',
      async () => {
        const view = await ha.probe();
        verifyTopology(view, ha.cluster, available);
        return view;
      },
      100,
    );
    print(JSON.stringify(publicState(state)));
    return state;
  }

  async function pair() {
    const expected = generation + 1;
    await active.waitFor('active worker', async () => {
      const view = await api.get(observation);
      return (
        view.enabled &&
        view.state === 'IDLE' &&
        view.heartbeatAt &&
        view.generation === expected &&
        active.stdout.includes('LAB_WORKER_ACTIVE generation=' + expected)
      );
    });
    generation = expected;
    const standby = launch('worker');
    await standby.waitFor('standby worker', () => standby.stdout.includes('LAB_WORKER_STANDBY'));
    if (active.exited || standby.stdout.includes('LAB_WORKER_ACTIVE'))
      throw new Error('Worker ownership changed');
    print('워커 세대 ' + generation + ' · active 1개 · standby 1개');
    return standby;
  }

  async function submit(id) {
    const client = launch('submit', { id });
    await until('submit completion', () => client.exited);
    if (client.code !== 0 || !client.stdout.includes('LAB_SUBMITTED')) throw client.failure();
    print('접수 ' + id);
    await active.waitFor('worker export', async () => {
      const view = await api.get(observation);
      const item = view.items.find((row) => row.id === id);
      return (
        view.generation === generation &&
        view.state === 'IDLE' &&
        item?.admission === 'RELEASED' &&
        item.dispatch === 'COMMITTED' &&
        item.exportStatus === 'EXPORTED' &&
        view.lag === 0 &&
        Date.parse(view.lagObservedAt) >= Date.parse(item.submittedAt)
      );
    });
    print('저장 확인 ' + id + ' · Kafka lag 0 · 슬롯 해제');
  }

  let standby = await pair();
  await submit(samples.get('submit 42'));
  print('플랫폼  ' + api.url + '/#platform');
  print('실험실  ' + api.url + '/#lab');
  print(help);
  for await (const line of commands) {
    const command = line.trim().toLowerCase().replace(/\s+/g, ' ');
    if (command === 'exit' || command === 'quit') break;
    for (const child of [api, active, standby]) if (child.exited) throw child.failure();
    if (samples.has(command)) {
      await submit(samples.get(command) + '-job-' + randomBytes(6).toString('hex'));
    } else if (command === 'status') {
      const { state, stage, generation, heartbeatAt, lag, lagObservedAt } = await api.get(observation);
      print(JSON.stringify({ state, stage, generation, heartbeatAt, lag, lagObservedAt }));
    } else if (command === 'cluster' && ha) {
      await cluster();
    } else if ((command === 'fail data' || command === 'fail offsets') && ha) {
      if (offline) {
        print('먼저 recover로 기존 브로커를 복구하세요.');
        continue;
      }
      const before = await cluster();
      offline = (command === 'fail data' ? before.data : before.offsets).leader;
      ha.crash(offline);
      print('강제 종료한 브로커 ' + offline);
      await cluster();
      ha.down(offline);
    } else if (command === 'recover' && ha) {
      if (!offline) {
        print('중단한 브로커가 없습니다.');
        continue;
      }
      ha.restart(offline);
      offline = undefined;
      await cluster();
      print('두 토픽의 복제본 3개가 모두 동기화됐습니다.');
    } else if (command === 'handoff') {
      await active.stop();
      active = standby;
      standby = await pair();
    } else print(help);
  }
}

if (import.meta.main) {
  const fixture = await import('./fixture.mjs');
  await fixture.withLab(({ ha }) => live(fixture, terminal(), console.log, ha), { multiBroker: true });
}
