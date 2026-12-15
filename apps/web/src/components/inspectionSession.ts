import { useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api';
import { isInspectionId, type ConsolePage } from '../navigate';
import type {
  ConfirmInspection,
  InspectionId,
  InspectionReceipt,
  InspectionSources,
  InspectionView,
  PrepareInspection,
} from '../types';
import { request } from './resolveRequest';

export type InspectionPage = Extract<ConsolePage, { kind: 'inspect' | 'inspection' }>;
type Write =
  | { command: 'prepare'; baseBranch: string; sourceBranch: string }
  | { command: 'start' | 'cancel'; view: InspectionView };
type Handle = { command: InspectionReceipt['command']; idempotencyKey: string };
type Problem = 'denied' | 'changed' | 'unavailable' | 'offline' | 'missing' | 'unconfirmed';

type Destination = (page: InspectionPage, replace: boolean) => void;

const digest = /^[a-f0-9]{64}$/;
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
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
    view.canStart &&
    view.freshness === 'current' &&
    !!view.plan &&
    view.clearedAt === null &&
    !view.operationId &&
    !inFlight(view)
  );
}

export function canCancel(view: InspectionView) {
  return (
    view.canCancel &&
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
    view.canRepair !== false ||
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
    plan.kind !== 'commit' ||
    plan.projectId !== view.projectId ||
    plan.offline !== true ||
    !digest.test(plan.repositoryDigest) ||
    ![plan.base, plan.source].every(
      (ref) => ref?.branch && objectId.test(ref.commit) && objectId.test(ref.tree),
    ) ||
    !plan.files.length ||
    !plan.checks.length
  )
    stale();
  if (
    view.state === 'reported' &&
    (!report ||
      !report.readOnly ||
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
  const key = JSON.stringify(['inspection-command', actor, projectId, inspectionId]);
  const recent = recentKey(actor, projectId);
  const client = useQueryClient();
  const [sources, setSources] = useState<InspectionSources>();
  const [view, setView] = useState<InspectionView>();
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(true);
  const [submitting, setSubmitting] = useState<Write['command']>();
  const [recovering, setRecovering] = useState(false);
  const [cancelConflict, setCancelConflict] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Handle | null>(null);

  function remember(handle: Handle | null) {
    pending.current = handle;
    stored(key, handle ? JSON.stringify(handle) : null);
  }

  async function sync(write?: Write) {
    if (controller.current || (write && (history || problem || pending.current))) return;
    if (write?.command === 'prepare') {
      if (
        inspectionId ||
        !sources?.available ||
        write.baseBranch === write.sourceBranch ||
        !sources.branches.includes(write.baseBranch) ||
        !sources.branches.includes(write.sourceBranch)
      )
        return;
    } else if (
      write &&
      (write.view !== view ||
        !view ||
        view.inspectionId !== inspectionId ||
        !(write.command === 'start' ? canStart(view) : canCancel(view)))
    )
      return;

    clearTimeout(timer.current);
    controller.current = new AbortController();
    const { signal } = controller.current;
    setBusy(true);
    setProblem(undefined);
    let writing = false;
    try {
      let receipt: InspectionReceipt | undefined;
      if (write) {
        setCancelConflict(false);
        setSubmitting(write.command);
        const idempotencyKey = crypto.randomUUID();
        const params: PrepareInspection | ConfirmInspection =
          write.command === 'prepare'
            ? {
                projectId,
                idempotencyKey,
                baseBranch: write.baseBranch,
                sourceBranch: write.sourceBranch,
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
          navigate({ kind: 'inspect', projectId, inspectionId: receipt.inspectionId }, true);
          return;
        }
      }

      if (!inspectionId) {
        const options = await request<InspectionSources>(
          'inspection_sources',
          { projectId },
          signal,
        );
        if (signal.aborted) return;
        if (options?.projectId !== projectId || !Array.isArray(options.branches)) stale();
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
          { kind: 'inspection', projectId, inspectionId, reportVersion: current.reportVersion },
          true,
        );
        void client.invalidateQueries({ queryKey: ['today', projectId] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
        return;
      }
      setView(current);
      if (inFlight(current)) timer.current = setTimeout(() => void sync(), 3000);
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof ApiError ? error.status : 0;
      setSources(undefined);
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
    sources,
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
    prepare: (baseBranch: string, sourceBranch: string) =>
      void sync({ command: 'prepare', baseBranch, sourceBranch }),
    decide: (command: 'start' | 'cancel') => {
      if (view) void sync({ command, view });
    },
  };
}
