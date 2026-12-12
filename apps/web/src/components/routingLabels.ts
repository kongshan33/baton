import { tr } from '../i18n';
import type { QueueWait } from '../types';

const waiting: Record<QueueWait['reason'], [string, string]> = {
  no_slot: [
    '合格的 Agent 正忙，槽位释放后自动继续。',
    'Qualified agents are busy. Work resumes when a slot opens.',
  ],
  workspace_busy: [
    '工作区占用中，释放后自动继续。',
    'The workspace is busy. Work resumes when it is released.',
  ],
  project_max_parallel: [
    '项目并行任务已满，有空位后自动继续。',
    'Project concurrency limit reached. Work resumes when capacity is available.',
  ],
  scope_overlap: [
    '任务范围重叠，相关任务释放范围后自动继续。',
    'Scopes overlap. Work resumes after the related tasks release these paths.',
  ],
  waiting_merge: ['等待前序任务合并。', 'Waiting for a predecessor to merge.'],
  predecessor_terminated: [
    '前序任务已终止，请检查依赖。',
    'Predecessor terminated. Check the dependency.',
  ],
  project_inactive: ['项目尚未启用。', 'Project is inactive.'],
  repo_unavailable: [
    '仓库不可用，请检查项目路径。',
    'Repository unavailable. Check the project path.',
  ],
  no_eligible: ['没有合格的 Agent。', 'No qualified agent.'],
  quota_limited: ['可用 Agent 的额度已用完。', 'Qualified agents have reached their quota.'],
};

export function waitLabel(wait: QueueWait) {
  return tr(...waiting[wait.reason]);
}

const exclusions: Record<string, [string, string]> = {
  role_unverified: ['角色未通过认证', 'Role unverified'],
  quota_limited: ['额度受限', 'Quota limited'],
  no_slot: ['槽位已满', 'All slots occupied'],
  author_session: ['作者会话', 'Author session'],
  failed_this_attempt: ['本轮执行失败', 'Failed this attempt'],
  same_harness: ['与写入者或首审使用相同工具', 'Same tool as a writer or first reviewer'],
  below_min_independence: ['独立性不足', 'Below independence threshold'],
  model_family: ['模型族不符合要求', 'Model family excluded'],
  pinned_role: ['本轮需由原执行者继续', 'Original agent required'],
  identity_changed: ['执行环境指纹已变化', 'Fingerprint changed'],
  offline: ['离线', 'Offline'],
  auth_failed: ['登录失效', 'Authentication failed'],
  cleanup_unconfirmed: ['尚未确认停写', 'Stop unconfirmed'],
};
export function rejectionLabel(candidate: { rejected?: string[]; missing?: string[] }) {
  return [
    ...(candidate.rejected ?? []).map((code) =>
      Object.hasOwn(exclusions, code) ? tr(...exclusions[code]) : code,
    ),
    ...(candidate.missing ?? []),
  ].join(' · ');
}
