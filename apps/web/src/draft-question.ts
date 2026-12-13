import type { DraftViewData, OpenQuestion, OpenQuestionOption } from './types';

// Old stored contract questions use prompt/label, coordinator projections use text.
export function questionText(q: OpenQuestion) {
  return q.text || ('prompt' in q && typeof q.prompt === 'string' ? q.prompt : '');
}

export function optionLabel(option: OpenQuestionOption) {
  return option.text || ('label' in option && typeof option.label === 'string' ? option.label : '');
}

export function optionDetails(option: OpenQuestionOption) {
  const reason =
    'description' in option && typeof option.description === 'string' ? option.description : '';
  const patch = 'patch' in option ? option.patch : undefined;
  return { reason, patch };
}

// Only a single, explicitly scoped acceptance choice can be delegated. The
// service still checks the actual contract and every gate in the transaction.
export function routineRecommendation(draft: DraftViewData) {
  const q = draft.openQuestion;
  if (
    !q ||
    !Array.isArray(draft.openQuestions) ||
    !Array.isArray(q.options) ||
    q.taskId !== draft.task.id ||
    q.state !== 'open' ||
    !q.blocking ||
    q.specVersion !== draft.task.specVersion ||
    q.options.length < 2 ||
    q.options.length > 4 ||
    new Set(q.options.map((o) => o.id)).size !== q.options.length ||
    q.options.some((o) => !o.id || !optionLabel(o) || o.id === 'coordinator_decides')
  )
    return null;
  const open = draft.openQuestions.filter((item) => item.blocking && item.state === 'open');
  if (open.length !== 1 || open[0].id !== q.id) return null;
  const fields = [
    q.field,
    'target' in q ? q.target : undefined,
    ...('affectsFields' in q && Array.isArray(q.affectsFields) ? q.affectsFields : []),
  ].filter((field) => field !== undefined);
  if (fields.length === 0 || fields.some((field) => field !== 'acceptance')) return null;
  const recommendations = q.options.filter((o) => o.recommended);
  if (recommendations.length !== 1) return null;
  const recommendation = recommendations[0];
  const { patch } = optionDetails(recommendation);
  if (
    patch !== undefined &&
    (!patch ||
      typeof patch !== 'object' ||
      Object.keys(patch).some((key) => key !== 'acceptance') ||
      !('acceptance' in patch) ||
      !Array.isArray(patch.acceptance) ||
      !patch.acceptance.length ||
      patch.acceptance.some((text) => typeof text !== 'string' || !text.trim()))
  )
    return null;
  // Also suppress ambiguous or sensitive language even if a producer tagged it
  // as acceptance. This is a display restriction, never an authorization check.
  if (
    /授权|权限|依赖|删除|清空|不可逆|扩大|新增路径|写入|覆盖数据|permission|authori[sz]|dependenc|delet|destructive|irreversib|expand|write|erase|drop data/i.test(
      [
        questionText(q),
        optionLabel(recommendation),
        JSON.stringify(optionDetails(recommendation)),
      ].join(' '),
    )
  )
    return null;
  return recommendation;
}
