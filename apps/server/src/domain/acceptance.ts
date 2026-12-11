import type { Task } from './types.js';
/** Short acceptance ids are positional within one spec_version: AC-1..AC-n. */
export const shortAcceptanceIds = (acceptance: readonly string[]) =>
  acceptance.map((_, i) => `AC-${i + 1}`);
/** The ids reviewers must use for a task's current spec_version. */
export const taskAcceptanceIds = (task: Pick<Task, 'acceptance' | 'acceptanceIds'>) =>
  task.acceptanceIds?.length === task.acceptance.length
    ? task.acceptanceIds
    : shortAcceptanceIds(task.acceptance);
/**
 * Whether a recorded review result refers to condition `index`. Reviews written before short ids
 * (P3/P4) keyed results by the full condition text; the same spec_version binds both forms.
 */
export const resultMatchesCondition = (
  task: Pick<Task, 'acceptance' | 'acceptanceIds'>,
  index: number,
  resultId: string,
) => resultId === taskAcceptanceIds(task)[index] || resultId === task.acceptance[index];

/** Match the configured tag as a whole token, also allowing tags embedded in a test title. */
export function hasTestTag(title: string, tag: string): boolean {
  if (!tag.trim()) return false;
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_-])${escaped}(?=$|[^\\p{L}\\p{N}_-])`, 'u').test(title);
}
