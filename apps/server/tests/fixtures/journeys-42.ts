import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { callMcpTool } from '../../src/cli/mcp.js';
import type { DraftIntent } from '../../src/domain/types.js';
import type {
  Principal,
  WizardFirstBinding,
  WizardFirstCommand,
  WizardFirstReceipt,
  WizardFirstView,
} from '../../src/server/types.js';
import type { Store } from '../../src/store/store.js';
import { prepare } from './inspection.js';
import { recoveryEntry } from './recovery-entry.js';

const { projectId } = prepare;
type Web = (name: string, args: Record<string, unknown>) => unknown;

// Reuse D4's isolated repository, local-only merge settings and scripted drivers.
// Send the actual MCP adapter output to the Web handlers without opening a listener.
export async function discussion(t: TestContext) {
  for (const key of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    assert.ok(!process.env[key], 'unexpected Git override: ' + key);
  const f = await recoveryEntry(t);
  f.rpc('tasks_cancel', { taskId: f.taskId });
  await f.until(() => f.task(f.taskId).status === 'CANCELLED');
  const mcp: Principal = {
    id: 'user.p',
    role: 'owner',
    identity: 'user',
    channelClass: 'mcp',
    projects: [projectId],
    tokenHash: '',
  };
  const send = async (method: string, args: Record<string, unknown>) =>
    f.app.dispatch(mcp, method, args, 'mcp');
  const call = async (method: string, args: Record<string, unknown>) => {
    const reply = await callMcpTool('http://127.0.0.1:4111', projectId, method, args, send);
    assert.equal(reply.isError, false, method);
    return JSON.parse(reply.content[0].text);
  };
  const inputId = 'discussion-42';
  return {
    f,
    send,
    propose: () =>
      call('baton_propose_task', {
        inputId,
        title: 'Multiplication',
        goal: 'Implement multiply',
        scope: [{ path: 'calc.py', new: false }],
        acceptance: ['multiplies', 'respects cap'],
        open_questions: [],
        rejected_alternatives: [],
        source: { harness: 'external', session_hint: '' },
      }),
    status: () => call('baton_task_status', { projectId, inputId, source: 'proposal' }),
  };
}

// Take facts from the same store after each reopen, including jobs without a task.
export function executionCounts(store: Store) {
  const tables = [
    'project_jobs',
    'check_trials',
    'check_sets',
    'dependency_caches',
    'capability_observations',
    'decisions',
    'authorizations',
    'operations',
    'effects',
    'ownership',
    'attempts',
    'pipelines',
    'checks',
    'reviews',
    'candidates',
    'merge_entries',
  ];
  return Object.fromEntries(
    tables.map((table) => [table, store.db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n]),
  );
}

// A7 wire format, exercised only through App after I7. Never manufacture a checkpoint.
export function firstGoal(web: Web) {
  const read = () => web('wizard_first_get', { projectId }) as WizardFirstView;
  const write = (command: WizardFirstCommand) =>
    web('wizard_first_set', { ...command }) as WizardFirstReceipt;
  function binding(view: WizardFirstView): WizardFirstBinding {
    assert.ok(view.saved.checkpoint && view.preparation);
    assert.equal(view.preparation.projectId, projectId);
    assert.equal(view.preparation.intent, view.saved.checkpoint.intent);
    assert.match(view.preparation.digest, /^[a-f0-9]{64}$/);
    return {
      expectedRevision: view.saved.checkpoint.revision,
      preparationDigest: view.preparation.digest,
    };
  }
  function save(intent: DraftIntent, goal: string, action: 'save' | 'skip' = 'save') {
    const empty = read();
    assert.equal(empty.saved.status, 'empty');
    assert.equal(empty.canFill, true);
    const command: WizardFirstCommand = {
      projectId,
      action,
      input: { intent, goal },
      expectedRevision: 0,
      idempotencyKey: 'first-input',
    };
    const receipt = write(command);
    assert.deepEqual(receipt, { projectId, revision: 1, duplicate: false });
    assert.deepEqual(write(command), { ...receipt, duplicate: true });
    const view = read();
    const checkpoint = view.saved.checkpoint;
    assert.ok(checkpoint?.inputId);
    assert.equal(checkpoint.goal, goal);
    assert.equal(checkpoint.intent, intent);
    assert.equal(checkpoint.state, action === 'skip' ? 'skipped' : 'editing');
    assert.equal(checkpoint.destination, null);
    assert.equal(view.canInspect || view.canStart, false);
    return {
      checkpoint,
      next: {
        projectId,
        action: 'continue',
        ...binding(view),
        idempotencyKey: 'first-go',
      } satisfies WizardFirstCommand,
    };
  }
  return { read, write, binding, save };
}
