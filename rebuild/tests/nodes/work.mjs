import assert from 'node:assert/strict';
import { withLab } from '../integration/fixture.mjs';
import { all, audit, observe, pair } from '../integration/ha/checks.mjs';

const nodeCluster = process.env.LAB_NODE_CLUSTER;
assert.match(nodeCluster, /^[a-zA-Z0-9_-]{22}$/);
const result = await withLab(
  async ({ db, ha, jarSha256 }) => {
    const lab = await pair(db);
    const inspect = observe(ha);
    let last;
    for (const count of [1, 2, 3]) {
      await lab.send(count);
      last = await audit(lab, db, inspect, all, count, last?.state);
    }
    return { jarSha256, stage: last.stage, ...last.proof };
  },
  { multiBroker: true, nodeCluster },
);
console.log(JSON.stringify(result));
