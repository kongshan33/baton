import { api } from './api';
import type {
  DraftPrefillTakeRequest,
  DraftResolveRequest,
  InspectionId,
  LinkedRepair,
  ReportLocator,
  ResolveTarget,
  TaskStatusFilter,
} from './types';
/** Only the local user's choice is remembered as the last project (`project_select`). */
export interface Remember {
  canSelect: boolean;
}
/** Records `projectId` as the last selected project; a refusal or failure only loses the memory. */
export async function rememberProject(projectId: string, { canSelect }: Remember) {
  if (!canSelect) return;
  try {
    await api('project_select', { projectId });
  } catch {
    // The switch itself still happens; the service keeps the previous choice.
  }
}
/** Opens `href` in the same tab, remembering the project first when it changes (R23.8). */
export async function openIn(projectId: string, href: string, from: string, remember: Remember) {
  if (projectId !== from) await rememberProject(projectId, remember);
  location.assign(href);
}
export const projectHref = (projectId: string) =>
  '/?' + new URLSearchParams({ project: projectId });

export type SettingsSection = 'checks' | 'deps' | 'policy' | 'git' | 'global';

// A task item can be reused for a later request. Keep the origin in the URL
// so refresh, native links and round trips through the fleet preserve it.
interface NeedOrigin {
  projectId: string;
  itemId: string;
  requestId?: string;
  decisionId?: string;
  createdAt?: string;
  kind?: string;
  generation?: string;
  needTask?: string;
  returnId?: string;
}
export type ConsolePage = Page & { need?: NeedOrigin };
export type RepairOrigin = Pick<
  LinkedRepair,
  'sourceInspectionId' | 'snapshotDigest' | 'reportVersion'
> & { projectId: string };
type Page =
  | {
      kind: 'home';
      focusNeeds?: boolean;
      prefill?: DraftPrefillTakeRequest;
      invalidEntry?: true;
      invalidReport?: true;
    }
  | { kind: 'agents'; routingTask?: string }
  | { kind: 'merge'; entry?: string; originTaskId?: string }
  | { kind: 'task'; taskId: string }
  | { kind: 'draft'; taskId: string; handoff?: DraftResolveRequest; repair?: RepairOrigin }
  | { kind: 'running'; taskId: string }
  | { kind: 'waiver'; taskId: string }
  | { kind: 'report'; taskId: string; locator?: ReportLocator }
  | { kind: 'inspect'; projectId: string; inspectionId?: InspectionId; first?: true }
  | {
      kind: 'inspection';
      projectId: string;
      inspectionId: InspectionId;
      reportVersion: string;
      first?: true;
    }
  // Memory only. Neither the owner nor this input goes in the URL or history state.
  | { kind: 'onboarding'; projectId?: string }
  | { kind: 'all-tasks'; filter?: TaskStatusFilter }
  | {
      kind: 'settings';
      section?: SettingsSection;
      proposalId?: string | null;
      ecosystem?: string | null;
      lockfileHash?: string | null;
    };

const VALID_FILTERS = new Set<TaskStatusFilter>([
  'all',
  'in_progress',
  'needs_you',
  'done',
  'done_unmerged',
  'merged',
  'failed',
  'cancelled',
]);

const VALID_SETTINGS_SECTIONS = new Set<SettingsSection>([
  'checks',
  'deps',
  'policy',
  'git',
  'global',
]);

const versionKeys = ['candidate', 'specVersion', 'resultVersion', 'reportVersion'];
const digest = /^[0-9a-f]{64}$/;
const validId = (s: string) => s.length > 0 && s.trim() === s && s.length <= 512;
export function isInspectionId(value: string): value is InspectionId {
  return (
    typeof value === 'string' && validId(value) && /^inspection:[^\s\x00-\x1f\x7f]+$/u.test(value)
  );
}

