import { tr, type Locale } from './i18n';
import type { AcceptanceVerify, FieldSource, RiskLevel } from './types';

export type VerificationKind = AcceptanceVerify['kind'];

export const fieldSourceLabels: Record<FieldSource | 'default', string> = {
  coordinator: '协调者整理',
  imported: '导入的讨论',
  user: '含你的确认',
  defaulted: '默认假设',
  default: '默认假设',
};

const fieldSourceLabelsEn: Record<FieldSource | 'default', string> = {
  coordinator: 'Drafted by coordinator',
  imported: 'Imported discussion',
  user: 'Confirmed by you',
  defaulted: 'Default assumption',
  default: 'Default assumption',
};

export function fieldSourceLabel(source: FieldSource | 'default', locale?: Locale): string {
  return tr(fieldSourceLabels[source], fieldSourceLabelsEn[source], locale);
}

export const riskLevelLabels: Record<RiskLevel, string> = {
  standard: '标准风险',
  high: '高风险',
};

const riskLevelLabelsEn: Record<RiskLevel, string> = {
  standard: 'Standard Risk',
  high: 'High Risk',
};

export function riskLevelLabel(level: RiskLevel, locale?: Locale): string {
  return tr(riskLevelLabels[level], riskLevelLabelsEn[level], locale);
}

export const verificationMethodLabels: Record<VerificationKind, string> = {
  acceptance_test: '验收测试',
  command: '指定命令',
  review: '独立审查',
  manual: '人工确认',
};

const verificationMethodLabelsEn: Record<VerificationKind, string> = {
  acceptance_test: 'Acceptance Test',
  command: 'Command',
  review: 'Independent Review',
  manual: 'Manual Confirmation',
};

export function verificationMethodLabel(kind: VerificationKind, locale?: Locale): string {
  return tr(verificationMethodLabels[kind], verificationMethodLabelsEn[kind], locale);
}

/** Validates custom developer model ID per R6.17 (1-128 chars, [A-Za-z0-9._:@/-], no leading '-'). */
export function validateModelId(raw: string, locale?: Locale): string | null {
  const value = raw.trim();
  if (!value) return tr('请输入模型 ID', 'Please enter a model ID', locale);
  if (value.length > 128)
    return tr('模型 ID 长度不能超过 128 个字符', 'Model ID must be at most 128 characters', locale);
  if (value.startsWith('-'))
    return tr('模型 ID 不能以连字符 "-" 开头', 'Model ID cannot start with "-"', locale);
  if (!/^[A-Za-z0-9._:@/-]+$/.test(value))
    return tr(
      '模型 ID 仅允许字母、数字和 . _ : @ / -，不能含空白或控制字符',
      'Model ID may only contain letters, digits, and . _ : @ / - (no whitespace or control chars)',
      locale,
    );
  return null;
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  text: string;
}

function toPolicyText(input: Record<string, unknown> | string | null | undefined): string | null {
  if (!input) return null;
  if (typeof input === 'string') return input;
  return JSON.stringify(input, null, 2);
}

/**
 * Computes a line-level diff between two policy snapshots when the server does not
 * provide a precomputed unified diff string.
 */
export function computePolicyDiffLines(
  trustedPolicy: Record<string, unknown> | string | null | undefined,
  currentPolicy: Record<string, unknown> | string | null | undefined,
  precomputedDiff?: string | null,
): DiffLine[] {
  if (precomputedDiff && precomputedDiff.trim()) {
    return precomputedDiff.split('\n').map((line) => {
      if (line.startsWith('+') && !line.startsWith('+++'))
        return { kind: 'add', text: line.slice(1) };
      if (line.startsWith('-') && !line.startsWith('---'))
        return { kind: 'del', text: line.slice(1) };
      return { kind: 'ctx', text: line };
    });
  }
  const trustedText = toPolicyText(trustedPolicy);
  const currentText = toPolicyText(currentPolicy);
  const a = (trustedText ?? '').split('\n');
  const b = (currentText ?? '').split('\n');
  if (!trustedText && currentText) return b.map((text) => ({ kind: 'add', text }));
  if (trustedText && !currentText) return a.map((text) => ({ kind: 'del', text }));
  if (!trustedText && !currentText) return [];
  const result: DiffLine[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const left = a[i];
    const right = b[i];
    if (left === right) {
      if (left !== undefined) result.push({ kind: 'ctx', text: left });
    } else {
      if (left !== undefined) result.push({ kind: 'del', text: left });
      if (right !== undefined) result.push({ kind: 'add', text: right });
    }
  }
  return result;
}

export function shortHash(hash: string | null | undefined, locale?: Locale): string {
  if (!hash) return tr('未信任', 'Untrusted', locale);
  return hash.length > 12 ? hash.slice(0, 12) : hash;
}
