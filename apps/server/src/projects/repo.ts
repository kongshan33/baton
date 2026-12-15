import { randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { Store } from '../store/store.js';
import { scan } from '../domain/secrets.js';
import { defaultGitProbeRunner, readAllProjectRows } from './projects.js';
import { queueDetectJob } from './wizard.js';

export class ImportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
  }
}
export function gitValue(path: string, args: string[]) {
  const r = defaultGitProbeRunner(path, args);
  return r.status === 0 ? r.stdout.replace(/\r?\n$/, '') : null;
}

export function selectedFolder(path: string) {
  try {
    const selected = realpathSync(path);
    if (!statSync(selected).isDirectory()) throw new ImportError(400, 'not_git_repo');
    accessSync(selected, constants.R_OK | constants.X_OK);
    const probe = defaultGitProbeRunner(selected, ['rev-parse', '--show-toplevel']);
    if (probe.status !== 0 && /operation not permitted|permission denied/i.test(probe.stderr))
      throw new ImportError(403, 'tcc_denied');
    return { selected, root: probe.status === 0 ? probe.stdout.replace(/\r?\n$/, '') : null };
  } catch (error) {
    if (error instanceof ImportError) throw error;
    if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''))
      throw new ImportError(403, 'tcc_denied');
    throw new ImportError(400, 'path_not_found');
  }
}
export function classifyRepo(facts: {
  exists: boolean;
  bare: boolean;
  inside: boolean;
  committed: boolean;
}) {
  if (!facts.exists) return 'path_not_found';
  if (facts.bare) return 'bare_repo';
  if (!facts.inside) return 'not_git_repo';
  return facts.committed ? null : 'no_commits';
}
function remoteDisplay(raw: string | null) {
  if (!raw) return null;
  const clean = raw
    .replace(/^([a-z][\w+.-]*:\/\/)[^/@]*@/i, '$1')
    .replace(/^[^/@:]+@(?=[^/:]+:)/, '')
    .split(/[?#]/)[0];
  return scan(clean).length ? '[REDACTED]' : clean;
}
export function addProject(store: Store, path: unknown) {
  if (typeof path !== 'string' || !path || path.includes('\0'))
    throw new ImportError(400, 'path_not_found');
  const { selected, root } = selectedFolder(path);
  const issue = classifyRepo({
    exists: true,
    bare: !root && gitValue(selected, ['rev-parse', '--is-bare-repository']) === 'true',
    inside: !!root,
    committed: !!root && !!gitValue(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']),
  });
  if (issue || !root) throw new ImportError(400, issue ?? 'not_git_repo');
  const commonFor = (p: string) =>
    gitValue(p, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const common = commonFor(root);
  if (!common) throw new ImportError(400, 'not_git_repo');
  const canonical = realpathIfPresent(common);
  if (!canonical) throw new ImportError(400, 'path_not_found');
  const projectId = randomUUID(),
    now = Date.now();
  return store.tx(() => {
    // The same checkout can arrive via the picker, a subdirectory, a symlink
    // or another worktree. Check and insert under the same writer transaction.
    for (const p of readAllProjectRows(store)) {
      if (p.lifecycle === 'removed') continue;
      const old = p.gitCommonDir ?? (p.repo ? commonFor(p.repo) : null);
      if (old && (old === canonical || realpathIfPresent(old) === canonical))
        throw new ImportError(409, 'already_added', { projectId: p.id });
    }
    const setup = readRepoSetup(root);
    store.put('projects', projectId, {
      id: projectId,
      name: basename(root),
      repo: root,
      workflow: { developer: '', reviewers: [], checks: [], humanRequired: true },
    });
    store.sql(
      "UPDATE projects SET repo_path=?,git_common_dir=?,added_at=?,lifecycle='importing' WHERE id=?",
      root,
      canonical,
      now,
      projectId,
    );
    store.sql(
      "INSERT INTO import_wizards(project_id,step,updated_at) VALUES (?,'setup',?)",
      projectId,
      now,
    );
    queueDetectJob(store, projectId, setup.branch);
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES(?,?,NULL,?,?)',
      `project.added:${projectId}:${now}`,
      projectId,
      'project.added',
      JSON.stringify({ projectId, repoPath: root, addedAt: now }),
    );
    return { projectId, root, step: 'setup', setup };
  });
}
function realpathIfPresent(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function readRepoSetup(root: string, selectedBranch?: string) {
  const branches = (
    gitValue(root, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads']) ?? ''
  )
    .split('\n')
    .filter(Boolean);
  const remoteHead = gitValue(root, [
    'symbolic-ref',
    '--short',
    'refs/remotes/origin/HEAD',
  ])?.replace(/^origin\//, '');
  const branch =
    selectedBranch ??
    (remoteHead && branches.includes(remoteHead)
      ? remoteHead
      : branches.length === 1
        ? branches[0]
        : null);
  const config = (key: string) => gitValue(root, ['config', '--get', key]);
  const remote = branch ? config('branch.' + branch + '.remote') : null;
  const upstream = branch ? config('branch.' + branch + '.merge') : null;
  const hook = gitValue(root, [
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'hooks/pre-push',
  ]);
  let prePush = false;
  try {
    if (hook) {
      accessSync(hook, constants.X_OK);
      prePush = statSync(hook).isFile();
    }
  } catch {
    /* Optional hook. */
  }

  return {
    branch,
    ambiguous: !branch,
    branches,
    remotes: (gitValue(root, ['remote']) ?? '').split('\n').filter(Boolean),
    remote,
    upstream,
    remoteUrl: remoteDisplay(
      remote && remote !== '.' ? gitValue(root, ['remote', 'get-url', '--', remote]) : null,
    ),
    identity: { name: config('user.name'), email: config('user.email') },
    signing: {
      required: gitValue(root, ['config', '--bool', '--get', 'commit.gpgsign']) === 'true',
      format: config('gpg.format') ?? 'openpgp',
      hasSigningKey: !!config('user.signingkey'),
    },
    prePush,
  };
}
