import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { activeOperation, operationDir, outstanding } from '../../src/core/operations.js';
import type { App } from '../../src/server/app.js';

/** Give the workers started by this tick time to publish. Only a subsequent App.tick can accept. */
export async function tickAndWait(app: App) {
  app.tick();
  if (!(await waitForWorkers(app, Date.now() + 30000))) throw new Error('missing worker result');
}

/** Poll the receipt files without running the entire scheduler on every poll. */
export async function waitForWorkers(app: App, until: number) {
  const rows = outstanding(app.store).filter((row) => row.state === 'running');
  while (
    rows.some(
      (r) =>
        activeOperation(app.store, r.owner)?.id === r.id &&
        !existsSync(join(operationDir(app.store, r.id), 'result.json')),
    )
  ) {
    if (Date.now() >= until) return false;
    await delay(20);
  }
  return true;
}
