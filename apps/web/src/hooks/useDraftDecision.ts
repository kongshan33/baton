import { useState } from 'react';
import { api, ApiError } from '../api';
import { tr } from '../i18n';
import type { DraftStartMode, DraftViewData, DraftWriteBinding, DraftWriteReceipt } from '../types';
import type { ManualEditPayload } from '../components/DraftContractCard';
import { isRepairDraft, repairDraftBlock } from '../components/repairEligibility';
import { useAction } from './useAction';

type Decision =
  | ['draft_edit', { patch: ManualEditPayload }]
  | ['draft_answer', { questionId: string; optionId: string }]
  | ['draft_inferred_confirm', { questionId: string; optionIndex: number }]
  | ['draft_suggestion_accept', { suggestionId: string }]
  | ['draft_invariant_confirm', { invariantId: string }]
  | ['draft_developer_preference_set', { integrationId: string | null; model: string | null }]
  | ['draft_message_send', { text: string }]
  | ['tasks_draft_start', { mode: DraftStartMode }];

interface Request {
  before: DraftViewData;
  method: Decision[0];
  params: DraftWriteBinding & Decision[1] & { intent?: 'repair'; repairDigest?: string };
}

// One pending action across *all* modes and fields. Only an explicit retry can
// replay an uncertain request. Its body never comes from a newer render.
export function useDraftDecision(
  onAccepted: (request: Request) => void,
  onConflict: (before: DraftViewData) => void,
) {
  const [uncertain, setUncertain] = useState<Request | null>(null);
  const action = useAction(
    async ({ method, params }: Request) => {
      const receipt = await api<DraftWriteReceipt>(method, params);
      if (receipt?.accepted !== true || receipt.taskId !== params.taskId)
        throw new Error(tr('未收到匹配的草稿回执', 'No matching draft receipt'));
    },
    {
      onSuccess(request) {
        setUncertain(null);
        onAccepted(request);
      },
      onError(error, request) {
        if (!(error instanceof ApiError) || error.status >= 500 || error.status === 408) {
          setUncertain(request);
          return;
        }
        setUncertain(null);
        if (error.status === 409 || request.params.intent === 'repair') onConflict(request.before);
      },
    },
  );

  function send(before: DraftViewData, ...[method, payload]: Decision) {
    const { task, revision } = before;
    if (!revision || task.status !== 'DRAFT' || uncertain) return Promise.resolve(false);
    if (
      isRepairDraft(before) &&
      (method !== 'tasks_draft_start' || payload.mode !== 'confirm' || repairDraftBlock(before))
    )
      return Promise.resolve(false);
    return action.run({
      before,
      method,
      params: {
        ...payload,
        ...(task.linkedRepair
          ? { intent: 'repair' as const, repairDigest: task.linkedRepair.repairDigest }
          : {}),
        projectId: task.projectId,
        taskId: task.id,
        expectedRevision: revision,
        idempotencyKey: crypto.randomUUID(),
      },
    });
  }
  return {
    send,
    pending: action.state === 'pending',
    error: action.error,
    reset: action.reset,
    retryRevision: uncertain?.params.expectedRevision,
    retryDigest: uncertain?.params.repairDigest,
    retry: uncertain ? () => action.run(uncertain) : null,
  };
}