// Accept only complete, unambiguous notification targets. A partial version
// must never be parsed as an ordinary "latest report" history route.
function readResult(params: URLSearchParams): ConsolePage {
  const invalid = { kind: 'home', invalidReport: true } as const;
  const projectId = params.get('project') ?? '';
  const reportVersion = params.get('reportVersion') ?? '';
  if (!validId(projectId) || !digest.test(reportVersion)) return invalid;
  const inspectionId = params.get('inspection');
  if (inspectionId !== null)
    return params.size === 3 && isInspectionId(inspectionId)
      ? { kind: 'inspection', projectId, inspectionId, reportVersion }
      : invalid;
  const taskId = params.get('report') ?? '';
  const candidateId = params.get('candidate');
  const resultVersion = params.get('resultVersion') ?? '';
  const revision = params.get('specVersion') ?? '';
  const specVersion = Number(revision);
  if (
    params.size !== (candidateId === null ? 5 : 6) ||
    !validId(taskId) ||
    (candidateId !== null && !validId(candidateId)) ||
    !digest.test(resultVersion) ||
    !Number.isSafeInteger(specVersion) ||
    specVersion < 1 ||
    String(specVersion) !== revision
  )
    return invalid;
  return {
    kind: 'report',
    taskId,
    locator: { projectId, taskId, candidateId, specVersion, resultVersion, reportVersion },
  };
}

