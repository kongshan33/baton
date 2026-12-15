import { randomUUID } from 'node:crypto';
import type { Core } from '../core/core.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import type { Candidate, InputRequest, Pipeline, Policy, Task } from '../domain/types.js';
import { reviewLimits, reviewSizeRule } from '../gate/review-size.js';
import { readProjectRow } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { listGateCheckResults } from '../store/v08.js';
import type { ContractBuilder } from '../workflow/contract.js';
import { taskStopReceipt } from './task-stop.js';
import { ApiError, type Relation, type ReviewSplitView } from './types.js';

const receiptKey = (requestId: string) => 'review-split:' + requestId;
interface Receipt {
  taskId: string;
  groups: number[];
  digest: string;
  ids: string[];
}

// An old free-text answer is not a resolution. Only project a current, measured failure,
// never a similar question, an unreadable patch or a superseded receipt.
export function sizeBlock(store: Store, task: Task, r: InputRequest) {
  if (
    r.meta?.ruleId !== reviewSizeRule ||
    r.kind !== 'blocker' ||
    r.meta.gateLevel !== 'GATE_1_BOUNDARY' ||
    r.status === 'superseded' ||
    r.taskId !== task.id ||
    r.specVersion !== task.specVersion ||
    !['WAITING_INPUT', 'PAUSED'].includes(task.status)
  )
    return;
  const pipe = store.get<Pipeline>('pipelines', task.id);
  const id = pipe?.pendingGateCandidateId;
  if (
    !id ||
    id !== pipe.candidateId ||
    id !== r.meta.candidateId ||
    pipe.specVersion !== task.specVersion ||
    pipe.inputSeq !== task.inputSeq
  )
    return;
  const c = store.get<Candidate>('candidates', id);
  if (
    !c ||
    c.taskId !== task.id ||
    c.specVersion !== task.specVersion ||
    c.inputSeq !== task.inputSeq ||
    c.policyVersion !== pipe.policyVersion
  )
    return;
  const gate = listGateCheckResults(store, task.id, id).findLast(
    (g) => g.ruleId === reviewSizeRule && !g.invalidatedAt && g.specVersion === task.specVersion,
  );
  if (
    gate?.status !== 'FAIL' ||
    !gate.blocking ||
    gate.candidateTreeHash !== c.tree ||
    gate.checkSetVersion !== (pipe.checkSetVersion ?? 0)
  )
    return;
  return { gate, pipe };
}

export function reviewSplitView(
  store: Store,
  task: Task,
  requests: InputRequest[],
  owner: boolean,
  revising: boolean,
): ReviewSplitView | undefined {
  const r = requests.findLast((x) => sizeBlock(store, task, x));
  if (!r) return;
  const base = { requestId: r.id, limits: reviewLimits };
  if (!owner) return { ...base, reason: 'owner' };
  const saved = store.get<Receipt>('submissions', receiptKey(r.id));
  if (saved?.taskId === task.id) {
    const children = saved.ids.map((id) => {
      const child = store.get<Task>('tasks', id);
      if (
        !child ||
        child.projectId !== task.projectId ||
        store.get<Relation>('relations', id)?.parentId !== task.id
      )
        throw new ApiError(409, 'split draft unavailable');
      return { id, title: child.title || child.goal, status: child.status };
    });
    return { ...base, children };
  }
  const { gate, pipe } = sizeBlock(store, task, r)!;
  const stop = taskStopReceipt(store, task, true);
  if (
    task.status !== 'WAITING_INPUT' ||
    !stop.stopConfirmed ||
    stop.executionHeld ||
    revising ||
    requests.some((x) => x.id !== r.id && x.status === 'open') ||
    store.get<Policy>('policies', task.projectId)?.version !== pipe.policyVersion ||
    readProjectRow(store, task.projectId)?.lifecycle !== 'active'
  )
    return { ...base, reason: 'busy' };
  // Only ordinary, separable contracts can be partitioned without inventing new bindings.
  if (
    task.linkedRepair ||
    task.mergeFollowup ||
    task.changePlan ||
    task.authorTestsEnabled ||
    task.blindChecks?.length ||
    task.invariants?.length ||
    task.riskLevel === 'high' ||
    pipe.riskFloor === 'high' ||
    (task.acceptanceItems &&
      (task.acceptanceItems.length !== task.acceptance.length ||
        task.acceptanceItems.some((a, i) => a.text !== task.acceptance[i])))
  )
    return { ...base, reason: 'protected' };
  if (task.acceptance.length < 2) return { ...base, reason: 'conditions' };
  return {
    ...base,
    revision: hash(
      JSON.stringify([
        task.projectId,
        task.id,
        task.specVersion,
        task.inputSeq,
        stop.version,
        r.id,
        r.status,
        gate.id,
        gate.candidateId,
        gate.candidateTreeHash,
        gate.checkSetVersion,
        task.acceptance,
        task.scopePaths,
        task.scope,
        task.goal,
      ]),
    ),
  };
}

