# Step 8 延后池评估报告（v0.8 M-D）

日期：2026-12-06  
依据：[决策 0024](../../decisions/0024-v08-scope-focus-and-deferrals.md)、[决策 0018](../../decisions/0018-discussion-session.md)、[决策 0022](../../decisions/0022-cli-ops-and-verify-only.md)、[tasks.md](../../internals/specs/coordinator-command-center/tasks.md)（任务 24、28.4～28.5、29.10、32）、[PROJECT.md](../../../PROJECT.md)、[TASK.md](../../../TASK.md) 及当前代码库与实测报告核查。

## 总体结论与推荐顺序

**当前结论：三项延后特性均建议继续保持 `deferred`，暂不在本轮立刻解冻实施。**

核心原因：v0.8 主线核心代码虽已完成自动测试覆盖，但多项关键真实环境验收仍处于 `blocked` 或 `未运行` 状态——包括 [Task 39.1 M-C 沙箱实测](../../reports/p0/mc-sandbox-certification.md)（`claude` 上游本地代理网络失败、`agy` `-32000 Authentication required`、`codex`/`dsh` 嵌套 Seatbelt `unsupported`，且本次改动已触发全局 Integration 指纹变更）、[Task 17.6 ACP 实测](../../reports/p6/acp-live.md)（`blocked`）、[Task 22.17 选择框与 TCC 实测](../../reports/p6/picker-tcc-live.md)（`未运行`），以及 23.11/23.16/21.18/25.7/34.3 等既有实测缺口。在主线实测闭环与指纹重认证收口前恢复外围特性，会再次分散验证精力并放大指纹/架构变动面。

待主线实测收口后，建议按以下优先级依次评估解冻：

| 优先级 | 延后项 | 规格编号 | 当前建议 | 外部阻塞度 | 工程量与风险 |
| --- | --- | --- | --- | --- | --- |
| **1（最先解冻）** | 方案拆任务组 | Tasks 24、29.10（R27） | **保持 deferred**，主线实测收口后优先解冻 | 低（复用只读协调者，无新 OS/外部服务依赖） | 中（Schema 与顺序 Mission 底座已就绪） |
| **2（按需解冻）** | Telegram 通知与回调答复 | Tasks 28.4、28.5（R14.5～14.10） | **保持 deferred**，待确认移动侧强需求 | 中（需外部 Bot Token 与公网轮询） | 低～中（Notifier 与 Keychain 底座已就绪） |
| **3（最后解冻）** | 讨论会话 | Task 32（R30，决策 0018） | **保持 deferred**，待外部推送流程瓶颈被证实 | 高（需新增真机角色探测 32.11 与 DB 迁移） | 高（独立子系统 + 停写门禁 + 规格冲突待消解） |

---

## 1. 方案拆任务组（Tasks 24 & 29.10，R27）

### 1.1 当前代码库现状

- **已落地底座（implemented）**：
  - **SQLite Schema**：[schema-v6.ts](../../../apps/server/src/store/schema-v6.ts) 已建好全套相关表与列：`missions`（含 `source IN ('manual','plan')`、`parent_mission_id`、`proposal_id`）、`mission_tasks`、`blocked_by`、`mission_plan_sources`、`task_plan_refs`、`mission_proposals`，以及支持 `proposal_id` 的 `coordinator_runs`。
  - **顺序 Mission 后端**：[mission.ts](../../../apps/server/src/workflow/mission.ts) 已实现 2～20 个任务的原子顺序编排（`createSequentialMission`、`onMissionPredecessorMerged`、`onMissionPredecessorTerminated`、`listActiveBlocks`、`missionMergeIdempotencyKey`），并在 [app.ts](../../../apps/server/src/server/app.ts) 接入 `mission_create` RPC。
  - **权限表与协调者运行框架**：[permissions.ts](../../../apps/server/src/server/permissions.ts) 已将 `mission_confirm`、`mission_update_apply` 注册为 `HIGH_RISK`（仅限本地 `command_center`）；`apps/server/src/coordinator/` 已具备只读协调者调用、预算控制与结构化输出校验基础。
  - **Web 合并队列联动**：[MergeQueueView.tsx](../../../apps/web/src/components/MergeQueueView.tsx) 已实现顺序任务组的「合并『A』以启动『B』」提示。