export function readConsolePage(search: string = location.search): ConsolePage {
  const params = new URLSearchParams(search);
  if (params.has('first')) {
    if (params.getAll('first').length !== 1 || params.get('first') !== '1')
      return { kind: 'home', invalidReport: true };
    params.delete('first');
    const page = readConsolePage(params.toString());
    return page.kind === 'inspect' || page.kind === 'inspection'
      ? { ...page, first: true }
      : { kind: 'home', invalidReport: true };
  }
  if (params.has('wizardProject')) {
    const id = params.get('wizardProject') ?? '';
    if (
      !validId(id) ||
      id.startsWith('inspection:') ||
      params.get('onboarding') !== '1' ||
      params.size !== 2 + Number(params.has('project'))
    )
      return { kind: 'home', invalidEntry: true };
  }
  // Pin a newly created draft to its origin across reloads. These fields
  // never grant permission or supply the start digest.
  if (params.has('repairFrom') || params.has('snapshot') || params.has('repairReport')) {
    const sourceInspectionId = params.get('repairFrom') ?? '';
    const snapshotDigest = params.get('snapshot') ?? '';
    const reportVersion = params.get('repairReport');
    const taskId = params.get('draft') ?? '';
    const projectId = params.get('project') ?? '';
    if (
      params.size === (reportVersion === null ? 4 : 5) &&
      validId(projectId) &&
      validId(taskId) &&
      !taskId.startsWith('inspection:') &&
      isInspectionId(sourceInspectionId) &&
      digest.test(snapshotDigest) &&
      (reportVersion === null || digest.test(reportVersion))
    ) {
      return {
        kind: 'draft',
        taskId,
        repair: { projectId, sourceInspectionId, snapshotDigest, reportVersion },
      };
    }
    return { kind: 'home', invalidEntry: true };
  }
  // An active check has its own refreshable address. A historical report
  // always requires its original version, even after the evidence expires.
  if (params.has('inspectionRun') || params.getAll('view').includes('inspect')) {
    const projectId = params.get('project') ?? '';
    const id = params.get('inspectionRun');
    if (params.get('view') === 'inspect' && validId(projectId)) {
      if (params.size === 2 && id === null) return { kind: 'inspect', projectId };
      if (params.size === 3 && id && isInspectionId(id))
        return { kind: 'inspect', projectId, inspectionId: id };
    }
    return { kind: 'home', invalidReport: true };
  }
  if (
    [
      'task',
      'running',
      'draft',
      'handoff',
      'waiver',
      'report',
      'candidate',
      'entry',
      'routingTask',
      'originTask',
      'needTask',
    ].some((key) => params.getAll(key).some((id) => id.startsWith('inspection:')))
  )
    return { kind: 'home', invalidReport: true };
  // A round trip must carry only the original locator. Never downgrade a
  // partial settings link into another task or a global settings command.
  if (params.has('returnId') && !params.has('running')) {
    const view = params.get('view');
    const hasSection = view === 'settings' && params.has('section');
    const sectionValid =
      !hasSection ||
      (params.getAll('section').length === 1 &&
        VALID_SETTINGS_SECTIONS.has(params.get('section') as SettingsSection));
    const expectedSize = hasSection ? 7 : 6;
    if (
      (view !== 'agents' && view !== 'settings') ||
      !sectionValid ||
      params.size !== expectedSize ||
      [
        'project',
        view === 'agents' ? 'routingTask' : 'needTask',
        'itemId',
        'requestId',
        'returnId',
      ].some((key) => !validId(params.get(key) ?? ''))
    )
      return { kind: 'home', need: { projectId: '', itemId: '' } };
  }
  if (
    params.has('inspection') ||
    versionKeys.some((k) => params.has(k)) ||
    (params.has('report') &&
      (params.getAll('report').length !== 1 || params.getAll('project').length > 1))
  )
    return readResult(params);
  // Resolve these before legacy routes. An ambiguous URL must never open an unbound draft.
  if (params.has('handoff') || params.has('revision') || params.has('prefill')) {
    const projectId = params.get('project') ?? '';
    const taskId = params.get('handoff') ?? '';
    const revision = params.get('revision') ?? '';
    const marker = params.get('prefill') ?? '';
    const validId = (value: string) => !!value.trim() && value.length <= 200;
    // Every required value is nonempty so exact size also excludes duplicate and unknown keys.
    if (validId(projectId)) {
      if (params.size === 3 && validId(taskId) && digest.test(revision))
        return { kind: 'draft', taskId, handoff: { projectId, taskId, revision } };
      if (params.size === 2 && digest.test(marker))
        return { kind: 'home', prefill: { projectId, marker } };
    }
    return { kind: 'home', invalidEntry: true };
  }
  const page = parsePage(params);
  const itemId = params.get('itemId') ?? '';
  const blocked =
    params.has('generation') ||
    params.get('needKind') === 'merge_blocked' ||
    itemId.startsWith('merge:');
  if (
    !itemId &&
    !blocked &&
    !['itemId', 'requestId', 'decisionId', 'returnId', 'needKind', 'needAt', 'needTask'].some((k) =>
      params.has(k),
    )
  )
    return page;
  // An incomplete or ambiguous notification must never turn into a plain queue link.
  const invalid =
    [
      'project',
      'itemId',
      'requestId',
      'decisionId',
      'needAt',
      'needKind',
      'needTask',
      'returnId',
    ].some((k) => params.has(k) && (params.getAll(k).length !== 1 || !validId(params.get(k)!))) ||
    (params.has('returnId') &&
      (!params.get('requestId') || !['running', 'settings', 'agents'].includes(page.kind))) ||
    ['task', 'running', 'waiver', 'report', 'draft', 'view'].reduce(
      (total, k) => total + params.getAll(k).length,
      0,
    ) > 1 ||
    (blocked &&
      (page.kind !== 'merge' ||
        ['project', 'view', 'entry', 'itemId', 'generation'].some(
          (key) => !params.get(key) || params.getAll(key).length !== 1,
        )));
  return {
    ...page,
    need: {
      projectId: params.get('project') ?? '',
      itemId: invalid ? '' : itemId,
      generation: params.get('generation') ?? undefined,
      needTask: params.get('needTask') ?? undefined,
      returnId: params.get('returnId') ?? undefined,
      requestId: params.get('requestId') ?? undefined,
      decisionId: params.get('decisionId') ?? undefined,
      createdAt: params.get('needAt') ?? undefined,
      kind: params.get('needKind') ?? undefined,
    },
  };
}

