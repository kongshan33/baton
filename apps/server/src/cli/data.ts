import { deliveryEnvelope, flushDeliveryOutbox } from './delivery-outbox.js';
// Data commands: knowledge deletion, project purge, retention cleanup and the offline v5 rollback.
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { ownerTokenFile } from '../server/auth.js';
import { call } from '../server/client.js';
import { findService } from '../server/discovery.js';
import { STATIC_BACKUP_NOTICE } from '../store/retention.js';
import { planRollback, rollbackMigration, type PrepareRollbackResult } from '../store/rollback.js';

type Print = (s: string) => void;
/**
 * R16.10: the fixed backup notice comes first, also when the command then fails. Callers pass the
 * state directory lazily so that a resolution failure is reported after the notice.
 */
export async function withBackupNotice<T>(out: Print, run: () => Promise<T>): Promise<T> {
  out(STATIC_BACKUP_NOTICE);
  return run();
}
async function service(dir: string) {
  const state = await findService(dir);
  if (state.status !== 'running')
    throw new Error('the Baton service is not running; start it with `baton start`');
  return { url: state.discovery.url, token: ownerTokenFile(dir) };
}
/** Receiver for a trusted local forwarder associated with this project. */
export async function observeDelivery(
  dir: string,
  projectId: string,
  event: string,
  out: Print,
  sequenceArg?: string,
) {
  const sequence = sequenceArg === undefined ? undefined : Number(sequenceArg);
  if (
    sequence !== undefined &&
    (!Number.isSafeInteger(sequence) || sequence < 1 || event === 'heartbeat')
  )
    throw new Error('sequence must be a positive source event number');
  const connect = async () => {
    const s = await service(dir);
    return async (event: string, payload: unknown, sequence: number) => {
      const result = (await call(s.url, s.token, 'delivery_observe', {
        projectId,
        event,
        payload,
        sequence,
      })) as { recorded: number };
      return result.recorded;
    };
  };
  if (event === 'replay') {
    out(JSON.stringify(await flushDeliveryOutbox(dir, projectId, connect)));
    return 0;
  }
  const buffers: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 25 * 1024 * 1024) throw new Error('delivery payload exceeds 25 MiB');
    buffers.push(chunk);
  }
  const raw = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  if (sequence !== undefined) {
    const envelope = deliveryEnvelope(event, raw);
    out(JSON.stringify(await flushDeliveryOutbox(dir, projectId, connect, { sequence, envelope })));
    return 0;
  }
  const s = await service(dir);
  // Forward only fields needed for attribution. Split large pushes to fit the local RPC body limit.
  async function observe(payload: unknown) {
    const result = (await call(s.url, s.token, 'delivery_observe', {
      projectId,
      event,
      sequence,
      payload,
    })) as { recorded: number };
    return result.recorded;
  }
  let recorded = 0;
  if (event === 'heartbeat') {
    const result = await call(s.url, s.token, 'delivery_observe', {
      projectId,
      event,
      payload: { highest: raw.highest, sentAt: raw.sentAt },
    });
    out(JSON.stringify(result));
    return 0;
  }
  if (event === 'push' && Array.isArray(raw.commits)) {
    for (const commit of raw.commits)
      recorded += await observe({
        ref: raw.ref,
        deleted: raw.deleted,
        commits: [{ id: commit.id, message: commit.message }],
      });
  } else if (event === 'workflow_run' && raw.workflow_run) {
    const { id, event: trigger, head_sha, head_branch, conclusion } = raw.workflow_run;
    recorded = await observe({
      action: raw.action,
      workflow_run: { id, event: trigger, head_sha, head_branch, conclusion },
    });
  } else throw new Error('invalid delivery payload');
  out(JSON.stringify({ recorded }));
  return 0;
}

