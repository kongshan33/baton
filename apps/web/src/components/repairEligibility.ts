import { tr } from '../i18n';
import { isInspectionId, type RepairOrigin } from '../navigate';
import type { DraftViewData, InspectionPlan, InspectionView, LinkedRepair } from '../types';
import { digest, objectId, relativeFile } from './inspectionScope';

type Source = Pick<LinkedRepair, 'base' | 'source' | 'files' | 'authors'>;
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const list = (values: string[]) => Array.isArray(values) && values.length > 0 && values.every(text);

export function repairFile(path: string) {
  return relativeFile(path) && !/[*?[\]{}]/.test(path);
}

export function importedPaths(files: InspectionPlan['files']) {
  return new Set(files.flatMap((f) => (f.previousPath ? [f.previousPath, f.path] : [f.path])));
}

function verified(source: Source) {
  const authors = source.authors;
  return (
    authors?.status === 'verified' &&
    text(authors.evidenceRef) &&
    list(authors.excludedIntegrations) &&
    list(authors.excludedFamilies) &&
    [source.base, source.source].every(
      (ref) => text(ref?.branch) && objectId.test(ref.commit) && objectId.test(ref.tree),
    ) &&
    source.base.branch !== source.source.branch &&
    source.base.commit !== source.source.commit &&
    Array.isArray(source.files) &&
    source.files.length > 0 &&
    source.files.every(
      (f) =>
        repairFile(f?.path) &&
        ['added', 'deleted', 'modified', 'renamed'].includes(f.change) &&
        (f.change !== 'renamed' || !!f.previousPath) &&
        (f.previousPath === undefined || repairFile(f.previousPath)),
    )
  );
}

export function repairBlock(view: InspectionView) {
  const { plan, report, state } = view;
  if (plan?.kind === 'selection')
    return tr(
      '工作区选区仅供只读检查。关联修复需要可核实的固定提交。',
      'Workspace selections are read-only. Linked repair requires verifiable commits.',
    );
  if (view.freshness !== 'current' || view.clearedAt !== null)
    return tr(
      '无法沿用此快照。请重新选择改动。',
      'Reselect the changes to obtain a current snapshot.',
    );
  if (plan?.kind !== 'commit' || !verified(plan))
    return tr(
      '无法核实作者、外部审查排除名单或带入范围，保留只读检查。',
      'Authorship, review exclusions or imported scope could not be verified. Inspection stays read-only.',
    );
  const eligible =
    state === 'reported'
      ? report?.conclusion === 'findings' &&
        (report.findings.length > 0 ||
          report.review.outcome === 'findings' ||
          report.checks.some((c) => c.outcome === 'failed'))
      : state === 'awaiting_confirmation' &&
        view.reportVersion === null &&
        report === null &&
        view.operationId === null &&
        view.execution === null &&
        view.stopRequested === false;
  if (!eligible)
    return tr(
      '仅有实际失败或发现的报告可用于修复。',
      'Repair requires a report with failures or findings.',
    );
  if (view.canRepair !== true || view.repairReason !== null) return restriction(view.repairReason);
  return null;
}

export function restriction(reason?: string | null) {
  const message = tr(
    '当前不能修复。请核对原始失败、作者、目标基线和项目权限。',
    'Repair is unavailable. Check the failure, authorship, target baseline and project access.',
  );
  return reason ? message + ' · ' + reason : message;
}

export function isRepairDraft(draft: DraftViewData) {
  return (
    draft.task.linkedRepair !== undefined ||
    draft.repairReason !== undefined ||
    draft.startFacts?.intent === 'repair'
  );
}

export function matchesOrigin(draft: DraftViewData, origin: RepairOrigin) {
  const link = draft.task.linkedRepair;
  return (
    draft.task.projectId === origin.projectId &&
    link?.sourceInspectionId === origin.sourceInspectionId &&
    link.snapshotDigest === origin.snapshotDigest &&
    link.reportVersion === origin.reportVersion
  );
}

export function validOrigin(link: LinkedRepair) {
  return (
    isInspectionId(link.sourceInspectionId) &&
    digest.test(link.snapshotDigest) &&
    (link.reportVersion === null || digest.test(link.reportVersion))
  );
}

export function validRepairLink(link: LinkedRepair) {
  return (
    validOrigin(link) &&
    verified(link) &&
    text(link.failure) &&
    text(link.repairDigest) &&
    Array.isArray(link.additionalPaths) &&
    link.additionalPaths.every(repairFile)
  );
}

// This is an extra refusal on top of the ordinary confirmation gates.
// Only draft_get can establish the link and recheck its authorization.
export function repairDraftBlock(draft: DraftViewData) {
  const { task, startFacts: facts } = draft;
  const link = task.linkedRepair;
  if (
    !link ||
    !validRepairLink(link) ||
    facts?.intent !== 'repair' ||
    facts.projectId !== task.projectId ||
    !text(task.goal) ||
    !list(task.acceptance)
  )
    return tr(
      '关联来源或修复契约不完整，请回到原检查重新核对。',
      'Incomplete repair source or contract. Review the original inspection.',
    );
  if (draft.repairReason !== null) return restriction(draft.repairReason);
  if (
    facts.active !== true ||
    facts.repoAvailable !== true ||
    facts.targetRef !== link.base.branch ||
    facts.targetHead !== link.base.commit
  )
    return tr(
      '项目或目标基线已变化，请重新选择改动。',
      'Project or target baseline changed. Reselect the changes.',
    );
  const paths = importedPaths(link.files);
  const expected = paths.size + link.additionalPaths.length;
  for (const path of link.additionalPaths) paths.add(path);
  if (
    paths.size !== expected ||
    !Array.isArray(task.scopePaths) ||
    task.scopePaths.length !== expected ||
    new Set(task.scopePaths).size !== expected ||
    !task.scopePaths.every((path) => paths.has(path))
  )
    return tr(
      '允许路径与原始差异和新增范围不一致，不能启动。',
      'Allowed paths differ from the imported changes and additional scope. Start is blocked.',
    );
  return null;
}