function parsePage(params: URLSearchParams): Page {
  const draft = params.get('draft');
  if (draft) return { kind: 'draft', taskId: draft };
  const running = params.get('running');
  if (running) return { kind: 'running', taskId: running };
  const waiver = params.get('waiver');
  if (waiver) return { kind: 'waiver', taskId: waiver };
  const report = params.get('report');
  if (report) return { kind: 'report', taskId: report };
  const task = params.get('task');
  if (task) return { kind: 'task', taskId: task };
  if (params.get('view') === 'settings' || params.get('panel') === 'checks') {
    const rawSection = params.get('section') as SettingsSection | null;
    const proposalId = params.get('proposal');
    const ecosystem = params.get('ecosystem');
    const lockfileHash = params.get('lockfileHash');
    let section: SettingsSection | undefined;
    if (rawSection && VALID_SETTINGS_SECTIONS.has(rawSection)) {
      section = rawSection;
    } else if (params.get('panel') === 'checks' || proposalId) {
      section = 'checks';
    } else if (ecosystem || lockfileHash) {
      section = 'deps';
    }
    return {
      kind: 'settings',
      ...(section ? { section } : {}),
      ...(proposalId ? { proposalId } : {}),
      ...(ecosystem ? { ecosystem } : {}),
      ...(lockfileHash ? { lockfileHash } : {}),
    };
  }
  if (params.get('onboarding') === '1') {
    const wizardProject = params.get('wizardProject');
    return {
      kind: 'onboarding',
      ...(wizardProject ? { projectId: wizardProject } : {}),
    };
  }
  if (params.get('allTasks') === '1') {
    const f = params.get('f') as TaskStatusFilter | null;
    return {
      kind: 'all-tasks',
      filter: f && VALID_FILTERS.has(f) ? f : 'all',
    };
  }
  switch (params.get('view')) {
    case 'agents':
      return {
        kind: 'agents',
        ...(params.get('routingTask') ? { routingTask: params.get('routingTask')! } : {}),
      };
    case 'needs':
      return { kind: 'home', focusNeeds: true };
    case 'report':
      return { kind: 'all-tasks', filter: 'done' };
    case 'merge':
      return {
        kind: 'merge',
        ...(params.get('entry') ? { entry: params.get('entry')! } : {}),
        ...(params.get('originTask') ? { originTaskId: params.get('originTask')! } : {}),
      };
    default:
      return { kind: 'home' };
  }
}

