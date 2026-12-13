import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import { scan } from '../domain/secrets.js';
import {
  Conflict,
  terminal,
  type Effect,
  type InputRequest,
  type MergeBlock,
  type Notice,
  type Policy,
  type Receipt,
  type Task,
} from '../domain/types.js';
import { expiredNeedTarget, inboxItems, isMergeBlockNeed, needTarget } from './needs-you.js';
import { allNeedsYou, formatNoticeSummary, readProjectRow } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { todayControl } from '../store/today-views.js';
import { hasProjectAccess } from './auth.js';
import { redact } from './redact.js';
import { identityOf } from './permissions.js';
import { reportTarget, type TodayNoticeProvider } from './today-shared.js';
import { ApiError, type Principal, type TodayNoticeTarget } from './types.js';

export type NotificationCategory = 'needs_you' | 'completed' | 'failed' | 'info';
export type NotificationChannel = 'in_app' | 'desktop';
export type NoticeDeliveryState = 'pending' | 'sent' | 'failed' | 'unknown' | 'suppressed';

export type ChannelFlags = Record<NotificationChannel, boolean>;
export type NotificationRuleMatrix = Record<NotificationCategory, ChannelFlags>;

export const NOTICE_RECEIPT_TIMEOUT_MS = 30_000;

export const DEFAULT_NOTIFICATION_RULES: NotificationRuleMatrix = {
  needs_you: { in_app: true, desktop: true },
  completed: { in_app: true, desktop: false },
  failed: { in_app: true, desktop: true },
  info: { in_app: true, desktop: false },
};

const CATEGORIES: NotificationCategory[] = ['needs_you', 'completed', 'failed', 'info'];
const CHANNELS: NotificationChannel[] = ['in_app', 'desktop'];

const NEEDS_YOU_EVENT_KINDS = new Set([
  'input.requested',
  'scope_violation',
  'merge_conflict',
  'merge_waiting_clean_worktree',
  'merge_blocked',
  'commit_message.wait',
  'circuit_broken',
  'predecessor_terminated',
  'acceptance.required',
  'project.repo_unavailable',
]);

interface OriginalTarget {
  /** Undefined on pre-A3 rows. Never replace a missing binding with the latest result. */
  result?: TodayNoticeTarget;
  requestPath?: string;
}

export interface NoticeRecord extends Notice, OriginalTarget {
  projectId: string;
  category: NotificationCategory;
  channel: NotificationChannel;
  sourceEventId: string;
  summary: string;
  todoId: string | null;
  expectedTaskVersion: number | null;
  createdAt: number;
}