- **仍缺失模块与测试**：
  - **后端实现（Task 24）**：缺失 `apps/server/src/coordinator/plan-extract.ts`（24.1 只读 `.md` 提取与 `digest`）、`plan-check.ts`（24.3 `coordinator-mission.v1`、Tarjan 环检测、Kahn 拓扑映射、范围重叠建议）、`plan-confirm.ts`（24.6 幂等 `mission_confirm`、`diffPlan`、`mission_update_apply`、`planProgress`）及对应 RPC 路由。
  - **自动化测试**：缺失 `prop-95.test.ts`～`prop-98.test.ts`（24.2/24.4/24.5/24.7）与 `p6-plan-golden.test.ts`（24.8）。
  - **Web 指挥台视图（Task 29.10）**：`apps/web/src/` 无 Mission 方案页（只读方案展示、覆盖/未知引用/环/超 20 任务禁用确认、重叠建议操作、方案更新 diff 与四类进度计数）。

### 1.2 前置条件与阻塞项

- **确定性内核无外部阻塞**：Markdown 提取、图校验、事务确认与 fake harness 黄金测试均可离线完成，不涉及新沙箱边界、不改动 `packages/harness/` 指纹、不依赖外部第三方服务。
- **真实协调者依赖**：真实拆解质量与只读边界依赖 Task 23.11（协调者只读边界实测，当前未运行）及本机 harness 推理通路恢复（当前受 Task 39.1 记录的代理/认证问题阻塞）。

### 1.3 建议与解冻触发条件

- **建议**：当前保持 `deferred`，但在三项中排 **第 1 优先级**。
- **解冻触发条件**：
  1. Step 6/7 主线实测（特别是 39.1 沙箱与最新指纹重认证）及 23.11 协调者只读实测通过；
  2. 日常使用中频繁出现从 `tasks.md`/`requirements.md` 手工逐条录入 ≥3 个顺序任务的场景，需要自动化映射与进度追踪。

---

## 2. Telegram 通知与回调答复（Tasks 28.4 & 28.5，R14.5～14.10）

### 2.1 当前代码库现状

- **已落地底座（implemented）**：
  - **SQLite Schema**：[schema-v6.ts](../../../apps/server/src/store/schema-v6.ts) 已建好 `telegram_bindings`、`notice_deliveries`、`notification_channels`、`notification_rules`。
  - **通知引擎与渠道类型**：[notify.ts](../../../apps/server/src/server/notify.ts) 已将 `'telegram'` 纳入 `NotificationChannel` 与 `DEFAULT_NOTIFICATION_RULES`（`needs_you`/`failed` 默认开启），并已实现确定性 `computeNoticeId`、正文脱敏 `sanitizeNotificationBody`、发送前过期抑制 `checkStaleSuppression`、通用投递 `deliver`、回执入库 `recordReceipt` 与 30 秒超时置 `unknown`。[types.ts](../../../apps/server/src/server/types.ts)、[contract.ts](../../../apps/server/src/workflow/contract.ts)、[merge-round.ts](../../../apps/server/src/coordinator/merge-round.ts) 与 [server.ts](../../../apps/server/src/server/server.ts) 均已预留 `'telegram'` 渠道枚举。
  - **钥匙串与凭据脱敏**：[access.ts](../../../apps/server/src/server/access.ts) 已实现可注入的 `KeychainBackend` / `macKeychain`（通过 macOS `security` 存储敏感凭据，可用于 Bot Token 的 `secret_ref`）；[secrets.ts](../../../apps/server/src/domain/secrets.ts) 提供凭据扫描与环境变量脱敏（注：`secrets.ts` 仅负责扫描与脱敏，钥匙串读写在 `server/access.ts`）。
  - **P7b 本地桌面通知已覆盖**：Step 5 已落地服务端 `GET /events?scope=service`（`notice.deliver`）、`POST /notices/:id/receipt` 与 `apps/macos` 的 `UNUserNotificationCenter` 投递/点击直达（自动测试已通过，真实桌面演练 34.3 待跑）。
  - **Web 设置页现状**：[SettingsView.tsx](../../../apps/web/src/components/SettingsView.tsx) 的通知规则矩阵已渲染 `Telegram` 列开关，但**无任何 Telegram 配对/绑定/解绑 UI**（无 Bot Token 配置入口、无 10 分钟一次性配对码与断开状态展示）。