export function splitReview(
  store: Store,
  core: Core,
  contracts: ContractBuilder,
  task: Task,
  actor: string,
  args: Record<string, unknown>,
  revising: boolean,
  notify: (id: string) => void,
) {
  const { projectId, taskId, requestId, revision, groups } = args;
  if (
    Object.keys(args).length !== 5 ||
    projectId !== task.projectId ||
    taskId !== task.id ||
    typeof requestId !== 'string' ||
    typeof revision !== 'string' ||
    !Array.isArray(groups) ||
    groups.length !== task.acceptance.length ||
    !groups.every((g) => Number.isSafeInteger(g) && g >= 0 && g <= 20)
  )
    throw new ApiError(400, 'invalid split plan');
  // One position per original criterion. Zero applies to all drafts. No dropping criteria.
  const assigned = new Set(groups.filter((g) => g > 0));
  if (assigned.size < 2 || groups.some((g) => g > assigned.size))
    throw new ApiError(400, 'empty split group');
  const digest = hash(JSON.stringify([actor, projectId, taskId, requestId, revision, groups]));
  const view = reviewSplitView(store, task, core.facts(task.id).requests, true, revising);
  const saved = store.get<Receipt>('submissions', receiptKey(requestId));
  if (view?.requestId !== requestId) throw new ApiError(409, 'split request changed');
  if (saved && saved.digest === digest && view.children) return { ids: saved.ids, duplicate: true };
  if (saved || !view.revision || view.revision !== revision)
    throw new ApiError(409, 'split plan changed');

  const ids: string[] = [];
  for (let i = 1; i <= assigned.size; i++) {
    const include = (_: unknown, k: number) => groups[k] === i || groups[k] === 0;
    const goals = task.acceptance.filter((_, k) => groups[k] === i);
    const title =
      goals[0].split(/[。！？\n]/)[0].slice(0, 56) || task.title || task.goal.slice(0, 56);
    const draft = contracts.submitDraft({
      projectId,
      sourceId: actor,
      // The atomic split receipt handles retries. Never adopt an existing user submission.
      inputId: 'review-split:' + randomUUID(),
      manual: true,
      fieldSource: 'user',
      title: i + '/' + assigned.size + ' · ' + title,
      goal:
        tr(
          '本次只完成以下需求，遵守共用验收条件。控制增删不超过 ' +
            reviewLimits.lines +
            ' 行且补丁不超过 ' +
            reviewLimits.bytes +
            ' 字节。',
          'Implement only these goals and observe the shared criteria. Limit the patch to ' +
            reviewLimits.lines +
            ' changed lines and ' +
            reviewLimits.bytes +
            ' bytes.',
        ) +
        '\n' +
        goals.join('\n'),
      scope: task.scope,
      scopePaths: task.scopePaths,
      acceptance: task.acceptance.filter(include),
      acceptanceItems: task.acceptanceItems?.filter(include),
      interfaceSignatures: task.interfaceSignatures,
      riskLevel: task.riskLevel,
      minReviewerIndependence: task.minReviewerIndependence,
      maxMs: task.maxMs,
      phaseMs: task.phaseMs,
      maxAttempts: task.maxAttempts,
      maxRepairs: task.maxRepairs,
      maxUnits: task.maxUnits,
    });
    if (draft.status !== 'DRAFT' || draft.id === task.id || store.get('relations', draft.id))
      throw new ApiError(409, 'split draft changed');
    if (task.developerPreference)
      contracts.setDeveloperPreference({
        taskId: draft.id,
        integrationId: task.developerPreference.integrationId,
        model: task.developerPreference.model ?? null,
      });
    const current = store.get<Task>('tasks', draft.id)!;
    store.put('tasks', draft.id, {
      ...current,
      separateAttemptBudget: task.separateAttemptBudget,
      developerAttemptMs: task.developerAttemptMs,
      reviewAttemptMs: task.reviewAttemptMs,
      draftNotes: [
        {
          id: 'original-goal',
          source: 'user',
          refs: [task.id],
          text:
            tr(
              '原需求背景（仅供参考，按本份范围与验收条件实施）',
              'Original request for context only. Follow this draft’s scope and criteria.',
            ) +
            '\n' +
            task.goal,
        },
      ],
    });
    store.put('relations', draft.id, {
      id: draft.id,
      parentId: task.id,
      needsDefinition: false,
    } satisfies Relation);
    ids.push(draft.id);
    notify(draft.id);
  }
  const request = store.get<InputRequest>('requests', requestId)!;
  if (request.status === 'open') core.answer(requestId, 'review_split');
  core.pauseAfterSplit(task.id, requestId, ids);
  store.put('submissions', receiptKey(requestId), {
    taskId: task.id,
    digest,
    groups,
    ids,
  } satisfies Receipt);
  return { ids, duplicate: false };
}