export interface NoticeDeliveryDoc extends OriginalTarget {
  noticeId: string;
  channel: NotificationChannel;
  taskId: string;
  projectId: string;
  category: NotificationCategory;
  sourceEventId: string;
  summary: string;
  todoId: string | null;
  expectedTaskVersion: number | null;
  state: NoticeDeliveryState;
  sentAt: number | null;
  receipt: Receipt | null;
  error: string | null;
  suppressedReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NotifyEventInput {
  sourceEventId: string;
  eventKind: string;
  category?: NotificationCategory;
  projectId: string;
  projectName: string;
  taskId: string;
  summary: string;
  todoId?: string | null;
  taskVersion?: number | null;
  now?: number;
}

export type ChannelSendResult =
  | { ok: true; receipt: Receipt }
  | { ok: false; timeout: true }
  | { ok: false; timeout?: false; error: string };

export type ChannelSender = (delivery: NoticeDeliveryDoc) => ChannelSendResult;

export interface DesktopNoticePayload {
  noticeId: string;
  channel: 'desktop';
  category: NotificationCategory;
  title: string;
  body: string;
  projectId: string;
  taskId: string;
  itemId: string;
  target: string;
}

export interface ReceiptInput {
  status: 'sent' | 'failed' | 'unknown';
  error?: string | null;
  receipt?: Receipt | null;
}

/** Node title for system notifications (R31.16). */
export function notificationTitle(category: NotificationCategory): string {
  switch (category) {
    case 'needs_you':
      return tr('需要你', 'Needs you');
    case 'completed':
      return tr('已完成', 'Completed');
    case 'failed':
      return tr('执行失败', 'Failed');
    case 'info':
      return tr('通知', 'Notice');
  }
}

/**
 * Strips secrets/tokens, code blocks, diff hunks, and newlines so system notifications only carry
 * a single concise conclusion sentence (R31.16).
 */
export function sanitizeNotificationBody(text: string, maxLen = 160): string {
  let s = redact(String(text ?? ''));
  // Remove fenced code blocks completely
  s = s.replace(/```[\s\S]*?```/g, ' ');
  // Remove inline backtick code snippets that look like commands/code
  s = s.replace(/`[^`]{16,}`/g, ' ');
  // Remove git diff headers / hunk markers and +/- diff lines
  s = s
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/^(diff --git|index [0-9a-f]+\.\.[0-9a-f]+|--- |(\+\+\+ )|@@ )/.test(trimmed)) {
        return false;
      }
      if (/^[+-]{1}\s*\S/.test(line) && !trimmed.startsWith('- ')) return false;
      return true;
    })
    .join(' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) s = s.slice(0, maxLen - 1).trimEnd() + '…';
  return s;
}

function mergeNoticeItem(
  store: Store,
  { projectId, taskId, todoId }: Pick<NotifyEventInput, 'projectId' | 'taskId' | 'todoId'>,
) {
  if (!todoId?.startsWith('merge:')) return;
  const item = allNeedsYou(store, { projectId, taskIds: [taskId] }).find(
    (n) => n.projectId === projectId && n.taskId === taskId && n.itemId === todoId,
  );
  return item && isMergeBlockNeed(item) ? item : undefined;
}

function canReadNotice(p: Principal, notice: Pick<NoticeDeliveryDoc, 'projectId' | 'taskId'>) {
  return hasProjectAccess(p, notice.projectId) && (!p.taskIds || p.taskIds.includes(notice.taskId));
}

function canReadDesktop(p: Principal, d: Pick<NoticeDeliveryDoc, 'projectId' | 'taskId'>) {
  return (
    p.role === 'owner' &&
    identityOf(p) === 'user' &&
    (p.channelClass ?? 'local') === 'local' &&
    canReadNotice(p, d)
  );
}

function safeProjectName(projectName: string) {
  const name =
    !scan(projectName).length && !/[/\\`\r\n]/.test(projectName)
      ? sanitizeNotificationBody(projectName, 60)
      : '';
  return name || tr('项目', 'Project');
}

// Keep the task goal, Git output, original ref and any operation details off the lock screen.
function mergeNoticeSummary(projectName: string, reason: MergeBlock['reason']) {
  const reasons = {
    target_missing: tr(
      '合并暂停，原目标分支不存在',
      'Merge paused. Original target branch missing.',
    ),
    identity_missing: tr(
      '合并暂停，Git 提交身份缺失',
      'Merge paused. Git commit identity missing.',
    ),
    verification_unavailable: tr(
      '合并暂停，暂时无法核实合并条件',
      'Merge paused. Unable to verify merge conditions.',
    ),
  };
  return formatNoticeSummary(safeProjectName(projectName), reasons[reason]);
}

type NoticeSource = Pick<NotifyEventInput, 'projectId' | 'taskId' | 'sourceEventId'>;

// The provider owns the original event and evidence checks. Rebuild the path from
// the typed fields so that no callback, extra parameter or foreign object survives.
function resultForEvent(
  store: Store,
  source: NoticeSource,
  provider: TodayNoticeProvider | undefined,
  now: number,
): TodayNoticeTarget | null {
  const { projectId, taskId, sourceEventId } = source;
  const task = store.get<Task>('tasks', taskId);
  if (
    !provider ||
    !task ||
    task.projectId !== projectId ||
    task.status !== 'DONE' ||
    readProjectRow(store, projectId)?.lifecycle !== 'active'
  )
    return null;
  const result = provider(store, { projectId, taskId, sourceEventId }, now);
  if (
    !result ||
    result.kind !== 'candidate' ||
    result.projectId !== projectId ||
    result.taskId !== taskId ||
    !result.itemId ||
    result.itemId.length > 512 ||
    !/^[a-f0-9]{64}$/.test(result.resultVersion) ||
    !/^[a-f0-9]{64}$/.test(result.reportVersion)
  )
    return null;
  const { itemId, resultVersion, reportVersion } = result;
  const path = reportTarget({
    projectId,
    taskId,
    candidateId: itemId,
    specVersion: task.specVersion,
    resultVersion,
    reportVersion,
  });
  if (result.path !== path) return null;
  return { kind: 'candidate', projectId, taskId, itemId, resultVersion, reportVersion, path };
}

