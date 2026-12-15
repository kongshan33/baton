import type { Task } from './types.js';

// Use the runtime model identifier, including the final segment of provider-qualified routes.
// Unknown models cannot provide evidence that two reviews used different families.
export function reviewFamily(model: string | null | undefined): string | null {
  const id = model
    ?.trim()
    .toLowerCase()
    .split('/')
    .at(-1)
    ?.replace(/\[[^\]]+\]$/, '');
  if (!id) return null;
  if (/^(gpt(?:$|[-.\d])|o[134](?:$|-)|codex-mini(?:$|-))/.test(id)) return 'gpt';
  for (const family of ['claude', 'gemini', 'deepseek', 'qwen', 'llama', 'mistral', 'grok']) {
    if (new RegExp('^' + family + '(?:$|[-.0-9])').test(id)) return family;
  }
  return null;
}

/** Apply original writer exclusions in addition to this task's independent review floor. */
export function repairReviewerProblem(task: Task, id: string, model: string | null | undefined) {
  const authors = task.linkedRepair?.authors;
  if (!task.linkedRepair) return null;
  if (
    authors?.status !== 'verified' ||
    !authors.evidenceRef ||
    !authors.excludedIntegrations.length ||
    !authors.excludedFamilies.length
  )
    return '缺少原改动的作者证据';
  if (authors.excludedIntegrations.includes(id)) return '原改动作者不能审查修复';
  const family = reviewFamily(model);
  if (!family) return '缺少审查模型族证据';
  return authors.excludedFamilies.includes(family) ? '与原改动作者同模型族' : null;
}

export function pairFamilyProblem(
  first: string | null | undefined,
  second: string | null | undefined,
) {
  const a = reviewFamily(first),
    b = reviewFamily(second);
  if (!a || !b) return '缺少运行时模型族证据';
  return a === b ? '两份审查来自同一模型族 ' + a : null;
}
