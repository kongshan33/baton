# 第五轮交接 · r5.1

2026-12-15 · A5 发布。接续 [I4 接入](round-4.md#i4-接入--i41)的产品提交 `41b8cbc746d98d1b70e1a8de0f625eb8a1eefb40` 和回执 `cb1e17323a0a55653c57fc289312f5abc1966e05`。本轮处理 42.6.1 与 [A0 路径 C](baseline.md)。已有改动从 28 选择两个本地分支，确认固定提交及范围后到 29，查看 30 或 33。31 保留原报告并提示重选。即使全部通过，检查始终只读。普通任务仍走草稿确认、候选与入队。选区、32 的修复、外部失败导入保持关闭，41 断点与原图保留。

## 领取

先看[并行手册](../../../internals/parallel-42.md)、[R41](../../../internals/specs/coordinator-command-center/requirements.md#requirements-42)、[42.6 设计](../../../internals/specs/coordinator-command-center/design.md#design-42)、[逐项出口](../../../internals/specs/coordinator-command-center/tasks.md#task-42-6)及 [v3 图册](../../../prototypes/v3/README.md)。在原目录检查 `git status --short`、`git log -3 --format=full` 和 `git rev-parse codex/42-r5.1-base`。开工、恢复与交付前用本线操作码核对。保留第四轮分支和原回执。

| 短指令 | 工作区 | 分支 | 任务卡 |
| --- | --- | --- | --- |
| 执行 42 B5 | `/Users/river/.codex/worktrees/42b1/Baton` | `codex/42-r5.1-b` | `node tools/task-42.mjs B5 --ready` |
| 执行 42 C5 | `/Users/river/.codex/worktrees/42c1/Baton` | `codex/42-r5.1-c` | `node tools/task-42.mjs C5 --ready` |
| 执行 42 D5 | `/Users/river/.codex/worktrees/42d1/Baton` | `codex/42-r5.1-d` | `node tools/task-42.mjs D5 --ready` |

## A5 共享接口

[领域类型](../../../../apps/server/src/domain/types.ts)与 [Web 类型](../../../../apps/server/src/server/types.ts)是共同声明。[服务端](../../../../apps/server/src/server/inspections.ts)按本地 Web Cookie、项目所有者及项目范围核权，拒绝仅获任务授权的凭据。生产默认未接执行器，来源返回不可用，准备和确认拒绝。下列调用只处理已登记项目，不接受路径、命令、工作区文件或交付授权。外部 MCP、CLI、消息和普通链接不能代为确认。

| Web RPC | 参数与返回 | 约束 |
| --- | --- | --- |
| `inspection_sources` | projectId → InspectionSources | available 仅表示选择器可用。短分支名取 branches，defaultBase 可为空。selectionEnabled 和 repairEnabled 固定为 false。 |
| `inspection_prepare` | PrepareInspection → InspectionReceipt | projectId、baseBranch、sourceBranch、idempotencyKey。生成独立 `inspection:` 编号。预览不执行检查。重选换键建新记录。 |
| `inspection_get` | projectId、inspectionId，可附 reportVersion → InspectionView | 仅打开和刷新。历史链接必须带原报告版本。核对 freshness、clearedAt、execution、stopRequested 与可操作项。过期保留历史，unknown 不判为当前。 |
| `inspection_start` | ConfirmInspection → InspectionReceipt | projectId、inspectionId、version、snapshotDigest、独立 idempotencyKey。仅 canStart 时由原发起人确认。复算原提交、范围和授权后才入队。 |
| `inspection_cancel` | 同 ConfirmInspection，另用操作键 → InspectionReceipt | 以最新版本请求。未领取可直接取消，已领取须等同一尝试停写。再次读取直到有终态，未知继续占用。 |
| `inspection_receipt_get` | projectId、原 idempotencyKey → InspectionReceipt | 网络超时先查原键，再按返回编号查询现状。命令回执中的版本只代表当时状态。重复提交原参数返回 duplicate，换动作或参数 409。查无回执 404 不自动换键。 |

[合成样例](../../../../apps/server/tests/fixtures/inspection.ts)的 `prepare` 选择 p 的 main → topic。按返回编号读取计划，再用原 version 与 snapshotDigest 确认。检查和独立审查材料齐备时，`allGreen` 得到只读 no_findings。失去作者证明、同族或覆盖不足时不能显示独立通过。换摘要、带 files、跨项目、重用键改参数或把检查 ID 交给 `refusedTargets` 中的写入口都应被拒绝。读写、旧回执和迟到停写见[共享用例](../../../../apps/server/tests/unit/inspection-contract.test.ts)。

[迁移](../../../../apps/server/src/store/migrations.ts)将 v12 逐级升级至 v13。旧库先备份，原 operations 保留归属、状态、资源、取消人和回执。新增 inspections、inspection_commands，旧任务没有检查关联。操作恰好引用任务或检查一种，沿用活动资源及所有者唯一索引。旧程序回退用升级前备份。见[迁移用例](../../../../apps/server/tests/unit/migrations.test.ts)。不在用户库演练。

## 三线分工

### B5 固定提交与隔离执行

- 仅写 `apps/server/src/{workspace,workflow}/inspection.ts` 及同目录 `inspection-*.ts`。专属用例和夹具为 `apps/server/tests/unit/inspection-workflow.test.ts`、`apps/server/tests/fixtures/inspection-workflow.ts`。在 workflow/inspection.ts 导出 `createInspectionProvider(store: Store, directory: string, drivers: DriverFactory): InspectionProvider`。DriverFactory 取 agents/types.ts。A 在 I5 接入 App，工作流不引用 server。
- sources 只列登记仓库本地分支。plan 与 freshness 只读且有界。按完整 refs/heads 名称解到两端提交和树，校验共同目录、对象类型、差异、排除项和预算。返回稳定排序的 InspectionPlan。repositoryDigest 绑定仓库身份，不泄漏绝对路径。作者与排除项须有来源。检查集合按已确认版本的全部 ID 绑定。首次交付前若未建立工作区策略，以 null 绑定缺省状态，不能由此获得工作区写权。无法安全隔离则拒绝。没有可用审查者时明确限制与未运行项。
- 只用 [Store 辅助函数](../../../../apps/server/src/store/inspections.ts)和既有 App.tick。advance(draining, admit) 从 inspectionWork 读取原 ticket。pending 交给 claimInspection(store, ticket, admit)，仅返回 running 且事务已提交才可启动。wait 保持排队，denied 不启动。running 或 unknown 只对账，禁止重启重复启动。停止服务时不接新活。drain 等待已启动的工作。不得伪造 Task、Candidate、MergeEntry、交付证据或新增轮询写者。
- 仅在服务私有副本执行离线检查与已授权的认证只读审查。核对树、身份、命令及边界。每项回传结果、未运行原因及证据引用。执行目录、索引与原仓库分离，不运行源钩子或使用用户密钥。按原操作、尝试、快照调用 settleInspection。不能确认停写时交 quiescent=false。确认停写并清理私有副本后再交最终回执。保留的报告只带脱敏证据和不透明引用，按 evidence 保留期或项目清除策略清理。禁止持久化原会话、源码副本或凭据到报告。

### C5 Web

仅写 `apps/web/` 的页面、导航、类型消费和专属测试，依赖与配置仍归 A。只用允许的两个类型入口。覆盖 28～31、33 的桌面和窄屏。确认前列出提交、差异、排除、检查、审查与可能的模型调用。等待、取消、停写未知、未运行、受限、已清理和重新选择分别显示。首页复用 TodayInspection，taskId 为 null，链接带 project、inspection、reportVersion。仅显式已阅或撤销已阅写 today_view_set。全绿不显示签收、入队、推送、修复或交付 DONE。

### D5 只读证明

只写 `apps/server/tests/unit/inspection-readonly.test.ts` 与 `apps/server/tests/fixtures/inspection-readonly.ts`。走 App、Web 原命令与控制器，使用隔离的临时源库、裸远端、已确认的离线检查及脚本化审查者。I5 才接入实际 provider。逐项记录源目录内容、索引、全部引用、远端和控制库前后快照，包含未选内容、来源漂移、作者未知、同族、全绿直调写接口、重启、取消、迟到回执和清理。单列真实检查与合成审查。交回可运行的用例名、断言与未接位置，禁止真实模型。

## I5 与验证边界

三线本地提交并按[回执格式](../../../internals/parallel-42.md#交接与恢复)停写后，由 A 执行 `执行 42 I5`，按 B5 → C5 → D5 接入。接口缺口走 X。I5 在集成版本按需 `npm run build:test`，仅跑 `node --test apps/server/build/tests/unit/inspection-readonly.test.js` 一组。核对逐项原始对照和写入拒绝，失败、缺证或零命中均不开放第六轮依赖。选区与修复另行验证。

A5 在 Node v24.15.0 下对 21 份服务端 TypeScript 文件做静态核对。首次检查发现准备样例与通用参数类型不兼容，修正类型后语法与语义诊断均为 0。未运行迁移、执行器、产品用例、浏览器或真实模型，未升级用户库。各支线默认 0 组产品测试，无推送、部署或签收。V 集中回归，L 单列真实调用、实机与人工演练。