function resultKey(projectId: string, taskId: string, version: string) {
  return 'notice:result:' + hash(JSON.stringify([projectId, taskId, version]));
}

function sameResult(saved: TodayNoticeTarget, current: TodayNoticeTarget | null) {
  return (
    !!current &&
    saved.kind === current.kind &&
    saved.projectId === current.projectId &&
    saved.taskId === current.taskId &&
    saved.itemId === current.itemId &&
    saved.resultVersion === current.resultVersion &&
    saved.reportVersion === current.reportVersion &&
    saved.path === current.path
  );
}

/** Resolves a safe same-origin target path for clicking a notice (R31.17, R23.8). */
export function resolveNoticeTarget(
  store: Store,
  delivery: Pick<NoticeDeliveryDoc, 'projectId' | 'taskId' | 'todoId' | 'category'> &
    Partial<Pick<NoticeDeliveryDoc, 'sourceEventId'>> &
    OriginalTarget,
  provider?: TodayNoticeProvider,
  now = Date.now(),
): { itemId: string; projectId: string; taskId: string; target: string } {
  const { projectId, taskId, result, sourceEventId } = delivery;
  if (result || delivery.category === 'completed') {
    const itemId = result?.itemId ?? taskId;
    const current =
      result && sourceEventId
        ? resultForEvent(store, { projectId, taskId, sourceEventId }, provider, now)
        : null;
    const target =
      result && sameResult(result, current) ? result.path : expiredNeedTarget(projectId, itemId);
    return { projectId, taskId, itemId, target };
  }
  if (delivery.category === 'needs_you') {
    if (delivery.todoId?.startsWith('merge:')) {
      const item = mergeNoticeItem(store, delivery);
      const { projectId, taskId, todoId: itemId } = delivery;
      return {
        projectId,
        taskId,
        itemId,
        target: item ? needTarget(item) : expiredNeedTarget(projectId, itemId),
      };
    }
    const item = inboxItems(store, {
      projectId: delivery.projectId,
      taskIds: [delivery.taskId],
    }).find(
      (n) =>
        n.kind !== 'merge_blocked' &&
        n.taskId === delivery.taskId &&
        (delivery.todoId ? n.requestId === delivery.todoId : !n.requestId),
    );
    if (delivery.requestPath && (!item || needTarget(item) !== delivery.requestPath)) {
      const itemId = new URLSearchParams(delivery.requestPath.slice(2)).get('itemId') || taskId;
      return { projectId, taskId, itemId, target: expiredNeedTarget(projectId, itemId) };
    }
    if (item)
      return {
        itemId: item.itemId,
        projectId: item.projectId,
        taskId: delivery.taskId,
        target: needTarget(item),
      };
  }
  const itemId = delivery.todoId || delivery.taskId;
  const params = new URLSearchParams({ project: delivery.projectId });
  const task = store.get<Task>('tasks', delivery.taskId);
  if (task) {
    if (task.status === 'DRAFT') {
      params.set('draft', task.id);
    } else if (task.status === 'DONE' || task.status === 'FAILED' || task.status === 'CANCELLED') {
      params.set('report', task.id);
    } else {
      params.set('running', task.id);
    }
  } else if (delivery.taskId) {
    params.set('running', delivery.taskId);
  }
  return {
    itemId,
    projectId: delivery.projectId,
    taskId: delivery.taskId,
    target: '/?' + params.toString(),
  };
}

/** Deterministic notice_id: sha256(source_event_id + ':' + channel) (R14.2, Property 40). */
export function computeNoticeId(sourceEventId: string, channel: NotificationChannel): string {
  return hash(`${sourceEventId}:${channel}`);
}

/** Infers notification category from event kind. */
export function classifyEventCategory(eventKind: string): NotificationCategory {
  if (NEEDS_YOU_EVENT_KINDS.has(eventKind)) return 'needs_you';
  if (eventKind === 'task.completed' || eventKind === 'task.done' || eventKind === 'merge.merged')
    return 'completed';
  if (eventKind === 'task.failed' || eventKind === 'merge.failed' || eventKind === 'push.failed') {
    return 'failed';
  }
  return 'info';
}

