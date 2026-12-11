import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { frozenChanges } from '../../src/gate/change-inventory.js';
import { surfaceChanges } from '../../src/gate/compatibility.js';
import {
  inspectSupply,
  lockedPackages,
  snapshotPath,
  supplyMaxAge,
} from '../../src/gate/supply-chain.js';
import { refreshSupply, inspectPublicPackage } from '../../src/cli/supply-evidence.js';
import { hash } from '../../src/domain/hash.js';

function fixture(t: { after(fn: () => void): void }, file: string, before: string, after: string) {
  const repo = mkdtempSync(join(tmpdir(), 'baton-change-control-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q']);
  const tree = (content: string) => {
    writeFileSync(join(repo, file), content);
    git(['add', '--', file]);
    return git(['write-tree']);
  };
  return { repo, files: frozenChanges(repo, tree(before), tree(after)) };
}
test('public signatures and defaults are compared on frozen TS, CommonJS, Python, SQL and JSON surfaces', (t) => {
  const cases = [
    [
      'api.ts',
      'export function get(o){return o.limit ?? 3}',
      'export function get(o){return o.limit ?? 8}',
      'default:get.limit',
    ],
    [
      'prefs.py',
      "def get(o): return o.get('limit',3)",
      "def get(o): return o.get('limit',8)",
      'default:get.limit',
    ],
    [
      'api.ts',
      'export function get(n=3){return n}',
      'export function get(n=8){return n}',
      'default:get.n',
    ],
    [
      'api.ts',
      'export interface X { value:number }',
      'export interface X { value:number; limit:number }',
      'required:X.limit',
    ],
    ['api.cjs', 'exports.limit=3', 'exports.limit=8', 'api:exports.limit'],
    ['settings.py', 'RETRIES=3', 'RETRIES=8', 'default:RETRIES'],
    [
      'migration.sql',
      'CREATE TABLE old (id int);',
      'ALTER TABLE old DROP COLUMN id;',
      'schema:migration',
    ],
    ['spec.json', '{"$schema":"s","enum":[1,2]}', '{"$schema":"s","enum":[1]}', 'schema:/enum'],
    ['settings.toml', 'retry = 3', 'retry = 8', 'config:/retry'],
    [
      'openapi.yaml',
      'openapi: 3.0.0\npaths:\n  /a:\n    get: {}',
      'openapi: 3.0.0\npaths: {}',
      'schema:/paths/~1a',
    ],
  ];
  for (const [file, a, b, key] of cases) {
    const { repo, files } = fixture(t, file, a, b);
    assert.ok(
      surfaceChanges(repo, files[0]).some((s) => s.key === key),
      file + ' ' + key,
    );
  }
  const optional = fixture(
    t,
    'api.schema.json',
    '{"properties":{"a":{"type":"string"}}}',
    '{"properties":{"a":{"type":"string"},"b":{"type":"number"}}}',
  );
  assert.deepEqual(surfaceChanges(optional.repo, optional.files[0]), []);
});

