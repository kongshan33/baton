import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Store } from '../../src/store/store.js';
import { Registry } from '../../src/agents/registry.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import { discoverHarnesses, discover, agentGate, searchDirs } from '../../src/projects/discover.js';

const script = (version: string, extra = '') => `#!/bin/sh\necho ${version}\n${extra}`;

function dirsFixture(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'discover-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, 'a'),
    b = join(root, 'b'),
    c = join(root, 'c');
  for (const d of [a, b, c]) mkdirSync(d);
  writeFileSync(join(a, 'codex'), script('1.2.3'));
  writeFileSync(join(a, 'claude'), script('2.1.9'));
  writeFileSync(join(a, 'dsh'), script('0.3.0'));
  writeFileSync(join(b, 'codex'), script('9.9.9'));
  writeFileSync(join(b, 'claude'), script('x y z')); // no version
  writeFileSync(join(c, 'not-executable'), script('1.0.0'));
  symlinkSync(join(b, 'claude'), join(a, 'linked-claude')); // not named after a harness
  for (const [d, name] of [
    [a, 'codex'],
    [a, 'claude'],
    [a, 'dsh'],
    [b, 'codex'],
    [b, 'claude'],
  ])
    chmodSync(join(d, name), 0o755);
  return { root, a, b };
}

test('Property 73: discovery picks the first executable per harness and reuses verified fingerprints', async (t) => {
  const { root, a, b } = dirsFixture(t);
  const executable = (path: string) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };
  const found = discoverHarnesses([join(root, 'relative-ignored'), a, b], executable);
  assert.deepEqual(found, [
    { kind: 'claude', path: join(a, 'claude') },
    { kind: 'codex', path: join(a, 'codex') },
    { kind: 'dsh', path: join(a, 'dsh') },
  ]);
  assert.ok(searchDirs().every((d) => isAbsolute(d)));

  const store = new Store(join(root, 'state', 'control.sqlite'));
  t.after(() => store.close());
  const registry = new Registry(store);
  const kill = async (pid: number, { graceMs }: { graceMs: number }) => {
    void graceMs;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* Already gone. */
    }
    return { killed: true };
  };

  // Nothing registered: each harness reports its version and no certification is reused.
  const first = await discover(registry, kill, [a]);
  assert.deepEqual(
    first.map((h) => [h.kind, h.reportedVersion]),
    [
      ['claude', '2.1.9'],
      ['codex', '1.2.3'],
      ['dsh', '0.3.0'],
    ],
  );
  assert.ok(first.every((h) => h.developer === false && h.reviewer === false));
  assert.deepEqual(agentGate(registry), {
    ok: false,
    reason: '没有已验证开发角色的 Agent',
    link: '/agents',
  });

  // Register codex at its discovered fingerprint and verify the developer role: reuse applies.
  registry.register({
    id: 'codex',
    kind: 'codex',
    command: [join(a, 'codex')],
    version: '1.2.3',
    environment: 'builtin',
    declared: [...REQUIRED_CAPABILITIES.developer],
  });
  const config = registry.get('codex');
  for (const capability of REQUIRED_CAPABILITIES.developer)
    registry.observe('codex', capability, 'pass', 'prop-73 fixture');
  const second = await discover(registry, kill, [a]);
  const codex = second.find((h) => h.kind === 'codex')!;
  assert.equal(codex.fingerprint, config.fingerprint);
  assert.equal(codex.developer, true);
  assert.equal(codex.reviewer, false);
  assert.equal(second.find((h) => h.kind === 'claude')!.developer, false);
  assert.deepEqual(agentGate(registry), { ok: true });

  // A changed binary invalidates the fingerprint: no role is carried over.
  writeFileSync(join(a, 'codex'), script('4.0.0'));
  const changed = await discover(registry, kill, [a]);
  assert.notEqual(changed.find((h) => h.kind === 'codex')!.fingerprint, config.fingerprint);
  assert.equal(changed.find((h) => h.kind === 'codex')!.developer, false);

  // A probe with no parseable version falls back to the binary hash and reports unknown.
  const bare = await discover(registry, kill, [b]);
  assert.equal(bare.find((h) => h.kind === 'claude')!.reportedVersion, null);
  assert.ok(bare.find((h) => h.kind === 'claude')!.config.version.startsWith('bin-'));
});

test('Property 73: a hanging version probe is killed within bounds and reports unknown', async (t) => {
  const { root } = dirsFixture(t);
  writeFileSync(join(root, 'a', 'dsh'), script('0.3.0', 'sleep 30'));
  chmodSync(join(root, 'a', 'dsh'), 0o755);
  const store = new Store(join(root, 'state2', 'control.sqlite'));
  t.after(() => store.close());
  const { killGroup } = await import('../../src/coordinator/invoke.js');
  const killed: number[] = [];
  const kill = async (pid: number, opts: { graceMs: number }) => {
    killed.push(pid);
    return killGroup(pid, { graceMs: Math.min(opts.graceMs, 100) });
  };
  const found = await discover(new Registry(store), kill, [join(root, 'a')]);
  assert.equal(found.find((h) => h.kind === 'dsh')!.reportedVersion, null);
  assert.ok(killed.length >= 1);
});
