import { tr, type Locale } from './i18n';
import type { NeedsYouItem, Phase, ProjectView, Status, TodayTask, TodayView } from './types';
export const phases: Record<string, string> = {
  PLAN: '整理契约',
  AUTHOR_TESTS: '先红测试',
  IMPLEMENT: '开发',
  REPAIR: '修复',
  VERIFY: '运行检查',
  REVIEW: '独立审查',
  FINALIZE: '最终门禁',
};
const phasesEn: Record<string, string> = {
  PLAN: 'Drafting contract',
  AUTHOR_TESTS: 'Red tests',
  IMPLEMENT: 'Implementing',
  REPAIR: 'Repairing',
  VERIFY: 'Running checks',
  REVIEW: 'Independent review',
  FINALIZE: 'Final gate',
};
export function phaseLabel(phase: string, locale?: Locale): string {
  return tr(phases[phase] ?? phase, phasesEn[phase] ?? phase, locale);
}
export const states: Record<string, string> = {
  DRAFT: '草稿待确认',
  QUEUED: '排队中',
  RUNNING: '进行中',
  WAITING_INPUT: '等待处理',
  PAUSED: '已暂停',
  RECOVERING: '恢复中',
};
const statesEn: Record<string, string> = {
  DRAFT: 'Draft pending confirmation',
  QUEUED: 'Queued',
  RUNNING: 'Running',
  WAITING_INPUT: 'Waiting for input',
  PAUSED: 'Paused',
  RECOVERING: 'Recovering',
};
export function stateLabel(status: string, locale?: Locale): string {
  return tr(states[status] ?? status, statesEn[status] ?? status, locale);
}
export const steps: Phase[] = ['PLAN', 'IMPLEMENT', 'VERIFY', 'REVIEW', 'FINALIZE'];
export type Dot = 'done' | 'cur' | 'need' | '';
export interface Row {
  task: TodayTask;
  /** Open question text, when the task is waiting for an answer. */
  question: string | null;
  description: string;
  minutes: number;
  /** True when an open question is attached to the task (drawn in the warning colour). */
  warn: boolean;
  /** Dot state for each displayed step; `lines[i]` is true when the line before dot i is done. */
  dots: Dot[];
  lines: boolean[];
}
export function deriveRows(data: TodayView, locale?: Locale): Row[] {
  return data.tasks.map((task) => {
    const requests = data.requests.filter((r) => r.taskId === task.id);
    const question = requests[0]?.question ?? null;
    const phases: Phase[] =
      task.phase === 'AUTHOR_TESTS' ? ['PLAN', 'AUTHOR_TESTS', ...steps.slice(1)] : steps;
    const step = phases.indexOf(task.phase === 'REPAIR' ? 'IMPLEMENT' : task.phase);
    const waiting = requests.length > 0 || task.status === 'WAITING_INPUT';
    return {
      task,
      question,
      warn: requests.length > 0,
      minutes: Math.floor(task.spentMs / 60000),
      description: [phaseLabel(task.phase, locale), stateLabel(task.status, locale), question]
        .filter(Boolean)
        .join(' · '),
      dots: phases.map((_, i) =>
        i < step
          ? 'done'
          : i !== step
            ? ''
            : waiting
              ? 'need'
              : task.status === 'RUNNING'
                ? 'cur'
                : '',
      ),
      lines: phases.map((_, i) => i <= step),
    };
  });
}
export type Mood = 'need' | 'work' | 'idle';
export function mood(needCount: number, data: TodayView): Mood {
  if (needCount) return 'need';
  return data.tasks.some(
    (t) => t.status === 'RUNNING' && !data.requests.some((r) => r.taskId === t.id),
  )
    ? 'work'
    : 'idle';
}
export const moodLabel: Record<Mood, string> = { need: '需要你', work: '正在推进', idle: '空闲' };
const moodLabelEn: Record<Mood, string> = { need: 'Needs you', work: 'Working', idle: 'Idle' };
export function getMoodLabel(m: Mood, locale?: Locale): string {
  return tr(moodLabel[m], moodLabelEn[m], locale);
}
export function greeting(hour: number, locale?: Locale) {
  const zhPart = hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const enPart = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return tr(
    zhPart + '，今天交给 Baton 什么？',
    enPart + ', what can Baton help with today?',
    locale,
  );
}
export function allTasksUrl(projectId: string) {
  return '/?' + new URLSearchParams({ project: projectId, allTasks: '1' });
}
export function taskUrl(projectId: string, task: { id: string; status?: Status | string }) {
  const params = new URLSearchParams({ project: projectId });
  if (task.status === 'DRAFT') {
    params.set('draft', task.id);
  } else if (task.status === 'DONE' || task.status === 'FAILED' || task.status === 'CANCELLED') {
    params.set('report', task.id);
  } else {
    params.set('running', task.id);
  }
  return '/?' + params;
}
/** The card to show: the first not deferred, else the longest-deferred one. */
export function currentNeed<T extends { itemId: string }>(needs: readonly T[], deferred: string[]) {
  return (
    needs.find((n) => !deferred.includes(n.itemId)) ?? needs.find((n) => n.itemId === deferred[0])
  );
}
/**
 * The project to show (R23.11): the one named in the address (links from notices and other
 * projects), else the last one selected on the service, else the earliest added. The service lists
 * projects in the order they were added.
 */