test('approved snapshot binds the lock blob, project, artifact, age, exact license and every advisory page', async (t) => {
  const file = 'package-lock.json',
    fingerprint = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { widget: '1.0.0' } },
      'node_modules/widget': {
        version: '1.0.0',
        integrity: fingerprint,
        resolved: 'https://registry.npmjs.org/widget/-/widget-1.0.0.tgz',
      },
    },
  });
  const { repo, files } = fixture(t, file, '{"lockfileVersion":3,"packages":{"":{}}}', lock);
  let hit = false;
  const transport: typeof fetch = async (url, init) => {
    if (String(url).startsWith('https://api.osv.dev/')) {
      const query = JSON.parse(String(init?.body));
      assert.deepEqual(query.package, { ecosystem: 'npm', name: 'widget' });
      if (!query.page_token) return Response.json({ next_page_token: 'page2' });
      assert.equal(query.page_token, 'page2');
      return Response.json(hit ? { vulns: [{ id: 'FIXTURE-ADVISORY' }] } : {});
    }
    assert.equal(String(url), 'https://registry.npmjs.org/widget/1.0.0');
    return Response.json({
      name: 'widget',
      version: '1.0.0',
      license: 'MIT',
      dist: { integrity: fingerprint },
    });
  };
  await refreshSupply(repo, 'p', file, lock, transport);
  const now = Date.now(),
    gate = (project: string, at: number) => inspectSupply(repo, files, repo, project, ['MIT'], at);
  assert.deepEqual(gate('p', now).problems, []);
  assert.equal(gate('p', now).receipts[0].packages, 1);
  assert.match(gate('other', now).problems.join(','), /missing host/);
  assert.match(gate('p', now + supplyMaxAge).problems.join(','), /expired/);
  assert.match(
    inspectSupply(repo, files, repo, 'p', ['Apache-2.0'], now).problems.join(','),
    /license outside/,
  );
  hit = true;
  await refreshSupply(repo, 'p', file, lock, transport);
  assert.match(gate('p', Date.now()).problems.join(','), /FIXTURE-ADVISORY/);
  const [pkg] = lockedPackages(file, lock);
  const mirrored = lock.replace('registry.npmjs.org', 'registry.npmmirror.com');
  assert.deepEqual(lockedPackages(file, mirrored), [pkg]);
  assert.throws(
    () => lockedPackages(file, lock.replace('registry.npmjs.org', 'private.example.invalid')),
    /public origin/,
  );
  await assert.rejects(
    inspectPublicPackage({ ...pkg, digests: ['different'] }, transport),
    /digest mismatch/,
  );
  await assert.rejects(
    inspectPublicPackage(pkg, async () => Response.json({ next_page_token: 'repeat' })),
    /incomplete advisory pagination/,
  );
  const snapshot = snapshotPath(repo, 'p', hash(lock));
  const wrong = JSON.parse(readFileSync(snapshot, 'utf8'));
  wrong.lockHash = hash('other');
  writeFileSync(snapshot, JSON.stringify(wrong));
  assert.match(gate('p', Date.now()).problems.join(','), /invalid or expired/);
  assert.throws(
    () =>
      lockedPackages(
        file,
        '{"lockfileVersion":3,"packages":{"":{"dependencies":{"absent":"1.0.0"}}}}',
      ),
    /missing locked/,
  );
});

test('uv artifact and PyPI license must match every frozen wheel', async () => {
  const digest = '1'.repeat(64);
  const lock = [
    'version = 1',
    '[[package]]',
    'name = "sample"',
    'version = "1.0.0"',
    'source = { registry = "https://pypi.org/simple" }',
    'wheels = [{url = "https://files.pythonhosted.org/sample.whl", hash = "sha256:' +
      digest +
      '"}]',
  ].join('\n');
  const [p] = lockedPackages('uv.lock', lock);
  const transport: typeof fetch = async (url) =>
    String(url).includes('api.osv.dev')
      ? Response.json({})
      : Response.json({
          info: { name: 'sample', version: '1.0.0', license_expression: 'MIT' },
          urls: [{ digests: { sha256: digest } }],
        });
  assert.equal((await inspectPublicPackage(p, transport)).license, 'MIT');
  await assert.rejects(
    inspectPublicPackage({ ...p, digests: [...p.digests, 'sha256:' + '2'.repeat(64)] }, transport),
    /digest mismatch/,
  );
});

test('a lock-only change cannot silently remove packages declared by the frozen manifest', (t) => {
  const file = 'package-lock.json',
    repo = mkdtempSync(join(tmpdir(), 'baton-lock-manifest-'));
  t.after(() => rmSync(repo, { force: true, recursive: true }));
  const git = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q']);
  writeFileSync(join(repo, 'package.json'), '{"dependencies":{"needed":"1.0.0"}}');
  writeFileSync(
    join(repo, file),
    '{"lockfileVersion":3,"packages":{"":{"dependencies":{"needed":"1.0.0"}}}}',
  );
  git(['add', '.']);
  const base = git(['write-tree']);
  writeFileSync(join(repo, file), '{"lockfileVersion":3,"packages":{"":{}}}');
  git(['add', file]);
  const tree = git(['write-tree']);
  assert.match(
    inspectSupply(
      repo,
      frozenChanges(repo, base, tree),
      repo,
      'p',
      [],
      Date.now(),
      tree,
    ).problems.join(','),
    /manifest declarations differ/,
  );
});
