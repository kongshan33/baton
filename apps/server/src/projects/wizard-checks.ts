import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { checkSetGate, checkSetState } from '../checks/sets.js';
import { hash } from '../domain/hash.js';
import type { WizardRequirement } from '../domain/types.js';
import {
  dependencyRoot,
  isWithin,
  LOCKFILE_OF,
  resolveDependencyCache,
  type DependencyFiles,
} from '../workspace/check-deps.js';
import { defaultGitProbeRunner } from './projects.js';
import type { PreparationInput, Requirement } from './wizard-preparation.js';

type Paths = WizardRequirement['requiredFor'];

// Read the committed manifests and existing cache records only. In particular,
// do not use prepareCheckDeps, which can create a missing-cache request.
function cacheFacts(input: PreparationInput, revision: string, paths: Paths, add: Requirement) {
  const { project, options } = input;
  const status = options.caches.get(project.id, revision);
  if (status.error || status.targetRevision !== revision)
    throw new Error('dependency_target_changed');
  const files: DependencyFiles = {};
  const manifests = ['package.json', 'pyproject.toml', 'yarn.lock', 'pnpm-lock.yaml'] as const;
  const git = (args: string[]) => {
    const r = (options.gitRunner ?? defaultGitProbeRunner)(project.repoPath!, args);
    if (r.status !== 0) throw new Error('manifest_unavailable');
    return r.stdout;
  };
  const tree = git(['ls-tree', '-z', revision, '--', ...manifests, 'package-lock.json', 'uv.lock']);
  for (const row of tree.split('\0').filter(Boolean)) {
    if (!/^100(644|755) blob /.test(row)) throw new Error('unsafe_manifest');
    const path = row.split('\t')[1];
    const name = manifests.find((m) => m === path);
    if (name) files[name] = git(['cat-file', 'blob', revision + ':' + name]);
    else if (!status.lockfiles.some((l) => l.path === path))
      throw new Error('lockfile_unavailable');
  }
  const rows = status.caches.filter((c) =>
    status.lockfiles.some((f) => f.ecosystem === c.ecosystem && f.hash === c.lockfileHash),
  );
  const locks = status.lockfiles.map(({ ecosystem, hash }) => ({
    ecosystem,
    hash,
    path: LOCKFILE_OF[ecosystem],
  }));
  const resolution = resolveDependencyCache(files, locks, rows);
  if (resolution.kind === 'none')
    add('cache', 'skipped', 'no_dependencies', '当前基线无需依赖缓存。');
  else if (resolution.kind === 'infra')
    add('cache', 'unavailable', resolution.reason, '缺少受支持的依赖锁文件，请先核对仓库。', paths);
  else if (resolution.kind === 'ready') {
    const valid = resolution.mounts.every((mount) => {
      try {
        const root = realpathSync(dependencyRoot(options.directory, project.id));
        const path = realpathSync(mount.path);
        const child = join(path, mount.ecosystem === 'npm' ? 'node_modules' : 'venv');
        return path !== root && isWithin(root, path) && isWithin(root, realpathSync(child));
      } catch {
        return false;
      }
    });
    if (valid) add('cache', 'ready', 'cache_ready', '当前锁文件已有本地缓存。', paths);
    else add('cache', 'changed', 'cache_missing', '原缓存不可用，重新构建需单独授权。', paths);
  } else {
    const pending = rows.filter((row) => row.state !== 'ready');
    if (pending.some((c) => c.state === 'failed' || c.state === 'interrupted'))
      add(
        'cache',
        'failed',
        'cache_failed',
        '部分缓存构建失败或中断，请核对后决定是否重试。',
        paths,
      );
    else if (pending.some((c) => c.state === 'building'))
      add('cache', 'preparing', 'cache_building', '正在构建已授权的依赖缓存。', paths);
    else
      add('cache', 'detected', 'cache_required', '已发现锁文件，联网构建缓存需单独授权。', paths);
  }
  return [
    status.allowDependencyScripts,
    status.lockfiles,
    rows.map((c) => [
      c.ecosystem,
      c.lockfileHash,
      c.state,
      c.jobId,
      c.builtAt,
      c.scriptsAllowed,
      c.confirmedVia,
    ]),
  ];
}

