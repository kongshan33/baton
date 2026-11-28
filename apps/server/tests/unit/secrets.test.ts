// Covers design.md Property 27 (was tests/prop-27.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { scan, type SecretCategory } from '../../src/domain/secrets.js';
import { Store } from '../../src/store/store.js';
import { MemoryAdmin } from '../../src/server/memory.js';
import { ApiError, type Principal } from '../../src/server/types.js';

const tail = (n: number) => fc.stringMatching(new RegExp(`^[A-Za-z0-9]{${n}}$`));
const samples: [SecretCategory, fc.Arbitrary<string>][] = [
  ['api_key', tail(32).map((s) => 'sk-proj-' + s)],
  ['api_key', tail(16).map((s) => 'AKIA' + s.toUpperCase())],
  ['access_token', tail(36).map((s) => 'ghp_' + s)],
  ['bearer', tail(32).map((s) => 'Authorization: Bearer ' + s)],
  ['private_key', fc.constant('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk=\n')],
  ['conn_string_password', tail(10).map((s) => `postgres://admin:${s}@db.internal:5432/app`)],
];
const prose = fc.stringMatching(/^[a-z ,.]{0,60}$/);

test('Property 27: text carrying any credential sample is flagged with its category', () => {
  for (const [category, sample] of samples)
    fc.assert(
      fc.property(prose, sample, prose, (before, secret, after) => {
        assert.ok(scan(`${before} ${secret} ${after}`, []).includes(category), category);
      }),
      { numRuns: 100 },
    );
  fc.assert(
    fc.property(prose, tail(24), (text, local) => {
      assert.ok(scan(text + local, [local]).includes('local_credential'));
    }),
    { numRuns: 100 },
  );
});

test('Property 27: ordinary text is accepted', () => {
  fc.assert(
    fc.property(prose, (text) => assert.deepEqual(scan(text, []), [])),
    { numRuns: 500 },
  );
  for (const text of [
    'Use the API key from the keychain, never inline it.',
    'Run npm test before committing; tokens are rotated weekly.',
    'see https://example.com/docs for details',
  ])
    assert.deepEqual(scan(text, []), [], text);
});

test('Property 27: a rejected write leaves nothing and logs only the category', () => {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'secrets-'));
  const store = new Store(resolve(dir, 'control.sqlite'));
  try {
    const admin = new MemoryAdmin(store, dir, () => {
      throw new Error('no driver');
    });
    const owner: Principal = { id: 'o', role: 'owner', projects: ['p'], tokenHash: '' };
    const secret = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    assert.throws(
      () => admin.create(owner, 'p', 'deploy with ' + secret, ['developer']),
      (e: unknown) => e instanceof ApiError && e.status === 400 && !e.message.includes(secret),
    );
    assert.equal(store.all('knowledge').length, 0);
    assert.equal(
      Number(
        (store.db.prepare('SELECT count(*) AS n FROM knowledge_index').get() as { n: number }).n,
      ),
      0,
    );
    const events = store.db
      .prepare("SELECT doc FROM feed WHERE kind='memory.rejected_secret'")
      .all() as {
      doc: string;
    }[];
    assert.equal(events.length, 1);
    assert.ok(!events[0].doc.includes(secret));
    assert.deepEqual(JSON.parse(events[0].doc).categories, ['access_token']);
    const ok = admin.create(owner, 'p', 'prefer small commits', ['developer']);
    assert.equal(ok.status, 'active');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
