import { isDeepStrictEqual } from 'node:util';
import {
  Conflict,
  type InspectionChoice,
  type InspectionFreshness,
  type InspectionManifest,
  type InspectionPlan,
  type InspectionSelection,
  type InspectionSelectionOptions,
} from '../domain/types.js';
import type { Store } from '../store/store.js';
import { inspectionLimits as limits } from './inspection.js';
import {
  compare,
  requireSelection,
  unchanged,
  withSelectionGit,
  type SelectionGit,
} from './inspection-selection-git.js';
import { exclusions, sample, validPath } from './inspection-selection-source.js';
import { compose, copySelection } from './inspection-selection-tree.js';

type Snapshot = Pick<
  InspectionPlan,
  'repositoryDigest' | 'base' | 'source' | 'files' | 'excluded'
> & { selection: InspectionManifest };

function safe<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    // No Git diagnostics, local absolute paths or rejected content in the Web response.
    if (error instanceof Conflict) throw error;
    throw new Conflict('inspection_selection_unavailable');
  }
}

function choice({ path, version, digest }: InspectionChoice): InspectionChoice {
  return { path, version, digest };
}

export function selectionOptions(store: Store, projectId: string): InspectionSelectionOptions {
  return safe(() =>
    withSelectionGit(store, projectId, (git) => ({
      projectId,
      branch: git.base.branch,
      head: git.base.commit,
      choices: sample(git).map((s) => choice(s.entry)),
      excluded: exclusions(),
    })),
  );
}

function requested(input: InspectionSelection) {
  const w = input.workspace;
  requireSelection(
    w &&
      Array.isArray(w.entries) &&
      w.entries.length &&
      w.entries.length <= limits.changes &&
      typeof w.head === 'string' &&
      /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(w.head),
  );
  const paths = new Set<string>();
  for (const item of w.entries) {
    requireSelection(
      item &&
        typeof item.path === 'string' &&
        validPath(item.path) &&
        !paths.has(item.path) &&
        ['index', 'worktree', 'untracked'].includes(item.version) &&
        typeof item.digest === 'string' &&
        /^[a-f0-9]{64}$/.test(item.digest),
    );
    paths.add(item.path);
  }
  return new Map(
    [...w.entries].sort((a, b) => compare(a.path, b.path)).map((e) => [e.path, choice(e)]),
  );
}

function build(git: SelectionGit, input: InspectionSelection) {
  const wanted = requested(input);
  const { base } = git;
  unchanged(
    input.baseBranch === base.branch &&
      input.sourceBranch === base.branch &&
      input.workspace!.head === base.commit,
  );
  const samples = sample(git, wanted);
  const composition = compose(git, samples);
  const snapshot: Snapshot = {
    repositoryDigest: git.repo.repositoryDigest,
    base,
    source: { ...base, tree: composition.tree },
    files: composition.changes,
    excluded: exclusions(composition.changes.some((f) => f.binary)),
    selection: { head: base.commit, entries: samples.map((s) => s.entry) },
  };
  return { snapshot, composition, wanted };
}

export function selectionSnapshot(
  store: Store,
  projectId: string,
  input: InspectionSelection,
): Snapshot {
  return safe(() =>
    withSelectionGit(store, projectId, (git) => {
      const { snapshot, wanted } = build(git, input);
      sample(git, wanted);
      return snapshot;
    }),
  );
}

function approved(git: SelectionGit, plan: InspectionPlan) {
  requireSelection(plan.kind === 'selection' && plan.selection);
  const { selection, base, source, repositoryDigest, files, excluded } = plan;
  unchanged(repositoryDigest === git.repo.repositoryDigest);
  const result = build(git, {
    baseBranch: base.branch,
    sourceBranch: source.branch,
    workspace: selection,
  });
  unchanged(
    isDeepStrictEqual(result.snapshot, {
      repositoryDigest,
      base,
      source,
      files,
      excluded,
      selection,
    }),
  );
  return result;
}

export function selectionFreshness(store: Store, plan: InspectionPlan): InspectionFreshness {
  try {
    withSelectionGit(store, plan.projectId, (git) => {
      const { wanted } = approved(git, plan);
      sample(git, wanted);
    });
    return 'current';
  } catch (error) {
    return error instanceof Conflict && error.message === 'inspection_selection_changed'
      ? 'changed'
      : 'unknown';
  }
}

export function materializeSelection(
  store: Store,
  plan: InspectionPlan,
  destination: string,
): void {
  safe(() =>
    withSelectionGit(store, plan.projectId, (git) => {
      const { composition, wanted } = approved(git, plan);
      copySelection(git, composition, plan, destination);
      // Re-read only the chosen versions. withSelectionGit also rechecks the
      // actual index, repository identity and named HEAD before returning.
      sample(git, wanted);
    }),
  );
}
