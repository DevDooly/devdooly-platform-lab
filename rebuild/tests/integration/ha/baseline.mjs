import { withLab } from '../fixture.mjs';
import { all, audit, inputs, observe, pair, printReport } from './checks.mjs';

const report = await withLab(
  async ({ db, ha, jarSha256 }) => {
    const lab = await pair(db);
    const inspect = observe(ha);
    for (let n = 1; n <= inputs.length; n++) await lab.send(n);
    const { stage, proof } = await audit(lab, db, inspect, all, 3);
    console.error('Broker and offset replicas fully synchronized. All three records verified.');
    return { kind: 'kafka-ha-baseline', schemaVersion: 2, jarSha256, stage, ...proof };
  },
  { multiBroker: true },
);
printReport(report);
