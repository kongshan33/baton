import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { AllTasksView } from './components/AllTasksView';
import { CircuitBreakWaiverView } from './components/CircuitBreakWaiverView';
import { DraftView } from './components/DraftView';
import { DraftFinder, DraftWorkspace } from './components/DraftLanding';
import { QuickDraft } from './components/QuickDraft';
import { AppShell } from './components/AppShell';
import { Hero } from './components/Hero';
import { InspectionView } from './components/InspectionView';
import { lastInspection } from './components/inspectionSession';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';
import { MergeQueueView } from './components/MergeQueueView';
import { ErrorLine } from './components/Message';
import { useToast } from './components/Toast';
import { NeedsYou } from './components/NeedsYou';
import { OnboardingWizard } from './components/OnboardingWizard';
import { AgentFleet } from './components/AgentFleet';
import { PolicyBanner } from './components/PolicyBanner';
import { PolicyDiffDrawer } from './components/PolicyDiffDrawer';
import { ReportView } from './components/ReportView';
import { ReturnBanner } from './components/ReturnBanner';
import { RunningTasks } from './components/RunningTasks';
import { OriginalRequest, ReturnToRequest } from './components/OriginalRequest';
import {
  RunningView,
  isPendingHumanAcceptanceDetail,
  type RunningTaskDetail,
} from './components/RunningView';
import { TaskReadState } from './components/TaskDetail';
import { TodayLoading, TodaySections, SavedResults } from './components/TodaySections';
import { TodayViewActions } from './components/TodayViewActions';
import { SettingsView } from './components/SettingsView';
import { useRescueFocus } from './hooks/useRescueFocus';
import { useAction } from './hooks/useAction';
import type { OpenPage } from './hooks/useConsolePage';
import { useHomeReaction } from './hooks/useBatonReaction';
import { useTodayEvents } from './hooks/useTodayEvents';
import { useTodayProjection } from './hooks/useTodayProjection';
import { ConnectionBanner } from './components/ConnectionBanner';
import { NoticePanel } from './components/NoticePanel';
import { useNeedsYou, canReadAllProjects, accountMatches } from './hooks/useNeedsYou';
import {
  buildConsolePageUrl,
  isInspectionId,
  openIn,
  projectHref,
  readConsolePage,
  type ConsolePage,
} from './navigate';
import { useI18n } from './i18n';
import a from './styles/alert.module.css';
import b from './styles/button.module.css';
import { needEntryId } from './components/deliveryStatus';
import { validBlockNotice } from './components/mergeRecovery';
import { deriveRows, greeting, mood, needHref } from './model';
import type {
  DraftResolveRequest,
  IdentityView,
  NeedsYouItem,
  PolicyStatusView,
  ProjectView,
  ReportLocator,
  TodayResult,
  TodayViewControl,
} from './types';

interface Props {
  page: ConsolePage;
  previousPage?: ConsolePage | null;
  sessionUnavailable?: boolean;
  openPage: OpenPage;
  identity: IdentityView;
  scope: string;
  projects: ProjectView[];
  project: ProjectView;
}
function pageBackLabel(
  page: ConsolePage,
  tr: (zh: string, en: string) => string,
): { text: string; label: string } {
  switch (page.kind) {
    case 'all-tasks':
      return { text: tr('全部任务', 'All tasks'), label: tr('返回全部任务', 'Back to All tasks') };
    case 'merge':
      return {
        text: tr('合并队列', 'Merge queue'),
        label: tr('返回合并队列', 'Back to Merge queue'),
      };
    case 'report':
      return {
        text: tr('任务汇报', 'Task report'),
        label: tr('返回任务汇报', 'Back to Task report'),
      };
    case 'running':
      return {
        text: tr('任务详情', 'Task details'),
        label: tr('返回任务详情', 'Back to task details'),
      };
    case 'draft':
      return { text: tr('任务草稿', 'Task draft'), label: tr('返回任务草稿', 'Back to draft') };
    case 'inspect':
      return { text: tr('原检查', 'Inspection'), label: tr('返回原检查', 'Back to inspection') };
    case 'inspection':
      return { text: tr('原报告', 'Report'), label: tr('返回原报告', 'Back to report') };
    case 'onboarding':
      return {
        text: tr('添加项目', 'Add project'),
        label: tr('返回添加项目', 'Back to Add project'),
      };
    default:
      return { text: tr('今天', 'Today'), label: tr('返回今天', 'Back to Today') };
  }
}
function pageKindForStatus(status: string | undefined): 'draft' | 'report' | 'running' {
  if (status === 'DRAFT') return 'draft';
  if (status === 'DONE' || status === 'FAILED' || status === 'CANCELLED') return 'report';
  return 'running';
}

