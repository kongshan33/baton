import { symlinkSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { freshRepo } from './repo-template.js';
import { freshStore } from './fresh-store.js';
import { Core } from '../../src/core/core.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import {
  NotApplied,
  type Effect,
  type Integration,
  type ReviewOutput,
} from '../../src/domain/types.js';
import { Registry } from '../../src/agents/registry.js';
import type { Job } from '../../src/agents/native-driver.js';
import { git } from '../../src/workspace/workspace.js';
import { REVIEW_REDLINE_IDS } from '../../src/workflow/review-contract.js';
import { Workflow } from '../../src/workflow/workflow.js';

export type Mode =
  | 'normal'
  | 'test-failure'
  | 'missing-requirement'
  | 'always-broken'
  | 'invalid-once'
  | 'always-invalid'
  | 'tamper'
  | 'tamper-branch'
  // The first developer run fails with a quota error; the stop is confirmed or never confirmed.
  | 'quota-once'
  | 'quota-unconfirmed'
  // Live reviewer sessions that stay open between rounds (same-session corrections).
  | 'mt-valid'
  | 'mt-invalid-once'
  | 'mt-always-invalid'
  | 'mt-session-gone';
export class ScriptedDriver extends FakeDriver {
  includeRedlines = false;
  afterFixtureWrite?: (workspace: string) => void;
  context = '';
  execution?: { workspace: string; role: 'developer' | 'reviewer' };
  get launchConfig() {
    return this.config;
  }
  constructor(
    path: string,
    readonly config: Integration,
    readonly mode: Mode,
  ) {
    super(path);
    this.db.exec('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,doc TEXT NOT NULL)');
    if (mode === 'quota-unconfirmed') this.stopConfirmed = false;
    this.identity.name = config.id;
    this.identity.version = config.version;
  }
  job(id: string): Job | undefined {
    const row = this.db.prepare('SELECT doc FROM jobs WHERE id=?').get(id);
    return row ? JSON.parse(String(row.doc)) : undefined;
  }
  completion(id: string) {
    const j = this.job(id);
    return j
      ? {
          success: j.success === true,
          specVersion: j.specVersion,
          proof: 'scripted-result:' + id,
          failureKind: j.failureKind,
          identity: {
            name: j.config.id,
            version: j.config.version,
            provider: 'fixture',
            model: j.model ?? 'unknown',
          },
        }
      : undefined;
  }
  execute(e: Effect) {
    const receipt = super.execute(e);
    if (e.kind !== 'launch' || this.job(e.runId!)) return receipt;
    const execution = e.payload.execution as ScriptedDriver['execution'];
    const config = e.payload.driverConfig as Integration;
    const role = execution?.role ?? 'developer',
      workspace = execution?.workspace ?? String(e.payload.workspace);
    const prior = this.db
      .prepare('SELECT doc FROM jobs')
      .all()
      .map((r) => JSON.parse(String(r.doc)) as Job);
    const count = prior.filter((j) => j.role === role).length;
    let answer = 'AUTHOR-CLAIM-MARKER: everything already passed';
    const quota = role === 'developer' && count === 0 && this.mode.startsWith('quota-');
    if (quota) answer = 'error: usage_limit_exceeded';
    else if (role === 'developer') {
      const broken = this.mode === 'always-broken' || (this.mode === 'test-failure' && count === 0);
      const missing = this.mode === 'missing-requirement' && count === 0;
      writeFileSync(
        resolve(workspace, 'calc.py'),
        `def add(a,b):\n    return a${broken ? '-' : '+'}b\ndef multiply(a,b):\n    return a${missing ? '+' : '*'}b\n`,
      );
      this.afterFixtureWrite?.(workspace);
    } else {
      const packet = JSON.parse(String(e.payload.context));
      answer = this.reviewAnswer(packet, workspace);
      if (this.mode === 'always-invalid' || (this.mode === 'invalid-once' && count === 0))
        answer = 'Everything looks great!';
      if (this.live && this.mode !== 'mt-valid') answer = 'Everything looks great!';
      if (this.mode === 'tamper-branch')
        // The reviewer moves the branch of the repository under review, outside its snapshot.
        git(String(e.payload.workspace), [
          '-c',
          'user.name=reviewer',
          '-c',
          'user.email=r@example.invalid',
          'commit',
          '--allow-empty',
          '-qm',
          'reviewer commit',
        ]);
      if (this.mode === 'tamper') writeFileSync(resolve(workspace, 'unexpected.txt'), 'BAD');
    }
    const j: Job = {
      runId: e.runId!,
      taskId: e.taskId,
      specVersion: e.specVersion,
      config,
      workspace,
      role,
      prompt: JSON.stringify(e.payload),
      deadline: Date.now() + 1000,
      state: 'stopped',
      success: !quota,
      ...(quota ? { failureKind: 'quota' as const, error: 'usage_limit_exceeded' } : {}),
      answer,
      sessionId: receipt.sessionId,
      model:
        config.kind === 'claude'
          ? 'claude-fixture'
          : config.kind === 'acp'
            ? 'gemini-fixture'
            : 'gpt-fixture',
      cleanup: { quiescent: true, tracked: [], remaining: [], errors: [] },
      readonlyEvidence:
        role === 'reviewer' ? { profile: 'synthetic-only', denied: true } : undefined,
    };
    if (quota && this.mode === 'quota-unconfirmed') {
      // The harness reported the failure but its process tree never confirms the stop.
      j.state = 'running';
      j.cleanup = undefined;
    }
    if (role === 'reviewer' && this.live) {
      // The session stays open: the controller judges the round, then corrects or closes it.
      j.state = 'running';
      j.cleanup = undefined;
      j.awaiting = true;
      j.rounds = [{ n: 1, answer, at: Date.now() }];
    }
    this.db.prepare('INSERT INTO jobs VALUES (?,?)').run(j.runId, JSON.stringify(j));
    if (!(role === 'reviewer' && this.live) && !(quota && this.mode === 'quota-unconfirmed'))
      this.finish(j.runId);
    return receipt;
  }
  get live() {
    return this.mode.startsWith('mt-');
  }
  private save(j: Job) {
    this.db.prepare('UPDATE jobs SET doc=? WHERE id=?').run(JSON.stringify(j), j.runId);
  }
  protected reviewAnswer(packet: Record<string, any>, workspace: string) {
    const missing = !readFileSync(resolve(workspace, 'calc.py'), 'utf8').includes('return a*b');
    const output: ReviewOutput = {
      candidate_id: packet.candidate.id,
      spec_version: packet.candidate.specVersion,
      verdict: missing ? 'changes_requested' : 'pass',
      change_trace: (packet.changeHunks ?? []).map((h: { id: string; file: string }) => {
        const maintenance = packet.authorizedMaintenance?.find(
          (m: { file: string }) => m.file === h.file,
        );
        return {
          hunk: h.id,
          target: maintenance?.id ?? packet.contract.acceptance[0].id,
          reason:
            maintenance?.description ??
            'Scripted independent review of the fixture change against the criterion',
        };
      }),
      acceptance_results: packet.contract.acceptance.map((a: { id: string; text: string }) => ({
        id: a.id,
        status: missing && a.text === 'multiplies' ? 'fail' : 'pass',
        evidence: 'calc.py:1-4 checked against the stated behavior',
      })),
      findings: missing
        ? [
            {
              id: 'wrong-multiply',
              severity: 'high',
              path: 'calc.py',
              line: 4,
              trigger: 'multiply(2,3)',
              impact: 'returns 5 rather than 6',
              validation: 'assert multiply(2,3)==6',
            },
          ]
        : [],
      rechecks: packet.requiredRechecks.map((id: string) => ({
        finding_id: id,
        status: missing ? 'open' : 'resolved',
        evidence: 'calc.py:4 now uses multiplication',
      })),
    };
    if (this.includeRedlines)
      output.redlines = REVIEW_REDLINE_IDS.map((id) => ({
        id,
        verdict: 'pass',
        evidence: 'calc.py:4 changes only the product expression.',
      }));
    return JSON.stringify(output);
  }
  /** Same-session correction: appends a round to the open reviewer session. */
  correct(runId: string, id: string, text: string) {
    const j = this.job(runId);
    if (!j || !j.awaiting || this.mode === 'mt-session-gone')
      throw new NotApplied('session is not waiting for input');
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS corrections(id TEXT PRIMARY KEY, run_id TEXT, text TEXT)',
    );
    if (this.db.prepare('SELECT 1 FROM corrections WHERE id=?').get(id)) return;
    this.db.prepare('INSERT INTO corrections VALUES (?,?,?)').run(id, runId, text);
    const packet = JSON.parse(String(JSON.parse(j.prompt).context));
    const fixed =
      this.mode === 'mt-invalid-once' ? this.reviewAnswer(packet, j.workspace) : 'Still wrong';
    j.rounds!.push({ n: j.rounds!.length + 1, answer: fixed, at: Date.now() });
    j.answer = fixed;
    this.save(j);
  }
  closeInput(runId: string) {
    const j = this.job(runId);
    if (!j?.awaiting) return;
    j.awaiting = false;
    j.state = 'stopped';
    j.cleanup = { quiescent: true, tracked: [], remaining: [], errors: [] };
    this.save(j);
    this.finish(runId);
  }
  corrections(): { id: string; run_id: string; text: string }[] {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS corrections(id TEXT PRIMARY KEY, run_id TEXT, text TEXT)',
    );
    return this.db.prepare('SELECT * FROM corrections ORDER BY rowid').all() as never;
  }
}
export const workingCalculator =
  'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a*b\n';

