import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { createCommitTree, readGitIdentity } from '../../src/git/commit.js';
import { runCommitHooks } from '../../src/git/hooks.js';
import { enterTaskMessageWait, resolveCommitMessageWait } from '../../src/git/message-wait.js';
import { executePush } from '../../src/git/push.js';
import type { Task } from '../../src/domain/types.js';

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

test('p6-git: commit hooks (pre-commit formatting & commit-msg wait/resolve) and fast-forward push to local bare remote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p6-git-'));
  const bare = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  mkdirSync(bare, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    gitIn(bare, ['init', '--bare', '-b', 'main']);
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Alice']);
    gitIn(repo, ['config', 'user.email', 'alice@example.com']);
    gitIn(repo, ['remote', 'add', 'origin', bare]);
    writeFileSync(join(repo, 'app.txt'), 'hello\n');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'feat: init']);
    gitIn(repo, ['push', '-u', 'origin', 'main']);
    const baseSha = gitIn(repo, ['rev-parse', 'HEAD']);

    // Install commit-msg hook requiring "feat:" prefix
    const hooksDir = join(repo, '.git', 'hooks');
    const commitMsgHook = join(hooksDir, 'commit-msg');
    writeFileSync(
      commitMsgHook,
      '#!/bin/sh\nif ! head -n1 "$1" | grep -q "^feat:"; then echo "must start with feat:" >&2; exit 1; fi\n',
    );
    chmodSync(commitMsgHook, 0o755);

    // Create new tree
    writeFileSync(join(repo, 'app.txt'), 'hello world\n');
    gitIn(repo, ['add', 'app.txt']);
    const tree = gitIn(repo, ['write-tree']);
    gitIn(repo, ['checkout', '--', 'app.txt']);

    // Bad message fails commit-msg hook
    const badHook = runCommitHooks({
      repoPath: repo,
      parent: baseSha,
      tree,
      message: 'bad message',
    });
    assert.equal(badHook.ok, false);
    assert.equal(badHook.failedStage, 'commit-msg');

    const secret = 'ghp_' + 'F'.repeat(36);
    const rejected = runCommitHooks({
      repoPath: repo,
      parent: baseSha,
      tree,
      message: 'feat: ' + secret,
    });
    assert.equal(rejected.failedStage, 'commit-msg');
    assert.equal(rejected.preCommitKey, null);
    assert.ok(!rejected.stderr.includes(secret));

    // Enter task message wait and resolve with valid message
    store.put('tasks', 't-msg', {
      id: 't-msg',
      projectId: 'p1',
      goal: 'g',
      scope: 'app.txt',
      acceptance: ['a'],
      workspace: repo,
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: {
        version: 1,
        source: 'u',
        workspaces: [repo],
        actions: ['launch', 'deliver'],
      },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 60000,
      phaseMs: 30000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    } satisfies Task);

    enterTaskMessageWait(store, 't-msg', {
      stage: 'freeze',
      parent: baseSha,
      tree,
      hookModifiedFiles: [],
      preCommitKey: badHook.preCommitKey,
      hookFingerprint: badHook.hookFingerprint,
      text: 'bad message',
      rawOutput: badHook.stderr,
      since: Date.now(),
    });
    assert.equal(store.get<Task>('tasks', 't-msg')!.status, 'WAITING_INPUT');

    const secretResolve = resolveCommitMessageWait(store, {
      ref: { taskId: 't-msg' },
      repoPath: repo,
      text: secret,
      idempotencyKey: 'rejected-secret',
    });
    assert.ok(!secretResolve.ok && secretResolve.error.includes('commit_message_secret'));
    assert.ok(!JSON.stringify(store.get('tasks', 't-msg')).includes(secret));

    const badResolve = resolveCommitMessageWait(store, {
      ref: { taskId: 't-msg' },
      repoPath: repo,
      text: 'still bad',
      idempotencyKey: 'res-1',
    });
    assert.equal(badResolve.ok, false);

    const goodResolve = resolveCommitMessageWait(store, {
      ref: { taskId: 't-msg' },
      repoPath: repo,
      text: 'feat: update app',
      idempotencyKey: 'res-2',
    });
    assert.equal(goodResolve.ok, true);
    assert.equal(store.get<Task>('tasks', 't-msg')!.status, 'QUEUED');

    // Create commit with user identity and fast-forward push to bare remote
    const id = readGitIdentity(repo);
    assert.equal(id.ok, true);
    const created = createCommitTree({
      repoPath: repo,
      tree,
      parent: baseSha,
      message: 'feat: update app\n',
      identity: id.identity!,
    });
    assert.equal(created.ok, true);
    if (created.ok) {
      const pushRes = executePush({
        repoPath: repo,
        hooksPath: hooksDir,
        remote: 'origin',
        squashCommit: created.commit,
        branch: 'main',
      });
      assert.equal(pushRes.ok, true, pushRes.stderr);
      assert.equal(gitIn(bare, ['rev-parse', 'refs/heads/main']), created.commit);
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
