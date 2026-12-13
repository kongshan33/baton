import { commandCenterRpc } from '../support/draft-rpc.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { App } from '../../src/server/app.js';
import { Registry } from '../../src/agents/registry.js';
import { COORDINATOR_REQUIRED_CAPABILITIES } from '../../src/coordinator/select.js';
import type { Principal, Project } from '../../src/server/types.js';
import { scenario } from '../support/scenario.js';

test('draft RPCs dispatch one bounded CLI at a time and return its validated fields to draft_get', async () => {
  const h = scenario();
  const app = new App(h.store, h.dir, h.factory);
  const user: Principal = { id: 'user.local', role: 'owner', projects: ['p'], tokenHash: '' };
  const rpc = (method: string, args: Record<string, unknown>) =>
    commandCenterRpc(app, user, method, args);
  const view = (taskId: string) => rpc('draft_get', { taskId });
  const complete = async () => {
    app.tick();
    await app.finishBackgroundWork();
  };
  try {
    const repo = join(h.dir, 'draft-repo');
    execFileSync('git', ['clone', '-q', h.workspace, repo]);
    h.store.put('projects', 'p', {
      id: 'p',
      name: 'Test project',
      repo,
      workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
    } satisfies Project);
    const binary = join(h.dir, 'fixture-cli.cjs');
    const log = join(h.dir, 'calls');
    writeFileSync(
      binary,
      `#!${process.execPath}
const fs=require('node:fs');let prompt='';
process.stdin.setEncoding('utf8');process.stdin.on('data',x=>prompt+=x);
process.stdin.on('end',()=>{
 if(prompt.includes('stop-test-pending')) {setTimeout(()=>process.exit(0),30000); return;}
 const kind=prompt.match(/TASK \\((\\w+)\\)/)[1];
 if(!process.argv.includes('Read,Grep,Glob') || !process.argv.includes('--strict-mcp-config')) process.exit(3);
 const recordDir=process.argv[process.argv.indexOf('--add-dir')+1];
 if(kind==='extract' && !fs.readFileSync(recordDir+'/import-1.md','utf8').includes('paste proof'))process.exit(4);
 fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({kind,repo:process.cwd(),followup:prompt.includes('followup proof')})+'\\n');
 console.log(JSON.stringify({type:'tool_use',name:'Read',input:{file_path:'calc.py'}}));
 if(kind==='draft') console.log(JSON.stringify({type:'reasoning_summary',text:'Checked calc.py'}));
 console.log(JSON.stringify({type:'result',structured_output:{note:'checked',fields:{goal:{value:'Revised goal',source:'coordinator',refs:[]},scope:{paths:[{path:'calc.py',new:false}],source:'coordinator',refs:['calc.py']},acceptance:{items:['Test '+kind],source:'coordinator',refs:[]}},questions:[],assumptions:[],ignored_instructions:[],notes:[]}}));
});`,
      { mode: 0o700 },
    );
    const registry = new Registry(h.store);
    registry.register({
      id: 'fixture',
      kind: 'claude',
      version: 'test',
      environment: 'minimal',
      command: [binary],
      declared: [],
    });
    const submit = { projectId: 'p', inputId: 'goal', goal: 'one sentence' };
    const manual = rpc('tasks_submit', { ...submit, goal: '', inputId: 'manual', manual: true });
    assert.equal(
      manual.id,
      rpc('tasks_submit', { ...submit, goal: '', inputId: 'manual', manual: true }).id,
    );
    assert.equal(view(manual.id).startAvailability.confirm.available, false);
    assert.equal(view(manual.id).coordinatorProgress.status, 'idle');
    assert.throws(() => rpc('tasks_submit', { ...submit, goal: '' }));
    const stopped = rpc('tasks_submit', { ...submit, inputId: 'stop', goal: 'stop-test-pending' });
    rpc('draft_investigate_stop', { taskId: stopped.id });
    const draft = rpc('tasks_submit', submit);
    await complete();
    assert.equal(view(draft.id).coordinatorProgress.status, 'unavailable');
    assert.equal(view(draft.id).task.scope, '');
    assert.equal(view(stopped.id).coordinatorProgress.status, 'idle');
    assert.equal(view(stopped.id).task.status, 'DRAFT');
    assert.equal(
      h.store.db
        .prepare('SELECT 1 FROM coordinator_runs WHERE task_id IN (?,?)')
        .get(stopped.id, manual.id),
      undefined,
    );
    for (const cap of COORDINATOR_REQUIRED_CAPABILITIES)
      registry.observe('fixture', cap, 'pass', 'test fixture');
    const second = rpc('tasks_submit', { ...submit, inputId: 'second' });
    assert.equal(rpc('tasks_submit', { ...submit, inputId: 'second' }).id, second.id);
    app.tick();
    rpc('draft_message_send', { taskId: second.id, text: 'followup proof' });
    app.tick();
    await app.finishBackgroundWork();
    assert.deepEqual(view(second.id).task.acceptance, ['Test draft']);
    assert.equal(view(second.id).coordinatorProgress.thinkingSummary, 'Checked calc.py');
    assert.equal(view(second.id).task.goal, submit.goal);
    await complete();
    assert.deepEqual(view(second.id).task.acceptance, ['Test round']);
    assert.equal(view(second.id).coordinatorProgress.thinkingSummary, null);
    assert.equal(view(second.id).coordinatorProgress.toolCalls[0].target, 'calc.py');
    rpc('draft_investigate_retry', { taskId: stopped.id });
    app.tick();
    rpc('draft_investigate_stop', { taskId: stopped.id });
    await app.finishBackgroundWork();
    assert.equal(view(stopped.id).coordinatorProgress.status, 'idle');
    assert.deepEqual(view(stopped.id).task.acceptance, []);
    const paste = rpc('draft_import', { projectId: 'p', content: 'paste proof' });
    await complete();
    assert.deepEqual(view(paste.taskId).task.acceptance, ['Test extract']);
    const proposal = {
      projectId: 'p',
      inputId: 'push',
      title: 'Push',
      goal: 'Keep imported',
      scope: ['calc.py'],
      acceptance: ['Keep AC'],
      open_questions: [],
      rejected_alternatives: [],
      source: { harness: 'external', session_hint: '' },
    };
    const push = () =>
      app.dispatch(
        { ...user, id: 'user.p', identity: 'user', channelClass: 'mcp' },
        'baton_propose_task',
        proposal,
        'mcp',
      );
    const pushed = push();
    assert.equal(push().deduplicated, true);
    await complete();
    const verified = view(pushed.taskId);
    assert.equal(verified.coordinatorProgress.status, 'ok');
    assert.deepEqual(verified.task.acceptance, ['Keep AC']);
    assert.ok(verified.suggestions.some((s: { field: string }) => s.field === 'acceptance'));
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      calls.map((c) => c.kind),
      ['draft', 'round', 'extract', 'verify'],
    );
    assert.ok(calls.every((c) => c.repo === repo));
    assert.ok(calls[1].followup);
    for (const id of [draft.id, second.id, paste.taskId, pushed.taskId]) {
      assert.equal(view(id).task.status, 'DRAFT');
      assert.equal(view(id).task.workspace, '');
      assert.equal(h.store.get('pipelines', id), undefined);
    }
  } finally {
    await app.finishBackgroundWork();
    h.close();
  }
});