/** Reads the current notification rule matrix, enforcing `needs_you.in_app = true` (R14.7). */
export function getNotificationRules(store: Store): NotificationRuleMatrix {
  const matrix: NotificationRuleMatrix = {
    needs_you: { ...DEFAULT_NOTIFICATION_RULES.needs_you },
    completed: { ...DEFAULT_NOTIFICATION_RULES.completed },
    failed: { ...DEFAULT_NOTIFICATION_RULES.failed },
    info: { ...DEFAULT_NOTIFICATION_RULES.info },
  };
  const rows = store.db.prepare('SELECT id, doc FROM notification_rules').all() as {
    id: string;
    doc: string;
  }[];
  for (const row of rows) {
    if (!CATEGORIES.includes(row.id as NotificationCategory)) continue;
    const cat = row.id as NotificationCategory;
    const parsed = JSON.parse(String(row.doc)) as Partial<ChannelFlags>;
    for (const ch of CHANNELS) {
      if (typeof parsed[ch] === 'boolean') matrix[cat][ch] = parsed[ch]!;
    }
  }
  matrix.needs_you.in_app = true;
  return matrix;
}

/**
 * Updates notification rules for one category. Rejects disabling `in_app` on `needs_you`
 * (R14.7, Property 40).
 */
export function setNotificationRule(
  store: Store,
  category: NotificationCategory,
  channels: Partial<ChannelFlags>,
): NotificationRuleMatrix {
  if (!CATEGORIES.includes(category)) {
    throw new Conflict(`unknown notification category: ${category}`);
  }
  const current = getNotificationRules(store)[category];
  const next: ChannelFlags = {
    in_app: typeof channels.in_app === 'boolean' ? channels.in_app : current.in_app,
    desktop: typeof channels.desktop === 'boolean' ? channels.desktop : current.desktop,
  };
  if (category === 'needs_you' && !next.in_app) {
    throw new Conflict('needs_you category must keep in_app channel enabled');
  }
  store.tx(() => {
    store.sql(
      `INSERT INTO notification_rules(id, doc) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET doc = excluded.doc`,
      category,
      JSON.stringify(next),
    );
  });
  return getNotificationRules(store);
}

/** Checks whether a notice is stale before sending (R14.4, Property 40). */
export function checkStaleSuppression(
  store: Store,
  delivery: Pick<
    NoticeDeliveryDoc,
    'projectId' | 'taskId' | 'todoId' | 'expectedTaskVersion' | 'category'
  >,
): string | null {
  const task = store.get<Task>('tasks', delivery.taskId);
  if (!task) return 'task_missing';
  if (task.projectId !== delivery.projectId) return 'task_project_changed';
  if (delivery.expectedTaskVersion != null && task.version !== delivery.expectedTaskVersion) {
    return 'task_version_changed';
  }
  // The candidate is DONE while its queue entry still needs attention.
  if (delivery.category === 'needs_you' && delivery.todoId?.startsWith('merge:')) {
    return task.status === 'DONE' && mergeNoticeItem(store, delivery)
      ? null
      : 'merge_block_expired';
  }
  if (delivery.todoId) {
    const req = store.get<InputRequest>('requests', delivery.todoId);
    if (req && req.status !== 'open') {
      return `todo_${req.status}`;
    }
    const oq = store.db
      .prepare('SELECT state FROM open_questions WHERE id = ?')
      .get(delivery.todoId) as { state: string } | undefined;
    if (oq && oq.state !== 'open') {
      return `question_${oq.state}`;
    }
  }
  if (delivery.category === 'needs_you' && terminal.has(task.status)) {
    return 'task_terminal';
  }
  return null;
}

export class Notifier {
  constructor(
    readonly store: Store,
    readonly now: () => number = Date.now,
    readonly todayNotice?: TodayNoticeProvider,
  ) {}

