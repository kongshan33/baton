import { setTimeout as delay } from 'node:timers/promises';
import { activeOperation, operationTurn, type Owner } from '../core/operations.js';
import type { Task } from '../domain/types.js';
import { hash } from '../domain/hash.js';
import { resolveCommitMessageWait } from '../git/message-wait.js';
import type { Store } from '../store/store.js';
import { mergeOwner } from '../workflow/merge.js';
import { ApiError } from './types.js';

type Edit = Parameters<typeof resolveCommitMessageWait>[1];
interface Pending {
  key: string;
  input: Edit;
  owner: Owner;
  version: string;
}
const prefix = 'commit-edit:';

/** Persist the validated user edit with its hook intent. An HTTP disconnect cannot lose the edit. */
export class MessageEdits {
  private readonly clients = new Set<string>();
  constructor(
    private store: Store,
    private collect: () => void,
  ) {}
  private describe(input: Edit): Pending {
    const { ref, repoPath } = input;
    if ('entryId' in ref) {
      const entry = this.store.db
        .prepare(
          "SELECT id,task_id taskId,target_branch targetBranch,message_wait FROM merge_entries WHERE id=? AND state='message_wait'",
        )
        .get(ref.entryId) as
        | { id: string; taskId: string; targetBranch: string; message_wait: string }
        | undefined;
      if (!entry) throw new ApiError(409, 'merge entry is not in message_wait');
      return {
        key: prefix + 'merge:' + entry.id,
        owner: mergeOwner(entry, repoPath),
        version: hash(entry.message_wait),
        input,
      };
    }
    const t = this.store.get<Task & { commitMessageWait?: unknown }>('tasks', ref.taskId);
    if (!t?.commitMessageWait) throw new ApiError(409, 'task is not waiting for a commit message');
    return {
      key: prefix + 'task:' + t.id,
      owner: { taskId: t.id, resource: 'workspace:' + t.workspace },
      version: hash(JSON.stringify([t.version, t.commitMessageWait])),
      input,
    };
  }
  private advance(job: Pending) {
    const { key, input, owner, version } = job;
    const current = this.describe(input);
    if (current.version !== version || current.owner.resource !== owner.resource)
      throw new ApiError(409, 'commit message inputs changed');
    return operationTurn(
      this.store,
      owner,
      () => {
        const result = resolveCommitMessageWait(this.store, input);
        this.store.sql('DELETE FROM service_meta WHERE id=?', key);
        return result;
      },
      () => {
        // resolveCommitMessageWait checks for secrets before it can suspend for a hook.
        this.store.put('service_meta', key, job);
        return undefined;
      },
    );
  }
  async submit(input: Edit) {
    const job = this.describe(input);
    if (this.clients.has(job.key) || this.store.get('service_meta', job.key))
      throw new ApiError(409, 'commit message check already pending');
    this.clients.add(job.key);
    try {
      let result = this.advance(job);
      while (!result) {
        await delay(100);
        if (!this.store.db.isOpen) throw new ApiError(409, 'controller stopped');
        this.collect();
        const op = activeOperation(this.store, job.key.slice(prefix.length));
        if (op?.state === 'unknown') throw new ApiError(409, 'hook cleanup unconfirmed');
        if (op?.state === 'running') continue;
        result = this.advance(job);
      }
      if (!result.ok)
        throw new ApiError(result.status, result.error, undefined, { output: result.output });
      return result;
    } finally {
      this.clients.delete(job.key);
    }
  }
  resume() {
    for (const row of this.store.db
      .prepare("SELECT doc FROM service_meta WHERE id LIKE 'commit-edit:%'")
      .all()) {
      const job: Pending = JSON.parse(String(row.doc));
      const op = activeOperation(this.store, job.key.slice(prefix.length));
      if (this.clients.has(job.key) || (op && op.state !== 'pending')) continue;
      try {
        this.advance(job);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        this.store.sql('DELETE FROM service_meta WHERE id=?', job.key);
      }
    }
  }
}
