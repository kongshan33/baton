// P6 task 13.6: Property 42 — single-use exchange codes, Host/Origin validation, and local credential lifecycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import {
  LOCAL_PRINCIPAL_ID,
  OpenCodeStore,
  ensureLocalCredential,
  isAllowedHostOrigin,
  keychainService,
  noKeychain,
  readLocalCredential,
  resetLocalCredential,
  type KeychainBackend,
} from '../../src/server/access.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { scenario } from '../support/scenario.js';
import type { Principal, Project } from '../../src/server/types.js';

function memoryKeychain(): KeychainBackend & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get(service, account) {
      return entries.get(`${service}:${account}`) ?? null;
    },
    set(service, account, secret) {
      entries.set(`${service}:${account}`, secret);
      return true;
    },
  };
}

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'prop-42-'));
}

test('Property 42: OpenCodeStore codes are single-use, expire past TTL, never store raw codes, and clear on reset', () => {
  const principalA: Principal = {
    id: 'user.local',
    role: 'owner',
    identity: 'user',
    channelClass: 'local',
    projects: ['*'],
    tokenHash: 'h1',
    generation: 0,
  };
  const principalB: Principal = { ...principalA, id: 'other' };

  fc.assert(
    fc.property(
      fc.integer({ min: 1000, max: 120000 }),
      fc.integer({ min: 0, max: 180000 }),
      fc.string({ minLength: 1, maxLength: 64 }),
      (ttlMs, elapsedMs, forged) => {
        let clock = 1_000_000;
        const store = new OpenCodeStore(ttlMs, () => clock);
        const { code, expiresAt } = store.issue(principalA);
        assert.equal(expiresAt, clock + ttlMs);
        // Raw code must never appear in stored hashes (R15.3).
        assert.ok(store.storedHashes().length === 1);
        assert.ok(!store.storedHashes().includes(code));
        // Forged codes never redeem (unless by impossible collision).
        if (forged !== code) assert.equal(store.redeem(forged), null);
        clock += elapsedMs;
        const first = store.redeem(code);
        if (elapsedMs <= ttlMs) {
          assert.equal(first?.id, principalA.id);
        } else {
          assert.equal(first, null);
        }
        // Replay always fails (single-use, R15.4).
        assert.equal(store.redeem(code), null);
        assert.equal(store.storedHashes().length, 0);

        // clear(principalId) wipes only that principal's unredeemed codes (R15.5).
        const a = store.issue(principalA);
        const b = store.issue(principalB);
        store.clear(principalA.id);
        assert.equal(store.redeem(a.code), null);
        assert.equal(store.redeem(b.code)?.id, principalB.id);
      },
    ),
    { numRuns: 150 },
  );
});

test('Property 42: isAllowedHostOrigin accepts only loopback hosts on the service port and matching origins', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1024, max: 65535 }),
      fc.constantFrom('127.0.0.1', 'localhost'),
      fc.constantFrom('evil.example', '127.0.0.2', '0.0.0.0', 'localhost.evil.com', '[::1]'),
      (port, goodHost, badHost) => {
        const allowed = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
        assert.equal(isAllowedHostOrigin(`${goodHost}:${port}`, undefined, allowed), true);
        assert.equal(
          isAllowedHostOrigin(`${goodHost}:${port}`, `http://${goodHost}:${port}`, allowed),
          true,
        );
        assert.equal(
          isAllowedHostOrigin(`${goodHost}:${port}`, `http://localhost:${port}`, allowed),
          true,
        );
        assert.equal(isAllowedHostOrigin(`${badHost}:${port}`, undefined, allowed), false);
        assert.equal(isAllowedHostOrigin(`${goodHost}:${port + 1}`, undefined, allowed), false);
        assert.equal(isAllowedHostOrigin(undefined, undefined, allowed), false);
        assert.equal(
          isAllowedHostOrigin(`${goodHost}:${port}`, `http://${badHost}:${port}`, allowed),
          false,
        );
        assert.equal(isAllowedHostOrigin(`${goodHost}:${port}`, 'null', allowed), false);
      },
    ),
    { numRuns: 150 },
  );
});

