// P6 task 13.7: Property 43 — credential redaction strips codes, bearers, cookies, and raw/encoded secrets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { redact } from '../../src/server/access.js';

const tokenChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
const tokenArb = fc
  .array(fc.constantFrom(...tokenChars.split('')), { minLength: 20, maxLength: 48 })
  .map((chars) => chars.join(''));

test('Property 43: redact removes login codes, Bearer tokens, session cookies, and known secrets', () => {
  fc.assert(
    fc.property(
      tokenArb,
      tokenArb,
      tokenArb,
      fc.string({ minLength: 0, maxLength: 40 }).map((s) => s.replace(/[\r\n]/g, ' ')),
      (code, bearer, cookie, prefix) => {
        const line = [
          prefix,
          `open=http://127.0.0.1:4321/open?code=${code}&next=/`,
          `Authorization: Bearer ${bearer}`,
          `Cookie: foo=1; baton_session=${cookie}; bar=2`,
          `raw=${bearer}`,
        ].join(' | ');
        const out = redact(line, [bearer]);
        assert.ok(!out.includes(code), 'login code leaked');
        assert.ok(!out.includes(bearer), 'bearer token leaked');
        assert.ok(!out.includes(cookie), 'session cookie leaked');
        assert.ok(out.includes('code=[REDACTED]'));
        assert.ok(out.includes('Bearer [REDACTED]'));
        assert.ok(out.includes('baton_session=[REDACTED]'));
      },
    ),
    { numRuns: 200 },
  );
});

test('Property 43: redact also strips URL-encoded secrets with special characters', () => {
  fc.assert(
    fc.property(
      fc
        .array(fc.constantFrom(...'abcdef0123456789+/=_-!@#$%'.split('')), {
          minLength: 20,
          maxLength: 40,
        })
        .map((chars) => chars.join('')),
      (secret) => {
        const encoded = encodeURIComponent(secret);
        const text = `url=http://127.0.0.1:8080/cb?x=${encoded}&raw=${secret}`;
        const out = redact(text, [secret]);
        assert.ok(!out.includes(secret), 'raw secret leaked');
        assert.ok(!out.includes(encoded), 'URL-encoded secret leaked');
      },
    ),
    { numRuns: 150 },
  );
});
