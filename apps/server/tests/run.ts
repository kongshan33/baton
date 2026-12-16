import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { run } from 'node:test';
import { schedule } from './schedule.js';
import { spec } from 'node:test/reporters';

function probe(file: string, args: string[]) {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : '';
}

// Apple's /usr/bin/git selects the developer toolchain on every invocation. Resolve
// it once for this run only. Never shadow a custom Git or other developer tools.
function useSelectedGit() {
  if (process.platform !== 'darwin') return;
  if (probe('/usr/bin/which', ['git']) !== '/usr/bin/git') return;
  const git = probe('/usr/bin/xcrun', ['--find', 'git']);
  if (!isAbsolute(git) || git === '/usr/bin/git') return;
  // Apple's Git locates helpers and templates relative to argv[0]. Mirror
  // its prefix without adding an entire developer toolchain to PATH or
  // starting an extra shell for every Git invocation.
  const prefix = dirname(dirname(git));
  if (!existsSync(join(prefix, 'share/git-core/templates'))) return;
  const root = mkdtempSync(join(tmpdir(), 'baton-test-git-'));
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const launcher = join(bin, 'git');
    symlinkSync(git, launcher);
    for (const dir of ['share', 'libexec', 'etc']) {
      const target = join(prefix, dir);
      if (existsSync(target)) symlinkSync(target, join(root, dir));
    }
    const helpers = probe('/usr/bin/git', ['--exec-path']);
    const selected = probe(launcher, ['--exec-path']);
    if (!helpers || !selected || realpathSync(selected) !== realpathSync(helpers)) return;
    process.env.PATH = bin + ':' + process.env.PATH;
  } catch {
    // Nonstandard installation or restricted temp directory. Keep the system Git.
  }
}

const files = process.argv.slice(2).map((file) => resolve(file));
if (!files.length) throw new Error('No server test files supplied');
useSelectedGit();

// Share only Node bytecode across short-lived test processes, never application
// state. Respect caller-managed caches and V8 coverage instrumentation.
if (
  !process.env.NODE_COMPILE_CACHE &&
  !process.env.NODE_V8_COVERAGE &&
  !process.env.NODE_DISABLE_COMPILE_CACHE
) {
  const dir = mkdtempSync(join(tmpdir(), 'baton-test-bytecode-'));
  process.env.NODE_COMPILE_CACHE = dir;
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
}

// Each file may start Git, Chrome and supervised workers of its own. Avoid
// scheduling another whole test process on every macOS hyperthread.
const physical =
  process.platform === 'darwin' ? Number(probe('/usr/sbin/sysctl', ['-n', 'hw.physicalcpu'])) : 0;
const concurrency = Math.max(1, Math.min(availableParallelism() - 1, physical || Infinity));
const started = performance.now();
const active = new Set<string>();
const elapsed = new Map<string, number>();
const totals = { tests: 0, suites: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0 };
let success = true;
const progress = setInterval(() => {
  console.error(
    `[server] ${elapsed.size}/${files.length} files complete · ${[...active].map((f) => basename(f)).join(', ')}`,
  );
}, 30000).unref();

// Each call uses Node's process isolation and its own spec reporter. Preserve
// diagnostics and failures but emit just one aggregate plan for the run.
process.exitCode = 1;
await schedule(files, concurrency, async (file) => {
  const start = performance.now();
  active.add(file);
  let summarized = false;
  const tests = run({ files: [file], concurrency: 1 });
  tests.on('test:summary', ({ file, counts, success: ok }) => {
    if (file) return;
    summarized = true;
    success &&= ok && counts.tests > 0;
    const metrics: Record<string, number> = counts;
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += metrics[key];
  });
  const report = tests
    .filter((event) => event.type !== 'test:diagnostic' || event.data.file !== undefined)
    .compose(spec());
  for await (const chunk of report) process.stdout.write(chunk);
  success &&= summarized;
  elapsed.set(file, performance.now() - start);
  active.delete(file);
});
clearInterval(progress);
const duration = performance.now() - started;
console.error(
  '[server] slowest files: ' +
    [...elapsed]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([file, ms]) => basename(file) + ' ' + (ms / 1000).toFixed(1) + 's')
      .join(', '),
);
for (const [key, count] of Object.entries({ ...totals, duration_ms: duration.toFixed(3) }))
  console.log('ℹ ' + (key === 'passed' ? 'pass' : key === 'failed' ? 'fail' : key) + ' ' + count);
if (success && elapsed.size === files.length && totals.tests > 0) process.exitCode = 0;
