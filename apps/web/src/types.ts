// The only place the web app reaches into the server tree, and only for types.
import type { AgentView as ServerAgentView } from '../../server/src/server/types';

export type AgentView = ServerAgentView & {
  coordinator?: { status: 'ready' | 'pending' | 'unavailable'; reason?: string };
};

export type {
  CoordinatorProgressView,
  CoordinatorToolCallView,
  DraftMessageView,
  DraftView as DraftViewData,
  IdentityView,
  IntegrationModelOption,
  IntegrationModelsView,
  LocalSessionSummary,
  NeedsYouItem,
  NeedsYouListView,
  PolicyStatusView,
  PolicyTrustParams,
  PolicyTrustResult,
  ProjectLifecycle,
  ProjectView,
  RepoStatus,
  StartAvailabilityMode,
  StartAvailabilityReason,
  StartAvailabilityView,
  SubmitParams,
  TodayRequest,
  TodayTask,
  TodayView,
} from '../../server/src/server/types';
export type {
  AcceptanceItem,
  AcceptanceVerify,
  AuditTarget,
  ReportCheck,
  ReportGate,
  DeliveryAssurance,
  ReportActions,
  Assumption,
  Decision,
  DraftNote,
  DraftSuggestion,
  ExecutionView,
  FieldSource,
  ImportedDiscussion,
  InferredAnswer,
  Invariant,
  MergeCancellationView,
  MergeBlock,
  MergeDeliveryReceipt,
  MergeRecoveryAction,
  MergeRecoveryBinding,
  MergeRecoveryReply,
  MergeRecoveryRequest,
  MergeRecoveryView,
  OpenQuestion,
  OpenQuestionOption,
  Phase,
  QueueWait,
  ReviewerIndependence,
  RiskLevel,
  Status,
  Task,
  TaskFieldName,
  TaskFieldSources,
} from '../../server/src/domain/types';

// Batch 4D Web view types (Task 29.8 / 26.6).
export type { TaskListRow, TasksListResponse, TaskStatusFilter } from './components/AllTasksView';
export type {
  CircuitBreakContext,
  CircuitBreakTaskSummary,
  DependencyApprovalContext,
  EscalationItem,
} from './components/CircuitBreakWaiverView';
export type { MergeQueueData, MergeQueueEntry } from './components/MergeQueueView';
export type { TaskReportData } from './components/ReportView';
export type { RunningTaskDetail } from './components/RunningView';
