import type { Phase, Pipeline, Status } from '../domain/types.js';
export type Role = 'owner' | 'coordinator' | 'developer' | 'reviewer' | 'memory_reader';
/** Who the credential speaks for (design 1.2, R32.4). */
export type Identity =
  | 'user'
  | 'coordinator'
  | 'developer'
  | 'reviewer'
  | 'discussion'
  | 'memory_reader';
/** The channel a credential is issued for; fixed at issue time. */
export type ChannelClass = 'local' | 'mcp' | 'agent' | 'telegram';
/** The channel of one request, derived by the server from credential and transport, never from params. */
export type Via = 'command_center' | 'cli' | 'mcp' | 'agent' | 'telegram';
export interface Principal {
  id: string;
  role: Role;
  projects: string[];
  taskIds?: string[];
  tokenHash: string;
  /**
   * Written by `provision` and the v6 migration. Absent only on in-memory principals built by
   * older callers; `identityOf` and `channelOf` then derive them from `role`.
   */
  identity?: Identity;
  channelClass?: ChannelClass;
  /** Incremented by `credential_reset` (R15.5). */
  generation?: number;
}
/** One authenticated request. */
export interface CallContext {
  principal: Principal;
  via: Via;
}
export interface Project {
  id: string;
  name: string;
  repo: string;
  workflow: Pick<Pipeline, 'developer' | 'reviewers' | 'checks' | 'humanRequired'> & {
    maxInfraRetries?: number;
  };
}
export interface Message {
  id: string;
  projectId: string;
  principalId: string;
  inputId: string;
  text: string;
  hash: string;
  taskId: string | null;
  status: 'pending' | 'delivered' | 'followup';
  reason: string | null;
  reference?: string;
  createdAt: number;
}
export interface Relation {
  id: string;
  parentId: string;
  needsDefinition: boolean;
}
export interface MemoryJob {
  id: string;
  projectId: string;
  entryId: string;
  table: 'knowledge' | 'experiences';
  operation: 'correct' | 'deprecate' | 'retire' | 'verify' | 'delete' | 'activate';
  content?: string;
  status: 'pending' | 'done';
  affected: string[];
  createdAt: number;
}
export interface ToolGrant {
  id: string;
  projectId: string;
  roles: Role[];
  command: string[];
  tools: string[];
  envRefs?: string[];
  timeoutMs: number;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
/** Response shapes of the HTTP API that the Web console reads (imported as types by `web/`). */
export interface IdentityView {
  id: string;
  role: Role;
  projects: string[];
  identity: Identity;
  channelClass: ChannelClass;
  via: Via;
}
export type ProjectLifecycle = 'importing' | 'active' | 'removing' | 'removed';
export type RepoStatus = 'ok' | 'unavailable';
export interface ProjectView {
  id: string;
  name: string;
  workflow: Project['workflow'];
  lifecycle?: Exclude<ProjectLifecycle, 'removed'>;
  repoStatus?: RepoStatus;
  repoPath?: string | null;
  targetBranch?: string | null;
  addedAt?: number | null;
  inProgressCount?: number;
  needsYouCount?: number;
  notices?: NeedsYouItem[];
  lastSelected?: boolean;
}
export interface NeedsYouItem {
  itemId: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  kind: string;
  summary: string;
  noticeSummary: string;
  createdAt: number;
  link: string;
}
export interface NeedsYouListView {
  items: NeedsYouItem[];
  nextCursor: string | null;
}
export interface AgentView {
  id: string;
  kind: string;
  version: string;
  developer: boolean;
  reviewer: boolean;
}
export interface TodayTask {
  id: string;
  goal: string;
  phase: Phase;
  status: Status;
  spentMs: number;
  error: string | null;
}
export interface TodayRequest {
  id: string;
  taskId: string;
  question: string;
}
export interface TodayView {
  /** Local calendar day, scoped to the tasks visible to the caller. */
  summary?: { delivered: number; interventions: number };
  mergeQueue?: { taskId: string; state: string }[];
  tasks: TodayTask[];
  requests: TodayRequest[];
}
export interface SubmitParams {
  projectId: string;
  goal: string;
  scope: string;
  acceptance: string[];
  start: boolean;
  inputId: string;
}
