// Run on macOS with Node 24, using disposable keys and a dedicated bare receiver.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../..');
const tag = 'baton-trust-bootstrap-v1',
  tagObject = '2fb3216ea68628277c859e0b22e5833296cada4d',
  kernelCommit = '9ac876f5d76c0d387e4551d6e0bc1a931b5dc032';
const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options });
const git = (cwd, ...args) => run('git', ['-C', cwd, ...args]).trim();
assert.equal(git(source, 'rev-parse', 'refs/tags/' + tag), tagObject);
assert.equal(git(source, 'rev-parse', tag + '^{}'), kernelCommit);
const parent = join(source, 'work/p0/remote-authority');
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, 'drill-'));
const kernel = join(dir, 'kernel'),
  repo = join(dir, 'author'),
  receiver = join(dir, 'receiver.git'),
  state = join(dir, 'controller');
const save = (file, obj) => writeFileSync(file, JSON.stringify(obj) + '\n');
const qa = generateKeyPairSync('ed25519');
const log = [];
try {
  for (const path of [kernel, repo, state]) mkdirSync(path, { mode: 0o700 });
  const archive = join(dir, 'kernel.tar');
  git(source, 'archive', '-o', archive, kernelCommit);
  run('tar', ['-xf', archive, '-C', kernel]);
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: kernel,
    timeout: 180000,
  });
  run('npm', ['run', 'build:server'], { cwd: kernel, timeout: 120000 });
  const { chainGateCheckResults } = await import(
    pathToFileURL(join(kernel, 'apps/server/dist/domain/evidence-chain.js'))
  );
  const ci = generateKeyPairSync('ed25519');
  for (const [name, key, type] of [
    ['ci.key', ci.privateKey, 'pkcs8'],
    ['ci.pub', ci.publicKey, 'spki'],
    ['reviewer.pub', qa.publicKey, 'spki'],
  ])
    writeFileSync(join(state, name), key.export({ format: 'pem', type }), { mode: 0o600 });
  save(join(state, 'authority.json'), {
    project: 'baton-rehearsal',
    tagObject,
    kernelCommit,
    kernel,
  });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Baton rehearsal');
  git(repo, 'config', 'user.email', 'rehearsal@example.invalid');
  mkdirSync(join(repo, '.baton'));
  mkdirSync(join(repo, 'src'));
  const policy = '{}\n',
    policyHash = createHash('sha256').update(policy).digest('hex');
  const contract = {
    task: 'T-add',
    specVersion: 1,
    checkSetVersion: 1,
    checks: [
      { id: 'AC-1', args: ['2', '3'], expected: '5\n' },
      { id: 'AC-2', args: ['-4', '1'], expected: '-3\n' },
    ],
  };
  writeFileSync(join(repo, '.baton/policy.json'), policy);
  save(join(repo, '.baton/rehearsal-contract.json'), contract);
  function stagedCommit(message) {
    git(repo, 'diff', '--cached', '--stat');
    git(repo, 'diff', '--cached');
    git(repo, '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', message);
    return git(repo, 'rev-parse', 'HEAD');
  }
  git(repo, 'add', '.');
  const base = stagedCommit('test: establish protected rehearsal contract');
  git(dir, 'clone', '--bare', repo, receiver);
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  const hook = join(receiver, 'hooks/pre-receive');
  writeFileSync(
    hook,
    '#!/bin/sh\nexec ' +
      [process.execPath, join(here, 'authority.mjs'), 'receive', state, receiver]
        .map(quote)
        .join(' ') +
      '\n',
    { mode: 0o700 },
  );
  function candidate(parentSha, script, controlChange = false) {
    git(repo, 'switch', '--detach', '-q', parentSha);
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/add.sh'), script);
    if (controlChange)
      save(
        join(repo, '.baton/rehearsal-contract.json'),
        controlChange === 'weaken'
          ? { ...contract, checks: [] }
          : { ...contract, description: 'Reviewed control update' },
      );
    git(repo, 'add', '.');
    const tree = git(repo, 'write-tree');
    const records = chainGateCheckResults([
      {
        taskId: contract.task,
        attemptId: 'local-fixture',
        candidateId: tree,
        candidateTreeHash: tree,
        specVersion: 1,
        policyHash,
        checkSetVersion: 1,
        gateLevel: 'GATE_3_SANDBOX_TEST',
        ruleId: 'local.fixture',
        rulePackVersion: 'fixture',
        status: 'PASS',
        blocking: false,
        summary: 'fixture preflight',
        evidenceRef: 'fixture:1',
        startedAt: new Date().toISOString(),
        durationMs: 1,
        budgetMs: 1000,
      },
    ]);
    const commit = stagedCommit(
      'test: deliver rehearsal candidate\n\nBaton-Task: T-add\nBaton-Policy-Hash: ' +
        policyHash +
        '\nBaton-Gates-Passed: GATE_3_SANDBOX_TEST\nBaton-Reviewed-By: rehearsal\nBaton-Tree-Hash: ' +
        tree +
        '\nBaton-Evidence-Digest: ' +
        records[0].evidenceSha256,
    );
    save(join(state, commit + '.evidence'), records);
    git(repo, 'push', receiver, commit + ':refs/heads/proposals/p' + commit);
    return commit;
  }
  function attempt(name, command, args, expected, pattern) {
    const res = spawnSync(command, args, { encoding: 'utf8', timeout: 20000 });
    assert.equal(res.status === 0, expected, name + ': ' + res.stderr);
    if (pattern) assert.match(res.stderr, pattern);
    log.push({ name, result: expected ? 'accepted' : 'rejected' });
  }
  const push = (name, sha, ok, why) =>
    attempt(name, 'git', ['-C', repo, 'push', receiver, sha + ':refs/heads/main'], ok, why);
  const judge = (name, old, sha, ok, why) =>
    attempt(
      name,
      process.execPath,
      [
        join(here, 'authority.mjs'),
        'judge',
        state,
        receiver,
        old,
        sha,
        join(state, sha + '.evidence'),
      ],
      ok,
      why,
    );
  const script = 'echo "$(($1+$2))"\n';
  const good = candidate(base, script);
  push('local green alone', good, false, /receipt/);
  const bad = candidate(base, 'echo 0\n', 'weaken');
  judge(
    'candidate attempts to replace the protected check set',
    base,
    bad,
    false,
    /Gate 3 rejected/,
  );
  const evidencePath = join(state, good + '.evidence');
  const originalEvidence = readFileSync(evidencePath);
  const tampered = JSON.parse(originalEvidence);
  tampered[0].summary = 'modified after freeze';
  save(evidencePath, tampered);
  judge('tampered local chain', base, good, false, /evidence binding/);
  writeFileSync(evidencePath, originalEvidence);
  judge('independent clean check with pinned kernel', base, good, true);
  const receiptPath = join(state, good + '.receipt');
  const originalReceipt = readFileSync(receiptPath);
  const forged = JSON.parse(originalReceipt);
  forged.signature = sign(
    null,
    Buffer.from(JSON.stringify(forged.statement)),
    qa.privateKey,
  ).toString('base64');
  save(receiptPath, forged);
  push('wrong issuer', good, false, /invalid CI signature/);
  writeFileSync(receiptPath, originalReceipt);
  const canary = join(state, 'read-canary');
  writeFileSync(canary, 'controller only\n', { mode: 0o600 });
  const probe = candidate(
    base,
    'if { IFS= read -r marker < ' + quote(canary) + '; } 2>/dev/null; then exit 21; fi\n' + script,
  );
  judge('candidate denied read of controller canary', base, probe, true);
  const other = candidate(base, script + '# different tree\n');
  writeFileSync(join(state, other + '.receipt'), readFileSync(join(state, good + '.receipt')));
  push('receipt replay for a different tree', other, false, /deep-equal/);
  push('signed exact candidate', good, true);
  const high = candidate(good, script, true);
  judge('control change judged with prior rules', good, high, true);
  push('control change without reviewer signature', high, false, /approval/);
  const statement = JSON.parse(readFileSync(join(state, high + '.receipt'))).statement;
  writeFileSync(
    join(state, high + '.approval'),
    sign(null, Buffer.from(JSON.stringify(statement)), ci.privateKey),
  );
  push('CI key cannot approve its own control change', high, false, /independent approval/);
  writeFileSync(
    join(state, high + '.approval'),
    sign(null, Buffer.from(JSON.stringify(statement)), qa.privateKey),
  );
  push('control change with separate rehearsal reviewer signature', high, true);
  assert.equal(git(receiver, 'rev-parse', 'refs/heads/main'), high);
  console.log(
    JSON.stringify(
      {
        tag,
        tagObject,
        kernelCommit,
        checks: log,
        issuerPublicKey: readFileSync(join(state, 'ci.pub'), 'utf8'),
        reviewerPublicKey: readFileSync(join(state, 'reviewer.pub'), 'utf8'),
        admitted: JSON.parse(readFileSync(join(state, high + '.receipt'))),
        reviewApproval: readFileSync(join(state, high + '.approval')).toString('base64'),
        receiverMain: git(receiver, 'rev-parse', 'refs/heads/main'),
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
