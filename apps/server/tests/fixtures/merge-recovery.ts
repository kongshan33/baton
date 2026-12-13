// r1.1 reference payloads only. The versions below are opaque examples, never live grants.
import type {
  MergeBlock,
  MergeDeliveryReceipt,
  MergeRecoveryBinding,
  MergeRecoveryRequest,
  MergeRecoveryView,
} from '../../src/domain/types.js';
import type { NeedsYouItem } from '../../src/server/types.js';

const first = {
  entryId: 'e1',
  generation: 1,
  reason: 'target_missing',
  firstSeen: 1000,
  targetRef: 'main',
  expectedHead: null,
  operationId: null,
} satisfies MergeBlock;

const binding: MergeRecoveryBinding = {
  projectId: 'p1',
  entryId: first.entryId,
  entryVersion: 'example-v1',
  generation: first.generation,
  operationId: null,
};
const receipt: MergeDeliveryReceipt = {
  targetRef: 'main',
  remoteName: 'origin',
  revision: null,
  push: null,
  localSync: null,
};
const missingTarget: MergeRecoveryView = {
  binding,
  block: first,
  receipt,
  allowedActions: ['recheck', 'withdraw'],
};
const second: MergeBlock = {
  ...first,
  generation: 2,
  reason: 'identity_missing',
  firstSeen: 2000,
  expectedHead: '1'.repeat(40),
};
const missingIdentity: MergeRecoveryView = {
  ...missingTarget,
  binding: { ...binding, generation: second.generation, entryVersion: 'example-v2' },
  block: second,
};
const notice = {
  itemId: 'merge:e1:2',
  projectId: 'p1',
  projectName: 'Demo',
  taskId: 't1',
  kind: 'merge_blocked',
  mergeBlock: second,
  summary: 'Git 提交身份缺失',
  noticeSummary: 'Demo · Git 提交身份缺失',
  createdAt: second.firstSeen,
  link: '/?project=p1&view=merge&entry=e1&itemId=merge%3Ae1%3A2&generation=2',
} satisfies NeedsYouItem;

const unknown: MergeRecoveryView = {
  binding: { ...binding, entryVersion: 'example-v3', generation: null, operationId: 'op-push' },
  block: null,
  receipt: { ...receipt, revision: '2'.repeat(40), push: 'unknown' },
  allowedActions: [],
};
const pendingSync: MergeRecoveryView = {
  ...unknown,
  binding: { ...unknown.binding, entryVersion: 'example-v4', operationId: 'op-sync' },
  receipt: { ...unknown.receipt, push: 'pushed', localSync: 'pending' },
  allowedActions: ['sync_local'],
};
const rejectedPush: MergeRecoveryView = {
  ...unknown,
  binding: { ...unknown.binding, entryVersion: 'example-rejected' },
  receipt: { ...unknown.receipt, push: 'failed', localSync: 'synced' },
  allowedActions: ['retry_push'],
};

export const mergeRecoveryExamples = {
  missingTarget,
  missingIdentity,
  notice,
  valid: { ...missingIdentity.binding, action: 'recheck' } satisfies MergeRecoveryRequest,
  stale: {
    current: missingIdentity,
    request: { ...binding, action: 'withdraw' } satisfies MergeRecoveryRequest,
    expectedStatus: 409,
    expectedWrites: 0,
  },
  unknown,
  pendingSync,
  rejectedPush,
};
