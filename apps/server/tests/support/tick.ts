import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { activeOperation, operationDir, outstanding } from '../../src/core/operations.js';
import type { App } from '../../src/server/app.js';

/** Give the workers started by this tick time to publish. Only a subsequent App.tick can accept. */
export async function tickAndWait(app: App) {
  app.tick();
  const until = Date.now() + 30000;
  const rows = outstanding(app.store).filter((row) => row.state === 'running');
  while (
    rows.some(
      (r) =>
        activeOperation(app.store, r.owner)?.id === r.id &&
        !existsSync(join(operationDir(app.store, r.id), 'result.json')),
    )
  ) {
    if (Date.now() > until) throw new Error('missing worker result');
    await delay(20);
  }
}
