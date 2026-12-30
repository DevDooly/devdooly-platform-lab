import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const root = import.meta.dirname;
const windows = process.platform === 'win32';
const web = join(root, 'apps/lab-web');
const api = join(root, 'apps/api');
const action = process.argv[2] ?? 'start';
if (!['build', 'start', 'run'].includes(action)) {
  throw new Error('node lab.mjs [build|start|run]');
}

function run(dir, program, ...args) {
  const result = spawnSync(program, args, { cwd: dir, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (action !== 'run') {
  if (!process.env.JAVA_HOME) {
    const info = spawnSync('java', ['-XshowSettings:properties', '-version'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const home = info.stderr?.match(/java\.home = (.+)/)?.[1].trim();
    if (!home) throw new Error('JDK 21을 설치하고 JAVA_HOME을 지정하세요.');
    process.env.JAVA_HOME = home;
  }
  process.env.ASTRO_TELEMETRY_DISABLED = '1';
  for (const args of [['ci', '--no-audit', '--no-fund'], ['test'], ['run', 'check'], ['run', 'build']]) {
    if (windows) run(web, 'cmd.exe', '/d', '/c', 'npm.cmd', ...args);
    else run(web, 'npm', ...args);
  }
  const goals = ['-B', '-ntp', 'clean', 'verify'];
  if (windows) run(api, 'cmd.exe', '/d', '/c', 'mvnw.cmd', ...goals);
  else run(api, 'sh', './mvnw', ...goals);
}
if (action !== 'build') {
  console.log('DevDooly Platform Lab → http://127.0.0.1:8080');
  run(root, 'java', '-jar', 'apps/api/target/lab.jar');
}
