// ADR 0029. Check the production tree on disk; this also runs in a trial
// export without Git metadata. Fixtures never need to start a third-party tool.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const owners = {
  system: ['apps/server/src/domain/sandbox.ts', 'packages/harness/sandbox.py'],
  nativeProbe: ['packages/harness/supervisor.py'],
  external: ['packages/harness/adapters.py'],
  appServer: ['packages/harness/sandbox.py', 'packages/harness/supervisor.py'],
  transport: ['packages/harness/sandbox.py', 'packages/harness/runtime/seatbelt_peer.py'],
  sendSelftest: ['apps/server/src/workspace/selftest.ts', 'apps/server/src/server/app.ts'],
  receiveSelftest: [
    'apps/server/src/workspace/selftest.ts',
    'apps/server/src/workflow/operation-worker.ts',
  ],
  unchecked: [] as string[],
};
function check(file: string, source: string) {
  const violations: string[] = [];
  source = source.replace(/^[ \t]*(?:\/\/|#|\*|\/\*).*$/gm, '');
  function forbid(key: keyof typeof owners, pattern: RegExp) {
    if (!owners[key].includes(file) && pattern.test(source)) violations.push(file + ': ' + key);
  }
  // Match command literals and simple shell strings, including multiline arrays.
  forbid('system', /(?:["'`](?:\/usr\/bin\/)?sandbox-exec(?=["'`\s])|\/usr\/bin\/sandbox-exec\b)/);
  forbid('nativeProbe', /["']sandbox["']\s*,\s*["']--["']|\bcodex\s+sandbox\b/);
  forbid('appServer', /["']app-server["']|\bcodex\s+app-server\b/);
  forbid('external', /["']externalSandbox["']/);
  forbid('sendSelftest', /\bsandboxSelftestHandoff\b/);
  forbid('receiveSelftest', /\breceiveSandboxSelftest\b/);
  forbid(
    'transport',
    /(?:\[|\()\s*SEATBELT_EXEC\s*,\s*["']-[pD]["']|(?:spawn(?:Sync)?|execFile(?:Sync)?|Popen|subprocess\.run)\s*\(\s*\[?\s*SEATBELT_EXEC\b/,
  );
  forbid(
    'unchecked',
    /(?:spawn(?:Sync)?|execFile(?:Sync)?|Popen|subprocess\.run)\s*\(\s*(?:\.\.\.)?(?:seatbeltCommand|seatbelt_command|codex_readonly_command)\s*\(/,
  );
  return violations;
}
function scan(dir: string): string[] {
  const errors: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !['tests', '__pycache__', 'node_modules'].includes(entry.name))
      errors.push(...scan(path));
    if (entry.isFile() && /\.(?:[mc]?[jt]sx?|py|sh)$/.test(path))
      errors.push(...check(path, readFileSync(path, 'utf8')));
  }
  return errors;
}
test('Seatbelt launchers, Codex probes and external isolation have explicit owners', () => {
  assert.deepEqual([...scan('apps/server/src'), ...scan('packages/harness'), ...scan('tools')], []);
});
test('Seatbelt architecture guard rejects business code that recreates a launcher', () => {
  for (const snippet of [
    "spawn('/usr/bin/sandbox-exec', args)",
    "subprocess.run(['sandbox-exec', '-p', profile])",
    "probe = [path, 'sandbox',\n '--', python]",
    'spawnSync(SEATBELT_EXEC, args)',
    'subprocess.run(seatbelt_command(profile, args))',
    'spawn(...seatbeltCommand(profile, args))',
    "policy = {'type': 'externalSandbox'}",
    "const args = [SEATBELT_EXEC, '-p', profile]",
    "run('codex sandbox -- true')",
    'sandboxSelftestHandoff(state, ticket)',
    'receiveSandboxSelftest(state, ticket)',
    "cmd = [cli, 'app-server']",
  ])
    assert.equal(check('apps/server/src/workflow/example.ts', snippet).length, 1, snippet);
  assert.deepEqual(
    check('packages/harness/runtime/example.py', 'argv = seatbelt_command(profile, args)'),
    [],
  );
});
