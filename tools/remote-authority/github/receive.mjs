// Trusted receiver for the dedicated rehearsal only. Candidate jobs cannot access its deploy key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [repo, prNumber, runId, keyFile] = process.argv.slice(2);
assert.match(prNumber, /^[1-9][0-9]*$/);
assert.match(runId, /^[1-9][0-9]*$/);
const full = 'kongshan33/baton-authority-rehearsal',
  branch = 'certified-main',
  ref = 'refs/heads/' + branch;
const remote = 'git@github.com:' + full + '.git';
const call = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout: 60000, ...options });
const api = (path) => JSON.parse(call('gh', ['api', 'repos/' + full + '/' + path]));
const git = (...args) => call('git', ['-C', repo, ...args]).trim();
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const dir = mkdtempSync(join(tmpdir(), 'baton-signed-admission-'));
try {
  const run = api('actions/runs/' + runId),
    pr = api('pulls/' + prNumber);
  assert.equal(pr.state, 'open');
  assert.equal(pr.base.repo.full_name, full);
  assert.equal(pr.base.ref, branch);
  const base = pr.base.sha,
    head = pr.head.sha;
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.conclusion, 'success');
  assert.equal(run.head_branch, branch);
  assert.equal(run.path, '.github/workflows/judge.yml');
  assert.equal(run.head_sha, base);
  assert.equal(git('ls-remote', remote, ref).split(/\s/)[0], base);
  git('fetch', '--quiet', remote, ref, 'refs/pull/' + prNumber + '/head');
  assert.equal(git('show', '-s', '--format=%P', head), base);
  call('gh', ['run', 'download', runId, '--repo', full, '--name', 'admission', '--dir', dir]);
  const receipt = JSON.parse(readFileSync(join(dir, 'admission.receipt')));
  const st = receipt.statement,
    bytes = Buffer.from(JSON.stringify(st));
  const blob = (path) => execFileSync('git', ['-C', repo, 'show', base + ':' + path]);
  assert(
    verify(null, bytes, blob('controller/issuer.pub'), Buffer.from(receipt.signature, 'base64')),
    'invalid CI signature',
  );
  const changed = git('diff', '--name-only', '--no-renames', '-z', base, head)
    .split('\0')
    .filter(Boolean);
  const highRisk = changed.some((p) => p !== 'src/add.sh');
  assert.deepEqual(st.binding, {
    project: full,
    ref,
    base,
    commit: head,
    tree: git('rev-parse', head + '^{tree}'),
    contractHash: digest(blob('.baton/rehearsal-contract.json')),
    policyHash: digest(blob('.baton/policy.json')),
    kernelTagObject: '2fb3216ea68628277c859e0b22e5833296cada4d',
    kernelCommit: '9ac876f5d76c0d387e4551d6e0bc1a931b5dc032',
    highRisk,
  });
  assert.equal(st.result, 'PASS');
  if (highRisk) {
    const reviews = api('pulls/' + prNumber + '/reviews?per_page=100');
    assert(
      reviews.some(
        (r) =>
          r.state === 'APPROVED' &&
          r.user.login !== pr.user.login &&
          r.commit_id === head &&
          r.body.trim() === 'Baton-Approve: ' + digest(bytes),
      ),
      'independent approval for this statement is missing',
    );
  }
  call('gh', [
    'api',
    '-X',
    'POST',
    'repos/' + full + '/statuses/' + head,
    '-f',
    'state=success',
    '-f',
    'context=Baton / signed admission',
    '-f',
    'target_url=' + run.html_url,
    '-f',
    'description=Verified remote signature for this exact candidate',
    '--silent',
  ]);
  // Ordinary fast-forward, with the receiver credential limited to this repository. No force or bypass of required PR checks.
  const sshKey = resolve(keyFile);
  const ssh =
    "ssh -F /dev/null -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -i '" +
    sshKey.replaceAll("'", "'\\''") +
    "'";
  git('-c', 'core.sshCommand=' + ssh, 'push', remote, head + ':' + ref);
  assert.equal(git('ls-remote', remote, ref).split(/\s/)[0], head);
  console.log(
    JSON.stringify({
      pr: pr.html_url,
      run: run.html_url,
      base,
      admitted: head,
      tree: st.binding.tree,
      statementDigest: digest(bytes),
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