interface ProjectOptions {
  calculator?: string;
  reviewers?: boolean;
  /** Observe review_multiturn=pass for the reviewer so corrections use the same session. */
  multiturn?: boolean;
  /** Harness kind of the author (default codex). */
  authorKind?: 'codex' | 'claude' | 'acp';
  /** Harness kind of the first reviewer (default claude). */
  reviewerKind?: 'codex' | 'claude' | 'acp';
  /** Adds a second, fully verified reviewer integration of this kind after the first. */
  extraReviewer?: 'codex' | 'claude' | 'acp';
  /** Only the author holds a verified developer role. */
  soloDeveloper?: boolean;
  /** Injected clock for the workflow and core. */
  now?: () => number;
  fixtureRoot?: string;
  inheritedReviewLink?: boolean;
}

/** Independent repo, store, policy and drivers. RPC suites submit their own first task. */
export function projectFixture(mode: Mode = 'normal', options: ProjectOptions = {}) {
  const root = resolve(options.fixtureRoot ?? 'work/p0/p3');
  if (!root.startsWith(resolve('work/p0') + '/')) throw new Error('isolated fixture required');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(resolve(root, 'test-')),
    workspace = resolve(dir, 'repo');
  freshRepo(
    workspace,
    JSON.stringify(['calculator', options.calculator, options.inheritedReviewLink]),
    (workspace) => {
      git(workspace, ['init', '-q']);
      writeFileSync(
        resolve(workspace, 'calc.py'),
        options.calculator ?? 'def add(a,b):\n    return a-b\ndef multiply(a,b):\n    return a+b\n',
      );
      git(workspace, ['add', 'calc.py']);
      if (options.inheritedReviewLink) {
        mkdirSync(resolve(workspace, 'docs', 'v2'), { recursive: true });
        symlinkSync('../../calc.py', resolve(workspace, 'docs', 'v2', 'example.py'));
        git(workspace, ['add', 'docs/v2/example.py']);
      }
      git(workspace, ['diff', '--cached', '--stat']);
      git(workspace, ['diff', '--cached']);
      git(workspace, [
        '-c',
        'user.name=Baton fixture',
        '-c',
        'user.email=baton@example.invalid',
        'commit',
        '-qm',
        'test: add isolated review fixture',
      ]);
    },
  );
  let store = freshStore(dir);
  const registry = new Registry(store);
  const integrations: [string, 'codex' | 'claude' | 'acp', string][] = [
    ['author', options.authorKind ?? 'codex', '/usr/local/bin/python3'],
    ['reviewer', options.reviewerKind ?? 'claude', '/bin/echo'],
    ...(options.extraReviewer
      ? [
          ['reviewer2', options.extraReviewer, '/bin/cat'] as [
            string,
            'codex' | 'claude' | 'acp',
            string,
          ],
        ]
      : []),
  ];
  for (const [id, kind, command] of integrations) {
    registry.register({
      id,
      kind,
      command: [command],
      version: 'fixture-1',
      environment: 'builtin',
      declared: [],
    });
    for (const cap of [
      'execute',
      'stop',
      ...(id === 'author' || !options.soloDeveloper ? ['workspace_write', 'check'] : []),
      ...(id !== 'author' && options.reviewers !== false ? ['readonly', 'review_contract'] : []),
      ...(id !== 'author' && options.multiturn ? ['review_multiturn'] : []),
    ])
      registry.observe(id, cap, 'pass', 'explicit synthetic fixture proof');
  }
  const factory = (id: string) =>
    new ScriptedDriver(resolve(dir, 'execution.sqlite'), new Registry(store).get(id), mode);
  const d = factory('author'),
    core = new Core(store, d);
  core.policy('p', 'authorized isolated P3 fixture', [workspace], ['launch', 'deliver']);
  d.close();
  let workflow = new Workflow(store, factory, resolve(dir, 'artifacts'), options.now);
  return {
    dir,
    workspace,
    factory,
    get store() {
      return store;
    },
    get workflow() {
      return workflow;
    },
    core() {
      const d = factory('author');
      return { core: new Core(store, d), driver: d };
    },
    restart() {
      store.close();
      store = new Store(resolve(dir, 'control.sqlite'));
      workflow = new Workflow(store, factory, resolve(dir, 'artifacts'), options.now);
    },
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Add the scripted seed task only for tests that exercise it directly. */
export function scenario(
  mode: Mode = 'normal',
  options: ProjectOptions & {
    human?: boolean;
    maxRepairs?: number;
    maxMs?: number;
    checker?: string[];
  } = {},
) {
  const h = projectFixture(mode, options);
  const { core, driver } = h.core();
  const task = core.create({
    projectId: 'p',
    goal: 'Implement add and multiply',
    scope: 'calc.py only',
    acceptance: ['adds', 'multiplies'],
    workspace: h.workspace,
    maxRepairs: options.maxRepairs ?? 2,
    maxMs: options.maxMs,
  });
  driver.close();
  h.workflow.configure(task.id, {
    developer: 'author',
    reviewers: options.extraReviewer ? ['reviewer', 'reviewer2'] : ['reviewer'],
    humanRequired: options.human ?? false,
    checks: [
      {
        id: 'adds',
        argv: options.checker ?? [
          '/usr/local/bin/python3',
          '-B',
          '-c',
          'from calc import add; assert add(2,3)==5',
        ],
        timeoutMs: 3000,
      },
    ],
  });
  return Object.assign(h, {
    id: task.id,
    tick() {
      return h.workflow.tick(task.id);
    },
    run(until?: () => boolean) {
      for (let i = 0; i < 100; i++) {
        const t = h.workflow.tick(task.id);
        if (until?.() || ['DONE', 'FAILED', 'WAITING_INPUT', 'CANCELLED'].includes(t.status))
          return t;
      }
      throw new Error('workflow did not settle');
    },
  });
}
