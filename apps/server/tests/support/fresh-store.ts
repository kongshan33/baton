import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';

let template: { control: Buffer; tombstones: Buffer } | undefined;

// Only for fresh fixtures. Migrations, existing state and restarts must use Store directly.
export function freshStore(dir: string) {
  if (!template) {
    // Close the only connection before reading the files so the WAL has been checkpointed.
    const root = mkdtempSync(join(dir, 'schema-'));
    try {
      const path = join(root, 'control.sqlite');
      new Store(path).close();
      template = {
        control: readFileSync(path),
        tombstones: readFileSync(join(root, 'tombstones.sqlite')),
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const path = join(dir, 'control.sqlite');
  const options = { flag: 'wx', mode: 0o600 };
  writeFileSync(path, template.control, options);
  writeFileSync(join(dir, 'tombstones.sqlite'), template.tombstones, options);
  return new Store(path);
}
