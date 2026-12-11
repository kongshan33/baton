import { parseUnifiedDiff } from './diff-parser.js';
import type { LineMutation } from '../domain/types.js';

const operators: Record<string, string> = {
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '==': '!=',
  '!=': '==',
  '===': '!==',
  '!==': '===',
  '+': '-',
  '-': '+',
  '*': '+',
};

/** A bounded operator family on simple return expressions; ignore test sources, comments and string literals. */
export function changedLineMutants(diff: string) {
  const mutants: LineMutation[] = [];
  let changedSourceLines = 0;
  for (const file of parseUnifiedDiff(diff)) {
    if (
      !/\.(?:[cm]?[jt]sx?|py)$/.test(file.path) ||
      /(?:^|\/)(?:tests?|specs?|__tests__|fixtures)\/|(?:^|\/)test_[^/]+\.py$|[._-](?:test|spec)\.[^/]+$/.test(
        file.path,
      )
    )
      continue;
    for (const h of file.hunks)
      for (const { line, text } of h.added) {
        if (!text.trim() || /^\s*(?:#|\/\/)/.test(text)) continue;
        changedSourceLines++;
        const match =
          /^(\s*return\s+[\w.]+\s*)(===|!==|==|!=|<=|>=|[<>+*-])(\s*[\w.]+\s*;?\s*)$/.exec(text);
        if (match)
          mutants.push({
            file: file.path,
            line,
            before: text,
            after: match[1] + operators[match[2]] + match[3],
          });
      }
  }
  return { mutants, changedSourceLines };
}
