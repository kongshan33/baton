// Feature: coordinator-command-center, Property 77: 作者与提交者不是 Agent
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { commitEnv } from '../../src/git/commit.js';
import { FORBIDDEN_HOOK_SKIP_FLAGS, hookRunArgv } from '../../src/git/hooks.js';
import { classifyHookFailureDestination } from '../../src/git/message-wait.js';
import { FORBIDDEN_PUSH_FLAGS, pushArgv, pushPlan } from '../../src/git/push.js';
import { classifySignFailure, redactGitOutput, signingEnv } from '../../src/git/sign.js';

test('Property 77: commitEnv strips all inherited GIT_* vars and sets author/committer strictly to user identity', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[A-Za-z ]{2,20}$/),
      fc.stringMatching(/^[a-z]{2,10}@example\.com$/),
      (name, email) => {
        const env = commitEnv(
          {
            PATH: '/usr/bin',
            GIT_AUTHOR_NAME: 'Claude Bot',
            GIT_AUTHOR_EMAIL: 'bot@anthropic.com',
            GIT_COMMITTER_NAME: 'Codex Agent',
            GIT_DIR: '/malicious',
            GIT_INDEX_FILE: '/tmp/idx',
          },
          { name, email },
        );
        assert.equal(env.GIT_AUTHOR_NAME, name);
        assert.equal(env.GIT_AUTHOR_EMAIL, email);
        assert.equal(env.GIT_COMMITTER_NAME, name);
        assert.equal(env.GIT_COMMITTER_EMAIL, email);
        assert.equal(env.GIT_TERMINAL_PROMPT, '0');
        assert.equal(env.GIT_DIR, undefined);
        assert.equal(env.GIT_INDEX_FILE, undefined);
      },
    ),
    { numRuns: 100 },
  );
});

test('Properties 78, 79, 80, 81, 82, 83: fast-forward-only push, no hook bypass, non-interactive signing & redaction, commit-msg goes only to user', () => {
  // Property 78: pushArgv never carries + refspec or force/delete/no-verify flags
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-f0-9]{40}$/),
      fc.stringMatching(/^[a-z0-9/_-]{2,20}$/),
      (sha, branch) => {
        const argv = pushArgv('/repo/.git/hooks', 'origin', sha, branch);
        for (const forbidden of FORBIDDEN_PUSH_FLAGS) {
          assert.equal(argv.includes(forbidden), false);
        }
        const refspec = argv[argv.length - 1];
        assert.equal(refspec.startsWith('+'), false);
        assert.equal(refspec, `${sha}:refs/heads/${branch}`);
      },
    ),
    { numRuns: 100 },
  );

  // Property 79: pushPlan refuses auto-push when local has user unpushed commits or remote diverged
  const userAhead = pushPlan({
    autoPushEnabled: true,
    hasUpstream: true,
    isRedirectedBranch: false,
    localRevision: 'loc',
    remoteRevision: 'rem',
    relation: 'local_ahead_user_commits',
  });
  assert.equal(userAhead.shouldPush, false);
  assert.equal(userAhead.reason, 'local_unpushed_commits');

  // Property 80 & 81: signingEnv strips GPG_TTY/DISPLAY and redactGitOutput hides credentials
  const sEnv = signingEnv({ PATH: '/usr/bin', GPG_TTY: '/dev/ttys001', DISPLAY: ':0' });
  assert.equal(sEnv.GPG_TTY, undefined);
  assert.equal(sEnv.DISPLAY, undefined);
  assert.equal(sEnv.SSH_ASKPASS_REQUIRE, 'never');
  assert.equal(classifySignFailure('x509', 1, 'err'), 'unsupported_format');
  assert.equal(
    classifySignFailure('openpgp', 2, 'gpg: signing failed: No passphrase given'),
    'locked',
  );
  const redacted = redactGitOutput(
    'https://alice:supersecret@github.com/org/repo.git Bearer tok_123456',
  );
  assert.equal(redacted.includes('supersecret'), false);
  assert.equal(redacted.includes('tok_123456'), false);

  // Property 82: hookRunArgv never emits --no-verify, -n, or /dev/null
  const hArgv = hookRunArgv('/tmp/wt', '/repo/.git/hooks', 'pre-commit');
  for (const f of FORBIDDEN_HOOK_SKIP_FLAGS) {
    assert.equal(hArgv.includes(f), false);
  }

  // Property 83: commit-msg failure always routes to user_message_wait and never consumes repair rounds
  for (const stage of ['freeze', 'replay', 'squash'] as const) {
    const dest = classifyHookFailureDestination(stage, 'commit-msg');
    assert.equal(dest.destination, 'user_message_wait');
    assert.equal(dest.consumesRepairRound, false);
  }
});
