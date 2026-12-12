// Launched only by packages/harness/lab/sign_push_probe.py with a private agent and HOME.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { executePush } from '../../src/git/push.js';
import { join, resolve } from 'node:path';
import { start } from '../acceptance/trusted-delivery.js';
import { classifySignFailure, signingEnv } from '../../src/git/sign.js';

test('21.18 non-interactive SSH signing and pre-push on the queue', async (t) => {
  const root = resolve(process.env.HOME!);
  assert.ok(
    root.startsWith(resolve('work/p0/sign-')) &&
      process.env.SSH_AUTH_SOCK === join(root, 'agent.sock'),
  );
  assert.equal(process.env.GIT_ALLOW_PROTOCOL, 'file');
  const f = await start(t, 'clean', root);
  const q = await f.enqueue();
  const key = join(root, 'signer.pub');
  f.g(['config', 'gpg.format', 'ssh']);
  f.g(['config', 'commit.gpgsign', 'true']);
  f.g(['config', 'user.signingkey', key]);
  const signer = 'fixture@example.invalid';
  const allowed = join(root, 'allowed');
  writeFileSync(allowed, signer + ' ' + readFileSync(key, 'utf8'));
  f.g(['config', 'gpg.ssh.allowedSignersFile', allowed]);
  const log = join(root, 'pushed');
  const refuse = join(root, 'refuse');
  writeFileSync(refuse, '1');
  f.hook(
    'pre-push',
    [
      'read local_ref sha remote_ref old',
      'if test -e "$HOME/delay"; then sleep 60 & echo "$!" > "$HOME/sleeper"; wait; exit 1; fi',
      'test "$(git rev-parse HEAD)" = "$sha"',
      'git verify-commit "$sha"',
      'echo "$sha" >> "' + log + '"',
      'if test -e "' + refuse + '"; then echo "pre-push rejected fixture" >&2; exit 1; fi',
    ].join('\n'),
  );
  const sign = spawnSync(
    'git',
    [
      '-C',
      f.repo,
      'commit-tree',
      q.original.tree,
      '-p',
      q.target,
      '-S',
      '-m',
      'test(sign): check locked agent',
    ],
    {
      env: signingEnv(process.env),
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  assert.notEqual(sign.status, 0);
  const failure = classifySignFailure('ssh', sign.status, sign.stderr ?? '');
  const marker = sign.stderr?.match(
    /incorrect passphrase|agent refused operation|invalid format|no private key found|not a private key|agent contains no identities|signing failed|failed to sign|no such file or directory/i,
  )?.[0];
  const evidence: Record<string, unknown> = {
    task: '21.18',
    failure,
    marker,
    exitCode: sign.status,
  };
  const save = () =>
    writeFileSync(join(root, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  save();
  await f.until(() => q.row().state === 'signing_wait');
  evidence.lockedState = q.row().state;
  evidence.reason = q.row().sign_wait_reason;
  save();
  assert.equal(q.row().state, 'signing_wait');
  assert.equal(q.row().sign_wait_reason, 'locked');
  assert.equal(f.head(), q.target);
  assert.equal(f.remoteHead(), q.target);
  assert.equal(existsSync(log), false);
  execFileSync('ssh-add', [join(root, 'temporary')], { stdio: 'ignore', timeout: 5000 });
  f.rpc('merge_process_next', { entryId: q.entryId, requireSigning: true });
  await f.until(() => q.row().state === 'merged');
  const result = f.rpc('merge_enqueue', q.request);
  evidence.signedState = result.state;
  evidence.firstPush = result.pushError;
  save();
  assert.equal(result.state, 'merged');
  assert.equal(result.signatureStatus, 'signed');
  assert.equal(result.pushStatus, 'failed');
  assert.equal(result.pushError, 'hook_failed');
  assert.equal(f.remoteHead(), q.target);
  const sha = f.head();
  assert.equal(f.g(['rev-parse', 'HEAD^']), q.target);
  assert.equal(f.g(['rev-parse', 'HEAD^{tree}']), q.original.tree);
  assert.equal(f.g(['log', '-1', '--format=%an <%ae>']), 'Baton fixture <test@example.invalid>');
  f.g(['verify-commit', sha]);
  // Deliberately block a separate transport call, then prove the helper was reaped.
  const delayFile = join(root, 'delay');
  writeFileSync(delayFile, '1');
  const timeout = executePush({
    repoPath: f.repo,
    hooksPath: join(f.repo, '.git', 'hooks'),
    remote: 'receiver',
    squashCommit: sha,
    branch: f.branch,
    timeoutMs: 3000,
  });
  unlinkSync(delayFile);
  assert.equal(timeout.kind, 'timeout');
  assert.equal(f.remoteHead(), q.target);
  const pid = Number(readFileSync(join(root, 'sleeper'), 'utf8'));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  evidence.transportTimeoutMs = 3000;
  evidence.sleepingHookChildReaped = true;
  save();
  unlinkSync(refuse);
  const retried = await f.retry(q.entryId);
  assert.equal(retried.pushStatus, 'pushed');
  assert.equal(f.remoteHead(), sha);
  assert.equal(f.head(), sha);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [sha, sha]);
  assert.equal(existsSync(join(root, 'prompted')), false);
  Object.assign(evidence, {
    sha,
    parent: q.target,
    tree: q.original.tree,
    signatureVerified: true,
    authorVerified: true,
    queuePrePushCalls: 2,
    hookSawSignedHead: true,
    unchangedDuringWait: true,
    remoteAfterRetry: f.remoteHead(),
    prompted: false,
  });
  save();
  assert.equal(failure, 'locked');
});
