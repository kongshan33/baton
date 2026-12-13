import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from './App';
import type {
  DraftReadinessItem,
  DraftStartFacts,
  DraftSummaryRow,
  NeedsYouItem,
  TodayTask,
  TodayView,
} from './types';
export const owner = {
  id: 'owner',
  role: 'owner',
  identity: 'user',
  via: 'command_center',
  projects: ['p'],
};
export const project = {
  id: 'p',
  name: 'Libitu',
  workflow: { developer: 'codex', reviewers: ['claude'], checks: [], humanRequired: false },
};
export const empty: TodayView = { tasks: [], requests: [] };
export const task = (id: string, patch: Partial<TodayTask> = {}): TodayTask => ({
  id,
  goal: '任务 ' + id,
  phase: 'IMPLEMENT',
  status: 'RUNNING',
  spentMs: 0,
  error: null,
  ...patch,
});
export class FakeEventSource {
  static all: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  readyState = 0;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = 2;
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  giveUp() {
    this.readyState = 2;
    this.closed = true;
    this.onerror?.();
  }
  emit(cursor: number) {
    this.onmessage?.({ data: JSON.stringify({ cursor }) });
  }
  static get live() {
    return FakeEventSource.all.filter((s) => !s.closed);
  }
}
type Handler = (params: Record<string, unknown>) => unknown | Promise<unknown>;
export interface Service {
  calls: { method: string; params: Record<string, unknown> }[];
  handlers: Record<string, Handler>;
  today: TodayView;
  needs: NeedsYouItem[];
  /** Paths hit with fetch besides /api. */
  other: { path: string; body?: unknown }[];
  /** When set, `/session` answers 401 with this message. */
  rejectSession?: string;
}
/** A fake HTTP service: `/api` dispatches to handlers, other paths are recorded. */
export function installService(overrides: Partial<Service['handlers']> = {}) {
  const service: Service = {
    calls: [],
    other: [],
    today: empty,
    needs: [],
    handlers: {
      identity: () => owner,
      projects_list: () => [project],
      today_get: () => service.today,
      needs_you_list: () => ({ items: service.needs, nextCursor: null }),
      agents_list: () => [
        { id: 'codex', kind: 'codex', version: '0.169.0', developer: true, reviewer: false },
        { id: 'claude', kind: 'claude', version: '2.1.90', developer: true, reviewer: true },
        { id: 'other', kind: 'acp', version: '1', developer: true, reviewer: false },
      ],
      ...overrides,
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const reply = (status: number, value: unknown) =>
        ({ ok: status < 400, status, json: async () => value }) as Response;
      if (input !== '/api') {
        service.other.push({ path: input, body });
        if (input === '/session' && service.rejectSession)
          return reply(401, { error: service.rejectSession });
        return reply(200, {});
      }
      service.calls.push({ method: body.method, params: body.params });
      try {
        const handler = service.handlers[body.method];
        if (!handler) return reply(404, { error: 'unknown operation' });
        return reply(200, await handler(body.params));
      } catch (e) {
        const status = (e as { status?: number }).status ?? 409;
        return reply(status, { error: (e as Error).message });
      }
    }),
  );
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.all = [];
  return service;
}
export const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status });
export function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  // Keep the same session when a test rerenders after a permission or version change.
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

export function renderApp() {
  return renderWithQuery(<App />);
}

/** Web-only synthetic response in the shape published by A2. */
export function draftAssessment() {
  const gates: DraftReadinessItem['gate'][] = [
    'draft',
    'contract',
    'target',
    'identity',
    'policy',
    'checks',
    'developer',
    'reviewer',
    'qa',
    'capacity',
  ];
  const startFacts: DraftStartFacts = {
    intent: 'complete',
    projectId: 'p',
    active: true,
    repoAvailable: true,
    targetRef: 'main',
    targetHead: '1'.repeat(40),
    pushAfterMerge: false,
    pushRemote: null,
    requireSigning: false,
    currentPolicyHash: null,
    trustedPolicyHash: null,
    policyState: 'absent',
    checkSetVersion: 1,
    openProposalId: null,
    missingIdentity: [],
  };
  const readiness: DraftReadinessItem[] = gates.map((gate) => ({
    gate,
    state: gate === 'qa' ? 'not_required' : 'ready',
    code: gate === 'qa' ? 'qa_not_required' : 'ready',
    text: gate === 'qa' ? '本次无需 QA' : '已满足',
    blocks: [],
  }));
  const summary: DraftSummaryRow[] = [
    { field: 'targetRef', source: 'project', ref: 'targetRef', text: 'main' },
  ];
  return { revision: 'a'.repeat(64), startFacts, summary, readiness };
}
