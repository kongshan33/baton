# 第二轮交接 · r2.1

2026-12-13 · A2 发布。接续 [I1](round-1.md#i1-接入--i12) 的 `3ca8cce9cc3d652d12eb5845f37c4d96511054fc`。本轮目标是用户从对话或菜单进入同一份草稿，看清依据与风险后再决定是否开工。42.2.1～3、42.3.1～3 尚未签收。保留第一轮分支、41.4.6 暂停和日常样本断点。

## 在原工作区领取

共同起点用 `git rev-parse codex/42-r2.1-base` 取得。先查本线状态，再运行表内命令。核对 [R37、R38](../../../internals/specs/coordinator-command-center/requirements.md#requirements-42)、[42.2、42.3 设计](../../../internals/specs/coordinator-command-center/design.md#design-42) 和 [v3 原图](../../../prototypes/v3/README.md)。同一发布的三条线可以并行，不互相切分支。

| 操作 | 工作区 | 分支 | 领取命令 |
| --- | --- | --- | --- |
| B2 | `/Users/river/.codex/worktrees/42b1/Baton` | `codex/42-r2.1-b` | `node tools/task-42.mjs B2 --ready` |
| C2 | `/Users/river/.codex/worktrees/42c1/Baton` | `codex/42-r2.1-c` | `node tools/task-42.mjs C2 --ready` |
| D2 | `/Users/river/.codex/worktrees/42d1/Baton` | `codex/42-r2.1-d` | `node tools/task-42.mjs D2 --ready` |

## A2 提供的接口

- [领域类型](../../../../apps/server/src/domain/types.ts)、[服务端类型](../../../../apps/server/src/server/types.ts) 和 [同一草稿的合成样例](../../../../apps/server/tests/fixtures/draft-handoff.ts)随基线发布。Web 只能从两份类型文件做 type import。样例中的 `success`、`stale`、`noReviewer` 说明成功、决定过期、独立审查者不足。`fullCapacity` 只表示暂时忙。不得把样例当作权限或产品实测。
- [交接与版本](../../../../apps/server/src/server/draft-handoff.ts)统一生成 `handoff`。项目、任务、当前状态、版本、四位短号和相对路径一起返回。`DraftProgress.summary` 只给计数，与 Web 确认卡的来源行分开。短号可能重复，按项目和权限取全部匹配，不能自行选第一条。
- [会话预填](../../../../apps/server/src/server/draft-prefill.ts)只支持 `complete`。旧服务缺能力声明时保留编辑并回退。`inspect`、`repair` 保留为受限意图，服务端拒绝。原文、附件和兑换码不得进入普通链接、日志或磁盘缓存。未取出的预填最多保留 60 秒，兑换不续期。
- [应用入口](../../../../apps/server/src/server/app.ts)和 [HTTP 兑换](../../../../apps/server/src/server/server.ts)由 A 独占。写入沿用 v11 的 submissions 表，本轮没有新增迁移。客户端不要自行构造版本、权限或可用性。

## B2 · 42.3.1、42.3.3

独占 `workflow/contract.ts`、`workflow/routing-facts.ts` 和必要的派工判定。为 `ContractBuilder.availability` 与 `startDraft` 的 extraGates 增加可选 `facts?: DraftStartFacts`。A 的 startGates 已传入实时事实，并保留 agent、gitIdentity。给 StartAvailabilityResult 增加 `assessment?: DraftAssessment`，保留 confirm、defaults。A 的 draft_get 已消费 assessment。

从真实字段、来源、决定与设置构造 summary。readiness 覆盖 draft、contract、target、identity、policy、checks、developer、reviewer、qa、capacity。按模式列出 blocks，明确标注无需 QA 的情况。独立组合不存在时两种启动均阻止，只有容量忙时可以排队。预览不占额度，启动事务和实际派工重查合格组合、独立性和所需 QA。不要修改 A 的版本算法和 RPC。缺完整预检时，带版本启动返回 409。

## C2 · 42.2.1、42.2.2、42.3.2、42.3.3

独占 Web，按 [01、03～10](../../../prototypes/v3/walkthrough.html#01) 和 07 两个展开态接入。保留未保存内容、手动编辑与调查失败回退。

1. 普通链接只接受唯一的 project、handoff、revision。带现有 Cookie 调用 `draft_resolve({projectId,taskId,revision})`，首次 `draft_get` 同时带 projectId、taskId 和 expectedRevision。失效或无权时不代开新版、不自动登录。短号用 `draft_lookup({projectId,shortId})`，多条先请用户区分。
2. 预填落点只接 project 和 prefill。用同一 Cookie 调 `draft_prefill_take({projectId,marker})`，marker 取自 prefill。仅取一次，410 时回退。展示并允许修改将要发送的文本，显式确认后才调用 `tasks_submit({projectId,inputId,goal})`，选用的上下文须在 goal 内可见。不得在打开、刷新或重连时自动提交。
3. draft_edit、draft_answer、draft_inferred_confirm、draft_suggestion_accept、draft_invariant_confirm、draft_developer_preference_set、draft_message_send、tasks_draft_start 均带 DraftWriteBinding。编辑字段放入 patch，启动显式选 confirm 或 defaults。每个新决定用新键，同一决定重试复用原键和原参数。收到受理回执后重读。409 时保留输入并展示差异，禁止移除版本重试。预检缺失时禁用新启动入口。

## D2 · 42.2.1～3

独占 `workflow/propose.ts`、`cli/mcp.ts` 和 `apps/macos/`，按 [01～06](../../../prototypes/v3/walkthrough.html#01)、02-hotkey 和 03-attach 接入。保留菜单断线态、取消和手动打开，离线数值未知时不可显示为零。实机步骤交 A，菜单验收计数等 I3。

1. 保留原 `propose:<projectId>:<inputId>` 记录的 taskId 和输入去重。A 在 baton_propose_task 外层补当前进度。只允许受信本机服务地址拼接 handoff.path，否则提供短号。用户 MCP 的 `baton_task_status` 传 projectId 加 taskId，或 projectId 加 source 为 proposal 和原 inputId。返回 found 与进度，未找到时返回 found=false 和 pending。不得按超时自动重提。
2. 菜单先核对 /health 的协议 2、draftPrefillVersion 1 和 draftIntents。用本机用户 Bearer 向 POST /exchange 发送样例 exchange 的独立信封。inputId 用 `quick:<UUID>`，只附用户明确选中的纯文本，最多 4 份。目标最多 32000 字符，文件名不含路径且最多 128 字符，每份最多 12000 字符，请求总计不超过 262144 字节。只经一次性 /open 兑换，不读前台，不代开工。
3. 本机 CLI 按原 inputId 查回时 source 为 quick。pending 只表示预填仍在等待取出。查不到结果也不能据此自动重发，保留编辑并由用户决定。

## 回交与验证

各线只提交本线文件和相应用例。按[回执格式](../../../internals/parallel-42.md#交接与恢复)记录依赖、反例、验证、按序 SHA 和停写状态。接口不足交 X。A 在 I2 按 B2 → D2 → C2 接入，核对真实 Web 每处写入均绑定版本，关闭旧入口绕过后再开放新确认流程。A2 暂保留现有未带版本的旧调用，尚无 B2 的角色预检和 C2、D2 的新客户端。

A2 对改动的 12 份 TypeScript 文件按仓库配置读取语法和语义诊断，结果为 0。已编写[版本与短号用例](../../../../apps/server/tests/unit/draft-handoff.test.ts)及[服务会话用例](../../../../apps/server/tests/unit/service.test.ts)，本轮发布不运行产品测试。普通支线默认 0 组，集中回归留给 V。真实 MCP 和原生实机证据留给 L。

## I2 接入 · i2.1

本地起点为 `39b538d2018eb2ae54f13b07a8f0d2b4384391ab`。三个工作区交付前无未提交改动，`--ready` 通过。按 B2 → D2 → C2 逐笔接入，暂存补丁与各笔原提交一致。未推送，未改 main。下表只记录实现。

| 操作 | 原提交 | 接入提交 |
| --- | --- | --- |
| B2 | `f1953a4526b01df8089faf6e5e2ebd6667e348e4` | `0d3641607d678d47d43ac53a6a61375bd4f78877` |
| D2 | `5ce44983a61ef47d9aaf9d1b69745ff0c1bf0b81` | `f8ced129f6e9ac229790e283e9e4e974b3f9a9c6` |
| D2 | `cba5d5e3a1989c760c39ad1e01670ad28a1fdd98` | `0d8f277525bb5a7c06b7bb4bdc4383492cff03fb` |
| C2 | `054c48f5a94e225d21de7508379d95e3a39bf440` | `39e82e862f9383e499934414337c206d35502e36` |
| I2 共享接线与用例 | A 在集成分支提交 | `3a999ca75c893d0be0baebfa955f60b8cdfcf8f2` |

### R37 · 两个入口

- **42.2.1** MCP 提议和查询以原项目、任务与输入标识为准。只拼接规范的本机地址。无会话回菜单，重号须选择。旧任务已离开草稿时只回读现状。新提议的 inputId 最长 200 字符。已对齐推送写入的行元数据与 Web 上的问题、决定和来源。用例见 [MCP 回执](../../../../apps/server/tests/unit/mcp-draft-handoff.test.ts)及 [Web 落点](../../../../apps/web/src/DraftLanding.test.tsx)。
- **42.2.2** 菜单和快捷键共用面板，只发送显式附件。预填仅在内存，浏览器取出后确认可见文本才起草。超时先按原输入查回，不自动重发。只支持 complete。见 [HTTP 会话用例](../../../../apps/server/tests/unit/service.test.ts)与 [原生交接](../../p7/42/round-2.md)。
- **42.2.3** 已准备演练步骤，未运行真实 MCP 或 macOS，未验证非前台唤起、旧通知和权限撤销。菜单验收数由 I3 接入。

### R38 · 一次明确开工

- **42.3.1** 预检读真实项目设置、目标、策略、检查、角色和排队快照，不预占资源。启动与派工重查组合。独立审查不足中止，容量不足可排队。见 [预检](../../../../apps/server/tests/unit/draft-readiness.test.ts)与 [路由](../../../../apps/server/tests/unit/draft-routing.test.ts)。运行时模型族仍需真实回执。
- **42.3.2** 确认卡区分允许范围和预计文件。手工修改先保存，冲突保留编辑并展示差异。导入原文仅供有权 Web 用户按需读取，核对任务、版本、相对文件和摘要后显示脱敏记录。文件缺失或不匹配则回原讨论。[组件用例](../../../../apps/web/src/DraftEditor.test.tsx)与[浏览器用例](../../../../apps/server/tests/unit/web-e2e.test.ts)尚未执行。
- **42.3.3** 已结束 A2 的无版本兼容期。八个写入及修改已有草稿的 tasks_define、draft_import 均要求 Web 会话、项目、任务、版本及幂等键。tasks_start 和 Web 直接提交 start=true 不再创建工作区或开工。重复提交只确认原回执，Web 重读进度。新增 [RPC 反例](../../../../apps/server/tests/unit/draft-start-rpc.test.ts)，调整旧交付夹具，区分启动前组合已缺失与开发开始后审查者失去资格。

### 核对与下一步

Node v24.15.0，按仓库配置读取本轮改动 TypeScript 的语法和语义诊断，服务端 29 份、Web 27 份均为 0。I2 改动已格式化并检查暂存差异。支线和 I2 均按预算运行 0 组产品测试。上述用例用于定位待验证路径。集中回归与真实入口验收分别留给 V、L，不签收六个子项。下一次发布 A3，沿用已授权的本地集成分支与三个原目录。