  /**
   * I3 calls this for report notifications at both exchange and redemption.
   * The latter already has the approved path and can recover itemId from it.
   * A versioned path by itself is never proof that a notification was issued.
   */
  resolveResultNotice(
    p: Principal,
    input: {
      projectId: string;
      taskId: string;
      itemId?: string;
      target?: string;
      noticeId?: string;
    },
  ): string {
    const { projectId, taskId, target } = input;
    if (!canReadDesktop(p, input)) throw new ApiError(403, 'notice access denied');
    const task = this.store.get<Task>('tasks', taskId);
    if (task && task.projectId !== projectId) throw new ApiError(403, 'notice access denied');
    const params = new URLSearchParams(target?.slice(2));
    const itemId = input.itemId ?? params.get('candidate');
    const expired = expiredNeedTarget(projectId, taskId);
    const version = params.get('resultVersion');
    if (!task || !itemId || !version || !/^[a-f0-9]{64}$/.test(version)) return expired;
    const first = this.store.get<{ sourceEventId: string }>(
      'service_meta',
      resultKey(projectId, taskId, version),
    );
    if (!first) return expired;
    const id = computeNoticeId(first.sourceEventId, 'desktop');
    const d = this.store.get<NoticeRecord>('notices', id);
    if (
      !d?.result ||
      d.id !== id ||
      d.channel !== 'desktop' ||
      d.status === 'dropped' ||
      d.projectId !== projectId ||
      d.taskId !== taskId ||
      d.sourceEventId !== first.sourceEventId ||
      d.result.itemId !== itemId ||
      d.result.path !== target ||
      (input.noticeId !== undefined && input.noticeId !== id)
    )
      return expired;
    return resolveNoticeTarget(this.store, d, this.todayNotice, this.now()).target;
  }

  private stale(d: NoticeDeliveryDoc, now: number): string | null {
    const stale = checkStaleSuppression(this.store, d);
    if (stale) return stale;
    if (d.result && !sameResult(d.result, resultForEvent(this.store, d, this.todayNotice, now)))
      return 'result_expired';
    if (d.requestPath && resolveNoticeTarget(this.store, d).target !== d.requestPath)
      return 'request_expired';
    return null;
  }

