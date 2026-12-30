import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const revision = 'c7540354fca2bd65d4cdcb576e7fba9ddd483928';
const root = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'lab-parity-'));
try {
  const baseline = ['SensorEvent.java', 'SensorProcessor.java', 'SyntheticScenario.java'].map((file) => {
    const path = 'apps/api/src/main/java/io/github/devdooly/platformlab/demo/' + file;
    const source = execFileSync('git', ['show', revision + ':' + path], { cwd: root, windowsHide: true });
    writeFileSync(join(dir, file), source);
    return join(dir, file);
  });
  const current = ['Reading', 'Outcome', 'SensorRules', 'Samples'].map((name) =>
    join(root, 'apps/api/src/main/java/io/github/devdooly/lab/sensor', name + '.java'));
  const options = { cwd: dir, stdio: 'inherit', windowsHide: true };
  execFileSync('javac', ['--release', '21', '-encoding', 'UTF-8', '-d', dir,
    ...baseline, ...current, join(import.meta.dirname, 'Parity.java')], options);
  execFileSync('java', ['-cp', dir, 'Parity'], options);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
