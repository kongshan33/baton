import { hash } from '../domain/hash.js';
import { Conflict, type MergeBlock, type MergeRecoveryBinding } from '../domain/types.js';
import type { Store } from './store.js';

// The queue owns the project and target. Never copy a caller-supplied target into a block.
export function readMergeBlock(
  store: Store,
  projectId: string,
  entryId: string,
): MergeBlock | null {
  if (!store.hasMergeBlocks) return null;
  const block = store.db
    .prepare(
      `SELECT b.entry_id AS entryId, b.generation, b.reason, b.first_seen AS firstSeen,
        b.target_ref AS targetRef, b.expected_head AS expectedHead, b.operation_id AS operationId
       FROM merge_entry_blocks b JOIN merge_entries e ON e.id=b.entry_id
       WHERE e.project_id=? AND e.id=? AND b.cleared_at IS NULL`,
    )
    .get(projectId, entryId);
  return block ? ({ ...block } as unknown as MergeBlock) : null;
}

/** Use the same last-operation ordering as mergeExecution. Include resolved generations
 * in the digest so an entry cannot return to the pre-block binding after resolution. */
export function readMergeRecoveryBinding(
  store: Store,
  projectId: string,
  entryId: string,
): MergeRecoveryBinding | null {
  if (!store.hasMergeBlocks) return null;
  const row = store.db
    .prepare(
      `SELECT e.*, b.generation, b.cleared_at, b.reason, b.operation_id AS block_operation,
       o.id AS last_operation, o.state AS operation_state, o.cancel_by, o.result_hash
     FROM merge_entries e LEFT JOIN merge_entry_blocks b ON b.entry_id=e.id
     LEFT JOIN operations o ON o.rowid=(
       SELECT rowid FROM operations WHERE owner=? ORDER BY rowid DESC LIMIT 1
     )
     WHERE e.project_id=? AND e.id=?`,
    )
    .get('merge:' + entryId, projectId, entryId);
  if (!row) return null;
  return {
    projectId,
    entryId,
    entryVersion: hash(JSON.stringify(row)),
    generation: row.cleared_at === null && row.generation !== null ? Number(row.generation) : null,
    operationId: row.last_operation === null ? null : String(row.last_operation),
  };
}

function requireWriter(store: Store) {
  if (!store.hasMergeBlocks || !store.inTransaction)
    throw new Conflict('merge block requires a v11 controller transaction');
}

/** The controller checks FIFO and reconciles outstanding effects before recording a cause. */
export function recordMergeBlock(
  store: Store,
  input: Pick<MergeBlock, 'entryId' | 'reason' | 'expectedHead' | 'operationId'> & {
    projectId: string;
    now: number;
  },
): { block: MergeBlock; changed: boolean } {
  requireWriter(store);
  const { projectId, entryId, operationId, reason, now, expectedHead } = input;
  const entry = store.db
    .prepare('SELECT target_branch FROM merge_entries WHERE id=? AND project_id=?')
    .get(entryId, projectId);
  if (!entry) throw new Conflict('merge entry missing from project');
  if (
    operationId !== null &&
    !store.db
      .prepare('SELECT 1 FROM operations WHERE id=? AND owner=?')
      .get(operationId, 'merge:' + entryId)
  )
    throw new Conflict('operation does not belong to merge entry');
  const result = store.sql(
    `INSERT INTO merge_entry_blocks(entry_id,generation,reason,first_seen,target_ref,expected_head,operation_id)
       VALUES (?,1,?,?,?,?,?)
       ON CONFLICT(entry_id) DO UPDATE SET generation=generation+1, reason=excluded.reason,
         first_seen=excluded.first_seen, target_ref=excluded.target_ref, expected_head=excluded.expected_head,
         operation_id=excluded.operation_id, cleared_at=NULL
       WHERE cleared_at IS NOT NULL OR reason<>excluded.reason`,
    entryId,
    reason,
    now,
    entry.target_branch,
    expectedHead,
    operationId,
  );
  return { block: readMergeBlock(store, projectId, entryId)!, changed: result.changes === 1 };
}

/** Resolve exactly the observed generation in the same transaction as withdrawal or resumption. */
export function clearMergeBlock(
  store: Store,
  input: { projectId: string; entryId: string; generation: number; now: number },
) {
  requireWriter(store);
  const { changes } = store.sql(
    `UPDATE merge_entry_blocks SET cleared_at=? WHERE entry_id=? AND generation=? AND cleared_at IS NULL
       AND EXISTS (SELECT 1 FROM merge_entries e WHERE e.id=merge_entry_blocks.entry_id AND e.project_id=?)`,
    input.now,
    input.entryId,
    input.generation,
    input.projectId,
  );
  if (changes !== 1) throw new Conflict('stale merge block');
}
