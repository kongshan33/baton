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

export function pairFamilyProblem(
  first: string | null | undefined,
  second: string | null | undefined,
) {
  const a = reviewFamily(first),
    b = reviewFamily(second);
  if (!a || !b) return '缺少运行时模型族证据';
  return a === b ? '两份审查来自同一模型族 ' + a : null;
}
