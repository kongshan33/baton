import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { ACTION_TIMEOUT_MS, useAction } from '../hooks/useAction';
import type { ReportActionBinding, ReportLocator } from '../types';
import type { ReportViewProps } from './ReportView';

type Report = NonNullable<ReportViewProps['report']>;
type Write =
  | { method: 'task_rework'; reason: string }
  | { method: 'merge_enqueue'; commitMessage?: string };

function sameResult(wanted: ReportLocator, found: ReportLocator) {
  return (
    wanted.projectId === found.projectId &&
    wanted.taskId === found.taskId &&
    wanted.candidateId === found.candidateId &&
    wanted.specVersion === found.specVersion &&
    wanted.resultVersion === found.resultVersion
  );
}

export function reportExpired(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 409, 410].includes(error.status);
}

// Validate the original response, before the legacy renderer fills missing display fields.
function matches(report: Report, projectId: string, taskId: string, expected?: ReportLocator) {
  if (report.taskId !== taskId) return false;
  const locator = report.decision?.locator;
  if (!locator) return !expected && !report.decision;
  return (
    locator.projectId === projectId &&
    locator.taskId === taskId &&
    (locator.candidateId === null || !!locator.candidateId?.trim()) &&
    Number.isSafeInteger(locator.specVersion) &&
    locator.specVersion > 0 &&
    !!locator.resultVersion?.trim() &&
    !!locator.reportVersion?.trim() &&
    report.candidateId === locator.candidateId &&
    report.specVersion === locator.specVersion &&
    report.reportVersion === locator.reportVersion &&
    (!report.assurance ||
      (report.assurance.candidateId === locator.candidateId &&
        report.assurance.specVersion === locator.specVersion)) &&
    (!expected || sameResult(expected, locator))
  );
}

export function useReportSession({
  taskId,
  project,
  locator,
  report: initialReport,
  onOpenTask,
}: ReportViewProps) {
  const client = useQueryClient();
  const [pinned, setPinned] = useState(locator);
  const [invalid, setInvalid] = useState(false);
  const [writing, setWriting] = useState(false);
  const [verify, setVerify] = useState<{ method: Write['method']; key: string }>();
  const [receipt, setReceipt] = useState<Report>();
  const wrongScope = !!locator && (locator.projectId !== project.id || locator.taskId !== taskId);
  const queryKey = [
    'task-report',
    taskId,
    project.id,
    locator ?? null,
    receipt?.reportVersion ?? null,
  ];
  const query = useQuery({
    queryKey,
    gcTime: 0,
    retry: false,
    initialData: receipt,
    staleTime: receipt ? 1000 : 0,
    queryFn: ({ signal }) =>
      api<Report>('task_report_get', locator && pinned ? pinned : { taskId }, signal),
    enabled: initialReport === undefined && !wrongScope && !invalid && !writing && !verify,
  });
  const raw =
    initialReport === undefined
      ? query.isFetchedAfterMount || receipt
        ? query.data
        : undefined
      : (receipt ?? initialReport);
  const expected = pinned ?? raw?.decision?.locator;

  // A write can change reportVersion. Read only the original task, then require the same
  // result and its own disposition before adopting a receipt. Never replay a timed-out write.
  const confirmation = useQuery({
    queryKey: [...queryKey, 'confirmation', verify?.key],
    enabled: !!verify && !invalid,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      api<Report>(
        'task_report_get',
        { taskId },
        AbortSignal.any([signal, AbortSignal.timeout(ACTION_TIMEOUT_MS)]),
      ),
  });
  const fresh = confirmation.data;
  const disposition = fresh?.decision?.disposition;
  const proof =
    verify?.method === 'task_rework'
      ? disposition?.returned?.taskId
      : disposition?.enqueued?.entryId;
  const expired =
    invalid ||
    wrongScope ||
    reportExpired(query.error) ||
    reportExpired(confirmation.error) ||
    (!!raw &&
      (!matches(raw, project.id, taskId, pinned) ||
        (!!pinned && pinned.reportVersion !== raw.reportVersion))) ||
    (!!fresh &&
      (!expected ||
        !matches(fresh, project.id, taskId, expected) ||
        (!proof && fresh.reportVersion !== expected.reportVersion)));

  function invalidate() {
    for (const queryKey of [
      ['today'],
      ['needs-you'],
      ['merge-queue', project.id],
      ['delivery-history', project.id],
      ['task-detail', taskId],
    ]) {
      void client.invalidateQueries({ queryKey });
    }
  }
  useEffect(() => {
    if (expired) {
      setInvalid(true);
      return;
    }
    if (!pinned && raw?.decision) setPinned(raw.decision.locator);
  }, [expired, pinned, raw]);

  const opened = useRef<string | null>(null);
  function readBack(method: Write['method'], key: string) {
    setWriting(false);
    setVerify({ method, key });
    invalidate();
  }

  const action = useAction(
    async (command: Write, key: string) => {
      if (!expected?.candidateId) throw new Error('Missing candidate');
      const { projectId, taskId, candidateId, specVersion, resultVersion, reportVersion } =
        expected;
      const binding: ReportActionBinding = {
        projectId,
        taskId,
        candidateId,
        specVersion,
        resultVersion,
        reportVersion,
        idempotencyKey: key,
      };
      const { method, ...payload } = command;
      setWriting(true);
      void client.cancelQueries({ queryKey, exact: true });
      return api(method, { ...binding, ...payload });
    },
    {
      onSuccess: ({ method }, key) => readBack(method, key),
      onError: (error, { method }, key) => {
        if (reportExpired(error)) {
          setInvalid(true);
          invalidate();
          void client.invalidateQueries({ queryKey: ['identity'] });
        } else if (error instanceof ApiError && error.status === 400) {
          setWriting(false);
        } else readBack(method, key);
      },
    },
  );

  const { reset } = action;
  useEffect(() => {
    if (expired || !fresh?.decision || !verify || !proof || confirmation.error) return;
    setPinned(fresh.decision.locator);
    setReceipt(fresh);
    setVerify(undefined);
    reset();
    if (verify.method === 'task_rework' && opened.current !== proof) {
      opened.current = proof;
      onOpenTask?.(proof);
    }
  }, [expired, fresh, verify, proof, confirmation.error, onOpenTask, reset]);

  return {
    query,
    raw,
    expired,
    expire: () => setInvalid(true),
    busy: writing || !!verify,
    error: action.error,
    verifying: !!verify,
    reading: confirmation.isFetching,
    recheck: () => void confirmation.refetch({ cancelRefetch: false }),
    submit: (command: Write) => {
      if (expired || !expected?.candidateId || !raw || writing || verify || query.isFetching)
        return;
      if (
        command.method === 'merge_enqueue'
          ? raw.canEnqueue !== true || raw.enqueueDisabledReason !== null
          : raw.canRework !== true || raw.reworkDisabledReason !== null || !command.reason.trim()
      )
        return;
      void action.run(command, command.method + '-' + crypto.randomUUID());
    },
  };
}