export function chooseProject<P extends Pick<ProjectView, 'id' | 'lastSelected'>>(
  projects: P[],
  wanted: string | null,
): P | undefined {
  return (
    projects.find((p) => p.id === wanted) ?? projects.find((p) => p.lastSelected) ?? projects[0]
  );
}
/** One line per project in the switcher: name, then in-progress and "needs you" counts. */
export function projectLabel(p: ProjectView, locale?: Locale) {
  const parts = [p.name];
  if (p.lifecycle === 'importing') parts.push(tr('导入中', 'Importing', locale));
  if (p.lifecycle === 'removing') parts.push(tr('移除中', 'Removing', locale));
  if (p.repoStatus === 'unavailable') parts.push(tr('仓库不可用', 'Repo unavailable', locale));
  if (p.inProgressCount) parts.push(tr('进行中 ', 'Running ', locale) + p.inProgressCount);
  if (p.needsYouCount) parts.push(tr('需要你 ', 'Needs you ', locale) + p.needsYouCount);
  return parts.join(' · ');
}
export const needKinds: Record<string, string> = {
  policy_change: '策略变更',
  conflict: '合并冲突',
  waiting_clean_worktree: '工作区待清理',
  signing_wait: '等待签名',
  message_wait: '提交信息待确认',
  push_failed: '推送失败',
  push_unknown: '推送结果未知',
  merge_blocked: '合并受阻',
  local_sync_pending: '本地待同步',
  check_trial_baseline_fail: '检查基线失败',
  check_trial_timeout: '检查超时',
  review_split: '待确认拆分',
  question: '待答复',
  open_question: '待确认',
  human_acceptance: '待验收',
  waiting_input: '待处理',
  repo_unavailable: '仓库不可用',
  delivery_stream: '转发中断',
  green_sample: '全绿抽检',
  check_set_proposal: '检查待确认',
  dependency_cache_proposal: '依赖缓存',
};
const needKindsEn: Record<string, string> = {
  policy_change: 'Policy change',
  conflict: 'Merge conflict',
  waiting_clean_worktree: 'Worktree needs attention',
  signing_wait: 'Signature needed',
  message_wait: 'Commit message needed',
  push_failed: 'Push failed',
  push_unknown: 'Push outcome unknown',
  merge_blocked: 'Merge blocked',
  local_sync_pending: 'Local sync pending',
  check_trial_baseline_fail: 'Baseline check failed',
  check_trial_timeout: 'Check timed out',
  review_split: 'Split requested',
  question: 'Question',
  open_question: 'Open Question',
  human_acceptance: 'Acceptance',
  waiting_input: 'Action Needed',
  repo_unavailable: 'Repo Unavailable',
  delivery_stream: 'Stream interrupted',
  green_sample: 'Random audit',
  check_set_proposal: 'Checks Proposal',
  dependency_cache_proposal: 'Dependency Cache',
};
export function needKindLabel(kind: string, locale?: Locale): string {
  return tr(needKinds[kind] ?? kind, needKindsEn[kind] ?? kind, locale);
}
/**
 * Where a "needs you" item opens. Task items open the in-page DraftView, ReportView, or
 * RunningView; others follow the service link when it is a same-origin path (e.g. SettingsView).
 */
type NeedTarget = Pick<NeedsYouItem, 'projectId' | 'taskId' | 'kind' | 'link'>;
export function needHref(
  item: NeedTarget & Partial<Pick<NeedsYouItem, 'itemId' | 'retry' | 'createdAt' | 'requestId'>>,
) {
  const target = needTarget(item);
  if (!item.itemId) return target;
  const url = new URL(target, 'https://baton.invalid');
  if (url.origin !== 'https://baton.invalid')
    return '/?' + new URLSearchParams({ project: item.projectId });
  url.searchParams.set('project', item.projectId);
  url.searchParams.set('itemId', item.itemId);
  url.searchParams.set('needKind', item.kind);
  if (item.kind === 'merge_blocked' && item.taskId) url.searchParams.set('needTask', item.taskId);
  if (item.createdAt != null) url.searchParams.set('needAt', String(item.createdAt));
  if (item.requestId) url.searchParams.set('requestId', item.requestId);
  if (item.retry) {
    url.searchParams.set('requestId', item.retry.requestId);
    url.searchParams.set('decisionId', item.retry.decisionId);
  }
  return url.pathname + url.search + url.hash;
}
function needTarget(item: NeedTarget) {
  const merge = /[?&]view=merge(&|$)/.test(item.link);
  if (item.taskId && !merge) {
    const params = new URLSearchParams({ project: item.projectId });
    if (
      item.kind === 'open_question' ||
      item.kind === '草稿' ||
      item.kind === 'Draft' ||
      /[?&]draft=/.test(item.link)
    ) {
      params.set('draft', item.taskId);
    } else if (item.kind === 'human_acceptance' || /[?&]report=/.test(item.link)) {
      params.set('report', item.taskId);
    } else {
      params.set('running', item.taskId);
    }
    return '/?' + params;
  }
  if (item.link.startsWith('/') && !item.link.startsWith('//')) return item.link;
  return '/?' + new URLSearchParams({ project: item.projectId });
}
