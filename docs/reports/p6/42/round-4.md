# 第四轮交接 · r4.1

2026-12-14 · A4 发布。接续 [I3 首页、菜单、通知和报告](round-3.md#i3-接入--i31)的产品提交 `d0df8201936e9a0cb8dabe945da200a76bfbe040` 与回执 `31bbe3020ea3f817502f6f936418ef7832314ee9`。用户从 06、11 或 17 打开原事项，处理例外后回到同一候选。普通委托仍由用户确认开工和决定是否入队。复验、继续派工、新依赖和取消各有独立决定与回执。42.4 与 42.5 均未签收，41.4.6 和日常样本保持暂停。

## 领取

保留 [A0 方案](baseline.md)、[并行手册](../../../internals/parallel-42.md)、[R40](../../../internals/specs/coordinator-command-center/requirements.md#requirements-42)、[42.5 设计](../../../internals/specs/coordinator-command-center/design.md#design-42)、[出口](../../../internals/specs/coordinator-command-center/tasks.md#task-42-5)和 [v3 全图](../../../prototypes/v3/README.md)。复用三个原目录，保留第三轮分支。开工、恢复和提交前先看 `git status --short`、`git log -3 --format=full`，再核对 `git rev-parse codex/42-r4.1-base` 和对应任务卡。

| 指令 | 工作区 | 分支 | 核对 |
| --- | --- | --- | --- |
| 执行 42 B4 | `/Users/river/.codex/worktrees/42b1/Baton` | `codex/42-r4.1-b` | `node tools/task-42.mjs B4 --ready` |
| 执行 42 C4 | `/Users/river/.codex/worktrees/42c1/Baton` | `codex/42-r4.1-c` | `node tools/task-42.mjs C4 --ready` |
| 执行 42 D4 | `/Users/river/.codex/worktrees/42d1/Baton` | `codex/42-r4.1-d` | `node tools/task-42.mjs D4 --ready` |

## A4 的共享入口

[领域契约](../../../../apps/server/src/domain/types.ts) · [Web 响应](../../../../apps/server/src/server/types.ts) · [请求核权与回读](../../../../apps/server/src/server/resolve-action.ts) · [角色资格](../../../../apps/server/src/server/fleet.ts) · [复验启动](../../../../apps/server/src/agents/integrations.ts) · [意图和回执](../../../../apps/server/src/store/recovery.ts) · [停止回执](../../../../apps/server/src/server/task-stop.ts) · [合成样例](../../../../apps/server/tests/fixtures/resolve-action.ts) · [共享用例](../../../../apps/server/tests/unit/resolve-action.test.ts)。

接口走 Web `POST /api` 的 method 和 params，必须有当前用户的指挥台 Cookie 及项目、任务访问权。写入和原键回读限 owner。所有入口都从凭据取身份。原任务属其他项目、失权或调用渠道错误返回 403。换项目后丢弃原页待提交动作与迟到响应。无权时隐藏认证详情和依赖摘要。A4 保留 v12，使用现有 submissions 与认证尝试记录。

| 入口 | 参数与返回 | 使用约定 |
| --- | --- | --- |
| `resolve_action_get` | `ResolveTarget` 为 projectId、taskId、itemId、requestId。另可带 returnId。返回 `ResolveAction` | 四项取自 I3 同一行。去设置保留四项和 returnId，回来重新查询，使用新 path 和 version。已关闭、换决定或换目标返回 409，指向 04。其他种类走原专用入口。 |
| `resolve_action_set` | `ResolveCommand` 带四项、version、idempotencyKey 及下表唯一动作。返回 `ResolveReceipt` | 服务端重读原请求与角色。仅可发送动作所需字段。混合授权 400，旧版本、不可用选项或同键改参 409。同键同参只读原回执。 |
| `resolve_receipt_get` | projectId、taskId、原 idempotencyKey，返回 `ResolveReceipt` | 超时或重连先查原操作。找不到回执 404 时重读原事项，不能换键自动重发。只读该 attemptId 的认证状态，不能取工具的最后一次结果代替。 |
| `task_stop_get` | projectId、taskId，可附原 idempotencyKey，返回 `TaskStopReceipt` | 首次取 version。超时后按键查询，换执行尝试 409。accepted、stopConfirmed、executionHeld 分开显示，unknown 保留占用。 |
| `task_stop_request` | projectId、taskId、version、idempotencyKey，返回 `TaskStopReceipt` | 仅当 canCancel。复用内核取消，未确认停写时不放行替补。队列使用 I1 原合并入口，不能用任务取消替代。 |

| action | 额外字段 | 约束与接入进度 |
| --- | --- | --- |
| `reverify` | roleKey、布尔 continueAfterPass | 一次单角色认证流程，可能消耗模型额度。角色键绑定工具、角色、版本、登记指纹、当前启动文件指纹和证据。复验记录与尝试号一起提交后才启动。A4 支持 false，true 仅在 I4 接通消费逻辑且 canContinueAfterPass 时可选。默认不勾。 |
| `retry_routing` | 无 | canRetryRouting 为真才允许。保留现有重试事务，queueOnly 表示仅有容量限制。requeued 仅证明重新排队。 |
| `approve_dependency` 或 `reject_dependency` | previewDigest | 仅对返回的 dependency.digest。当前 preview_unavailable，I4 接入后展示包名、旧版和新版、文件、锁摘要、联网、脚本及单次缓存范围。拒绝绝不构建。approved 和 buildJobId 分开，不修改全局脚本权限。 |

## 各线交付

- **B4 · 42.5.1～2** 独占 `workflow/dispatch.ts`、`workflow/scheduler.ts` 和新增的工作流恢复、依赖授权模块。专属测试用 `tests/unit/recovery-workflow.test.ts` 与 `tests/fixtures/recovery-workflow.ts`。在 `workflow/recovery.ts` 导出 `createRecoveryWorkflow(store: Store, hooks: RecoveryHooks): RecoveryWorkflow`。领域定义为准，禁止工作流依赖 server。A 提供 hooks.current、requeue、build。B 提供 preview、decide、advance。
  - 在 advance 读取 pendingContinuations。只处理用户选择的原尝试，核对原请求、决定、阶段、输入、契约、策略、候选和 recoveryEvidence，核对认证 previous、probed、observed 与当前注册指纹、角色证据及资格。即使认证 ready，任一项不符、取消、替换、失权或失败均不得自动派工。只有原权限与证据仍有效且没有其他执行占用时，在同一事务内先 settleContinuation 再调用 hooks.requeue，失败一起回滚。调度和真正派工仍须重查，旧检查按原规则保留。
  - preview 只读真实变化。decide 在原事务持久化本次授权或拒绝。advance 在提交后复核权限、范围、摘要才可调用 hooks.build，用 ticket 幂等，在事务内调用 recordDependencyBuild 记回执。无法证明范围时保持不可用。不得用通用回答、已有缓存或全局脚本选项代签。
- **C4 · 42.5.1～2** 独占 `apps/web/`。使用上述类型与真实响应，覆盖 04、13～16、23～26 的桌面、窄屏和展开态。区分登录、额度、认证、容量和停写，解释已保留工作、下一步、预计调用和影响。原卡重查、设置返回、明确手动继续、拒绝、超时查回执、迟到结果和跨项目失效均需可见。范围扩大与豁免保留独立入口。队首阻塞沿用原 entryId 与 generation，区分本地同步和远端推送。
- **D4 · 42.5.1～2、42.8.1** 只写 `apps/server/tests/unit/recovery-entry.test.ts` 与 `apps/server/tests/fixtures/recovery-entry.ts`。从正常入口构造换指纹、原请求被替换、跨项目返回、拒绝、迟到回执和重启。未授权派工与拒绝后构建均为零，原派工至多一次，确认停写前执行权持续。随回执交用例名和待接位置，禁用真实模型。
- **I4** 三线提交和回执齐备后在集成目录执行 `执行 42 I4`。按 B4 → C4 → D4 接入。A 在 [App](../../../../apps/server/src/server/app.ts) 接入 workflow、tick、原用户权限复查、重排和缓存构建，核对入口与后台重启，更新共享用例的开放条件。确认旧入口不能绕过版本、依赖和停写约束。任何旧卡接管新请求或未停写可重派路径都阻止开放。接口变化走 X。

## 验证边界

I3 和 A4 均为 0 组产品测试。A4 在 Node v24.15.0 下读取上述改动的 11 份服务端 TypeScript 文件，语法与语义诊断为 0。共享用例已写，未运行。各线按卡只交本地提交、用例、验证范围和未验证项，默认不构建、不跑产品测试、不推送。V 集中回归，L 单列真实调用、原生端与人工演练。
