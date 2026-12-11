import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  type BigIntStats,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';
import {
  clearFileHashCache,
  fileHash,
  fileHashAsync,
  fileHashStats,
} from '../../src/domain/file-hash.js';
import { hash } from '../../src/domain/hash.js';
import { readFileSync } from 'node:fs';
function dir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'file-hash-'));
}
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
/**
 * Puts a file's modification time back to the exact nanosecond, as `touch -r` does. Node's `utimes`
 * only takes a floating-point number of seconds and loses the last digits, so this uses Python's
 * `os.utime(ns=...)`, which calls `utimensat`. The change time cannot be restored by anyone.
 */
function restoreMtime(file: string, original: BigIntStats) {
  const r = spawnSync(
    'python3',
    [
      '-c',
      'import os,sys;os.utime(sys.argv[1],ns=(int(sys.argv[2]),int(sys.argv[2])))',
      file,
      String(original.mtimeNs),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  const restored = statSync(file, { bigint: true });
  assert.equal(
    restored.mtimeNs,
    original.mtimeNs,
    'the test must really have restored mtime exactly',
  );
  assert.notEqual(restored.ctimeNs, original.ctimeNs, 'the change time must have moved');
}
test('digest equals the SHA-256 of the whole file, for any content and across chunk boundaries', () => {
  const d = dir();
  const file = resolve(d, 'f');
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 4096 }), (bytes) => {
      clearFileHashCache();
      writeFileSync(file, bytes);
      return fileHash(file) === hash(Buffer.from(bytes));
    }),
    { numRuns: 200 },
  );
  // Larger than one read chunk (1 MiB), with a ragged final chunk.
  const big = Buffer.alloc(2 * 1024 * 1024 + 12345, 7);
  big[1024 * 1024] = 9;
  writeFileSync(file, big);
  clearFileHashCache();
  assert.equal(fileHash(file), hash(big));
  assert.equal(fileHash(file), hash(readFileSync(file)));
  rmSync(d, { recursive: true, force: true });
});
test('the async and sync versions agree and share the cache', async () => {
  const d = dir();
  const file = resolve(d, 'f');
  writeFileSync(file, Buffer.alloc(3 * 1024 * 1024 + 1, 5));
  clearFileHashCache();
  const slow = await fileHashAsync(file);
  assert.deepEqual(fileHashStats(), { hits: 0, misses: 1, entries: 1 });
  assert.equal(fileHash(file), slow);
  assert.deepEqual(fileHashStats(), { hits: 1, misses: 1, entries: 1 });
  assert.equal(slow, hash(readFileSync(file)));
  rmSync(d, { recursive: true, force: true });
});
test('an unchanged file is read once, however often it is asked for', () => {
  const d = dir();
  const file = resolve(d, 'f');
  writeFileSync(file, 'binary v1');
  clearFileHashCache();
  for (let i = 0; i < 25; i++) fileHash(file);
  assert.deepEqual(fileHashStats(), { hits: 24, misses: 1, entries: 1 });
  rmSync(d, { recursive: true, force: true });
});
test('rewritten content is detected, even with the same size', async () => {
  const d = dir();
  const file = resolve(d, 'f');
  writeFileSync(file, 'AAAAAAAA');
  clearFileHashCache();
  const before = fileHash(file);
  await wait(15);
  writeFileSync(file, 'BBBBBBBB');
  assert.notEqual(fileHash(file), before);
  assert.equal(fileHash(file), hash(Buffer.from('BBBBBBBB')));
  rmSync(d, { recursive: true, force: true });
});
test('restoring the modification time after a rewrite does not hide the change', async () => {
  // The scenario a cache keyed on mtime alone would get wrong: same size, mtime put back.
  const d = dir();
  const file = resolve(d, 'f');
  writeFileSync(file, 'trusted binary contents');
  const original = statSync(file, { bigint: true });
  clearFileHashCache();
  const before = fileHash(file);
  await wait(15);
  writeFileSync(file, 'swapped binary contents');
  restoreMtime(file, original);
  assert.equal(statSync(file, { bigint: true }).size, original.size);
  assert.notEqual(fileHash(file), before);
  assert.equal(fileHash(file), hash(Buffer.from('swapped binary contents')));
  rmSync(d, { recursive: true, force: true });
});
test('a different file renamed over the path is detected', async () => {
  const d = dir();
  const file = resolve(d, 'f');
  const other = resolve(d, 'other');
  writeFileSync(file, 'original!');
  clearFileHashCache();
  const before = fileHash(file);
  writeFileSync(other, 'replaced!'); // same length
  restoreMtime(other, statSync(file, { bigint: true }));
  renameSync(other, file);
  assert.notEqual(fileHash(file), before);
  assert.equal(fileHash(file), hash(Buffer.from('replaced!')));
  rmSync(d, { recursive: true, force: true });
});
test('a metadata-only change is treated as a change, never as a hit', async () => {
  const d = dir();
  const file = resolve(d, 'f');
  writeFileSync(file, 'same bytes');
  clearFileHashCache();
  fileHash(file);
  await wait(15);
  chmodSync(file, 0o755);
  fileHash(file);
  assert.equal(fileHashStats().misses, 2, 'recomputing is the safe answer');
  rmSync(d, { recursive: true, force: true });
});
test('a deleted or unreadable file throws like a read, and is not served from the cache', () => {
  const d = dir();
  const file = resolve(d, 'f');
  writeFileSync(file, 'x');
  clearFileHashCache();
  fileHash(file);
  rmSync(file);
  assert.throws(() => fileHash(file), { code: 'ENOENT' });
  assert.rejects(fileHashAsync(file), { code: 'ENOENT' });
  rmSync(d, { recursive: true, force: true });
});
test('the cache stays bounded', () => {
  const d = dir();
  clearFileHashCache();
  for (let i = 0; i < 300; i++) {
    const f = resolve(d, 'f' + i);
    writeFileSync(f, String(i));
    fileHash(f);
  }
  assert.ok(fileHashStats().entries <= 256);
  rmSync(d, { recursive: true, force: true });
});
test('a warm cache never lets a swapped agent binary keep its roles', async () => {
  const { setup } = await import('../support/helpers.js');
  const { Registry } = await import('../../src/agents/registry.js');
  const h = setup();
  try {
    const binary = resolve(h.dir, 'agent');
    const trusted = 'trusted agent build 1.0';
    const tampered = 'tampered agent build 20';
    assert.equal(
      trusted.length,
      tampered.length,
      'a size change would give the swap away by itself',
    );
    writeFileSync(binary, trusted, { mode: 0o700 });
    const registry = new Registry(h.store);
    const cfg = {
      id: 'warm-acp',
      kind: 'acp' as const,
      command: [binary],
      version: '1',
      environment: 'minimal' as const,
      declared: [],
    };
    registry.register(cfg);
    for (const cap of ['execute', 'stop', 'workspace_write', 'check'])
      registry.observe(cfg.id, cap, 'pass', 'fixture-proof:' + cap);
    // Warm: many role checks, as the Agent panel and every workflow tick perform.
    for (let i = 0; i < 10; i++) assert.equal(registry.eligible(cfg.id, 'developer'), true);
    const original = statSync(binary, { bigint: true });
    await wait(15);
    // Same size, mtime restored exactly: only the change time betrays the swap.
    writeFileSync(binary, tampered);
    restoreMtime(binary, original);
    assert.equal(statSync(binary, { bigint: true }).size, original.size);
    assert.equal(registry.eligible(cfg.id, 'developer'), false);
    assert.throws(() => registry.certify(cfg.id, {} as never, {} as never, {} as never));
  } finally {
    h.close();
  }
});
test('a sandbox-only change invalidates existing QA, developer and fixer certifications', async () => {
  const { setup } = await import('../support/helpers.js');
  const { Registry } = await import('../../src/agents/registry.js');
  const h = setup();
  const cwd = process.cwd();
  try {
    process.chdir(h.dir);
    mkdirSync('packages/harness/runtime', { recursive: true });
    for (const file of ['runtime/worker.py', 'supervisor.py', 'adapters.py', 'sandbox.py'])
      writeFileSync(resolve('packages/harness', file), 'fixture');
    const binary = resolve('agy');
    writeFileSync(binary, 'fixture', { mode: 0o700 });
    const registry = new Registry(h.store);
    const config = registry.register({
      id: 'agy',
      kind: 'acp',
      command: [binary, 'acp'],
      version: '1',
      environment: 'minimal',
      declared: [],
    });
    for (const cap of ['execute', 'stop', 'workspace_write', 'check', 'qa_write_scope'])
      registry.observe(config.id, cap, 'pass', 'isolated signature test');
    const roles = ['qa_author', 'developer', 'fixer'] as const;
    assert.ok(roles.every((role) => registry.eligible(config.id, role)));
    writeFileSync('packages/harness/sandbox.py', 'updated policy');
    assert.ok(roles.every((role) => !registry.eligible(config.id, role)));
    assert.notEqual(registry.register(config).fingerprint, config.fingerprint);
    assert.ok(roles.every((role) => !registry.eligible(config.id, role)));
  } finally {
    process.chdir(cwd);
    h.close();
  }
});
test('repeated role checks hash the binary once', async () => {
  const { setup } = await import('../support/helpers.js');
  const { Registry } = await import('../../src/agents/registry.js');
  const h = setup();
  try {
    const binary = resolve(h.dir, 'agent');
    writeFileSync(binary, Buffer.alloc(2 * 1024 * 1024, 3), { mode: 0o700 });
    const registry = new Registry(h.store);
    registry.register({
      id: 'once',
      kind: 'acp',
      command: [binary],
      version: '1',
      environment: 'minimal',
      declared: [],
    });
    clearFileHashCache();
    for (let i = 0; i < 20; i++) {
      registry.eligible('once', 'developer');
      registry.eligible('once', 'reviewer');
    }
    // The agent binary plus the four runtime files, each hashed exactly once.
    assert.equal(fileHashStats().misses, 5);
    assert.ok(fileHashStats().hits >= 5 * 39);
  } finally {
    h.close();
  }
});
test('warming hashes every fingerprinted file so later role checks never read them', async () => {
  const { setup } = await import('../support/helpers.js');
  const { Registry } = await import('../../src/agents/registry.js');
  const { warmFingerprints } = await import('../../src/agents/warm.js');
  const h = setup();
  try {
    const binary = resolve(h.dir, 'agent');
    const extra = resolve(h.dir, 'config.json');
    writeFileSync(binary, Buffer.alloc(2 * 1024 * 1024, 1), { mode: 0o700 });
    writeFileSync(extra, '{}');
    new Registry(h.store).register({
      id: 'warmed',
      kind: 'acp',
      command: [binary, extra, 'plain-argument'],
      version: '1',
      environment: 'minimal',
      declared: [],
    });
    clearFileHashCache();
    const lines: string[] = [];
    await warmFingerprints(h.store, (l) => lines.push(l));
    // Agent binary, the file argument, and the four runtime files.
    assert.match(lines.at(-1)!, /fingerprints warmed: 6 files/);
    const warmed = fileHashStats().misses;
    assert.equal(warmed, 6);
    new Registry(h.store).eligible('warmed', 'developer');
    assert.equal(
      fileHashStats().misses,
      warmed,
      'the check must be served entirely from the cache',
    );
  } finally {
    h.close();
  }
});
test('warming reports unreadable files and still finishes', async () => {
  const { setup } = await import('../support/helpers.js');
  const { Registry } = await import('../../src/agents/registry.js');
  const { warmFingerprints } = await import('../../src/agents/warm.js');
  const h = setup();
  try {
    const binary = resolve(h.dir, 'agent');
    writeFileSync(binary, 'x');
    new Registry(h.store).register({
      id: 'gone',
      kind: 'acp',
      command: [binary],
      version: '1',
      environment: 'minimal',
      declared: [],
    });
    rmSync(binary);
    const lines: string[] = [];
    await warmFingerprints(h.store, (l) => lines.push(l));
    assert.match(lines.at(-1)!, /fingerprints warmed: 4 files/);
  } finally {
    h.close();
  }
});
test('async hashing lets other work run, which synchronous hashing cannot', async () => {
  const d = dir();
  const file = resolve(d, 'big');
  writeFileSync(file, Buffer.alloc(96 * 1024 * 1024, 2));
  // Counts timer callbacks that fire while `run` is working. Absolute delays depend on the machine
  // and on what else is running; whether the timer fires at all does not.
  async function ticksDuring(run: () => Promise<unknown>) {
    clearFileHashCache();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 2);
    await run();
    clearInterval(timer);
    return ticks;
  }
  const asynchronous = await ticksDuring(() => fileHashAsync(file));
  const synchronous = await ticksDuring(async () => fileHash(file));
  assert.equal(synchronous, 0, 'a synchronous read cannot let timers run');
  assert.ok(asynchronous >= 3, `timers fired only ${asynchronous} times during async hashing`);
  rmSync(d, { recursive: true, force: true });
});