  /**
   * Maps an event through NotificationRule into `notices`, per-channel `notice_deliveries`,
   * and a `notify` Effect. Idempotent on `(sourceEventId, channel)`.
   */
  notify(input: NotifyEventInput): NoticeDeliveryDoc[] {
    const merge = input.eventKind === 'merge_blocked' || input.todoId?.startsWith('merge:');
    const item = merge ? mergeNoticeItem(this.store, input) : undefined;
    if (merge && !item) return [];
    const completion = input.eventKind === 'task.completed' || input.eventKind === 'task.done';
    const category = item
      ? 'needs_you'
      : completion
        ? 'completed'
        : (input.category ?? classifyEventCategory(input.eventKind));
    const rules = getNotificationRules(this.store)[category];
    const enabledChannels = CHANNELS.filter((ch) => rules[ch]);
    const ts = input.now ?? this.now();

    return this.store.tx(() => {
      const task = this.store.get<Task>('tasks', input.taskId);
      const { projectId, taskId } = input;
      const result = completion ? resultForEvent(this.store, input, this.todayNotice, ts) : null;
      if (completion && !result) return [];
      const request =
        !item && category === 'needs_you' && input.todoId
          ? inboxItems(this.store, { projectId, taskIds: [taskId] }).find(
              (need) => need.taskId === taskId && need.requestId === input.todoId,
            )
          : undefined;
      const binding: OriginalTarget = result
        ? { result }
        : request
          ? { requestPath: needTarget(request) }
          : {};
      const summary = item
        ? mergeNoticeSummary(item.projectName, item.mergeBlock.reason)
        : formatNoticeSummary(
            safeProjectName(input.projectName),
            result
              ? tr(
                  '有一项结果等你验收，请在 Baton 查看证据。',
                  'A result is ready for review in Baton.',
                )
              : category === 'needs_you'
                ? tr('有一项请求需要你决定。', 'A request needs your decision.')
                : notificationTitle(category),
          );

      // Keep the real cursor for provider revalidation. A second cursor for the
      // same result/request reuses its first channel IDs, even after a restart.
      const key = result
        ? resultKey(projectId, taskId, result.resultVersion)
        : !item && category === 'needs_you' && input.todoId
          ? 'notice:request:' + hash(JSON.stringify([projectId, taskId, input.todoId]))
          : null;
      const first = key && this.store.get<{ sourceEventId: string }>('service_meta', key);
      const sourceEventId = item?.itemId ?? (first ? first.sourceEventId : input.sourceEventId);
      if (key && !first) {
        if (CHANNELS.some((ch) => this.store.get('notices', computeNoticeId(sourceEventId, ch))))
          return [];
        this.store.put('service_meta', key, { sourceEventId });
      }
      const taskVersion = input.taskVersion ?? task?.version ?? null;
      const policyVersion = this.store.get<Policy>('policies', input.projectId)?.version ?? 1;
      const specVersion = task?.specVersion ?? 1;
      const results: NoticeDeliveryDoc[] = [];
      // The in-app channel is mandatory. Enabling desktop later must not replay a past event.
      const replay =
        first || (item && this.store.get('notices', computeNoticeId(sourceEventId, 'in_app')));

      for (const channel of enabledChannels) {
        const noticeId = computeNoticeId(sourceEventId, channel);
        const existing = this.store.db
          .prepare('SELECT doc FROM notice_deliveries WHERE notice_id = ? AND channel = ?')
          .get(noticeId, channel) as { doc: string } | undefined;
        if (existing) {
          const d = JSON.parse(String(existing.doc)) as NoticeDeliveryDoc;
          if (d.projectId === projectId && d.taskId === taskId) results.push(d);
          continue;
        }
        if (replay) continue;

        const noticeRec: NoticeRecord = {
          ...binding,
          id: noticeId,
          taskId: input.taskId,
          projectId: input.projectId,
          reason: input.eventKind,
          category,
          channel,
          sourceEventId,
          summary,
          todoId: input.todoId ?? null,
          expectedTaskVersion: taskVersion,
          status: 'pending',
          receipt: null,
          createdAt: ts,
        };
        this.store.put('notices', noticeId, noticeRec);

        const delivery: NoticeDeliveryDoc = {
          ...binding,
          noticeId,
          channel,
          taskId: input.taskId,
          projectId: input.projectId,
          category,
          sourceEventId,
          summary,
          todoId: input.todoId ?? null,
          expectedTaskVersion: taskVersion,
          state: 'pending',
          sentAt: null,
          receipt: null,
          error: null,
          suppressedReason: null,
          createdAt: ts,
          updatedAt: ts,
        };
        this.store.sql(
          `INSERT INTO notice_deliveries(notice_id, channel, state, doc, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          noticeId,
          channel,
          delivery.state,
          JSON.stringify(delivery),
          ts,
        );

        const effectKey = `notify:${noticeId}`;
        if (!this.store.get<Effect>('effects', effectKey)) {
          const eff: Effect = {
            key: effectKey,
            generation: 1,
            taskId: input.taskId,
            runId: null,
            kind: 'notify',
            expectedVersion: taskVersion ?? 1,
            specVersion,
            policyVersion,
            payload: {
              noticeId,
              channel,
              projectId: input.projectId,
              sourceEventId,
              summary,
              todoId: input.todoId ?? null,
            },
            status: 'pending',
            tries: 0,
            maxTries: 2,
            nextAt: ts,
            deadline: ts + NOTICE_RECEIPT_TIMEOUT_MS,
            error: null,
          };
          this.store.put('effects', effectKey, eff);
        }

        results.push(delivery);
      }

      return results;
    });
  }

  /**
   * Attempts delivery of one pending `(noticeId, channel)`.
   * Suppresses before calling `sender` if the todo or task version changed (R14.4).
   * Marks `unknown` when receipt times out (R14.3).
   */
  deliver(
    noticeId: string,
    channel: NotificationChannel,
    sender: ChannelSender,
    now = this.now(),
  ): NoticeDeliveryDoc {
    const row = this.store.db
      .prepare('SELECT doc FROM notice_deliveries WHERE notice_id = ? AND channel = ?')
      .get(noticeId, channel) as { doc: string } | undefined;
    if (!row) throw new Conflict(`notice delivery not found: ${noticeId}:${channel}`);
    const delivery = JSON.parse(String(row.doc)) as NoticeDeliveryDoc;
    if (delivery.state === 'sent' || delivery.state === 'suppressed') {
      return delivery;
    }

    const staleReason = this.stale(delivery, now);
    if (staleReason !== null) {
      return this.updateDeliveryState(delivery, 'suppressed', now, {
        suppressedReason: staleReason,
      });
    }

    const res = sender({ ...delivery, sentAt: now });
    if (res.ok) {
      return this.updateDeliveryState(delivery, 'sent', now, {
        sentAt: now,
        receipt: res.receipt,
      });
    }
    if (res.timeout) {
      return this.updateDeliveryState(delivery, 'unknown', now, {
        sentAt: now,
        error: 'receipt_timeout',
      });
    }
    return this.updateDeliveryState(delivery, 'failed', now, {
      sentAt: now,
      error: res.error,
    });
  }

  /** The service feed can outlive the generation, a desktop receipt or the viewer's grant. */
  canStreamDesktopNotice(p: Principal, notice: DesktopNoticePayload): boolean {
    if (!canReadDesktop(p, notice)) return false;
    const row = this.store.db
      .prepare(
        "SELECT doc FROM notice_deliveries WHERE notice_id=? AND channel='desktop' AND state='pending'",
      )
      .get(notice.noticeId);
    if (!row) return false;
    const delivery = JSON.parse(String(row.doc)) as NoticeDeliveryDoc;
    if (
      delivery.projectId !== notice.projectId ||
      delivery.taskId !== notice.taskId ||
      delivery.category !== notice.category ||
      delivery.noticeId !== notice.noticeId ||
      delivery.channel !== notice.channel ||
      delivery.sentAt == null ||
      !getNotificationRules(this.store)[delivery.category].desktop ||
      this.stale(delivery, this.now()) !== null
    )
      return false;
    if (
      delivery.result?.kind === 'candidate' &&
      todayControl(
        this.store,
        p.id,
        {
          projectId: delivery.projectId,
          taskId: delivery.taskId,
          kind: 'candidate',
          objectId: delivery.result.itemId,
          version: delivery.result.resultVersion,
        },
        false,
      ).savedAt !== null
    )
      return false;
    const expected = this.desktopTarget(delivery);
    return (
      expected.itemId === notice.itemId &&
      expected.target === notice.target &&
      notice.body === sanitizeNotificationBody(delivery.summary)
    );
  }

  // Called only after stale() verified the original event against today's provider.
  private desktopTarget(delivery: NoticeDeliveryDoc) {
    const { result, projectId, taskId } = delivery;
    return result
      ? { projectId, taskId, itemId: result.itemId, target: result.path }
      : resolveNoticeTarget(this.store, delivery);
  }

  /**
   * Prepares a pending desktop delivery for SSE `notice.deliver` dispatch (R31.16).
   * Suppresses before dispatch when the todo or task version is already stale (R14.4).
   */
  prepareDesktopDelivery(
    noticeId: string,
    now = this.now(),
  ): { ok: true; payload: DesktopNoticePayload } | { ok: false; suppressedReason: string } | null {
    const row = this.store.db
      .prepare("SELECT doc FROM notice_deliveries WHERE notice_id = ? AND channel = 'desktop'")
      .get(noticeId) as { doc: string } | undefined;
    if (!row) return null;
    const delivery = JSON.parse(String(row.doc)) as NoticeDeliveryDoc;
    if (delivery.state !== 'pending') return null;
    const staleReason = !getNotificationRules(this.store)[delivery.category].desktop
      ? 'desktop_disabled'
      : this.stale(delivery, now);
    if (staleReason !== null) {
      this.updateDeliveryState(delivery, 'suppressed', now, { suppressedReason: staleReason });
      return { ok: false, suppressedReason: staleReason };
    }

    if (delivery.sentAt != null) return null;
    this.updateDeliveryState(delivery, 'pending', now, { sentAt: now });

    const resolved = this.desktopTarget(delivery);
    return {
      ok: true,
      payload: {
        noticeId: delivery.noticeId,
        channel: 'desktop',
        category: delivery.category,
        title: delivery.result
          ? tr('有一项结果等你验收', 'Ready for review')
          : notificationTitle(delivery.category),
        body: sanitizeNotificationBody(delivery.summary),
        projectId: resolved.projectId,
        taskId: resolved.taskId,
        itemId: resolved.itemId,
        target: resolved.target,
      },
    };
  }

  /**
   * Records a delivery receipt reported by an external shell (e.g. macOS menu bar app via
   * `POST /notices/:id/receipt`, R31.16, R31.18, R14.3).
   */
  recordReceipt(
    noticeId: string,
    channel: NotificationChannel,
    input: ReceiptInput,
    now = this.now(),
    principal?: Principal,
  ): NoticeDeliveryDoc {
    if (!CHANNELS.includes(channel)) {
      throw new Conflict(`unknown notification channel: ${channel}`);
    }
    const row = this.store.db
      .prepare('SELECT doc FROM notice_deliveries WHERE notice_id = ? AND channel = ?')
      .get(noticeId, channel) as { doc: string } | undefined;
    const delivery = row && (JSON.parse(String(row.doc)) as NoticeDeliveryDoc);
    if (principal && (!delivery || !canReadNotice(principal, delivery)))
      throw new ApiError(403, 'notice access denied');
    if (!delivery) throw new Conflict(`notice delivery not found: ${noticeId}:${channel}`);
    if (delivery.state === 'suppressed') return delivery;
    if (delivery.state === 'sent') return delivery;

    if (input.status === 'sent') {
      return this.updateDeliveryState(delivery, 'sent', now, {
        sentAt: delivery.sentAt ?? now,
        receipt: input.receipt ?? { proof: `${channel}:sent:${now}` },
        error: null,
      });
    }
    if (input.status === 'unknown') {
      return this.updateDeliveryState(delivery, 'unknown', now, {
        sentAt: delivery.sentAt ?? now,
        error: input.error ?? 'delivery_unknown',
      });
    }
    return this.updateDeliveryState(delivery, 'failed', now, {
      sentAt: delivery.sentAt ?? now,
      error: input.error ?? 'delivery_failed',
    });
  }

  /**
   * Marks any pending delivery older than 30s without a receipt as `unknown` (R14.3).
   */
  reconcileTimeouts(now = this.now()): NoticeDeliveryDoc[] {
    const rows = this.store.db
      .prepare("SELECT doc FROM notice_deliveries WHERE state = 'pending'")
      .all() as { doc: string }[];
    const timedOut: NoticeDeliveryDoc[] = [];
    for (const r of rows) {
      const d = JSON.parse(String(r.doc)) as NoticeDeliveryDoc;
      const refTime = d.sentAt ?? d.createdAt;
      if (now - refTime >= NOTICE_RECEIPT_TIMEOUT_MS) {
        timedOut.push(this.updateDeliveryState(d, 'unknown', now, { error: 'receipt_timeout' }));
      }
    }
    return timedOut;
  }

  private updateDeliveryState(
    delivery: NoticeDeliveryDoc,
    state: NoticeDeliveryState,
    now: number,
    patch: Partial<Pick<NoticeDeliveryDoc, 'sentAt' | 'receipt' | 'error' | 'suppressedReason'>>,
  ): NoticeDeliveryDoc {
    const next: NoticeDeliveryDoc = {
      ...delivery,
      ...patch,
      state,
      updatedAt: now,
    };
    this.store.tx(() => {
      this.store.sql(
        'UPDATE notice_deliveries SET state = ?, doc = ?, updated_at = ? WHERE notice_id = ? AND channel = ?',
        state,
        JSON.stringify(next),
        now,
        next.noticeId,
        next.channel,
      );
      const notice = this.store.get<NoticeRecord>('notices', next.noticeId);
      if (notice) {
        notice.status =
          state === 'sent'
            ? 'sent'
            : state === 'unknown'
              ? 'unknown'
              : state === 'suppressed'
                ? 'dropped'
                : 'pending';
        if (next.receipt) notice.receipt = next.receipt;
        this.store.put('notices', next.noticeId, notice);
      }
      const effectKey = `notify:${next.noticeId}`;
      const eff = this.store.get<Effect>('effects', effectKey);
      if (eff) {
        eff.status =
          state === 'pending'
            ? 'pending'
            : state === 'sent'
              ? 'done'
              : state === 'unknown'
                ? 'unknown'
                : state === 'suppressed'
                  ? 'superseded'
                  : 'failed';
        eff.error = next.error;
        this.store.put('effects', effectKey, eff);
      }
    });
    return next;
  }
}

/** Lists notice deliveries for a project (or all accessible projects when projectId is omitted). */
export function listNotices(
  store: Store,
  options: {
    projectId?: string | null;
    allowedProjects?: (id: string) => boolean;
    principal?: Principal;
    limit?: number;
  } = {},
): NoticeDeliveryDoc[] {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const rows = store.db
    .prepare('SELECT doc FROM notice_deliveries ORDER BY updated_at DESC, notice_id DESC')
    .all() as { doc: string }[];
  const out: NoticeDeliveryDoc[] = [];
  for (const r of rows) {
    const d = JSON.parse(String(r.doc)) as NoticeDeliveryDoc;
    if (options.principal && !canReadNotice(options.principal, d)) continue;
    if (options.projectId && d.projectId !== options.projectId) continue;
    if (options.allowedProjects && !options.allowedProjects(d.projectId)) continue;
    out.push(d);
    if (out.length >= limit) break;
  }
  return out;
}