- **仍缺失模块与测试**：
  - **适配器实现（Task 28.4）**：缺失 `apps/server/src/server/telegram.ts`（25 秒 `getUpdates` 长轮询独立循环与停机中止、30 秒 `sendMessage` 超时、Keychain `secret_ref` 读写、10 分钟一次性配对码、回调 `input_id` 与版本校验、经 `Contract_Builder` 以 `via = 'telegram'` 提交且不生成授权快照、拒绝合并/取消/扩范围并回复提示、解绑后将排队 Notice 置 `suppressed`）及 `app.ts`/`server.ts` 生命周期接入。
  - **性质测试（Task 28.5）**：缺失 `apps/server/tests/unit/prop-41.test.ts`（Property 41：过期 Telegram 答复被拒绝）。
  - **配对界面**：缺失 `SettingsView.tsx` 中的 Telegram 配对/解绑卡片（注：当前规则矩阵默认勾选 `telegram` 但无消费端，后续可顺手在 UI 标注“未绑定/已延后”以避免误解）。

### 2.2 前置条件与阻塞项

- **外部依赖**：需要用户提供真实 Telegram Bot Token（`@BotFather`）、本机到 `api.telegram.org` 的稳定外网连通性及真实 Telegram 账号才能完成端到端实测。
- **产品必要性未验证**：Baton 定位本地优先，应用内通知与 P7b macOS 系统通知已覆盖本机场景；在 34.3 真实桌面通知演练与日常试用完成前，引入常驻外网长轮询守护循环收益有限。

### 2.3 建议与解冻触发条件

- **建议**：当前保持 `deferred`，排 **第 2 优先级**。
- **解冻触发条件**：
  1. P7b macOS 系统通知真实桌面演练（34.3）完成并投入日常使用；
  2. 用户明确出现“离开电脑期间需要手机端接收 `needs_you`/`failed` 提醒并直接答复非高风险问题”的刚性需求，且愿意提供测试用 Bot Token。

---

## 3. 讨论会话（Task 32，R30，决策 0018）

### 3.1 当前代码库现状

- **已落地底座（implemented）**：
  - **身份与权限预留**：[types.ts](../../../apps/server/src/server/types.ts) 已在 `Identity` 中加入 `'discussion'`；[domain/types.ts](../../../apps/server/src/domain/types.ts) 已在 `AuthorRole` 中加入 `'discussion'`；[permissions.ts](../../../apps/server/src/server/permissions.ts) 已在 `HIGH_RISK` 预留 `discussion_start`、`discussion_settings_set`（`channel_only`）与 `discussion_open_terminal`（`command_center_only`）；[app.ts](../../../apps/server/src/server/app.ts) 的 `capabilities` 与 `requireProposeAllowed` 已允许 `identity === 'discussion'` 调用 `baton_propose_task`。
  - **协调者缺能力信号**：[output.ts](../../../apps/server/src/coordinator/output.ts)、[invoke.ts](../../../apps/server/src/coordinator/invoke.ts) 与 [templates/index.ts](../../../apps/server/src/coordinator/templates/index.ts) 已支持 `coordinator-draft.v1` 输出并解析 `needs_capability`（`kind` + `reason`）。
  - **草稿会话与事件注册**：[session.ts](../../../apps/server/src/coordinator/session.ts) 与 [schema-v7.ts](../../../apps/server/src/store/schema-v7.ts) 已实现 `coordinator_sessions` 与 `canResume`（**但当前表无 `role` 列**，唯一活跃索引仅建在 `(task_id)`，接入讨论会话需新增 v8 迁移扩展 `role` 列并调整唯一索引）；[schemas.ts](../../../apps/server/src/server/schemas.ts) 已注册 `'discussion.main_changed'` 与 `'discussion.event'`；[mcp.ts](../../../apps/server/src/cli/mcp.ts) 与 [propose.ts](../../../apps/server/src/workflow/propose.ts) 已支持 `baton_propose_task`（含 `draftRef`）与 `memory_search` 等工具。
  - **工作区基础**：[workspace.ts](../../../apps/server/src/workspace/workspace.ts) 已有 `git worktree add --detach` 与 `freeze()`，但尚无 `state/scratch/<taskId>` 隔离路径与排除规则。