export function prepareChecks(
  input: PreparationInput,
  branch: string | null,
  revision: string | null,
  paths: Paths,
  add: Requirement,
) {
  const { store, options, project, completed, jobs } = input;
  const id = project.id;
  const skipped = completed.includes('setup:skip');
  const detect = jobs.findLast((j) => j.kind === 'detect');
  const trial = jobs.findLast((j) => j.kind === 'trial');
  const state = checkSetState(store, id);
  const proposal = store.db
    .prepare(
      'SELECT id,base_version,target_revision,manifest_digest,state FROM check_set_proposals WHERE project_id=? ORDER BY rowid DESC LIMIT 1',
    )
    .get(id);
  const basis: unknown[] = [proposal, project.allowDependencyScripts];
  if (!branch || !revision) {
    add('checks', 'unavailable', 'branch_required', '确定分支后再核对检查集合。', paths);
    add('trial', 'empty', 'branch_required', '尚未核对当前基线的试跑结果。');
    add('cache', 'empty', 'branch_required', '确定分支后再核对依赖。');
    return basis;
  }
  try {
    basis.push(cacheFacts(input, revision, paths, add));
  } catch {
    add('cache', 'unavailable', 'dependencies_unknown', '无法核实当前依赖，未启动构建。', paths);
  }
  // CheckSets.get is read-only. Neither detection nor retry belongs in this projection.
  let view;
  try {
    view = options.checks.get(id);
  } catch {
    add('checks', 'unavailable', 'checks_unknown', '无法核对检查记录，请返回检查设置。', paths);
    add('trial', 'unavailable', 'trial_unknown', '无法核对试跑结果。');
    return basis;
  }
  const running = options.trials.active(id);
  const required = view.items.filter((i) => i.required);
  const bound = store.db
    .prepare(
      'SELECT t.id,t.result,t.item_key,t.timeout_ms,t.resolved_command_hash,t.cleanup_quiescent,t.target_branch FROM check_trials t JOIN check_set_items i ON i.trial_id=t.id AND i.project_id=t.project_id WHERE i.project_id=? AND i.version=? AND i.required=1 ORDER BY i.id',
    )
    .all(id, state.currentVersion);
  // CheckSets keeps the original trial id when reconfirming an unchanged
  // definition. The active branch and manifest are checked separately below.
  const proven =
    required.length > 0 &&
    required.every((item) =>
      bound.some(
        (t) =>
          t.id === item.trialId &&
          t.item_key === item.key &&
          t.timeout_ms === item.timeoutMs &&
          t.resolved_command_hash === hash(item.resolvedCommand) &&
          t.cleanup_quiescent === 1 &&
          (t.result === 'pass' || (t.result === 'baseline_fail' && !!item.knownFailures?.length)),
      ),
    );
  const changed =
    (view.proposalStale && !!proposal) ||
    (!!view.openProposal && !project.targetBranch && view.openProposal.revision !== revision) ||
    (!!state.currentVersion && (!proven || !proposal));
  const approved = !!project.targetBranch && !changed && proven && checkSetGate(state).ok;
  basis.push(
    view.openProposal,
    view.items,
    bound,
    view.trials.map((t) => [
      t.id,
      t.result,
      t.stale,
      t.cleanup_quiescent,
      t.manifest_digest,
      t.target_revision,
    ]),
    running?.id,
  );
  if (approved)
    add(
      'checks',
      'ready',
      'confirmed',
      '已确认离线检查集合第 ' + state.currentVersion + ' 版。',
      paths,
    );
  else if (detect?.state === 'running' || detect?.state === 'queued')
    add('checks', 'preparing', 'detecting', '正在只读检测检查命令。', paths);
  else if (changed || (state.currentVersion && state.openProposalId))
    add('checks', 'changed', 'checks_changed', '检查依据已变化，请重新核对提案和试跑结果。', paths);
  else if (view.openProposal)
    add(
      'checks',
      skipped ? 'skipped' : 'detected',
      'checks_unconfirmed',
      '已发现 ' + view.openProposal.detection.candidates.length + ' 项候选检查，尚未确认。',
      paths,
    );
  else if (detect?.state === 'failed' || detect?.state === 'interrupted')
    add('checks', 'failed', 'detect_failed', '检查检测失败或中断，请核对分支后重试。', paths);
  else add('checks', skipped ? 'skipped' : 'empty', 'checks_missing', '尚未确认必需检查。', paths);

  // A new failed optional trial cannot revoke an already approved version.
  // Conversely even a passing trial cannot itself confer approval.
  const trials = view.trials;
  if (running || trial?.state === 'running' || trial?.state === 'queued')
    add('trial', 'preparing', 'trial_running', '已授权的试跑尚未结束。');
  else if (
    trial?.state === 'interrupted' ||
    trial?.state === 'failed' ||
    trials.some((t) => !t.stale && (t.result !== 'pass' || t.cleanup_quiescent !== 1))
  )
    add('trial', 'failed', 'trial_failed', '部分试跑未通过或中断，请核对结果。不会自动重试。');
  else if (trials.some((t) => t.stale) || (changed && trials.length))
    add('trial', 'changed', 'trial_stale', '原试跑依据已变化，请重新核对具体命令。');
  else if (trials.length && project.targetBranch)
    add('trial', 'ready', 'trial_passed', '已有通过的试跑结果，检查集合需单独确认。');
  else
    add('trial', skipped ? 'skipped' : 'empty', 'trial_required', '执行具体命令前需要你的许可。');
  return basis;
}
