import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { withLab } from '../integration/fixture.mjs';
import { drill } from './drill.mjs';

const nodeCluster = process.env.LAB_NODE_CLUSTER;
assert.match(nodeCluster, /^[a-zA-Z0-9_-]{22}$/);
const lines = createInterface({ input: process.stdin, terminal: false });
const answers = lines[Symbol.asyncIterator]();
async function control(op, target) {
  console.log(JSON.stringify({ op, target }));
  const answer = await answers.next();
  assert.equal(answer.done, false, 'Machine controller closed the session');
  const reply = JSON.parse(answer.value);
  assert.equal(reply.op, op);
  assert.equal(reply.target, target);
  return reply.data;
}

try {
  const result = await withLab((ctx) => drill(ctx, control), { multiBroker: true, nodeCluster });
  console.log(JSON.stringify(result));
} finally {
  lines.close();
  process.stdin.pause();
}
