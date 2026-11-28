import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import type { Status } from '../../src/domain/types.js';

export const DAY = 86_400_000;
export const NOW = Date.parse('2026-11-21T00:00:00Z');
export interface Row {
  kind: 'check' | 'message' | 'review';
  ageDays: number;
  taskStatus: Status;
  project: 'p' | 'q';
}
/** A state directory with tasks, check runs (with log files), reviews and messages. */
export function stateWith(rows: Row[]) {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'retention-'));
  const store = new Store(resolve(dir, 'control.sqlite'));
  const logs = resolve(dir, 'artifacts');
  mkdirSync(logs, { recursive: true });
  store.tx(() => {
    rows.forEach((r, i) => {
      const taskId = `t${i}`;
      store.put('tasks', taskId, { id: taskId, projectId: r.project, status: r.taskStatus });
      const at = NOW - r.ageDays * DAY;
      if (r.kind === 'check') {
        const log = resolve(logs, `c${i}.log`);
        writeFileSync(log, `check output ${i}`);
        store.put('checks', `c${i}`, {
          id: `c${i}`,
          taskId,
          candidateId: 'none',
          stdout: `stdout ${i}`,
          stderr: `stderr ${i}`,
          startedAt: at,
          logs: { out: { path: log, sha256: 'x', bytes: 10 } },
        });
      } else if (r.kind === 'review')
        store.put('reviews', `r${i}`, {
          id: `r${i}`,
          taskId,
          createdAt: at,
          output: { verdict: 'pass' },
          error: null,
        });
      else
        store.put('messages', `m${i}`, {
          id: `m${i}`,
          projectId: r.project,
          taskId,
          text: `message ${i}`,
          createdAt: at,
        });
    });
  });
  return {
    dir,
    store,
    logFile: (i: number) => resolve(logs, `c${i}.log`),
    exists: (i: number) => existsSync(resolve(logs, `c${i}.log`)),
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
