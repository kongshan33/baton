import { existsSync } from 'node:fs';
import { fileHashAsync } from '../domain/file-hash.js';
import { fingerprintFiles } from '../domain/integration.js';
import type { Integration } from '../domain/types.js';
import type { Store } from '../store/store.js';
/**
 * Hashes every file that goes into the registered integrations' fingerprints, without blocking the
 * event loop, so the first role check after a restart finds the digests already remembered instead
 * of reading hundreds of MB synchronously. Failures are reported, never thrown: a missing file simply
 * stays a cache miss and the normal check will report it.
 */
export async function warmFingerprints(store: Store, log: (line: string) => void = () => {}) {
  const started = Date.now();
  const files = new Set<string>();
  for (const i of store.all<Integration>('integrations'))
    try {
      for (const f of fingerprintFiles(i)) if (existsSync(f)) files.add(f);
    } catch (e) {
      log('fingerprint warm-up skipped ' + i.id + ': ' + (e instanceof Error ? e.message : e));
    }
  let failed = 0;
  for (const f of files)
    try {
      await fileHashAsync(f);
    } catch {
      failed++;
    }
  log(
    'fingerprints warmed: ' +
      files.size +
      ' files in ' +
      (Date.now() - started) +
      ' ms' +
      (failed ? ', ' + failed + ' unreadable' : ''),
  );
}