// The URL identifies a previous selection, never a grant to act on its replacement.
function matchesNeed(page: ConsolePage, item: NeedsYouItem) {
  const origin = page.need;
  if (
    !origin ||
    origin.projectId !== item.projectId ||
    origin.itemId !== item.itemId ||
    (origin.requestId ?? '') !== (item.requestId ?? item.retry?.requestId ?? '') ||
    (origin.needTask && origin.needTask !== item.taskId) ||
    (origin.decisionId && origin.decisionId !== item.retry?.decisionId) ||
    (origin.kind && origin.kind !== item.kind) ||
    (origin.createdAt && origin.createdAt !== String(item.createdAt))
  )
    return false;
  if (item.kind === 'merge_blocked' || origin.generation !== undefined)
    return (
      page.kind === 'merge' &&
      validBlockNotice(item) &&
      page.entry === item.mergeBlock?.entryId &&
      origin.generation === String(item.mergeBlock?.generation) &&
      (!origin.needTask || origin.needTask === item.taskId)
    );
  if (origin.returnId && (page.kind === 'agents' || page.kind === 'settings')) {
    const taskId = page.kind === 'agents' ? page.routingTask : origin.needTask;
    return !!taskId && !!origin.requestId && item.taskId === taskId;
  }
  if (item.retry && origin.decisionId !== item.retry.decisionId) return false;
  if (page.kind === 'agents') return !!page.routingTask && item.taskId === page.routingTask;
  if (page.kind === 'merge') return !!page.entry && needEntryId(item) === page.entry;
  if (page.kind === 'task') return item.taskId === page.taskId;
  const target = readConsolePage(needHref(item).split('?')[1]);
  if ('taskId' in page) return item.taskId === page.taskId && page.kind === target.kind;
  return page.kind === target.kind;
}

