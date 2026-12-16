import type { ReportGate, ReviewerIndependence } from '../types';

export const INDEPENDENCE_LABELS: Record<'L0' | ReviewerIndependence, [string, string]> = {
  L0: ['L0 · 同源审查', 'L0 · Same-origin review'],
  L1: ['L1 · 独立会话', 'L1 · Separate session'],
  L2: ['L2 · 不同工具', 'L2 · Different tool'],
  L3: ['L3 · 异构模型族', 'L3 · Different model family'],
};

export const gateLevels: Record<ReportGate['gateLevel'], [string, string]> = {
  GATE_1_BOUNDARY: ['边界与防作弊', 'Scope and integrity'],
  GATE_2_SEMANTIC: ['语义与契约', 'Semantics and contract'],
  GATE_3_SANDBOX_TEST: ['沙箱测试', 'Sandbox tests'],
};

export const gateStatuses: Record<ReportGate['status'], [string, string]> = {
  PASS: ['通过', 'Passed'],
  FAIL: ['未通过', 'Failed'],
  WARN: ['有警告', 'Warning'],
  ESCALATE: ['需裁决', 'Decision needed'],
  WAIVED: ['有豁免', 'Waived'],
  ERROR: ['执行出错', 'Error'],
  SKIPPED: ['已跳过', 'Skipped'],
  MISSING: ['缺少证据', 'Missing evidence'],
  BASELINE: ['已接受的失败', 'Accepted failures'],
  FLAKY: ['重跑有波动', 'Flaky'],
};

const gateNames: Record<string, [string, string]> = {
  'gate1.scope_boundary': ['改动范围', 'Change scope'],
  'gate1.change_inventory': ['改动归属', 'Change attribution'],
  'gate1.secrets': ['密钥泄漏', 'Leaked secrets'],
  'gate1.security_downgrade': ['安全保护降级', 'Security downgrade'],
  'gate1.protected_paths': ['受保护文件', 'Protected paths'],
  'gate1.supply_chain': ['依赖安全', 'Supply chain'],
  'gate1.new_dependencies': ['新增依赖', 'New dependencies'],
  'gate1.sensitive_capabilities': ['敏感能力', 'Sensitive capabilities'],
  'gate1.immutable_eval_paths': ['验收文件保护', 'Evaluation file protection'],
  'gate1.mock_in_src': ['生产代码中的模拟实现', 'Mocks in source'],
  'gate1.anti_sabotage': ['防止绕过检查', 'Check integrity'],
  'gate1.check_definition_drift': ['检查定义变化', 'Check definition drift'],
  'gate1.compatibility': ['兼容性', 'Compatibility'],
  'gate1.budget_exceeded': ['边界检查预算', 'Scope check budget'],
  'gate2.budget_exceeded': ['语义检查预算', 'Semantic check budget'],
  'gate1.review_size': ['审查规模', 'Review size'],
  'gate2.diff_hygiene': ['差异规范', 'Diff hygiene'],
  'gate2.semantic': ['行为一致性', 'Semantic checks'],
  'gate2.hardcode_proxy': ['硬编码风险', 'Hardcoding risk'],
  'gate3.blind': ['盲测', 'Blind checks'],
  'gate3.acceptance_quality': ['验收质量', 'Test quality'],
};

export function ruleLabel(ruleId: string): [string, string] {
  if (ruleId.startsWith('gate3.blind:')) return ['盲测', 'Blind check'];
  const id = ruleId.replace(/^gate3[.]check:/, '');
  return Object.hasOwn(gateNames, ruleId) ? gateNames[ruleId] : [id, id];
}
