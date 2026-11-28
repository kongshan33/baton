// The only place the web app reaches into the server tree, and only for types.
export type {
  AgentView,
  IdentityView,
  NeedsYouItem,
  NeedsYouListView,
  ProjectLifecycle,
  ProjectView,
  RepoStatus,
  SubmitParams,
  TodayRequest,
  TodayTask,
  TodayView,
} from '../../server/src/server/types';
export type { Phase, Status } from '../../server/src/domain/types';