- **仍缺失模块、测试与实测**：
  - **整套讨论子系统（`apps/server/src/discussion/` 当前不存在）**：
    - `scratch.ts`（32.1）：临时 detached worktree `state/scratch/<taskId>` 生命周期、清理作业、Router/Merge_Queue/Gate/`Workspaces.freeze` 排除、`discussion_start`/`discussion_settings` RPC 及项目首次确认 `discussion_notice_ack`。
    - 凭据与 MCP 隔离（32.2）：`identity = 'discussion'` 凭据签发/吊销、MCP 工具 `draft_get`/`draft_record_read`/`tasks_facts` 及 `baton_propose_task` 强制绑定本草稿 `draftRef` 校验。
    - 运行与停写门禁（32.3）：`run.ts`、`pickDiscussion`、`coordinator_sessions.role` 续接、墙钟上限与 `killGroup`、`stopDiscussion` 接入 `tasks_draft_start`/`tasks_cancel`（120 秒超时 409 `discussion_stop_pending`）。
    - 主目录变更检测与上下文隔离（32.4）：`repoFingerprint` → `discussion.main_changed`；确保 `DiscussionTranscript`/`CommandOutput` 不进入 `ContextItem`/`EvidenceRef`。
    - 视图接口与前端（32.5～32.6）：`discussion_file_get`、`discussion_command_get`、`discussion_open_terminal`、`ui_prefs.editor_scheme`，以及 Web 草稿页 `needs_capability` 触发入口、对话/只读预览抽屉与设置项。
  - **性质测试（32.7～32.10）**：缺失 `prop-105.test.ts`～`prop-108.test.ts`。
  - **真实 harness 能力实测（32.11）**：缺失 `work/p0/discussion-<ts>/` 下固定版本 Claude Code 与 Codex 的 R30.15 全项实测及 `role = 'discussion'` `CapabilityObservation`。

### 3.2 前置条件与阻塞项

- **真机环境与指纹阻塞（最重）**：Task 39.1 刚改动 `packages/harness/runtime/worker.py` 与 `adapters.py` 导致全局指纹变更，且真机认证目前因 Claude 本地代理网络失败与 `agy` 认证失败处于 `blocked`。此时为讨论会话新增角色/探测会进一步扰动 harness 监管层与指纹。
- **规格冲突需先消解**：Task 32.1 仍写有 `baton discuss <taskId>`，与已接受的[决策 0022](../../decisions/0022-cli-ops-and-verify-only.md)（CLI 仅保留运维命令与 `baton verify`，取消业务子命令）冲突；解冻前必须先在规格中明确移除该 CLI 入口，统一收口到 Web 指挥台。
- **已有可用替代路径**：用户目前可在外部 Claude Code / Codex 中自由讨论并运行命令，再通过已落地的 `baton_propose_task`（MCP 推送草稿）或本机会话拉取/粘贴导入（Step 3 `ImportDiscussionDialog`）送入 Baton，由只读协调者核对。

### 3.3 建议与解冻触发条件

- **建议**：当前保持 `deferred`，排 **第 3 优先级（最后考虑）**。
- **解冻触发条件**：
  1. v0.8 全部真机实测与重认证（39.1 M-C 沙箱、17.6 ACP、23.11 协调者、32.11 所需固定版本 Claude/Codex 稳定可用）全部收口；
  2. 修订 `tasks.md` 32.1 消除与决策 0022 的 `baton discuss` 冲突，并规划 v8 schema 迁移（`coordinator_sessions.role`）；
  3. 实际使用与跨 Agent 项目记忆验证（P5-02）证实“外部工具讨论 + `baton_propose_task` 推送”的切换摩擦已成为高频痛点。
