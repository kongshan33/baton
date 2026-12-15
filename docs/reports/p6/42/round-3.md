# 第三轮交接 · r3.1

2026-12-14 · A3 发布。接续 [I2 产品](round-2.md#i2-接入--i21) `3a999ca75c893d0be0baebfa955f60b8cdfcf8f2` 与回执 `2a70db1bb71cdba7d34aa321f2c670df4f542631`。用户从 I2 确认开工后可以离开，再从首页、铃铛或菜单找回原事项，查看这一版证据并决定是否入队。42.4.1～3 尚未签收。41.4.6 与日常样本保持暂停。

## 领取与范围

先看 `git status --short` 和 `git log -3 --format=full`，共同起点用 `git rev-parse codex/42-r3.1-base` 取得。重读 [R39](../../../internals/specs/coordinator-command-center/requirements.md#requirements-42)、[42.4 设计](../../../internals/specs/coordinator-command-center/design.md#design-42)、[任务出口](../../../internals/specs/coordinator-command-center/tasks.md#task-42-4)和 [v3 桌面、窄屏及展开图](../../../prototypes/v3/README.md)。上轮已完成接入，三个原目录可独立开工。保留旧分支。

| 指令 | 工作区 | 分支 | 写入前与提交前 |
| --- | --- | --- | --- |
| 执行 42 B3 | `/Users/river/.codex/worktrees/42b1/Baton` | `codex/42-r3.1-b` | `node tools/task-42.mjs B3 --ready` |
| 执行 42 C3 | `/Users/river/.codex/worktrees/42c1/Baton` | `codex/42-r3.1-c` | `node tools/task-42.mjs C3 --ready` |
| 执行 42 D3 | `/Users/river/.codex/worktrees/42d1/Baton` | `codex/42-r3.1-d` | `node tools/task-42.mjs D3 --ready` |

## A3 提供的接口

[领域类型](../../../../apps/server/src/domain/types.ts)、[响应类型](../../../../apps/server/src/server/types.ts)、[分页、计数与事务入口](../../../../apps/server/src/server/today-shared.ts)、[版本与比较](../../../../apps/server/src/domain/report-version.ts)、[个人视图](../../../../apps/server/src/store/today-views.ts)和[合成样例](../../../../apps/server/tests/fixtures/today.ts)共同发布。真实提供者由 B3 实现，A 在 I3 接入 `server/app.ts` 和 `server/server.ts`。A3 未开放新 RPC。未取得新字段时保留旧读法，未知计数不可显示为零，不可代填操作权限。

| 入口 | 请求与返回 | 约束 |
| --- | --- | --- |
| `today_get` | `TodayQuery` 的 projectId 必填，section、cursor、limit 可选。返回 `TodayView`，保留 tasks、requests、summary、mergeQueue，新增 projection。 | 首次五区首屏，每区默认 20、最大 100。续页带原项目、分区及 nextCursor，只返回该区。总数取完整快照，按 key 合并同一快照的页。游标格式错误 400，快照变化 409，从首屏重读。 |
| `needs_you_list` | 保留 items 和旧游标。通配 owner 跨项目首屏增加 `today?: TodayMenuCounts`。按项目查询用 `today_get` 的 counts。 | 每条请求独立 itemId。I1 的交付阻塞保留 entryId 和 generation。限项目用户不能改用跨项目入口。 |
| `today_view_set` | 只传 `{key, expectedRevision, action}`。用服务端提供的 view.key、view.revision 和 allowed。回 `{applied:true, duplicate, revision}`，再读实际分区。 | 限有 Cookie 的指挥台 owner。任务或项目失权 403，旧对象或旧修订 409。仅同版本、同动作、同前置修订的上一笔成功写入可重复确认。超时先读回。 |
| `task_report_get` | 保留按 taskId 读历史。版本链接首次读取同时传完整 `ReportLocator`，旧链接不能跟随新版本。返回原报告、平铺的 `ReportActions` 和其中的 decision。 | 接受、入队、退回、本地与推送各自取证。只有本次可核实的事实才展示为完成。pushAfterMerge 为 null 时不得承诺远端结果。 |
| `merge_enqueue`、`task_rework` | 分别使用完整 `ReportActionBinding`，附现有 commitMessage 或必填 reason。不同操作使用不同幂等键。 | 先看各自 can 与 DisabledReason。写入时仍须在事务中按原版本和权限重验。超时先读回原队列或关联任务。 |
| `GET /menubar/status` | `TodayMenubarStatus` 保留 running、activeRuns、draining、needsYou，增加 awaitingAcceptance、today。 | 菜单与铃铛分别显示未决事项数、待验收数。授权、项目或对象变化须更新 ETag。不可用时显示未知。 |

`today_views` 在 v12 按主体、项目、类型、对象及版本保存，初始 revision 为 0。request 允许 defer / clear_defer，candidate 允许 save / restore，inspection 允许 mark_read / mark_unread。后一动作只能撤销前一动作。所有写入都不修改任务、入队或接受事实。打开页面、关闭通知和切换项目没有写入效果。旧库升级先备份，v11 不能直接打开 v12。开发只用各自隔离库。

## 42.4.1 投影表

按主规格中的优先级归位，先裁权限，再去重、归组和计数，最后分页。`projectionCases` 给出 19 种输入和预期。`needPages` 第 1 页为 r1，第 2 页重复 r1 并带 r2、n1。合并后 r1、r2 同属 blocked，n1 是项目通知。`exampleRows()` 的 `expectedCounts` 为 3 条决定、2 张决定卡、2 份验收（含 1 份检查）、1 项处理中、1 份草稿、0 份已收起。以下按同一主体和当前版本判断。

| 原始事实或变化 | 主位置和计数 | 拒绝或恢复 |
| --- | --- | --- |
| DONE 同时有两个请求，重复一页 | decisions 一张卡，两条决定，验收 0 | 两个请求可分别操作，稍后只改顺序。抽检、人工门禁和交付阻塞同样优先。 |
| DONE 无阻塞，尚未处置 | acceptance 一份 | 打开不消费。暂存进 saved，恢复或新候选重新出现。 |
| 活动合并、已受理停写 | processing | 等待停写不能显示已停止。成功合并或退回后旧结果回历史，关联草稿独立展示。 |
| 入队后又撤回 | 有效候选回 acceptance | 用最近一次对应的 cancelled 条目 ID 更新 resultVersion，旧暂存及旧写入不能命中新版。 |
| 目标前进或证据失效 | 未处置结果可见并说明原因 | 旧报告链接和旧操作拒绝。L3 仅有 L2、缺证、豁免和基线失败应逐项呈现。可退回与可入队独立。 |
| 检查报告未读 / 显式已阅 | acceptance / saved | 只能切换已阅。R41 接入真实检查来源前不造数据。 |
| 授权收窄、断线、SSE 缺口 | 清理失权数据，重新读可见快照 | 不能用旧缓存证明为空。分页游标不得充当事件游标。 |

## B3 · 42.4.1、42.4.3

先在专属单测中按表构造真实存储输入，再实现 `server/today.ts`、`server/needs-you.ts`、`workflow/report.ts`、`workflow/report-actions.ts`。保留 I1 的原请求定位和恢复代次。逐项读取未决请求，禁止只取每任务第一条。先用项目和 itemId 去重，任务用 `todayObjectKey(projectId, taskId)`，项目级事项传第三个参数 itemId。每个请求由 `todayRequestKey` 与 `todayControl` 取得视图。相同时间用稳定键排序。全量行中不混入刷新时刻、临时授权令牌和相对时间。

- 在 `server/today.ts` 导出 `projectToday: TodayProvider`，即 `(store, principal, projectId, {now, canWrite}) => TodayRows`。返回授权内完整、已排序、唯一归位的五区，供 A 分页和 D 汇总。无权任务或项目级通知按原 taskIds 规则排除。不可确认空收件箱时保留原失败语义。禁止逐行跑 Git、检查或模型。
- 同一文件导出 `todayNotice: TodayNoticeProvider`，入参为 `(store, {projectId, taskId, sourceEventId}, now)`。核对原事件（`core:<cursor>`）的候选和契约后生成绑定。不能仅按当前任务版本补齐旧事件。没有可靠结果则返回 null。用 `reportTarget` 构造项目内路径。投影、原通知及报告共享同一结果和报告版本。用 `resultVersion` 记录结果身份，reportVersion 另绑证据、门禁、目标提交、远端、推送配置和处置状态。保持版本与调用者的写权限独立。
- 保留 `reportActions` 前四个参数，追加可选 `actorId?: string` 以读个人视图。缺主体不返回可写视图。保留 `requireReportAction` 两个动作的实际门禁，分别返回原因。`available`、`reworkOnly`、`expired`、`withdrawn`、`delivered` 给出成功和拒绝示例。不得从 DONE、入队或同步推断另一个事实。

## C3 · 42.4.2、42.4.3

独占 `apps/web/` 与其测试，只从两份公共类型文件做 type import。按 11、12、17、18 接 Console、NeedsYou、RunningTasks、铃铛和历史，保留导入、继续草稿、取消与首次行动。按 19～22、27 接 ReportView 和队列。项目筛选读本项目数，账号数字按原权限读取。失权、过期和响应乱序时清掉旧视图及旧动作。缺少可用视图时不能本地模拟成功。

通知路径用 `/?project=P&report=T&candidate=C&specVersion=N&resultVersion=R&reportVersion=V`，没有候选时省略 candidate 并禁用候选操作。每个字段只接收一次。过期回列表，不能默默打开下一版。先展示本次要求、实际独立性、证据与偏差，再给去向、推送后果和独立的动作原因。保留三道门禁与历史展开。退回仍需填写未满足的条件。

## D3 · 42.4.1、42.4.2

独占 `server/menubar-status.ts`、`server/notify.ts`、`apps/macos/` 和专属用例。对齐 02、06，保留 [I2 快捷委托](../../p7/42/round-2.md)。`menubarStatus` 在原四参后追加 `provider?: TodayProvider, now?: number`，用 `todayMenuCounts` 汇总可见活动项目。保持调用方兼容，缺提供者不伪造验收数。Notifier 构造器在现有 store、now 之后追加可选 `TodayNoticeProvider`。用合成回调并行开发，I3 由 A 注入真实实现。

保留通知设置、I1 原事项、投递防重及锁屏脱敏。结果产生时保存原绑定，点击时重验用户、原项目、原对象与版本。旧通知缺绑定或版本过期时明确引导回列表。覆盖重投、断线、同数换项、SSE 缺口、撤权和旧菜单响应。不得在原生端增加入队或验收授权。

## I3 接入与验证

各线按[回执格式](../../../internals/parallel-42.md#交接与恢复)本地提交并停写，接口缺口交 X。A 收齐后按 B3 → D3 → C3 接入。由 A 接线分页、会话、跨项目计数、通知、原报告解析、写入与事件刷新，核对 01 → 07 → 12 → 06 → 19 → 22 → 27 以及 20 → 21。不提前切换 42.5。

A3 按仓库配置读取本轮 11 份 TypeScript 文件的语法和语义诊断，结果为 0。[共享用例](../../../../apps/server/tests/unit/today-shared.test.ts)与[迁移用例](../../../../apps/server/tests/unit/migrations.test.ts)已编写，尚未运行。I2、A3 和本轮普通支线按预算运行 0 组产品测试，V 集中回归，L 单列真实 MCP、通知、原生端及人工证据。没有迁移用户库，没有推送、部署或签收。

## I3 接入 · i3.1

2026-12-14 · 基线 `e21976f11ce5297e1f9e3502b50a0030504d6136`。B3、D3、C3 在原工作区通过 r3.1 的 `--ready`，已提交且工作区干净。四笔提交依次接入，暂存差异与原提交逐笔一致。A 的接线与用例提交为 `d0df8201936e9a0cb8dabe945da200a76bfbe040`。原分支和 [A0 图册](../../../prototypes/v3/README.md)保留。

| 来源 | 原提交 | 集成提交 |
| --- | --- | --- |
| B3 首页和报告 | `a2c6e87b10a17a7b72499064e96c87c341d8435e` | `7ea0821f1c89268b27353706ee2b5b8c09de5159` |
| D3 计数和通知 | `0774bb156c2ffe52a836f4e804decf8d44d4dabf` | `698067b62ee30d6fe489f3ae9c9ed77ea30925e3` |
| D3 原生端 | `73e6d04031c631d63da0335d63bcd0ba0c9f9e68` | `403da0091874f17bcef8e289f525f07c8a4f01ec` |
| C3 Web | `94d37e0e3a1a3f2233a0cc6106be085ee56eefc0` | `6a6dbdf898fc03877ab87b74acae77c7ea8b1d8e` |

### 子项与接线

- **42.4.1** [首页投影](../../../../apps/server/src/server/today.ts)按可见项目、任务和原请求归组。保留旧字段，首页、铃铛、通知共用逐条待办。稍后、暂存与恢复走带 Cookie 的用户视图命令。SSE 缺口重读快照，完整一页都被权限过滤也能找回后续服务事件。见[投影](../../../../apps/server/tests/unit/today-projection.test.ts)、[多请求](../../../../apps/server/tests/unit/today-needs.test.ts)与[分页和视图](../../../../apps/server/tests/unit/today-shared.test.ts)用例。R41 的只读来源尚未开放。
- **42.4.2** [Web 指挥台](../../../../apps/web/src/Console.tsx)接入分区、分项处理、历史和停止进度。菜单按账号汇总有权项目，项目首页单独计数。完成事件只向原结果发通知。兑换与浏览器取链接两次核对原事项，过期不跟随新版本。超时回执保留历史，已处理的投递不重播。见 [Web 用例](../../../../apps/web/src/TodayProjection.test.tsx)、[HTTP 用例](../../../../apps/server/tests/unit/p7-notifications.test.ts)与[原生交接](../../p7/42/round-3.md)。
- **42.4.3** 01 → 07 沿用 I2 的草稿确认，12 从运行页看停止进度，06 由原事件返回 19。报告先列本次证据与去向。入队和退回分别检查 Web 会话、项目、结果、报告版本及操作资格。22 → 27 分开读接受、入队、本地同步和推送。20 → 21 只可退回时保留原因，若同时撤销了排队，关联任务仍绑定原结果。重用键改动版本或动作拒绝，原请求重放只取已存在的记录。见[报告证据](../../../../apps/server/tests/unit/today-evidence.test.ts)、[写入与回读](../../../../apps/server/tests/unit/p0-rpc-wiring.test.ts)和[页面用例](../../../../apps/web/src/ReportDecision.test.tsx)。

### 验证状态

上述路径按源码、调用方和用例静态核对。Node v24.15.0，按仓库配置读取与 r3.1 基线相比改动的 24 份服务端、40 份 Web TypeScript 文件，语法和语义诊断均为 0。差异检查通过。支线与 I3 均为 0 组产品测试。未运行迁移、浏览器、Swift 套件、默认回归或真实入口，未升级用户数据库。V 和 L 分别补验证，42.4.1～3 均未签收。接续 A4。

## T · X r3.2

2026-12-15 · 在 `f2fbec8` 上只发 C3。V 的 E01～06 暴露出新版验收卡仅列等级代号，且未逐项解释缺少文件定位。按 42.4.3 修复新版报告，保留原版和逐项证据，不改决策、授权或接口。限定 `apps/web/src/` 内受这些失败影响的展示及组件断言。按 `node tools/task-42.mjs C3 --ready` 交付。浏览器用例与集成由 A 在 T 处理，B3、D3 不重发。

**T 接回 · r3.2**　2026-12-15，基线 `be6f0f46f362ddc16a2e4fec880d0b52d155fb8f`，`codex/42-r3.2-c` 的 `fa09a7370657fa4a9bc78b7dbc4ad01a67bce04e` 接为 `64b46dc2ee54242a57ed80ca8a62f3d2f13b6035`。变更限于 `apps/web/src/` 的 `ReportDecision.test.tsx`、`components/ReportReview.tsx`、`components/ReportView.tsx`、`components/gateLabels.ts`。42.4.3 的报告独立性标记和缺少文件定位说明恢复。E01～06、C3 组件定向通过，证据清除时实际等级显示未知，不能凭要求等级入队。共享接口不变，C 已停写。命令、失败批次和未验范围见 [T 复测](../42-verification/t-i7.3.md)，回到 A 的 i7.3 交接。
