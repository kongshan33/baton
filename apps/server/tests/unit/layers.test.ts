import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
// Each apps/server/src/ directory may import only from the directories listed here (and itself).
const allowed: Record<string, string[]> = {
  domain: [],
  store: ['domain'],
  core: ['domain', 'store'],
  agents: ['domain', 'store'],
  workspace: ['domain', 'store', 'core'],
  // Planned for P6; listed so new modules land in an existing rule.
  checks: ['domain', 'store', 'core', 'workspace'],
  git: ['domain', 'store', 'core', 'workspace'],
  gate: ['domain', 'store', 'core', 'workspace', 'checks'],
  knowledge: ['domain', 'store', 'core', 'agents', 'workspace'],
  workflow: [
    'domain',
    'store',
    'core',
    'agents',
    'workspace',
    'checks',
    'git',
    'gate',
    'knowledge',
  ],
  coordinator: [
    'domain',
    'store',
    'core',
    'agents',
    'workspace',
    'checks',
    'git',
    'gate',
    'knowledge',
    'workflow',
  ],
  discussion: [
    'domain',
    'store',
    'core',
    'agents',
    'workspace',
    'checks',
    'git',
    'gate',
    'knowledge',
    'workflow',
    'coordinator',
  ],
  projects: [
    'domain',
    'store',
    'core',
    'agents',
    'workspace',
    'checks',
    'git',
    'gate',
    'knowledge',
    'workflow',
  ],
  server: [
    'domain',
    'store',
    'core',
    'agents',
    'workspace',
    'checks',
    'git',
    'gate',
    'knowledge',
    'workflow',
    'coordinator',
    'discussion',
    'projects',
  ],
  cli: [
    'domain',
    'store',
    'core',
    'agents',
    'workspace',
    'checks',
    'git',
    'gate',
    'knowledge',
    'workflow',
    'coordinator',
    'discussion',
    'projects',
    'server',
  ],
};
test('src modules only import from lower layers', () => {
  const violations: string[] = [];
  const src = 'apps/server/src';
  const dirs = readdirSync(src, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const dir of dirs) {
    if (dir.name === 'web') continue; // Static browser assets, not TypeScript modules.
    assert.ok(allowed[dir.name], `src/${dir.name} has no layer rule`);
    const files = readdirSync(join(src, dir.name), { recursive: true }) as string[];
    for (const file of files.filter((f) => f.endsWith('.ts'))) {
      const path = join(src, dir.name, file);
      for (const [, spec] of readFileSync(path, 'utf8').matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
        const target = relative(src, normalize(join(dirname(path), spec))).split('/')[0];
        if (target !== dir.name && !allowed[dir.name].includes(target))
          violations.push(`${path} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});
