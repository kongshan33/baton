import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  openSync,
  readSync,
  statSync,
  type BigIntStats,
} from 'node:fs';
import { resolve } from 'node:path';
/**
 * SHA-256 of a file's contents, remembered while the file is provably unchanged.
 *
 * Integration fingerprints hash whole agent binaries (hundreds of MB), and the service asks for them
 * on every role check. A remembered digest is reused only while the file's identity is identical:
 * device, inode, size, and modification and change times at nanosecond precision. The change time is
 * what makes this safe: a content write, a replacement, or setting the modification time back all move
 * it, and it cannot be set from user space, so a swapped binary is never mistaken for the old one.
 * The identity is read before and after hashing; if it moved meanwhile the digest is returned but not
 * remembered. Nothing is persisted: a restart hashes again.
 */
const CHUNK = 1 << 20;
const LIMIT = 256;
interface Entry {
  identity: string;
  digest: string;
}
const cache = new Map<string, Entry>();
let hits = 0;
let misses = 0;
const identityOf = (s: BigIntStats) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
function remember(key: string, identity: string, digest: string) {
  cache.delete(key);
  if (cache.size >= LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, { identity, digest });
}
function digestSync(path: string) {
  const h = createHash('sha256');
  const buffer = Buffer.allocUnsafe(CHUNK);
  const fd = openSync(path, 'r');
  try {
    for (
      let n = readSync(fd, buffer, 0, CHUNK, null);
      n > 0;
      n = readSync(fd, buffer, 0, CHUNK, null)
    )
      h.update(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}
/** Same result as `sha256(readFileSync(path))`, without holding the file in memory. Throws like a read would. */
export function fileHash(path: string): string {
  const key = resolve(path);
  const identity = identityOf(statSync(key, { bigint: true }));
  const known = cache.get(key);
  if (known?.identity === identity) {
    hits++;
    return known.digest;
  }
  misses++;
  const digest = digestSync(key);
  if (identityOf(statSync(key, { bigint: true })) === identity) remember(key, identity, digest);
  return digest;
}
/** Like `fileHash`, but yields to the event loop between chunks, so a busy service stays responsive. */
export async function fileHashAsync(path: string): Promise<string> {
  const key = resolve(path);
  const identity = identityOf(statSync(key, { bigint: true }));
  const known = cache.get(key);
  if (known?.identity === identity) {
    hits++;
    return known.digest;
  }
  misses++;
  const h = createHash('sha256');
  for await (const chunk of createReadStream(key, { highWaterMark: CHUNK }))
    h.update(chunk as Buffer);
  const digest = h.digest('hex');
  if (identityOf(statSync(key, { bigint: true })) === identity) remember(key, identity, digest);
  return digest;
}
/** Counters for tests and diagnostics. */
export const fileHashStats = () => ({ hits, misses, entries: cache.size });
export function clearFileHashCache() {
  cache.clear();
  hits = misses = 0;
}