export function buildConsolePageUrl(
  page: ConsolePage,
  currentSearch: string = location.search,
  pathname: string = location.pathname || '/',
): string {
  if (page.kind === 'report' && page.locator) {
    const { projectId, taskId, candidateId, specVersion, resultVersion, reportVersion } =
      page.locator;
    return (
      pathname +
      '?' +
      new URLSearchParams({
        project: projectId,
        report: taskId,
        ...(candidateId ? { candidate: candidateId } : {}),
        specVersion: String(specVersion),
        resultVersion,
        reportVersion,
      })
    );
  }
  if (page.kind === 'inspect') {
    const query = new URLSearchParams({ project: page.projectId, view: 'inspect' });
    if (page.inspectionId) query.set('inspectionRun', page.inspectionId);
    if (page.first) query.set('first', '1');
    return pathname + '?' + query;
  }
  if (page.kind === 'inspection') {
    return (
      pathname +
      '?' +
      new URLSearchParams({
        project: page.projectId,
        inspection: page.inspectionId,
        reportVersion: page.reportVersion,
        ...(page.first ? { first: '1' } : {}),
      })
    );
  }
  if (page.kind === 'draft' && page.handoff) {
    const { projectId, taskId, revision } = page.handoff;
    return pathname + '?' + new URLSearchParams({ project: projectId, handoff: taskId, revision });
  }
  if (page.kind === 'draft' && page.repair) {
    const { sourceInspectionId, snapshotDigest, reportVersion, projectId: project } = page.repair;
    return (
      pathname +
      '?' +
      new URLSearchParams({
        project,
        draft: page.taskId,
        repairFrom: sourceInspectionId,
        snapshot: snapshotDigest,
        ...(reportVersion ? { repairReport: reportVersion } : {}),
      })
    );
  }
  if (page.kind === 'home' && page.prefill) {
    const { projectId, marker } = page.prefill;
    return pathname + '?' + new URLSearchParams({ project: projectId, prefill: marker });
  }
  const params = new URLSearchParams(page.need?.returnId ? '' : currentSearch);
  for (const key of [
    'first',
    'handoff',
    'revision',
    'prefill',
    'view',
    'entry',
    'originTask',
    'inspection',
    'inspectionRun',
    'repairFrom',
    'snapshot',
    'repairReport',
    ...versionKeys,
    'routingTask',
    'itemId',
    'generation',
    'needTask',
    'returnId',
    'requestId',
    'decisionId',
    'needKind',
    'needAt',
    'task',
    'draft',
    'running',
    'waiver',
    'report',
    'allTasks',
    'f',
    'panel',
    'proposal',
    'ecosystem',
    'lockfileHash',
    'section',
    'onboarding',
    'wizardProject',
  ]) {
    params.delete(key);
  }
  if (page.kind === 'agents' || page.kind === 'merge') params.set('view', page.kind);
  if (page.kind === 'agents' && page.routingTask) params.set('routingTask', page.routingTask);
  if (page.kind === 'merge' && page.entry) params.set('entry', page.entry);
  if (page.kind === 'merge' && page.originTaskId) params.set('originTask', page.originTaskId);
  if (page.kind === 'home' && page.focusNeeds) params.set('view', 'needs');
  if (page.kind === 'task') params.set('task', page.taskId);
  else if (page.kind === 'draft') params.set('draft', page.taskId);
  else if (page.kind === 'running') params.set('running', page.taskId);
  else if (page.kind === 'waiver') params.set('waiver', page.taskId);
  else if (page.kind === 'report') params.set('report', page.taskId);
  else if (page.kind === 'settings') {
    params.set('view', 'settings');
    if (page.section) params.set('section', page.section);
    if (page.proposalId) params.set('proposal', page.proposalId);
    if (page.ecosystem) params.set('ecosystem', page.ecosystem);
    if (page.lockfileHash) params.set('lockfileHash', page.lockfileHash);
  } else if (page.kind === 'onboarding') {
    params.set('onboarding', '1');
    if (page.projectId) params.set('wizardProject', page.projectId);
  } else if (page.kind === 'all-tasks') {
    params.set('allTasks', '1');
    if (page.filter && page.filter !== 'all') params.set('f', page.filter);
  }
  if (page.need) {
    const origin = page.need;
    params.set('project', origin.projectId);
    params.set('itemId', origin.itemId);
    if (origin.generation !== undefined) params.set('generation', origin.generation);
    if (origin.needTask) params.set('needTask', origin.needTask);
    if (origin.returnId) params.set('returnId', origin.returnId);
    if (origin.kind) params.set('needKind', origin.kind);
    if (origin.createdAt) params.set('needAt', origin.createdAt);
    if (origin.requestId) params.set('requestId', origin.requestId);
    if (origin.decisionId) params.set('decisionId', origin.decisionId);
  }
  const query = params.toString();
  return pathname + (query ? '?' + query : '');
}

export function resolveSettings(
  { projectId, taskId, itemId, requestId }: ResolveTarget,
  returnId: string,
  kind: 'agents' | 'settings',
  section?: SettingsSection,
): ConsolePage {
  const need = { projectId, itemId, requestId, returnId };
  return kind === 'agents'
    ? { kind, routingTask: taskId, need }
    : { kind, ...(section ? { section } : {}), need: { ...need, needTask: taskId } };
}