test('ensureLocalCredential prefers keychain, falls back to 0600 file, preserves existing, and resets atomically', () => {
  const dir1 = tempDir();
  const dir2 = tempDir();
  try {
    const kc = memoryKeychain();
    const first = ensureLocalCredential(dir1, { keychain: kc });
    assert.equal(first.id, LOCAL_PRINCIPAL_ID);
    assert.equal(first.created, true);
    assert.equal(first.storage, 'keychain');
    assert.ok(!existsSync(resolve(dir1, 'tokens', `${LOCAL_PRINCIPAL_ID}.token`)));
    assert.equal(statSync(resolve(dir1, 'auth.json')).mode & 0o777, 0o600);
    const token1 = readLocalCredential(dir1, { keychain: kc });
    assert.ok(Buffer.from(token1, 'base64url').length === 32);

    // Second startup keeps existing credential unchanged (R15.9).
    const second = ensureLocalCredential(dir1, { keychain: kc });
    assert.equal(second.created, false);
    assert.equal(second.storage, 'existing');
    assert.equal(readLocalCredential(dir1, { keychain: kc }), token1);

    // Reset rotates token, increments generation, and updates keychain (R15.5).
    let notified = '';
    const reset = resetLocalCredential(dir1, LOCAL_PRINCIPAL_ID, {
      keychain: kc,
      onReset: (id) => {
        notified = id;
      },
    });
    assert.equal(reset.generation, 1);
    assert.equal(reset.storage, 'keychain');
    assert.equal(notified, LOCAL_PRINCIPAL_ID);
    const token2 = readLocalCredential(dir1, { keychain: kc });
    assert.notEqual(token2, token1);
    assert.equal(kc.get(keychainService(dir1), LOCAL_PRINCIPAL_ID), token2);

    // File fallback when keychain is unavailable (R15.2).
    const fallback = ensureLocalCredential(dir2, { keychain: noKeychain });
    assert.equal(fallback.created, true);
    assert.equal(fallback.storage, 'file');
    assert.ok(fallback.tokenFile);
    assert.equal(statSync(fallback.tokenFile!).mode & 0o777, 0o600);
    assert.equal(
      readLocalCredential(dir2, { keychain: noKeychain }),
      readFileSync(fallback.tokenFile!, 'utf8').trim(),
    );
  } finally {
    rmSync(dir1, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
});

test('HTTP /exchange, /open, localhost origin, and credential_reset end-to-end (R15.3-R15.8)', async () => {
  const h = scenario();
  const project: Project = {
    id: 'p',
    name: 'Access E2E',
    repo: h.workspace,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [{ id: 'noop', argv: ['/usr/bin/true'], timeoutMs: 1000 }],
    },
  };
  h.store.tx(() => h.store.put('projects', 'p', project));
  const kc = memoryKeychain();
  ensureLocalCredential(h.dir, { keychain: kc });
  const token = readLocalCredential(h.dir, { keychain: kc });
  const app = new App(h.store, h.dir, h.factory, { keychain: kc });
  let clock = Date.now();
  const host = await serve(app, 0, { openLinkTtlMs: 60_000, now: () => clock });
  try {
    const port = new URL(host.url).port;
    const localhostUrl = `http://localhost:${port}`;

    // 1. Local user Bearer over CLI mints single-use link; X-Baton-Channel: mcp is refused.
    assert.equal(
      (
        await fetch(host.url + '/exchange', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'X-Baton-Channel': 'mcp' },
        })
      ).status,
      403,
    );
    const exRes = await fetch(host.url + '/exchange', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal(exRes.status, 200);
    const { url: openUrl } = (await exRes.json()) as { url: string; expiresAt: number };
    const code = new URL(openUrl).searchParams.get('code')!;
    assert.ok(!host.openCodeHashes().includes(code), 'raw code must not be stored in memory');

    // 2. Redeem once -> 302 + HttpOnly SameSite=Strict cookie; replay -> 401.
    const redeemed = await fetch(openUrl, { redirect: 'manual' });
    assert.equal(redeemed.status, 302);
    const setCookie = redeemed.headers.get('set-cookie')!;
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookie = setCookie.split(';')[0];
    assert.equal((await fetch(openUrl, { redirect: 'manual' })).status, 401);

    // 3. localhost:<port> Host + Origin works for wildcard user.local; evil Origin gets 403.
    const okLocalhost = await fetch(localhostUrl + '/api', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: localhostUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'projects_list', params: {} }),
    });
    assert.equal(okLocalhost.status, 200);
    assert.equal(((await okLocalhost.json()) as { id: string }[])[0].id, 'p');
    assert.equal(
      (
        await fetch(localhostUrl + '/api', {
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: 'http://evil.invalid',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ method: 'identity', params: {} }),
        })
      ).status,
      403,
    );

    // 4. Mint another unredeemed link, then call credential_reset -> clears sessions & unredeemed codes.
    const ex2 = (await (
      await fetch(host.url + '/exchange', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
      })
    ).json()) as { url: string };
    assert.equal(host.sessionCount(), 1);
    assert.equal(host.openCodeHashes().length, 1);

    const resetRes = await fetch(host.url + '/api', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: host.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'credential_reset', params: {} }),
    });
    assert.equal(resetRes.status, 200);
    const resetBody = (await resetRes.json()) as { id: string; generation: number };
    assert.equal(resetBody.id, LOCAL_PRINCIPAL_ID);
    assert.equal(resetBody.generation, 1);
    assert.equal(host.sessionCount(), 0);
    assert.equal(host.openCodeHashes().length, 0);

    // Old cookie, old bearer, and unredeemed exchange link all fail immediately.
    assert.equal(
      (
        await fetch(host.url + '/api', {
          method: 'POST',
          headers: { Cookie: cookie, Origin: host.url, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'identity', params: {} }),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await fetch(host.url + '/api', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'identity', params: {} }),
        })
      ).status,
      401,
    );
    assert.equal((await fetch(ex2.url, { redirect: 'manual' })).status, 401);

    // New rotated token works.
    const newToken = readLocalCredential(h.dir, { keychain: kc });
    assert.notEqual(newToken, token);
    assert.equal(
      (
        await fetch(host.url + '/api', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + newToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'identity', params: {} }),
        })
      ).status,
      200,
    );
  } finally {
    await host.close();
    h.close();
  }
});
