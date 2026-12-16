// The full npm test owns builds and runs Vitest separately. Focused scripts
// are self-contained and never select a live provider or a stale build file.
import { basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { browsers, plan } from '../apps/server/tests/test-plan.ts';

const mode = process.env.npm_lifecycle_event;
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--list')) throw new Error('Only --list is supported');
const files = await plan(mode);
const server = files.filter((f) => f.startsWith('apps/server/'));
const web = files.filter((f) => f.startsWith('apps/web/'));
console.log(`[${mode}] ${server.length} server files, ${web.length} Vitest files`);
if (args.includes('--list')) {
  for (const file of files) console.log(file);
  process.exit(0);
}
function run(cmd, ...args) {
  const result = spawnSync(cmd, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (server.length) {
  if (mode !== 'test:server') {
    run('npm', 'run', 'build:test');
    if (server.some((f) => browsers.has(basename(f, '.test.ts')))) run('npm', 'run', 'build:web');
  }
  run(
    process.execPath,
    'apps/server/build/tests/run.js',
    ...server.map((f) => f.replace('/tests/', '/build/tests/').replace(/\.ts$/, '.js')),
  );
} else if (mode === 'test:server' || mode === 'test:e2e') throw new Error('Missing server tests');
if (web.length)
  run(
    'npm',
    'run',
    'test',
    '-w',
    '@baton/web',
    '--',
    ...web.map((f) => f.slice('apps/web/'.length)),
  );
