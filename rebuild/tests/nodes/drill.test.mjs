import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observe } from '../integration/ha/checks.mjs';
import { marker } from './drill.mjs';

test('관리 연결이 끊기면 생존 브로커와 기존 커밋 위치를 다시 확인한 뒤 메타데이터를 기록한다', async () => {
  const topics = {
    leader: 1,
    isr: [1, 3],
    replicas: [1, 2, 3],
    minIsr: 2,
    unclean: 'false',
    replicaLag: { 1: 0, 3: 0 },
  };
  const view = {
    cluster: 'fixture',
    voters: [101, 102, 103],
    brokers: [1, 3],
    controller: 103,
    epoch: 6,
    data: { ...topics, id: 'a'.repeat(22) },
    offsets: { ...topics, id: 'b'.repeat(22) },
    position: { committed: 10, end: 10, lag: 0 },
    highWatermark: 37,
  };
  const calls = [];
  const ha = {
    cluster: view.cluster,
    async probe(op = 'status') {
      calls.push(op);
      if (calls.length === 1) throw new Error('status: DisconnectException');
      if (calls.length === 2) return { ...view, position: { committed: 9, end: 10, lag: 1 } };
      if (calls.length === 3) return view;
      if (op === 'node-write-2') return { ...view, markerReplicas: 2, highWatermark: 43 };
      return { ...view, highWatermark: 44, voterEnds: { 101: 44, 102: -1, 103: 45 } };
    },
  };
  const result = await marker(ha, 2, { controller: 102, epoch: 5, highWatermark: 32 }, observe(ha), 10);
  assert.deepEqual(calls, ['status', 'status', 'status', 'node-write-2', 'status']);
  assert.equal(result.observedBeforeWrite, 37);
  assert.equal(result.committed, 43);
  assert.equal(result.leader, 103);
  assert.deepEqual(result.activeEnds, [44, 45]);
});
