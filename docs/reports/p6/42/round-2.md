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
