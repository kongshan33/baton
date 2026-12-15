import { realpathSync, statSync } from 'node:fs';
import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import type { DraftIntent, Policy, WizardPreparation, WizardRequirement } from '../domain/types.js';
import { checkSetState } from '../checks/sets.js';
import type { Store } from '../store/store.js';
import { checkBasePolicyTrust } from '../gate/policy-loader.js';
import { defaultGitProbeRunner, type GitProbeRunner, type ProjectRow } from './projects.js';
import type { ImportWizard, WizardOptions } from './wizard.js';
import { prepareChecks } from './wizard-checks.js';
import { prepareRoles } from './wizard-roles.js';

export interface PreparationInput {
  store: Store;
  options: WizardOptions;
  project: ProjectRow;
  intent: DraftIntent;
  completed: string[];
  jobs: ReturnType<ImportWizard['jobs']>;
  branch: (root: string) => string;
}

export type Requirement = (
  kind: WizardRequirement['kind'],
  state: WizardRequirement['state'],
  code: string,
  text: string,
  requiredFor?: WizardRequirement['requiredFor'],
) => void;

// A moved checkout may now resolve to a parent repo or a different linked
// worktree. Do not discover, register a replacement or update repo_status here.
export function registeredRepo(p: ProjectRow, runner: GitProbeRunner = defaultGitProbeRunner) {
  if (!p.repoPath || !p.gitCommonDir || p.repoStatus !== 'ok') return null;
  try {
    const root = realpathSync(p.repoPath);
    if (root !== realpathSync(p.repo)) return null;
    const probe = runner(root, [
      'rev-parse',
      '--path-format=absolute',
      '--show-toplevel',
      '--git-common-dir',
    ]);
    const lines = probe.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    const [checkout, common] = lines;
    if (
      probe.status !== 0 ||
      lines.length !== 2 ||
      realpathSync(checkout) !== root ||
      realpathSync(common) !== p.gitCommonDir
    )
      return null;
    const head = runner(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
    if (head.status !== 0 || !oid(head.stdout.trim())) return null;
    const directories = [root, p.gitCommonDir].map((path) => {
      const s = statSync(path, { bigint: true });
      return [path, String(s.dev), String(s.ino)];
    });
    return { root, directories };
  } catch {
    return null;
  }
}

const oid = (s: string) => /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(s);

// The shared check, cache and policy readers spawn Git with inherited settings.
// Do not call them against an overridden repository or allow an implicit fetch.
export function canReadOffline(root: string, runner: GitProbeRunner = defaultGitProbeRunner) {
  if (
    [
      'GIT_DIR',
      'GIT_COMMON_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_NAMESPACE',
    ].some((key) => process.env[key] !== undefined)
  )
    return false;
  const partial = runner(root, [
    'config',
    '--name-only',
    '--get-regexp',
    '^(extensions[.]partialclone|remote[.].+[.]promisor)$',
  ]);
  return partial.status === 1 && !partial.stderr;
}

export function prepareFirst(input: PreparationInput): WizardPreparation {
  const { store, project: p, intent, completed, jobs, options } = input;
  const projectId = p.id;
  const paths: WizardRequirement['requiredFor'] =
    intent === 'complete' ? ['start'] : intent === 'inspect' ? ['inspect'] : ['inspect', 'start'];
  const write: WizardRequirement['requiredFor'] = intent === 'inspect' ? [] : ['start'];
  const requirements: WizardRequirement[] = [];
  const add: Requirement = (kind, state, code, text, requiredFor = []) =>
    requirements.push({ kind, state, code, text, requiredFor });
  const { currentVersion: checkSetVersion, openProposalId } = checkSetState(store, projectId);
  const repo = registeredRepo(p, options.gitRunner);
  const basis: unknown[] = [
    'wizard-preparation-v1',
    projectId,
    intent,
    p.lifecycle,
    p.repoStatus,
    repo?.directories,
    p.targetBranch,
    checkSetVersion,
    openProposalId,
    completed,
    jobs.map(({ id, kind, refId, state }) => [id, kind, refId, state]),
  ];
  let branch: string | null = null,
    revision: string | null = null;
  function finish() {
    // Wording, elapsed time and slot occupancy are not approval inputs.
    const states = requirements.map(({ kind, state, code, requiredFor }) => [
      kind,
      state,
      code,
      requiredFor,
    ]);
    const digest = hash(JSON.stringify([...basis, branch, revision, states]));
    return {
      projectId,
      intent,
      branch,
      revision,
      digest,
      checkSetVersion,
      openProposalId,
      requirements,
    };
  }
  if (!repo || p.lifecycle === 'removing') {
    add(
      'repository',
      'unavailable',
      'repo_unavailable',
      '仓库不可用，请核对原目录和访问权限。',
      paths,
    );
    return finish();
  }
  if (p.lifecycle === 'active') add('repository', 'ready', 'active', '已启用登记仓库。', paths);
  else
    add('repository', 'detected', 'activation_required', '已登记仓库，启用项目需单独确认。', paths);

  if (!canReadOffline(repo.root, options.gitRunner)) {
    add(
      'checks',
      'unavailable',
      'offline_read_unavailable',
      '无法保证离线读取当前仓库，请核对部分克隆或 Git 环境设置。',
      paths,
    );
    return finish();
  }

  const git = (args: string[]) => {
    const r = (options.gitRunner ?? defaultGitProbeRunner)(repo.root, args);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  try {
    const name = input.branch(repo.root);
    if (!scan(name, []).length && !/[\x00-\x20\x7f]/.test(name)) {
      const commit = git(['rev-parse', '--verify', 'refs/heads/' + name + '^{commit}']);
      if (commit && oid(commit)) {
        branch = name;
        revision = commit;
      }
    }
  } catch {
    // Never substitute HEAD for a missing explicit target or ambiguous default.
  }
  if (!branch)
    add(
      'branch',
      p.targetBranch ? 'changed' : 'empty',
      p.targetBranch ? 'target_branch_changed' : 'ambiguous_branch',
      p.targetBranch ? '原目标分支不可用，请重新选择。' : '无法确定默认分支，请选择本地分支。',
      paths,
    );
  else if (!p.targetBranch)
    add(
      'branch',
      completed.includes('setup:skip') ? 'skipped' : 'detected',
      'branch_unconfirmed',
      '已检测到分支，请单独确认检查基线。',
      paths,
    );
  else add('branch', 'ready', 'branch_confirmed', '已设置检查基线。', paths);
  if (write.length)
    add(
      'target',
      branch && p.targetBranch ? 'ready' : 'empty',
      'delivery_target',
      branch && p.targetBranch ? '已设置目标分支，交付仍需另行决定。' : '请核对交付目标分支。',
      write,
    );

  const policy = store.get<Policy>('policies', projectId);
  // The shared reader treats a failed git show as an absent policy. Require
  // the pinned tree to agree before reporting the built-in policy as ready.
  const entry = revision && git(['ls-tree', revision, '--', '.baton/policy.json']);
  const loaded =
    revision && entry !== null ? checkBasePolicyTrust(store, projectId, repo.root, revision) : null;
  const trust = loaded && loaded.present === !!entry ? loaded : null;
  const launch = !policy || policy.actions.includes('launch');
  basis.push(policy, trust?.basePolicyHash, trust?.trustedPolicyHash);
  if (!launch) add('policy', 'unavailable', 'launch_denied', '当前项目策略禁止执行。', paths);
  else if (intent === 'inspect')
    add('policy', 'ready', 'offline_only', '只读检查无需批准交付策略。');
  else if (!trust || trust.error)
    add('policy', 'unavailable', 'policy_unknown', '暂时无法核对目标分支策略。', write);
  else if (
    !trust.trusted ||
    (!trust.present && trust.trustedPolicyHash) ||
    (policy && !policy.actions.includes('deliver'))
  )
    add('policy', 'changed', 'policy_untrusted', '请单独核对并授权当前项目策略。', write);
  else
    add(
      'policy',
      'ready',
      trust.present ? 'trusted' : 'default_policy',
      trust.present ? '当前策略与信任记录一致。' : '当前分支使用内置策略。',
      write,
    );

  if (write.length) {
    const config = (key: string) => git(['config', '--get', key]);
    const name = config('user.name'),
      email = config('user.email');
    const signingKey = !!config('user.signingkey');
    const remote =
      p.pushRemote && git(['remote'])?.split('\n').includes(p.pushRemote) ? p.pushRemote : null;
    basis.push(name, email, p.requireSigning, signingKey, p.pushAfterMerge, p.pushRemote, remote);
    if (name && email) add('identity', 'ready', 'identity_configured', '已配置提交身份。', write);
    else add('identity', 'empty', 'git_identity_missing', '请补齐 Git 提交姓名和邮箱。', write);
    if (p.requireSigning)
      add(
        'signing',
        signingKey ? 'detected' : 'empty',
        'signing_required',
        signingKey ? '已检测到签名配置，提交时仍需验证。' : '项目要求签名，请核对签名设置。',
      );
    else add('signing', 'skipped', 'signing_optional', '项目未要求签名。');
    if (!p.pushAfterMerge) add('push', 'skipped', 'local_only', '仅在本地合并。');
    else if (remote)
      add('push', 'ready', 'remote_configured', '已配置推送远端，尚未联网验证。', write);
    else add('push', 'empty', 'push_remote_missing', '请选择推送远端或改为仅本地合并。', write);
  }

  basis.push(prepareChecks(input, branch, revision, paths, add));
  basis.push(
    prepareRoles(input, trust?.policy.minReviewerIndependence === 'L3' ? 'L3' : 'L2', write, add),
  );
  // The project alone cannot identify the owner's inspection or linked draft.
  // I7 checks their actual source and authors on the bound destination.
  if (intent !== 'complete')
    add('source', 'empty', 'choose_changes', '在检查页核对本次改动及快照。');
  if (intent === 'repair')
    add(
      'authors',
      'unavailable',
      'verify_authors',
      '修复需另行核实固定提交和原作者，缺证只能检查。',
    );
  const imported = completed.includes('knowledge:advance');
  add(
    'knowledge',
    completed.includes('knowledge:skip') ? 'skipped' : imported ? 'detected' : 'empty',
    'optional',
    imported ? '知识步骤已完成，导入的资料仍需核实。' : '项目知识可以稍后导入。',
  );
  add('preferences', 'empty', 'optional', '偏好与通知可以稍后设置。');
  return finish();
}
