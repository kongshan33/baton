import { hash } from '../domain/hash.js';
import {
  Conflict,
  terminal,
  type Effect,
  type InputRequest,
  type Notice,
  type Policy,
  type Receipt,
  type Task,
} from '../domain/types.js';
import { formatNoticeSummary } from '../projects/projects.js';
import type { Store } from '../store/store.js';

export type NotificationCategory = 'needs_you' | 'completed' | 'failed' | 'info';
export type NotificationChannel = 'in_app' | 'desktop' | 'telegram';
export type NoticeDeliveryState = 'pending' | 'sent' | 'failed' | 'unknown' | 'suppressed';

export type ChannelFlags = Record<NotificationChannel, boolean>;
export type NotificationRuleMatrix = Record<NotificationCategory, ChannelFlags>;

export const NOTICE_RECEIPT_TIMEOUT_MS = 30_000;

export const DEFAULT_NOTIFICATION_RULES: NotificationRuleMatrix = {
  needs_you: { in_app: true, desktop: true, telegram: true },
  completed: { in_app: true, desktop: false, telegram: false },
  failed: { in_app: true, desktop: true, telegram: true },
  info: { in_app: true, desktop: false, telegram: false },
};

const CATEGORIES: NotificationCategory[] = ['needs_you', 'completed', 'failed', 'info'];
const CHANNELS: NotificationChannel[] = ['in_app', 'desktop', 'telegram'];

const NEEDS_YOU_EVENT_KINDS = new Set([
  'input.requested',
  'scope_violation',
  'merge_conflict',
  'merge_waiting_clean_worktree',
  'commit_message.wait',
  'circuit_broken',
  'predecessor_terminated',
  'acceptance.required',
  'project.repo_unavailable',
]);

export interface NoticeRecord extends Notice {
  projectId: string;
  category: NotificationCategory;
  channel: NotificationChannel;
  sourceEventId: string;
  summary: string;
  todoId: string | null;
  expectedTaskVersion: number | null;
  createdAt: number;
}

export interface NoticeDeliveryDoc {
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

/** Deterministic notice_id: sha256(source_event_id + ':' + channel) (R14.2, Property 40). */
export function computeNoticeId(sourceEventId: string, channel: NotificationChannel): string {
  return hash(`${sourceEventId}:${channel}`);
}

/** Infers notification category from event kind. */
export function classifyEventCategory(eventKind: string): NotificationCategory {
  if (NEEDS_YOU_EVENT_KINDS.has(eventKind)) return 'needs_you';
  if (eventKind === 'task.done' || eventKind === 'merge.merged') return 'completed';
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
    telegram: typeof channels.telegram === 'boolean' ? channels.telegram : current.telegram,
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
  delivery: Pick<NoticeDeliveryDoc, 'taskId' | 'todoId' | 'expectedTaskVersion' | 'category'>,
): string | null {
  const task = store.get<Task>('tasks', delivery.taskId);
  if (!task) return 'task_missing';
  if (delivery.expectedTaskVersion != null && task.version !== delivery.expectedTaskVersion) {
    return 'task_version_changed';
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
  ) {}

  /**
   * Maps an event through NotificationRule into `notices`, per-channel `notice_deliveries`,
   * and a `notify` Effect. Idempotent on `(sourceEventId, channel)`.
   */
  notify(input: NotifyEventInput): NoticeDeliveryDoc[] {
    const category = input.category ?? classifyEventCategory(input.eventKind);
    const rules = getNotificationRules(this.store)[category];
    const enabledChannels = CHANNELS.filter((ch) => rules[ch]);
    const summary = formatNoticeSummary(input.projectName, input.summary);
    const ts = input.now ?? this.now();

    return this.store.tx(() => {
      const task = this.store.get<Task>('tasks', input.taskId);
      const taskVersion = input.taskVersion ?? task?.version ?? null;
      const policyVersion = this.store.get<Policy>('policies', input.projectId)?.version ?? 1;
      const specVersion = task?.specVersion ?? 1;
      const results: NoticeDeliveryDoc[] = [];

      for (const channel of enabledChannels) {
        const noticeId = computeNoticeId(input.sourceEventId, channel);
        const existing = this.store.db
          .prepare('SELECT doc FROM notice_deliveries WHERE notice_id = ? AND channel = ?')
          .get(noticeId, channel) as { doc: string } | undefined;
        if (existing) {
          results.push(JSON.parse(String(existing.doc)) as NoticeDeliveryDoc);
          continue;
        }

        const noticeRec: NoticeRecord = {
          id: noticeId,
          taskId: input.taskId,
          projectId: input.projectId,
          reason: input.eventKind,
          category,
          channel,
          sourceEventId: input.sourceEventId,
          summary,
          todoId: input.todoId ?? null,
          expectedTaskVersion: taskVersion,
          status: 'pending',
          receipt: null,
          createdAt: ts,
        };
        this.store.put('notices', noticeId, noticeRec);

        const delivery: NoticeDeliveryDoc = {
          noticeId,
          channel,
          taskId: input.taskId,
          projectId: input.projectId,
          category,
          sourceEventId: input.sourceEventId,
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
              sourceEventId: input.sourceEventId,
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

    const staleReason = checkStaleSuppression(this.store, delivery);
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
          state === 'sent'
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
    if (options.projectId && d.projectId !== options.projectId) continue;
    if (options.allowedProjects && !options.allowedProjects(d.projectId)) continue;
    out.push(d);
    if (out.length >= limit) break;
  }
  return out;
}
