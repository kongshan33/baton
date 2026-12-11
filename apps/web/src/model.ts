import { tr, type Locale } from './i18n';
import type { NeedsYouItem, Phase, ProjectView, Status, TodayTask, TodayView } from './types';
export const phases: Record<string, string> = {
  PLAN: '整理契约',
  IMPLEMENT: '开发',
  REPAIR: '修复',
  VERIFY: '运行检查',
  REVIEW: '独立审查',
  FINALIZE: '最终门禁',
};
const phasesEn: Record<string, string> = {
  PLAN: 'Drafting contract',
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
export interface Need {
  id: string;
  task: TodayTask;
  kind: string;
  text: string;
}
export type Dot = 'done' | 'cur' | 'need' | '';
export interface Row {
  task: TodayTask;
  /** Open question text, when the task is waiting for an answer. */
  question: string | null;
  description: string;
  minutes: number;
  /** True when an open question is attached to the task (drawn in the warning colour). */
  warn: boolean;
  /** Dot state for each of the five steps; `lines[i]` is true when the line before dot i is done. */
  dots: Dot[];
  lines: boolean[];
}
/** One card per open question; a draft or a waiting task without a question gets a generic card. */
export function deriveNeeds(data: TodayView, locale?: Locale): Need[] {
  const open = new Map<string, TodayView['requests']>();
  for (const r of data.requests) open.set(r.taskId, [...(open.get(r.taskId) ?? []), r]);
  const needs: Need[] = [];
  for (const task of data.tasks) {
    const requests = open.get(task.id) ?? [];
    for (const r of requests)
      needs.push({ task, id: r.id, kind: tr('待答复', 'Question', locale), text: r.question });
    if (!requests.length && (task.status === 'DRAFT' || task.status === 'WAITING_INPUT'))
      needs.push({
        task,
        id: task.id,
        kind:
          task.status === 'DRAFT'
            ? tr('草稿', 'Draft', locale)
            : tr('待处理', 'Action Needed', locale),
        text:
          task.error ||
          (task.status === 'DRAFT'
            ? tr(
                '请查看任务范围和验收条件，确认后启动。',
                'Review the task scope and acceptance criteria, then confirm to start.',
                locale,
              )
            : tr(
                '请查看任务详情，确认是否继续推进。',
                'Review the task details and confirm whether to proceed.',
                locale,
              )),
      });
  }
  return needs;
}
export function deriveRows(data: TodayView, locale?: Locale): Row[] {
  return data.tasks.map((task) => {
    const requests = data.requests.filter((r) => r.taskId === task.id);
    const question = requests[0]?.question ?? null;
    const step = steps.indexOf(task.phase === 'REPAIR' ? 'IMPLEMENT' : task.phase);
    const waiting = requests.length > 0 || task.status === 'WAITING_INPUT';
    return {
      task,
      question,
      warn: requests.length > 0,
      minutes: Math.floor(task.spentMs / 60000),
      description: [phaseLabel(task.phase, locale), stateLabel(task.status, locale), question]
        .filter(Boolean)
        .join(' · '),
      dots: steps.map((_, i) =>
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
      lines: steps.map((_, i) => i <= step),
    };
  });
}
export type Mood = 'need' | 'work' | 'idle';
const working: Status[] = ['RUNNING', 'QUEUED', 'RECOVERING'];
export function mood(needs: Need[], data: TodayView): Mood {
  if (needs.length) return 'need';
  return data.tasks.some((t) => working.includes(t.status)) ? 'work' : 'idle';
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
export function currentNeed(needs: Need[], deferred: string[]) {
  return needs.find((n) => !deferred.includes(n.id)) ?? needs.find((n) => n.id === deferred[0]);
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
export function needHref(item: Pick<NeedsYouItem, 'projectId' | 'taskId' | 'kind' | 'link'>) {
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
/** Turns the current project's derived needs into the cross-project item shape. */
export function localNeedItems(
  needs: Need[],
  project: Pick<ProjectView, 'id' | 'name'>,
  locale?: Locale,
) {
  return needs.map((n): NeedsYouItem => {
    const link = taskUrl(project.id, {
      id: n.task.id,
      status: n.kind === '草稿' || n.kind === 'Draft' ? 'DRAFT' : n.task.status,
    });
    return {
      itemId: n.id,
      projectId: project.id,
      projectName: project.name,
      taskId: n.task.id,
      kind: n.kind,
      summary: n.task.goal + tr('：', ': ', locale) + n.text,
      noticeSummary: n.text,
      createdAt: 0,
      link,
    };
  });
}
