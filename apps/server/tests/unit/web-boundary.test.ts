import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, normalize, relative, resolve } from 'node:path';
// The browser app may take two type-only files from the server tree and nothing else, so no
// store, core or Node code can be pulled into the bundle by accident.
const allowed = new Set(['apps/server/src/domain/types', 'apps/server/src/server/types']);
const files = (readdirSync('apps/web/src', { recursive: true }) as string[])
  .filter((f) => /\.(ts|tsx)$/.test(f))
  .map((f) => join('apps/web/src', f));
test('apps/web imports from apps/server are type-only and limited to the shared type files', () => {
  const bad: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^(import|export)\s+(type\s+)?[^;]*?from\s+'([^']+)'/gms)) {
      const spec = m[3];
      if (!spec.startsWith('.')) continue;
      const target = relative('.', normalize(resolve(file, '..', spec))).replace(/\.js$/, '');
      if (!target.startsWith('apps/server/')) continue;
      if (!m[2] || !allowed.has(target)) bad.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});
test('apps/web does not use Node built-ins or the server tree through other routes', () => {
  const bad = files.filter((f) =>
    /from 'node:|require\(|from '\.\.\/\.\.\/\.\.\//.test(readFileSync(f, 'utf8')),
  );
  assert.deepEqual(
    bad.filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx')),
    [],
  );
});
test('the browser bundle carries no inline script, style or data URL', () => {
  const index = readFileSync('apps/web/dist/index.html', 'utf8');
  assert.doesNotMatch(index, /<script(?![^>]*\bsrc=)[^>]*>[^<]/);
  assert.doesNotMatch(index, /<style/);
  assert.doesNotMatch(index, /\sstyle=/);
  assert.doesNotMatch(index, /data:/);
  const assets = readdirSync('apps/web/dist/assets');
  for (const css of assets.filter((f) => f.endsWith('.css')))
    assert.doesNotMatch(
      readFileSync(join('apps/web/dist/assets', css), 'utf8'),
      /url\(\s*['"]?data:/,
    );
  assert.ok(assets.some((f) => f.endsWith('.js')) && assets.some((f) => f.endsWith('.css')));
});
