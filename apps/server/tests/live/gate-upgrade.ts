// Audits a consistent copy of the historical P5 database. Never opens the source as a controller.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { Store } from '../../src/store/store.js';
import { roleVerified, latestObservations } from '../../src/store/observations.js';
import { integrationSignature } from '../../src/domain/integration.js';
import { hash } from '../../src/domain/hash.js';
import type { Integration, Task } from '../../src/domain/types.js';
import { affectedCompletions, reassessCompletion } from '../../src/workflow/gate-upgrade.js';
import { GATE_RULE_PACK_VERSION } from '../../src/domain/evidence-chain.js';

const labRoot = resolve('work/p0'),
  run = mkdtempSync(resolve(labRoot, 'gate-upgrade-'));
const path = resolve(run, 'control.sqlite'),
  source = new DatabaseSync(resolve(labRoot, 'p5-live/state/control.sqlite'), { readOnly: true });
source.prepare('VACUUM INTO ?').run(path);
source.close();
const live = new DatabaseSync(resolve('.baton/control.sqlite'), { readOnly: true });
const productionDone = Number(
  live.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(doc,'$.status')='DONE'").get()!
    .n,
);
const productionReviewers = live
  .prepare('SELECT doc FROM integrations ORDER BY id')
  .all()
  .map((row) => {
    const i = JSON.parse(String(row.doc)) as Integration;
    const store = { db: live } as Store,
      ready = roleVerified(store, i, 'reviewer');
    let current = false;
    try {
      current = integrationSignature(i) === i.fingerprint;
    } catch {
      /* executable unavailable */
    }
    const observations = latestObservations(store, i.id)
      .filter((o) => ['readonly', 'review_contract'].includes(o.capability))
      .map((o) => [o.capability, o.result]);
    return {
      supported: ['acp', 'claude', 'codex'].includes(i.kind) && !i.removed,
      reviewer: i.id,
      registeredVersion: i.version,
      registeredFingerprint: i.fingerprint,
      fingerprintCurrent: current,
      roleVerified: ready,
      observations,
      status: ready ? 'eligible' : 'blocked',
    };
  });
live.close();
const store = new Store(path);
const originalDigest = () =>
  hash(
    JSON.stringify(
      ['task.completed', 'checks', 'reviews', 'gate_check_results', 'tasks', 'candidates'].map(
        (k) =>
          k === 'task.completed'
            ? store.db
                .prepare("SELECT id,body FROM events WHERE kind='task.completed' ORDER BY cursor")
                .all()
            : store.db.prepare('SELECT id,doc FROM ' + k + ' ORDER BY rowid').all(),
      ),
    ),
  );
const before = originalDigest();
const projects = [
  ...new Set(
    store
      .all<Task>('tasks')
      .filter((t) => t.status === 'DONE')
      .map((t) => t.projectId),
  ),
];
const results = projects
  .flatMap((id) => affectedCompletions(store, id))
  .map((item) => {
    const t = store.get<Task>('tasks', item.taskId)!;
    const suffix = t.workspace.split('/work/p0/').at(1);
    const relocated = suffix ? resolve(labRoot, suffix) : null;
    let origin =
      relocated?.startsWith(labRoot + sep) && existsSync(relocated) ? relocated : undefined;
    if (origin) {
      const dotgit = resolve(origin, '.git');
      if (existsSync(dotgit) && statSync(dotgit).isFile()) {
        const common = readFileSync(dotgit, 'utf8')
          .trim()
          .match(/^gitdir: .+?\/work\/p0\/(.+?\/\.git)\/worktrees\//)?.[1];
        const repo = common ? resolve(labRoot, common) : null;
        if (repo?.startsWith(labRoot + sep) && existsSync(repo)) origin = repo;
      }
    }
    const assessment = reassessCompletion(store, t, item.completionId, Date.now(), origin);
    const replay = reassessCompletion(store, t, item.completionId, Date.now(), origin);
    if (replay.id !== assessment.id) throw new Error('duplicate reassessment');
    return { taskId: t.id, projectId: t.projectId, ...assessment };
  });
const after = originalDigest();
const appended = store.db
  .prepare("SELECT count(*) AS n FROM events WHERE kind='gate.reassessed'")
  .get()!.n;
store.close();
if (before !== after || appended !== results.length)
  throw new Error('historical preservation check failed');
writeFileSync(
  resolve(run, 'report.json'),
  JSON.stringify(
    {
      rulePack: GATE_RULE_PACK_VERSION,
      source: 'P5 ledger snapshot',
      at: new Date().toISOString(),
      productionDone,
      productionReviewers,
      affected: results.length,
      appended,
      originalDigest: before,
      afterDigest: after,
      results,
    },
    null,
    2,
  ) + '\n',
);
console.log(resolve(run, 'report.json'));