export async function memoryDelete(dirOf: () => string, id: string, out: Print) {
  return withBackupNotice(out, async () => {
    const s = await service(dirOf());
    const r = (await call(s.url, s.token, 'memory_change', { id, operation: 'delete' })) as {
      job?: { id: string; status: string };
    };
    out(`knowledge ${id}: deletion ${r.job?.status ?? 'requested'}`);
    return 0;
  });
}
export async function projectPurge(dirOf: () => string, projectId: string, out: Print) {
  return withBackupNotice(out, async () => {
    const s = await service(dirOf());
    const r = (await call(s.url, s.token, 'project_purge', { projectId })) as {
      status: string;
      parts: Record<string, string>;
      counts: Record<string, number>;
    };
    out(`project ${projectId}: purge ${r.status}`);
    for (const [part, state] of Object.entries(r.parts)) out(`  ${part.padEnd(15)}${state}`);
    for (const [k, n] of Object.entries(r.counts)) out(`  removed ${k}: ${n}`);
    return r.status === 'done' ? 0 : 1;
  });
}
export async function dataCleanup(dirOf: () => string, out: Print) {
  return withBackupNotice(out, async () => {
    const s = await service(dirOf());
    const r = (await call(s.url, s.token, 'retention_run', {})) as {
      runs: {
        category: string;
        projectId: string | null;
        deleted: number;
        skipped: number;
        failed: number;
      }[];
      state: { needsAttention: boolean };
    };
    if (!r.runs.length) out('nothing has passed its retention period');
    for (const x of r.runs)
      out(
        `${x.category.padEnd(13)}${(x.projectId ?? '-').padEnd(14)}deleted ${x.deleted}  skipped ${x.skipped}  failed ${x.failed}`,
      );
    if (r.state.needsAttention) out('cleanup failed 3 times in a row: needs attention');
    return r.runs.some((x) => x.failed) ? 1 : 0;
  });
}
/**
 * `baton migrate rollback --backup <path> [--prepare] [--confirm <digest>] [--ticket <ticket>]`.
 * Online (`--prepare`, or while the service is running): calls `migration_rollback_prepare` to show
 * the confirmation list, mint a 10-minute one-time ticket, and stop the service. Offline (once
 * stopped): requires the ticket to execute Steps 4-8.
 */
export async function migrateRollback(
  dir: string,
  backup: string,
  confirm: string | undefined,
  out: Print,
  tty: boolean,
  options: { ticket?: string; prepare?: boolean } = {},
) {
  const backupPath = resolve(backup);
  const state = await findService(dir);
  if (options.prepare || state.status === 'running') {
    if (state.status !== 'running')
      throw new Error(
        'the Baton service is not running; start it with `baton start` to prepare rollback',
      );
    const url = state.discovery.url;
    const token = ownerTokenFile(dir);
    const preview = (await call(url, token, 'migration_rollback_prepare', {
      backupPath,
    })) as PrepareRollbackResult;
    for (const line of preview.plan.lines) out(line);
    let answer = confirm;
    if (answer === undefined) {
      if (!tty) {
        out(
          `Re-run with --prepare --confirm ${preview.plan.digest} to issue a rollback ticket and stop the service.`,
        );
        return 1;
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        answer = (await rl.question('Type the confirmation digest to prepare rollback: ')).trim();
      } finally {
        rl.close();
      }
    }
    const prepared = (await call(url, token, 'migration_rollback_prepare', {
      backupPath,
      confirm: answer,
    })) as PrepareRollbackResult;
    if (prepared.status !== 'ready') return 1;
    out('Rollback ticket: ' + prepared.ticket);
    out('Valid until: ' + new Date(prepared.expiresAt).toISOString());
    out(
      `Once the service stops, run: baton migrate rollback --backup ${backupPath} --confirm ${prepared.digest} --ticket ${prepared.ticket}`,
    );
    return 0;
  }
  const control = resolve(dir, 'control.sqlite');
  const now = Date.now();
  const plan = planRollback(control, backupPath, now);
  for (const line of plan.lines) out(line);
  let answer = confirm;
  if (answer === undefined) {
    if (!tty) {
      out(
        `Re-run with --confirm ${plan.digest} --ticket <ticket> to roll back (obtain a ticket via --prepare while the service is running).`,
      );
      return 1;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      answer = (await rl.question('Type the confirmation digest to roll back: ')).trim();
    } finally {
      rl.close();
    }
  }
  const r = rollbackMigration(control, backupPath, answer, now, {
    ticket: options.ticket,
    requireTicket: true,
  });
  if (r.resumed) out('Finished the interrupted rollback (tombstones file replaced).');
  else {
    out(`Rolled back ${r.restored.length} migrated entr${r.restored.length === 1 ? 'y' : 'ies'}.`);
    out('v5 database saved as ' + r.savedAs.control);
  }
  out('Run the v4 build of Baton next; a v5 build migrates the database again.');
  return 0;
}
