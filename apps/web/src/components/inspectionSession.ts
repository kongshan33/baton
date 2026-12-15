import { useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api';
import { isInspectionId, type ConsolePage } from '../navigate';
import type {
  ConfirmInspection,
  InspectionId,
  InspectionReceipt,
  InspectionSelectionOptions,
  InspectionSources,
  InspectionView,
  InspectionWorkspace,
  PrepareInspection,
  WizardFirstInspection,
  WizardFirstView,
} from '../types';
import { boundInspection, firstBinding, readFirst } from './wizardFirst';
import { request } from './resolveRequest';
import { digest, matchesMenu, validMenu, validSource } from './inspectionScope';

export type InspectionPage = Extract<ConsolePage, { kind: 'inspect' | 'inspection' }>;
type Write =
  | {
      command: 'prepare';
      baseBranch: string;
      sourceBranch: string;
      workspace?: InspectionWorkspace;
    }
  | { command: 'start' | 'cancel'; view: InspectionView };
type Handle = { command: InspectionReceipt['command']; idempotencyKey: string };
type Problem = 'denied' | 'changed' | 'unavailable' | 'offline' | 'missing' | 'unconfirmed';

type Destination = (page: InspectionPage, replace: boolean) => void;

const recentKey = (actor: string, project: string) =>
  JSON.stringify(['last-inspection', actor, project]);

// These are navigation and receipt hints only. Never save a plan, authorization
// parameters or a report. A reload must recheck the original project and owner.
function stored(key: string, next?: string | null) {
  try {
    if (next === undefined) return sessionStorage.getItem(key);
    if (next === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, next);
  } catch {
    // In a private session the current page can still recover an uncertain write.
  }
  return null;
}

export function lastInspection(actor: string, project: string) {
  const id = stored(recentKey(actor, project));
  return id && isInspectionId(id) ? id : null;
}

function readHandle(key: string, id?: InspectionId): Handle | null {
  try {
    const h = JSON.parse(stored(key) ?? 'null');
    if (
      typeof h?.idempotencyKey === 'string' &&
      h.idempotencyKey &&
      (id ? h.command === 'start' || h.command === 'cancel' : h.command === 'prepare')
    )
      return h;
  } catch {
    // Ignore invalid session data.
  }
  return null;
}

function stale(): never {
  throw new ApiError('Inspection target changed', 409);
}

function matchesReceipt(
  receipt: InspectionReceipt | undefined,
  handle: Handle,
  page: InspectionPage,
  write?: Write,
): receipt is InspectionReceipt {
  return (
    !!receipt &&
    receipt.projectId === page.projectId &&
    receipt.command === handle.command &&
    isInspectionId(receipt.inspectionId) &&
    Number.isSafeInteger(receipt.version) &&
    receipt.version >= 1 &&
    (!page.inspectionId || receipt.inspectionId === page.inspectionId) &&
    (handle.command !== 'start' || !!receipt.operationId) &&
    (handle.command !== 'prepare' || receipt.operationId === null) &&
    (!write ||
      write.command === 'prepare' ||
      (receipt.version > write.view.version &&
        (write.command !== 'cancel' || receipt.operationId === write.view.operationId)))
  );
}

export function inFlight(view: InspectionView) {
  return (
    view.state === 'queued' || view.state === 'running' || !!view.execution || view.stopRequested
  );
}

export function canStart(view: InspectionView) {
  return (
    view.state === 'awaiting_confirmation' &&
    view.canStart === true &&
    view.freshness === 'current' &&
    !!view.plan &&
    view.clearedAt === null &&
    !view.operationId &&
    !inFlight(view)
  );
}

export function canCancel(view: InspectionView) {
  return (
    view.canCancel === true &&
    !!view.plan &&
    view.clearedAt === null &&
    !view.stopRequested &&
    (view.state === 'awaiting_confirmation' || view.state === 'queued' || view.state === 'running')
  );
}

function checkRecord(page: InspectionPage, view: InspectionView, receipt?: InspectionReceipt) {
  if (
    !view ||
    view.projectId !== page.projectId ||
    view.inspectionId !== page.inspectionId ||
    view.readOnly !== true ||
    view.canDeliver !== false ||
    !Number.isSafeInteger(view.version) ||
    view.version < 1 ||
    !digest.test(view.snapshotDigest) ||
    (receipt && (view.version < receipt.version || view.operationId !== receipt.operationId)) ||
    (page.kind === 'inspection' &&
      (view.state !== 'reported' || view.reportVersion !== page.reportVersion))
  )
    stale();
  if (
    view.state === 'reported' &&
    (!view.reportVersion || !digest.test(view.reportVersion) || inFlight(view))
  )
    stale();
  if (view.clearedAt !== null) return;
  const { plan, report } = view;
  if (
    !plan ||
    !validSource(plan) ||
    plan.projectId !== view.projectId ||
    plan.offline !== true ||
    !digest.test(plan.repositoryDigest) ||
    !plan.files.length ||
    !plan.checks.length
  )
    stale();
  if (
    view.state === 'reported' &&
    (!report ||
      report.readOnly !== true ||
      !Array.isArray(report.checks) ||
      !Array.isArray(report.findings) ||
      !Array.isArray(report.limitations) ||
      !Array.isArray(report.artifactRefs) ||
      !report.review ||
      report.inspectionId !== view.inspectionId ||
      report.snapshotDigest !== view.snapshotDigest ||
      report.reportVersion !== view.reportVersion)
  )
    stale();
}

// The parent remounts this session on any change of account, project, record
// or report version. All polling and recovery are reads. Only a click writes.
export function useInspection(page: InspectionPage, actor: string, navigate: Destination) {
  const { projectId, inspectionId } = page;
  const history = page.kind === 'inspection';
  const key = JSON.stringify([
    page.first && !inspectionId ? 'wizard-prepare' : 'inspection-command',
    actor,
    projectId,
    inspectionId,
  ]);
  const [first, setFirst] = useState<WizardFirstView>();
  const marker = page.first ? { first: true as const } : {};
  const recent = recentKey(actor, projectId);
  const client = useQueryClient();
  const [sources, setSources] = useState<InspectionSources>();
  const [menu, setMenu] = useState<InspectionSelectionOptions | null>();
  const [repairEnabled, setRepairEnabled] = useState(false);
  const [view, setView] = useState<InspectionView>();
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(true);
  const [submitting, setSubmitting] = useState<Write['command']>();
  const [recovering, setRecovering] = useState(false);
  const [cancelConflict, setCancelConflict] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Handle | null>(null);
  const ready =
    !!view &&
    canStart(view) &&
    (!page.first ||
      (first?.canInspect === true &&
        first.preparation?.openProposalId === null &&
        first.preparation.checkSetVersion === view.plan?.checkSetVersion));

  function remember(handle: Handle | null) {
    pending.current = handle;
    stored(key, handle ? JSON.stringify(handle) : null);
  }

  async function sync(write?: Write, loadMenu = false) {
    if (controller.current || (write && (history || problem || pending.current))) return;
    const binding = first && firstBinding(first);
    if (write?.command === 'prepare') {
      if (
        (page.first && (!binding || !first || !boundInspection(first))) ||
        inspectionId ||
        sources?.available !== true ||
        (write.workspace
          ? sources.selectionEnabled !== true ||
            !menu ||
            menu.projectId !== projectId ||
            write.baseBranch !== menu.branch ||
            write.sourceBranch !== menu.branch ||
            !matchesMenu(menu, write.workspace)
          : menu !== undefined ||
            write.baseBranch === write.sourceBranch ||
            !sources.branches.includes(write.baseBranch) ||
            !sources.branches.includes(write.sourceBranch))
      )
        return;
    } else if (
      write &&
      (write.view !== view ||
        !view ||
        view.inspectionId !== inspectionId ||
        !(write.command === 'start' ? ready : canCancel(view)))
    )
      return;

    clearTimeout(timer.current);
    controller.current = new AbortController();
    const { signal } = controller.current;
    setBusy(true);
    setProblem(undefined);
    setRepairEnabled(false);
    let writing = false;
    try {
      let receipt: InspectionReceipt | undefined;
      if (loadMenu) {
        if (inspectionId || !sources?.available || sources.selectionEnabled !== true) return;
        setMenu(null);
        const options = await request<InspectionSelectionOptions>(
          'inspection_selection_options',
          { projectId },
          signal,
        );
        if (signal.aborted) return;
        if (!validMenu(options, projectId) || !sources.branches.includes(options.branch)) stale();
        setMenu(options);
        return;
      }
      if (write) {
        setCancelConflict(false);
        setSubmitting(write.command);
        const idempotencyKey = crypto.randomUUID();
        const params: PrepareInspection | ConfirmInspection | WizardFirstInspection =
          write.command === 'prepare'
            ? {
                projectId,
                idempotencyKey,
                baseBranch: write.baseBranch,
                sourceBranch: write.sourceBranch,
                ...(page.first && binding ? { wizard: binding } : {}),
                ...(write.workspace ? { workspace: write.workspace } : {}),
              }
            : {
                projectId,
                idempotencyKey,
                inspectionId: write.view.inspectionId,
                version: write.view.version,
                snapshotDigest: write.view.snapshotDigest,
              };
        remember({ command: write.command, idempotencyKey });
        writing = true;
        try {
          receipt = await request<InspectionReceipt>('inspection_' + write.command, params, signal);
        } catch (error) {
          if (signal.aborted) return;
          if (write.command === 'cancel' && error instanceof ApiError && error.status === 409) {
            // The worker can claim a queued record between display and click.
            // Follow that same inspection without cancelling its new version.
            remember(null);
            setCancelConflict(true);
          } else if (error instanceof ApiError && error.status < 500 && error.status !== 408)
            throw error;
        }
        if (signal.aborted) return;
        writing = false;
      }

      const handle = pending.current;
      if (handle) {
        if (!matchesReceipt(receipt, handle, page, write)) {
          setRecovering(true);
          receipt = await request<InspectionReceipt>(
            'inspection_receipt_get',
            { projectId, idempotencyKey: handle.idempotencyKey },
            signal,
          );
          if (signal.aborted) return;
        }
        if (!matchesReceipt(receipt, handle, page, write)) throw new Error('Unconfirmed receipt');
        remember(null);
        if (handle.command === 'prepare') {
          stored(recent, receipt.inspectionId);
          navigate(
            { kind: 'inspect', projectId, inspectionId: receipt.inspectionId, ...marker },
            true,
          );
          return;
        }
      }

      const latest = page.first ? await readFirst(projectId, signal) : undefined;
      if (signal.aborted) return;
      if (latest && !boundInspection(latest, inspectionId)) stale();
      setFirst(latest);
      if (!inspectionId) {
        const options = await request<InspectionSources>(
          'inspection_sources',
          { projectId },
          signal,
        );
        if (signal.aborted) return;
        if (options?.projectId !== projectId || !Array.isArray(options.branches)) stale();
        setMenu(undefined);
        setSources(options);
        return;
      }
      const current = await request<InspectionView>(
        'inspection_get',
        { projectId, inspectionId, ...(history ? { reportVersion: page.reportVersion } : {}) },
        signal,
      );
      if (signal.aborted) return;
      checkRecord(page, current, receipt);
      if (
        write &&
        write.command !== 'prepare' &&
        current.snapshotDigest !== write.view.snapshotDigest
      )
        stale();
      if (inFlight(current) || current.state === 'awaiting_confirmation') {
        stored(recent, inspectionId);
      } else if (stored(recent) === inspectionId) stored(recent, null);

      if (!history && current.state === 'reported' && current.reportVersion) {
        // Seal the URL before showing any result or read control.
        navigate(
          {
            kind: 'inspection',
            projectId,
            inspectionId,
            reportVersion: current.reportVersion,
            ...marker,
          },
          true,
        );
        void client.invalidateQueries({ queryKey: ['today', projectId] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
        return;
      }
      // A bookmark may bypass the picker. Check the project switch as well
      // as this record's permissions. A missing switch leaves the report readable.
      if (
        (!latest || (latest.saved.checkpoint?.intent === 'repair' && firstBinding(latest))) &&
        current.canRepair === true &&
        current.repairReason === null &&
        current.plan?.kind === 'commit' &&
        current.freshness === 'current' &&
        (current.state === 'awaiting_confirmation' || current.state === 'reported')
      ) {
        const flags = await request<InspectionSources>(
          'inspection_sources',
          { projectId },
          signal,
        ).catch((error) => {
          if (error instanceof ApiError && (error.status === 401 || error.status === 403))
            throw error;
          return null;
        });
        if (signal.aborted) return;
        setRepairEnabled(
          flags?.projectId === projectId &&
            flags.available === true &&
            flags.repairEnabled === true,
        );
      }
      setView(current);
      if (inFlight(current)) timer.current = setTimeout(() => void sync(), 3000);
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof ApiError ? error.status : 0;
      setSources(undefined);
      setFirst(undefined);
      setView(undefined);
      if (pending.current && (writing || status === 409 || status === 410)) remember(null);
      if (status === 401 || status === 403) {
        setProblem('denied');
        void client.invalidateQueries({ queryKey: ['identity'] });
      } else if (pending.current) {
        setProblem(status === 404 ? 'missing' : 'unconfirmed');
      } else if ([400, 404, 409, 410].includes(status)) {
        setProblem(inspectionId ? 'changed' : 'unavailable');
      } else setProblem('offline');
    } finally {
      if (!signal.aborted) {
        controller.current = null;
        setRecovering(false);
        setSubmitting(undefined);
        setBusy(false);
      }
    }
  }

  useLayoutEffect(() => {
    pending.current = history ? null : readHandle(key, inspectionId);
    void sync();
    return () => {
      clearTimeout(timer.current);
      controller.current?.abort();
      controller.current = null;
    };
  }, []);

  return {
    first,
    ready,
    sources,
    menu,
    repairEnabled,
    chooseWorkspace: (selected: boolean) => {
      if (controller.current) return;
      if (selected) void sync(undefined, true);
      else setMenu(undefined);
    },
    view,
    problem,
    busy,
    submitting,
    recovering,
    cancelConflict,
    refresh: () => void sync(),
    afterMissingReceipt: () => {
      if (problem !== 'missing' || controller.current) return;
      remember(null);
      void sync();
    },
    prepare: (baseBranch: string, sourceBranch: string, workspace?: InspectionWorkspace) =>
      void sync({ command: 'prepare', baseBranch, sourceBranch, workspace }),
    decide: (command: 'start' | 'cancel') => {
      if (view) void sync({ command, view });
    },
  };
}
