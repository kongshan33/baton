import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const browsers = new Set(['web-e2e', 'mcp-draft-card']);
const unit = 'apps/server/tests/unit/';
const web = 'apps/web/src/';
const server = 'apps/server/';
const fast = [
  ...[
    'layers',
    'seatbelt-architecture',
    'web-boundary',
    'p6-detect-golden',
    'task-journal',
    'core',
    'gate',
    'p6-sandbox',
    'test-runner',
    'test-plan',
  ].map((name) => unit + name + '.test.ts'),
  web + 'model.test.ts',
  web + 'TaskJournal.test.tsx',
];

export function changes() {
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  // HEAD covers staged and unstaged changes. Keep both sides of renames.
  return [
    ...new Set([
      ...git('diff', '--no-renames', '--name-only', '-z', 'HEAD', '--'),
      ...git('ls-files', '--others', '--exclude-standard', '-z'),
    ]),
  ];
}

export function inventory() {
  return [...globSync(unit + '*.test.ts'), ...globSync(web + '**/*.test.{ts,tsx}')].sort();
}

// Paths are repository-relative. Use the compiler's scanner for imports, re-exports
// and literal dynamic imports, including .js specifiers in NodeNext source.
export async function affected(changed: string[], tests: string[], sources: Map<string, string>) {
  const all = new Set([...sources.keys(), ...changed]);
  const reverse = new Map<string, Set<string>>();
  const ts = await import('typescript');
  for (const [file, source] of sources) {
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const base = join(dirname(file), fileName.replace(/\.js$/, ''));
      for (const suffix of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
        const dep = base + suffix;
        if (!all.has(dep)) continue;
        if (!reverse.has(dep)) reverse.set(dep, new Set());
        reverse.get(dep)!.add(file);
      }
    }
  }
  const selected = new Set<string>();
  for (const path of changed) {
    if (path.startsWith('docs/') || (!path.includes('/') && path.endsWith('.md'))) continue;
    if (!path.startsWith('apps/web/') && !path.startsWith(server)) return tests;
    if (
      /^apps\/server\/src\/(domain\/|store\/|core\/|server\/(types|auth|permissions)\.ts|workspace\/.*(selftest|sandbox|check))/.test(
        path,
      )
    )
      return tests;
    const scope = path.startsWith(server) ? server : 'apps/web/';
    // Non-module dependencies (workers, fixture scripts, manifests and setup)
    // cannot safely be inferred from static imports alone.
    const paths = new Set([path]);
    for (const p of paths) for (const consumer of reverse.get(p) ?? []) paths.add(consumer);
    const hits = tests.filter((file) => paths.has(file));
    if (
      !hits.length ||
      /(?:-worker|test-setup|test-plan|tests\/run)\.ts$/.test(path) ||
      path.includes('/fixtures/') ||
      path.includes('/cli/')
    ) {
      for (const file of tests) if (file.startsWith(scope)) selected.add(file);
    }
    for (const file of hits) selected.add(file);
  }
  return tests.filter((file) => selected.has(file));
}

export async function plan(mode: string) {
  const tests = inventory();
  switch (mode) {
    case 'test:server':
      return tests.filter((file) => file.startsWith(unit));
    case 'test:e2e':
      return tests.filter(
        (file) => file.startsWith(unit) && browsers.has(basename(file, '.test.ts')),
      );
    case 'test:fast':
      for (const file of fast)
        if (!tests.includes(file)) throw new Error('Missing smoke test: ' + file);
      return fast;
    case 'test:changed': {
      const paths = changes();
      if (!paths.length) return [];
      const files = ['apps/server/src/**/*.ts', 'apps/server/tests/**/*.ts', web + '**/*.{ts,tsx}'];
      return affected(
        paths,
        tests,
        new Map(globSync(files).map((file) => [file, readFileSync(file, 'utf8')])),
      );
    }
    default:
      throw new Error('Unknown test script: ' + mode);
  }
}