/** The signed-in "today" page for one project. */
export function Console({
  identity,
  scope,
  projects,
  project,
  page,
  previousPage = null,
  openPage,
  sessionUnavailable,
}: Props) {
  const { locale, tr } = useI18n();
  const client = useQueryClient();
  const active = useMemo(
    () => projects.filter((p) => !p.lifecycle || p.lifecycle === 'active'),
    [projects],
  );
  const access = JSON.stringify([scope, active.map((p) => p.id).sort()]);
  const { today, queryKey, loading, onMore } = useTodayProjection(project.id, access);
  const policyStatus = useQuery({
    queryKey: ['policy-status', project.id],
    queryFn: async () => {
      try {
        return await api<PolicyStatusView>('policy_status', { projectId: project.id });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
  });
  const needsQuery = useNeedsYou(identity, project.id, access);
  const refresh = () => {
    // Invalidation alone reuses an outstanding first read. A preceding
    // snapshot must not win after the stream has advanced past its cursor.
    void client.cancelQueries({
      type: 'active',
      fetchStatus: 'fetching',
      predicate: (q) =>
        q.state.data === undefined &&
        ((q.queryKey[0] === 'today' && q.queryKey[1] === project.id) ||
          ['needs-you', 'task-report', 'task-detail', 'merge-queue'].includes(
            String(q.queryKey[0]),
          )),
    });
    return Promise.all([
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['draft'], type: 'active' }),
      client.invalidateQueries({ queryKey: ['policy-status', project.id] }),
      client.invalidateQueries({ queryKey: ['merge-queue', project.id] }),
      client.invalidateQueries({ queryKey: ['delivery-history', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
      client.invalidateQueries({ queryKey: ['projects'] }),
      client.invalidateQueries({ queryKey: ['identity'] }),
      ...['task-detail', 'checkpoints', 'task-report', 'agents'].map((key) =>
        client.invalidateQueries({ queryKey: [key] }),
      ),
    ]);
  };
  const live = useTodayEvents(identity.id, project.id, refresh, async () => {
    await refresh();
    if (client.getQueryState(queryKey)?.status !== 'success')
      throw new Error('snapshot unavailable');
  });
  const [bell, setBell] = useState<HTMLButtonElement | null>(null);
  const awaitingSnapshot =
    !!sessionUnavailable ||
    live.stale ||
    live.banner === 'reconnecting' ||
    live.banner === 'resync-failed';
  const scopeLost =
    !!needsQuery.today && !needsQuery.today.projects.some((p) => p.projectId === project.id);
  const unavailable = awaitingSnapshot || !!today.error || !!needsQuery.error || scopeLost;
  const data = unavailable || !today.isFetchedAfterMount ? null : (today.data ?? null);
  const rows = useMemo(() => (data ? deriveRows(data, locale) : null), [data, locale]);
  const projection = data?.projection;
  // Only a received snapshot can identify a legacy server. Keep the composer
  // mounted in the current layout while the first read is pending.
  const legacyToday = !!today.data && !today.data.projection;
  const allProjects = canReadAllProjects(identity);
  const account =
    projection &&
    needsQuery.items &&
    allProjects &&
    needsQuery.today &&
    accountMatches(needsQuery.today, active, projection, needsQuery.items)
      ? needsQuery.today
      : undefined;
  const reconciled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (account || !today.data?.projection || !needsQuery.today || awaitingSnapshot) {
      reconciled.current = undefined;
      return;
    }
    const pair = JSON.stringify([
      today.data.projection.snapshotId,
      needsQuery.today.projects.map((p) => p.snapshotId),
    ]);
    if (reconciled.current === pair) return;
    reconciled.current = pair;
    void client.invalidateQueries({ queryKey: ['today', project.id] });
    void client.invalidateQueries({ queryKey: ['needs-you'] });
    void client.invalidateQueries({ queryKey: ['projects'] });
    if (scopeLost) void client.invalidateQueries({ queryKey: ['identity'] });
  }, [
    account,
    today.data?.projection,
    needsQuery.today,
    client,
    project.id,
    scopeLost,
    awaitingSnapshot,
  ]);
  const items = useMemo(() => {
    if (!data || !needsQuery.items) return null;
    const visible = new Set(active.map((p) => p.id));
    const mayShowOtherProjects = allProjects && (account || (!projection && !needsQuery.today));
    return needsQuery.items.filter(
      (item) =>
        visible.has(item.projectId) && (item.projectId === project.id || mayShowOtherProjects),
    );
  }, [
    data,
    needsQuery.items,
    needsQuery.today,
    projection,
    project.id,
    account,
    active,
    allProjects,
  ]);
  const counts =
    unavailable || (!projection && !items?.length)
      ? null
      : allProjects
        ? (account ?? (projection ? null : undefined))
        : projection?.counts;
  const needs = useMemo(
    () => items?.filter((item) => item.projectId === project.id) ?? null,
    [items, project.id],
  );
  const originItem = page.need ? needs?.find((item) => matchesNeed(page, item)) : undefined;
  // Preserve an already opened editor while notices resync. A new link must pass its own check.
  const [openedNotice, setOpenedNotice] = useState<ConsolePage>();
  useEffect(() => {
    if (page.kind === 'draft' && originItem) setOpenedNotice(page);
  }, [page, originItem]);
  const missingNotice = !!page.need && !originItem;
  const selectedTask =
    page.kind === 'running'
      ? page.taskId
      : page.kind === 'agents'
        ? page.routingTask
        : page.need?.needTask;
  const selectedTarget =
    selectedTask && page.need?.itemId && page.need.requestId && page.need.projectId === project.id
      ? {
          projectId: project.id,
          taskId: selectedTask,
          itemId: page.need.itemId,
          requestId: page.need.requestId,
        }
      : null;
  const isOwner = identity.role === 'owner';
  const userConsole = identity.identity === 'user' && identity.via === 'command_center';
  const current = !!data && !!items;
  const canWrite = current && userConsole && isOwner;
  const localOwner = isOwner && userConsole && identity.channelClass === 'local';
  const inspect = localOwner
    ? () => openPage({ kind: 'inspect', projectId: project.id })
    : undefined;
  const recent =
    page.kind === 'home' && current && localOwner ? lastInspection(identity.id, project.id) : null;
  const canDraft =
    userConsole &&
    (isOwner || identity.role === 'coordinator') &&
    (identity.projects.includes(project.id) || (isOwner && identity.projects.includes('*')));
  const [hour] = useState(() => new Date().getHours());
  const hello = greeting(hour, locale);
  const [goal, setGoal] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const watching = page.kind === 'home' && live.connection.connected && !live.stale;
  const { event, play } = useHomeReaction(
    project.id,
    watching && !needsQuery.error ? (projection?.counts.decisions ?? needs?.length ?? null) : null,
    watching && !today.error ? (data?.summary?.delivered ?? null) : null,
  );
  const openDraft = useCallback(
    (id: string | null) => {
      openPage(id ? { kind: 'draft', taskId: id } : { kind: 'home' });
    },
    [openPage],
  );
  const openHandoff = (handoff: DraftResolveRequest) =>
    openPage(
      { kind: 'draft', taskId: handoff.taskId, handoff },
      page.kind === 'home' && !!page.prefill,
    );
  const draftRequest = useRef<{
    goal: string;
    manual: boolean;
    inputId: string;
    taskId?: string;
  } | null>(null);
  const createDraft = useAction<[string, boolean?]>(
    async (value: string, manual = false) => {
      if (draftRequest.current?.goal !== value || draftRequest.current.manual !== manual)
        draftRequest.current = { goal: value, manual, inputId: crypto.randomUUID() };
      const request = draftRequest.current;
      const task = await api<{ id: string }>('tasks_submit', {
        projectId: project.id,
        goal: value,
        ...(manual ? { manual: true } : {}),
        inputId: request.inputId,
        start: false,
      });
      request.taskId = task.id;
    },
    {
      onSuccess: () => {
        if (draftRequest.current?.taskId) {
          play('hop', draftRequest.current.taskId);
          openDraft(draftRequest.current.taskId);
        }
        draftRequest.current = null;
        setGoal('');
        void refresh();
      },
    },
  );
  const hasPendingHumanAcceptance = useCallback(
    (taskId: string) =>
      Boolean(
        needs?.some((item) => item.taskId === taskId && item.kind === 'human_acceptance') &&
          !needs?.some((item) => item.taskId === taskId && item.kind !== 'human_acceptance'),
      ),
    [needs],
  );
  const redirectRunningToReport =
    page.kind === 'running' &&
    (!page.need || page.need.kind === 'human_acceptance') &&
    hasPendingHumanAcceptance(page.taskId);
  useEffect(() => {
    if (!redirectRunningToReport || page.kind !== 'running') return;
    openPage(
      { kind: 'report', taskId: page.taskId, ...(page.need ? { need: page.need } : {}) },
      true,
    );
  }, [redirectRunningToReport, page, openPage]);
  const openTask = useCallback(
    (taskId: string) => {
      if (hasPendingHumanAcceptance(taskId)) {
        openPage({ kind: 'report', taskId });
        return;
      }
      const found = data?.tasks.find((t) => t.id === taskId);
      if (found) {
        openPage({ kind: pageKindForStatus(found.status), taskId });
      } else {
        openPage({ kind: 'task', taskId });
      }
    },
    [data, hasPendingHumanAcceptance, openPage],
  );
  useEffect(() => {
    if (page.kind !== 'task') return;
    // A notification can open the generic task route. Resolve it against the
    // current item, preserving the request even if today's task row is stale.
    if (page.need) {
      if (originItem) openPage(readConsolePage(needHref(originItem).split('?')[1]), true);
      return;
    }
    if (hasPendingHumanAcceptance(page.taskId)) {
      openPage({ kind: 'report', taskId: page.taskId }, true);
      return;
    }
    const found = data?.tasks.find((t) => t.id === page.taskId);
    if (found) {
      openPage(
        { kind: pageKindForStatus(found.status), taskId: page.taskId, need: page.need },
        true,
      );
      return;
    }
    let cancelled = false;
    void api<Partial<RunningTaskDetail>>('tasks_get', { taskId: page.taskId })
      .then((res) => {
        if (cancelled) return;
        const kind = isPendingHumanAcceptanceDetail(res, page.taskId)
          ? 'report'
          : pageKindForStatus(res?.task?.status);
        openPage({ kind, taskId: page.taskId, need: page.need }, true);
      })
      .catch(() => {
        if (cancelled) return;
        openPage({ kind: 'running', taskId: page.taskId, need: page.need }, true);
      });
    return () => {
      cancelled = true;
    };
  }, [data, hasPendingHumanAcceptance, page, openPage, originItem]);
  const navigateLocalHref = useCallback(
    (href: string) => {
      if (href.startsWith('/?') || href.startsWith('?') || href === '/') {
        const qIndex = href.indexOf('?');
        const search = qIndex >= 0 ? href.slice(qIndex) : '';
        const params = new URLSearchParams(search);
        const targetProject = params.get('project');
        if (!targetProject || targetProject === project.id) {
          openPage(readConsolePage(search));
          return true;
        }
      }
      if (href.startsWith('/settings/')) {
        const qIndex = href.indexOf('?');
        const pathname = qIndex >= 0 ? href.slice(0, qIndex) : href;
        const search = qIndex >= 0 ? href.slice(qIndex) : '';
        const params = new URLSearchParams(search);
        if (pathname === '/settings/agents') {
          openPage({ kind: 'agents' });
          return true;
        }
        if (pathname === '/settings/git') {
          openPage({ kind: 'settings', section: 'git' });
          return true;
        }
        const match = /^\/settings\/projects\/([^/]+)\/(checks|git)$/.exec(pathname);
        if (match) {
          const targetProject = decodeURIComponent(match[1]);
          const section = match[2] as 'checks' | 'git';
          if (targetProject === project.id) {
            const proposalId = params.get('proposal');
            openPage({
              kind: 'settings',
              section,
              ...(proposalId ? { proposalId } : {}),
            });
            return true;
          }
        }
      }
      return false;
    },
    [openPage, project.id],
  );
  const openNeedItem = useCallback(
    (item: { projectId: string }, href: string) => {
      if (item.projectId === project.id && navigateLocalHref(href)) {
        setBell(null);
        return;
      }
      void openIn(item.projectId, href, project.id, {
        canSelect: identity.role === 'owner',
      });
    },
    [identity.role, navigateLocalHref, project.id],
  );
  const openReport = (locator: ReportLocator) => {
    if (current && locator.projectId === project.id)
      openPage({ kind: 'report', taskId: locator.taskId, locator });
  };
  const onResult = (item: TodayResult) => {
    if (!current || !active.some((p) => p.id === item.projectId)) return;
    let target: ConsolePage;
    if (item.kind === 'candidate') {
      target = { kind: 'report', taskId: item.taskId, locator: item.locator };
    } else {
      if (!localOwner || item.taskId !== null || !isInspectionId(item.inspectionId)) return;
      target = {
        kind: 'inspection',
        projectId: item.projectId,
        inspectionId: item.inspectionId,
        reportVersion: item.reportVersion,
      };
    }
    setBell(null);
    if (item.projectId === project.id) openPage(target);
    else if (allProjects)
      void openIn(item.projectId, buildConsolePageUrl(target, '', '/'), project.id, {
        canSelect: isOwner,
      });
  };
  const renderView = (control: TodayViewControl, options?: { compact?: boolean }) => (
    <TodayViewActions
      control={control}
      compact={options?.compact}
      disabled={
        !canWrite ||
        today.isFetching ||
        control.key.projectId !== project.id ||
        (control.key.kind === 'inspection' && !localOwner)
      }
    />
  );
  const initialTodayLoading = !unavailable && (!data || (!legacyToday && !items));
  const list = projection
    ? { projection, onMore, loading, onResult, renderView, disabled: !current }
    : undefined;
  const inspection =
    page.kind === 'inspection'
      ? [
          ...(projection?.sections.acceptance?.items ?? []),
          ...(projection?.sections.saved?.items ?? []),
        ].find(
          (row) =>
            row.kind === 'inspection' &&
            row.projectId === page.projectId &&
            row.inspectionId === page.inspectionId &&
            row.reportVersion === page.reportVersion,
        )
      : null;
  // A bookmark or a cross-project click can land beyond either first page.
  // Never substitute a different report for the same inspection ID.
  const lastLookup = useRef<string | undefined>(undefined);
  const lookupSection =
    page.kind === 'inspection' && !inspection && projection
      ? (['acceptance', 'saved'] as const).find((name) => projection.sections[name]?.nextCursor)
      : undefined;
  const lookup = lookupSection
    ? JSON.stringify([
        page,
        projection?.snapshotId,
        lookupSection,
        projection?.sections[lookupSection]?.nextCursor,
      ])
    : undefined;
  useEffect(() => {
    if (page.kind !== 'inspection' || inspection) lastLookup.current = undefined;
    if (
      !current ||
      !lookupSection ||
      !lookup ||
      loading ||
      today.isFetching ||
      lastLookup.current === lookup
    )
      return;
    lastLookup.current = lookup;
    void onMore(lookupSection);
  }, [page, inspection, current, loading, lookup, lookupSection, onMore, today.isFetching]);
  const { notify, toast } = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  useRescueFocus(heading);
  useEffect(() => {
    if (page.kind === 'home' && page.focusNeeds) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [page, !!data, current]);
  const mergeNeeds =
    needs?.filter(
      (item) => item.taskId && new URLSearchParams(item.link.split('?')[1]).get('view') === 'merge',
    ) ?? [];
  const queuedTasks = new Set(data?.mergeQueue?.map((entry) => entry.taskId));
  const mergeCount =
    (data?.mergeQueue?.length ?? 0) +
    mergeNeeds.filter((item) => !queuedTasks.has(item.taskId!)).length;
  // A draft or quick input may contain the only copy of unsaved text.
  const detailBackPage: ConsolePage =
    previousPage &&
    ['all-tasks', 'merge', 'report', 'running', 'draft', 'inspect', 'inspection', 'home'].includes(
      previousPage.kind,
    )
      ? previousPage
      : { kind: 'home' };
  const detailBack = {
    onBack: () => openPage(detailBackPage),
    ...pageBackLabel(detailBackPage, tr),
  };
  const mergeFocused = Boolean(
    page.kind === 'merge' && (page.entry || page.originTaskId || originItem),
  );
  const mergeBackPage: ConsolePage | null = !mergeFocused
    ? null
    : previousPage && ['report', 'running', 'all-tasks', 'home'].includes(previousPage.kind)
      ? previousPage
      : page.kind === 'merge' && page.originTaskId
        ? { kind: 'task', taskId: page.originTaskId }
        : { kind: 'home' };
  const mergeBack = mergeBackPage
    ? {
        onBack: () => openPage(mergeBackPage),
        ...(mergeBackPage.kind === 'task'
          ? {
              text: tr('任务详情', 'Task details'),
              label: tr('返回任务详情', 'Back to task details'),
            }
          : pageBackLabel(mergeBackPage, tr)),
      }
    : null;
  const expired = today.error instanceof ApiError && today.error.status === 401;
  const keepEditor = page.kind === 'draft' || (page.kind === 'home' && !!page.prefill);
  useEffect(() => {
    if (expired && !keepEditor) location.reload();
  }, [expired, keepEditor]);
  return (
    <>
      <AppShell
        projects={projects}
        project={project}
        page={page}
        onNavigate={(target) => {
          setBell(null);
          openPage(target, { clearTrail: true });
        }}
        mergeCount={mergeCount}
        mergeNeedsCount={mergeNeeds.length}
        summary={data?.summary}
        needs={items}
        counts={counts}
        connection={live.connection}
        canSelect={identity.role === 'owner'}
        onBell={(button) => setBell(bell ? null : button)}
        notices={
          bell && (
            <NoticePanel
              anchor={bell}
              currentProjectId={project.id}
              data={{
                items,
                allProjects,
                account,
                projects: active,
                scope: access,
                current: { projection, loading, onMore },
                error: needsQuery.error ?? today.error?.message ?? null,
              }}
              onOpen={openNeedItem}
              onResult={onResult}
              onClose={(restore) => {
                setBell(null);
                if (restore) bell.focus();
              }}
            />
          )
        }
        banners={
          <>
            <ConnectionBanner banner={live.banner} onDismiss={live.dismiss} />
            <PolicyBanner
              mismatch={Boolean(policyStatus.data?.mismatch)}
              baseBranch={policyStatus.data?.baseBranch ?? project.targetBranch}
              trustedHash={policyStatus.data?.trustedHash}
              currentHash={policyStatus.data?.currentHash}
              onReview={() => setPolicyDrawerOpen(true)}
            />
          </>
        }
      >
        {(expired || sessionUnavailable) && keepEditor && (
          <p role="alert">
            {tr(
              '当前无法核对会话，已保留输入并暂停提交。请从菜单栏重新连接。',
              'Session unavailable. Your input is preserved. Reconnect from the menu bar before submitting.',
            )}
          </p>
        )}
        {missingNotice &&
          (!needs ? (
            <section role="status">
              {needsQuery.error || unavailable ? (
                <>
                  <p>
                    {tr(
                      '无法核对当前事项，请刷新。',
                      'Unable to verify this item. Refresh to try again.',
                    )}
                  </p>
                  <button type="button" className={b.secondary} onClick={() => void refresh()}>
                    {tr('刷新', 'Refresh')}
                  </button>
                </>
              ) : (
                tr('正在核对待办…', 'Checking this item…')
              )}
            </section>
          ) : (
            <OriginalRequest
              key={JSON.stringify([page, canWrite])}
              onInbox={() => openPage({ kind: 'home', focusNeeds: true }, true)}
              lookup={
                canWrite && selectedTarget && page.kind === 'running'
                  ? {
                      actor: identity.id,
                      target: selectedTarget,
                      returnId: page.need?.returnId,
                      navigate: openPage,
                      refresh,
                    }
                  : undefined
              }
            />
          ))}
        {originItem &&
          selectedTarget &&
          page.need?.returnId &&
          (page.kind === 'agents' || page.kind === 'settings') && (
            <ReturnToRequest
              key={JSON.stringify([selectedTarget, page.need.returnId, page.kind])}
              target={selectedTarget}
              returnId={page.need.returnId}
              navigate={(next) => openPage(next, true)}
            />
          )}
        {page.kind === 'inspection' || page.kind === 'inspect' ? (
          localOwner && !unavailable && page.projectId === project.id ? (
            <InspectionView
              key={JSON.stringify([scope, page])}
              page={page}
              actor={identity.id}
              projectName={project.name}
              navigate={openPage}
              onBack={detailBack.onBack}
              backText={detailBack.text}
              backLabel={detailBack.label}
              readControl={inspection?.kind === 'inspection' && renderView(inspection.view)}
            />
          ) : (
            <section>
              <p role="alert">
                {tr(
                  '无法核对项目和权限，请刷新后重试。',
                  'Could not verify project access. Refresh to retry.',
                )}
              </p>
              <button type="button" className={b.secondary} onClick={() => void refresh()}>
                {tr('刷新', 'Refresh')}
              </button>
              <button
                type="button"
                className={b.ghost}
                onClick={() => openPage({ kind: 'home' }, true)}
              >
                {tr('返回今天', 'Back to Today')}
              </button>
            </section>
          )
        ) : page.kind === 'home' && page.prefill ? (
          <QuickDraft
            key={page.prefill.marker}
            request={page.prefill}
            project={project}
            offline={awaitingSnapshot || expired}
            onBack={() => openPage({ kind: 'home' }, true)}
            onCreated={(taskId) => {
              play('hop', taskId);
              openPage({ kind: 'draft', taskId }, true);
              void refresh();
            }}
            onLocated={openHandoff}
          />
        ) : missingNotice && openedNotice !== page ? null : page.kind === 'task' ? (
          <TaskReadState
            mode="loading"
            onBack={detailBack.onBack}
            backText={detailBack.text}
            backLabel={detailBack.label}
          />
        ) : page.kind === 'draft' ? (
          <div key={JSON.stringify([project.id, page.taskId, page.repair])} hidden={missingNotice}>
            <DraftWorkspace
              project={project}
              identity={identity}
              handoff={page.handoff}
              onBack={() => openPage({ kind: 'home' }, { replace: true, clearTrail: true })}
              onRefresh={() => void refresh()}
            >
              {(repair) => (
                <DraftView
                  taskId={page.taskId}
                  repairOrigin={page.repair}
                  localOwner={localOwner}
                  canWrite={canDraft && !unavailable && !missingNotice}
                  expectedRevision={page.handoff?.revision}
                  onRevisionAccepted={
                    page.handoff || page.need
                      ? () => openPage({ kind: 'draft', taskId: page.taskId }, true)
                      : undefined
                  }
                  onRepair={repair}
                  project={project}
                  onBack={detailBack.onBack}
                  backText={detailBack.text}
                  backLabel={detailBack.label}
                  onStarted={(id) => {
                    play('celebrate', id);
                    openPage({ kind: 'home' }, { clearTrail: true });
                    const goal = rows?.find((row) => row.task.id === id)?.task.goal.trim();
                    const title = goal && Array.from(goal).length <= 32 ? goal : id.slice(0, 8);
                    notify(tr(`已启动任务「${title}」`, `Started task “${title}”`));
                    void refresh();
                  }}
                  onNavigate={navigateLocalHref}
                />
              )}
            </DraftWorkspace>
          </div>
        ) : (today.error || needsQuery.error || sessionUnavailable || scopeLost) &&
          (page.kind === 'running' || page.kind === 'report') ? (
          <TaskReadState
            mode={
              sessionUnavailable ||
              scopeLost ||
              (today.error instanceof ApiError && [401, 403].includes(today.error.status))
                ? 'denied'
                : 'error'
            }
            onBack={() => openPage({ kind: 'home' }, true)}
            onRetry={() => void refresh()}
          />
        ) : page.kind === 'report' && awaitingSnapshot ? (
          <TaskReadState
            mode="offline"
            onBack={() => openPage({ kind: 'home' }, true)}
            onRetry={() => void refresh()}
          />
        ) : (today.error || needsQuery.error || sessionUnavailable || scopeLost) &&
          ['merge', 'all-tasks'].includes(page.kind) ? (
          <section>
            <p role="alert">
              {tr(
                '无法核对项目和权限。请刷新后重试。',
                'Could not verify project access. Refresh and try again.',
              )}
            </p>
            <button type="button" className={b.secondary} onClick={() => void refresh()}>
              {tr('刷新', 'Refresh')}
            </button>
            <button
              type="button"
              className={b.ghost}
              onClick={() => openPage({ kind: 'home' }, true)}
            >
              {tr('返回今天', 'Back to Today')}
            </button>
          </section>
        ) : page.kind === 'running' &&
          ((!current && !awaitingSnapshot) || redirectRunningToReport) ? (
          <TaskReadState
            mode="loading"
            onBack={detailBack.onBack}
            backText={detailBack.text}
            backLabel={detailBack.label}
          />
        ) : page.kind === 'running' ? (
          <RunningView
            key={JSON.stringify([project.id, page.taskId, page.need])}
            actorId={identity.id}
            reconnect={awaitingSnapshot ? () => void refresh() : undefined}
            processing={
              projection
                ? (projection.sections.processing?.items.find(
                    (row) => row.taskId === page.taskId,
                  ) ?? null)
                : undefined
            }
            taskId={page.taskId}
            project={project}
            onBack={detailBack.onBack}
            backText={detailBack.text}
            backLabel={detailBack.label}
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
            onRedirectToReport={
              !page.need || page.need.kind === 'human_acceptance'
                ? (id) =>
                    openPage(
                      { kind: 'report', taskId: id, ...(page.need ? { need: page.need } : {}) },
                      true,
                    )
                : undefined
            }
            onOpenAgents={() =>
              openPage({ kind: 'agents', routingTask: page.taskId, need: page.need })
            }
            routingItem={originItem}
            requestItems={needs ?? []}
            returnId={page.need?.returnId}
            navigate={openPage}
            owner={current && isOwner}
            manage={current && (isOwner || identity.role === 'coordinator')}
            userConsole={current && userConsole}
          />
        ) : page.kind === 'waiver' ? (
          <CircuitBreakWaiverView
            taskId={page.taskId}
            projectId={project.id}
            onBack={() => openPage({ kind: 'running', taskId: page.taskId })}
            onInbox={() => openPage({ kind: 'home', focusNeeds: true })}
            onResolved={() => {
              void refresh();
              openPage({ kind: 'running', taskId: page.taskId });
            }}
            onOpenRevise={() => openPage({ kind: 'running', taskId: page.taskId })}
          />
        ) : page.kind === 'report' ? (
          <ReportView
            key={JSON.stringify([project.id, page.taskId, page.locator, page.need?.itemId])}
            locator={page.locator}
            approvalRequestId={
              originItem?.kind === 'human_acceptance' ? (originItem.requestId ?? '') : undefined
            }
            taskId={page.taskId}
            needs={needs}
            onSampleResolved={
              originItem?.kind === 'green_sample'
                ? () => openPage({ kind: 'report', taskId: page.taskId }, true)
                : undefined
            }
            allowApproval={canWrite && (!originItem || originItem.kind === 'human_acceptance')}
            canWrite={canWrite}
            project={project}
            onBack={detailBack.onBack}
            backText={detailBack.text}
            backLabel={detailBack.label}
            onOpenMergeQueue={(entry) => {
              const notice =
                entry &&
                needs?.find(
                  (item) =>
                    item.kind === 'merge_blocked' &&
                    item.taskId === page.taskId &&
                    item.mergeBlock?.entryId === entry,
                );
              if (notice) openNeedItem(notice, needHref(notice));
              else
                openPage({ kind: 'merge', entry, originTaskId: entry ? page.taskId : undefined });
            }}
            onOpenTask={openTask}
          />
        ) : page.kind === 'agents' ? (
          <AgentFleet
            workflow={project.workflow}
            manage={isOwner && userConsole}
            routingTask={page.routingTask}
            onOpenTask={
              page.need?.returnId
                ? undefined
                : (id) =>
                    page.need
                      ? openPage({ kind: 'running', taskId: id, need: page.need })
                      : openTask(id)
            }
            returnTo={
              !page.need?.returnId && !page.routingTask && previousPage?.kind === 'onboarding'
                ? {
                    context: tr(
                      '来自添加项目向导 · 完成角色认证后可返回继续配置。',
                      'From project setup wizard · Return to continue setup after certifying roles.',
                    ),
                    label: tr('返回添加项目', 'Back to Add project'),
                    onReturn: () => openPage(previousPage),
                  }
                : undefined
            }
          />
        ) : page.kind === 'settings' ? (
          <SettingsView
            project={project}
            identity={identity}
            initialSection={page.section}
            proposalId={page.proposalId}
            ecosystem={page.ecosystem}
            lockfileHash={page.lockfileHash}
            onBack={() => openPage({ kind: 'home' }, { clearTrail: true })}
            onChanged={() => void refresh()}
          />
        ) : page.kind === 'onboarding' ? (
          <OnboardingWizard
            initialProjectId={page.projectId ?? null}
            onClose={() => openPage({ kind: 'home' }, { clearTrail: true })}
            onSelectProject={(pid) => {
              if (pid === project.id) {
                openPage({ kind: 'home' }, { clearTrail: true });
                void refresh();
              } else {
                void openIn(pid, projectHref(pid), project.id, {
                  canSelect: identity.role === 'owner',
                });
              }
            }}
            onOpenAgents={() => {
              openPage({ kind: 'agents' }, { from: page });
            }}
            onOpenSettings={(pid) => {
              if (pid === project.id) {
                openPage({ kind: 'settings' });
              } else {
                void openIn(
                  pid,
                  '/?' + new URLSearchParams({ project: pid, view: 'settings' }),
                  project.id,
                  { canSelect: identity.role === 'owner' },
                );
              }
            }}
            onProjectsChanged={() => {
              void client.invalidateQueries({ queryKey: ['projects'] });
              void client.invalidateQueries({ queryKey: ['wizard-pending'] });
            }}
          />
        ) : page.kind === 'all-tasks' && !current ? (
          <p role="status">{tr('正在核对历史记录…', 'Checking history…')}</p>
        ) : page.kind === 'all-tasks' ? (
          <AllTasksView
            key={access}
            onAccessDenied={() => void refresh()}
            savedResults={
              <>
                {list && <SavedResults {...list} />}
                {userConsole && <DraftFinder project={project} onOpen={openHandoff} />}
              </>
            }
            projectId={project.id}
            projectName={project.name}
            initialFilter={page.filter ?? 'all'}
            onFilterChange={(filter) => openPage({ kind: 'all-tasks', filter }, true)}
            onOpenDraft={(id) => openPage({ kind: 'draft', taskId: id })}
            onOpenRunning={(id) =>
              openPage({
                kind: hasPendingHumanAcceptance(id) ? 'report' : 'running',
                taskId: id,
              })
            }
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
          />
        ) : (
          <>
            <ErrorLine text={today.error?.message} />
            {page.kind === 'home' && (
              <div>
                <Hero
                  projected={!legacyToday}
                  disabled={unavailable}
                  celebrating={event?.reaction === 'celebrate'}
                  startedGoal={
                    event?.reaction === 'celebrate' && event.taskId
                      ? rows?.find((row) => row.task.id === event.taskId)?.task.goal
                      : undefined
                  }
                  mood={
                    data && needs
                      ? mood(projection?.counts.decisions ?? needs.length, data)
                      : 'idle'
                  }
                  greeting={hello}
                  canAsk={canDraft}
                  goal={goal}
                  onGoal={setGoal}
                  onAsk={() => void createDraft.run(goal.trim())}
                  busy={createDraft.state === 'pending'}
                  onManual={() => void createDraft.run(goal.trim(), true)}
                  onImport={() => setImportOpen(true)}
                  onInspect={inspect}
                />
                {recent &&
                  ![
                    ...(projection?.sections.acceptance?.items ?? []),
                    ...(projection?.sections.saved?.items ?? []),
                  ].some((row) => row.kind === 'inspection' && row.inspectionId === recent) && (
                    <ReturnBanner
                      context={tr(
                        '有一项尚未归档的只读检查，可继续查看进度或结果。',
                        'A recent read-only inspection is still available to resume.',
                      )}
                      label={tr('返回上次检查', 'Return to last inspection')}
                      onReturn={() =>
                        openPage({ kind: 'inspect', projectId: project.id, inspectionId: recent })
                      }
                    />
                  )}
                <ErrorLine text={createDraft.error} />
                {list && current ? (
                  <TodaySections
                    {...list}
                    headingRef={heading}
                    onNeed={openNeedItem}
                    onDraft={(draft) => openDraft(draft.taskId)}
                    onProcessing={(row) =>
                      openPage(
                        row.mergeEntryId
                          ? { kind: 'merge', entry: row.mergeEntryId, originTaskId: row.taskId }
                          : { kind: 'running', taskId: row.taskId },
                      )
                    }
                    onHistory={() => openPage({ kind: 'all-tasks' })}
                    onImport={canDraft ? () => setImportOpen(true) : undefined}
                    onInspect={createDraft.state !== 'pending' ? inspect : undefined}
                  />
                ) : initialTodayLoading ? (
                  <TodayLoading />
                ) : list ? (
                  <TodaySections
                    {...list}
                    headingRef={heading}
                    onNeed={openNeedItem}
                    onDraft={(draft) => openDraft(draft.taskId)}
                    onProcessing={(row) =>
                      openPage(
                        row.mergeEntryId
                          ? { kind: 'merge', entry: row.mergeEntryId, originTaskId: row.taskId }
                          : { kind: 'running', taskId: row.taskId },
                      )
                    }
                    onHistory={() => openPage({ kind: 'all-tasks' })}
                    onImport={canDraft ? () => setImportOpen(true) : undefined}
                    onInspect={createDraft.state !== 'pending' ? inspect : undefined}
                  />
                ) : !legacyToday ? (
                  <p className={a.callout} role="status">
                    {tr(
                      '当前待办和验收数量未知。',
                      'Current decision and review counts unavailable.',
                    )}
                  </p>
                ) : (
                  <>
                    <NeedsYou
                      needs={needs}
                      headingRef={heading}
                      error={needsQuery.error}
                      onOpen={openNeedItem}
                    />
                    <RunningTasks
                      rows={rows}
                      projectId={project.id}
                      onOpenAllTasks={() => openPage({ kind: 'all-tasks' })}
                      onOpenTask={openTask}
                    />
                  </>
                )}
                {toast}
              </div>
            )}
            {page.kind === 'merge' && (
              <MergeQueueView
                key={JSON.stringify([project.id, page.entry, page.need?.itemId])}
                project={project}
                entryId={page.entry}
                originTaskId={originItem?.taskId ?? page.originTaskId}
                onOpenReport={openReport}
                originItem={originItem}
                needs={needs}
                canWrite={canWrite}
                onBack={mergeBack?.onBack}
                backText={mergeBack?.text}
                backLabel={mergeBack?.label}
                onOpenTask={openTask}
                onOpenOlderMerges={() => openPage({ kind: 'all-tasks', filter: 'merged' })}
              />
            )}
          </>
        )}
      </AppShell>
      <PolicyDiffDrawer
        open={policyDrawerOpen}
        baseBranch={policyStatus.data?.baseBranch ?? project.targetBranch}
        trustedHash={policyStatus.data?.trustedHash}
        currentHash={policyStatus.data?.currentHash}
        trustedPolicy={policyStatus.data?.trustedPolicy}
        currentPolicy={policyStatus.data?.currentPolicy}
        diff={policyStatus.data?.diff}
        onClose={() => setPolicyDrawerOpen(false)}
        onTrust={async () => {
          await api('policy_trust', {
            projectId: project.id,
            policyHash: policyStatus.data?.currentHash ?? '',
          });
          setPolicyDrawerOpen(false);
          await refresh();
        }}
      />
      {canDraft && (
        <ImportDiscussionDialog
          key={project.id}
          projected={!legacyToday}
          disabled={unavailable}
          onUncertain={() => void refresh()}
          open={importOpen}
          projectId={project.id}
          onClose={() => setImportOpen(false)}
          onImported={(taskId) => {
            setImportOpen(false);
            play('hop', taskId);
            openDraft(taskId);
            void refresh();
          }}
        />
      )}
    </>
  );
}
