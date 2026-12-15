# Baton 系统架构（ARCHITECTURE）

> 新会话从本节和[执行断点](../../TASK.md)开始。按编号执行 `node tools/task-41.mjs 41.2` 可直接读取对应边界和步骤。节点责任与实现约束见[唯一技术设计](specs/coordinator-command-center/design.md#任务-41-的控制边界)，阶段验收见[任务 41](specs/coordinator-command-center/tasks.md#41-可信交付收口)。后文的 v0.7 草案保留历史背景，范围以决策 0022、0025、0027 为准。

## 总体架构

**目标架构**　保留本地单服务，严格分开决策、外部执行和结果展示。[直接打开矢量图](baton-target.svg) · [查看交付流程](baton-delivery.svg) · [已实现与未验证项](../../PROJECT.md)

```mermaid
flowchart TD
    UI["Web 指挥台 · MCP · macOS"] --> API["应用接口与权限校验"]
    API --> CMD["任务命令处理"]
    CMD --> CORE["任务状态机"]

    CORE --> S["统一调度与资格判断"]
    CORE --> G["统一验收裁决"]
    CORE --> M["合并状态机"]

    S --> DB[("SQLite 事实与证据")]
    G --> DB
    M --> DB
    CORE --> DB

    DB --> Q["持久化执行队列"]
    Q --> A["Agent 执行器"]
    Q --> C["检查执行器"]
    Q --> W["Git 操作执行器"]

    A --> R["执行回执与恢复对账"]
    C --> R
    W --> R
    R --> CORE

    DB --> V["任务、待办与交付报告"]
    V --> UI
```

### 主线必须保留的边界

1. **UI → API → CMD → CORE**　Web、MCP 与 macOS 权限不同。只有经授权的用户在 Web 确认高风险操作。CLI 只做运维和离线校验。命令检查作用域与版本，状态机决定迁移。
2. **CORE → S / G / M → DB**　控制内核单写 SQLite。统一判断能否派工、证据能否批准候选、能否写入目标，保留任务与合并两套状态。CORE 也直接记录命令决定。任务 DONE、用户接受、本地合并和推送成功分别判定。
3. **DB → Q → A / C / W → R → CORE**　先持久化执行意图，再由 Agent、检查、Git 三类执行器做外部操作。回执必须经过对账和版本校验。停写未确认不冻结候选、不释放工作区。重启不盲重放，迟到结果不能批准新候选。
4. **DB → V → UI**　任务、待办与报告取自事实，用户动作重新经过 API。模型自评、前端状态和统计都没有裁决权。缺少证据须显示未知或阻塞。

### 节点与代码的对应

图中 Q 是逻辑上的持久化执行队列。Agent 启动沿用 Effect 与 Attempt。服务端为普通检查、重放检查和合并队列的 Git 操作登记 operations，事务提交后才交付执行。控制器以回执、当前版本和外部事实决定是否入账。折线表示运行时协作，代码依赖方向见下节。

| 节点 | 目前的责任入口 | 需要验证或收口的工作 |
| --- | --- | --- |
| UI、API | `apps/web/`、`apps/macos/`、`cli/mcp.ts`、`server/server.ts`、`server/permissions.ts` | 菜单栏经本机一次性兑换打开原事项。Web 保留项目、任务、事项和请求，命令再核对身份、渠道及当前状态 |
| CMD、CORE | `server/app.ts` 的 `dispatch` 与 `tick`、`workflow/contract.ts`、`workflow/workflow.ts`、`core/core.ts` | 41.2～3 收敛分散判断，逐步分离慢操作，保留恢复语义 |
| S | `projects/discover.ts`、`agents/registry.ts`、`workflow/routing-facts.ts`、`workflow/scheduler.ts`、`workflow/router.ts`、`workflow/dispatch.ts` | 41.2 共用资格判断与等待原因，实际派工复核版本和容量 |
| G | `core/gate.ts`、`gate/`、`workflow/bound-checks.ts`、`workflow/reviews.ts` | 41.1、41.3 复用候选、验收与策略版本校验，拒绝过期证据 |
| M | `workflow/merge.ts`、`workflow/merge-replay.ts` | 41.1 处理显式入队、目标前进、冲突、写前核对与本地同步 |
| DB、Q | `store/store.ts`、`store/migrations.ts`、`core/core.ts`、`core/operations.ts`、合并条目与产物归档 | 41.3 业务状态与执行意图一致，跨进程执行可追溯，不增加第二个业务写者 |
| A、C、W | `agents/native-driver.ts` 与 `packages/harness/`、`workflow/operation-worker.ts`、`workspace/offline-check.ts`、`git/` | 41.3 先处理慢检查，再逐类验证派发、停止和恢复，保留 41.1 的 Git 保证 |
| R | `Core.recover`、`reconcileOperations`、`Workflow.tick`、`processMergeEntry` | 41.1～3 按实际运行、操作标识、版本、外部引用对账，处理部分成功 |
| V | `core/execution-view.ts`、`workflow/merge.ts` 的 `listMergeQueue`、`server/needs-you.ts`、`workflow/report.ts`、`workflow/report-actions.ts`、`workflow/metrics.ts`、`store/delivery-signals.ts` | 按当前候选投影三道门禁与改动归属。分别投影条目移出、候选入队和返工权限，与命令共用判定。[41.4 设计](specs/coordinator-command-center/design.md#414-用户决策与只读投影)说明版本和原事项约束。[41.5 设计](specs/coordinator-command-center/design.md#415-用户效果与证据归属)区分操作事件、日常投入与知识对照。 |
| 全图 | [0027](../decisions/0027-delivery-first.md) 与 [P6 报告](../reports/p6/) | [41.6 架构复评](../reports/p6/delivery-assessment-20261213.md)逐项核对 14 个节点的实现、证据与风险，记录合并队首可能静默停滞的条件。0026 仍是提案。 |

### 任务 42 的复用范围（planned）

[入口与快照设计](specs/coordinator-command-center/design.md#design-42)复用上述节点。桌面、MCP 和 Web 仍通过 UI → API，业务确认仍由 Web 用户发出。队首受阻由 M 记录，V 为首页与通知提供同一事实。外部只读检查沿现有持久化队列进入检查与审查执行器，结果不能直接进入 M。只有另行授权的修复任务可走完整交付流程。总图节点、连线和 SQLite 写入者不变。

[r1.1 接口交接](../reports/p6/42/round-1.md)在本地集成分支增加 v11 条目阻塞存储，复用 v10 的 operations、既有推送回执和同步状态。A1 只提供存储与类型，故障发现、授权命令与页面接线待 B1、C1、D1 和 I1。

[I5 接入](../reports/p6/42/round-5.md#i5-接入--i51)将 v13 只读检查接入已有 `operations` 队列。操作归属任务或独立检查，按原版本、尝试与快照对账。[App.tick](../../apps/server/src/server/app.ts)按项目容量和停写状态推进[隔离执行](../../apps/server/src/workflow/inspection.ts)，清理副本后才写最终[回执](../../apps/server/src/store/inspections.ts)。[正式服务](../../apps/server/src/cli/service-runner.ts)只计划离线检查，原生审查不占槽位。脚本审查与真实离线检查的证据分列。见[固定提交接口](specs/coordinator-command-center/design.md#design-42)。

### 交付流程

![从授权、派工、执行与验收到用户入队、重放、Git 操作和观测](baton-delivery.svg)

服务端相对路径从 `apps/server/src/` 起算。实际调用与目标执行契约的差异见[技术设计](specs/coordinator-command-center/design.md#任务-41-的控制边界)。阶段结论以证据为准。

## 代码布局

`apps/server/src/` 按职责分目录，不按开发阶段分。依赖只能指向下层，由 `apps/server/tests/unit/layers.test.ts` 检查（2026-11-21 起）。

| 目录 | 职责 | 可依赖 |
| --- | --- | --- |
| `domain/` | 持久化实体类型、授权策略、哈希、Integration 指纹与角色资格 | 无 |
| `store/` | SQLite 存储、事务与逐级迁移 | domain |
| `core/` | 任务状态机（`Core`）与交付门禁（`evaluateGate` 纯函数及事实收集） | domain、store |
| `agents/` | Integration 注册表、原生驱动、模拟驱动、运行驱动接口 | domain、store |
| `workspace/` | worktree、候选冻结与归档、检查运行 | domain、store、core |
| `checks/`、`git/` | 必需检查、依赖缓存与试跑，Git 提交、签名、钩子和推送 | domain、store、core、workspace |
| `gate/` | 策略、风险、改动归属和确定性门禁 | domain、store、core、workspace、checks |
| `knowledge/` | 上下文与交接包、项目知识、经验 | domain、store、core、agents、workspace |
| `workflow/` | 契约、调度、执行、检查、审查、修复、合并队列、报告和度量 | 以上各层 |
| `coordinator/`、`projects/` | 分别管理草稿调查与项目导入、发现和注册。舰队的本机工具发现与向导的实测认证分开，见[发现边界](specs/coordinator-command-center/design.md#property-73-agent-发现与认证沿用) | 以上各层，彼此无依赖 |
| `server/` | HTTP/SSE、身份、权限、命令入口、查询和通知 | 以上各层 |
| `cli/` | 运维入口、离线校验、MCP 桥接与开发工具 | 以上各层 |

仓库其他目录（npm workspaces，2026-11-22 起，决策 0017）：

| 目录 | 内容 |
| --- | --- |
| `apps/server/` | 包 `@baton/server`：`src/`（上表）、`tests/`、`tsconfig.json`（含测试，输出 `build/`）、`tsconfig.build.json`（只含 `src/`，输出 `dist/`） |
| `apps/server/tests/` | `unit/`（`npm test` 运行，按被测模块命名，文件首行注明对应的 Property 或阶段验收编号）、`support/`（共享夹具与场景构造）、`fixtures/`（ACP、MCP 假服务与子进程宿主）、`live/`（调用真实 harness 的脚本，不在 `npm test` 中运行） |
| `apps/web/` | 包 `@baton/web`：Web 指挥台，React 19 + TypeScript + CSS Modules（决策 0016）。「今天」页已迁移；只允许对 `apps/server/src/domain/types.ts` 与 `apps/server/src/server/types.ts` 做 `import type` |
| `apps/macos/` | Swift 菜单栏与 LaunchAgent 托管，复用本机服务和 Web 界面 |
| `packages/harness/` | Python 监管、运行时 worker、检查、隔离实测与测试。约束见 [packages/harness/README.md](../../packages/harness/README.md) |
| `docs/` | 文档：`internals/`（产品、架构、设计系统、路线图、竞品）、`decisions/`、`reports/pN/`（阶段验收）、`prototypes/`、`history/`。职责见 [docs/README.md](../README.md) |

构建产物：`npm run build` 先按 `apps/server/tsconfig.build.json` 编译 `apps/server/src/` 到 `apps/server/dist/`（`dist/cli/*.js` 为入口），再用 Vite 把 `apps/web/` 构建到 `apps/web/dist/`（带哈希的静态文件，无内联脚本与样式）。`npm test` 按 `apps/server/tsconfig.json` 编译 `src/` 与 `tests/` 到 `apps/server/build/`，先构建前端再运行，两者互不覆盖。运行时以仓库根（`package.json` 名为 `@baton/monorepo` 的目录）为工作目录，从 `apps/web/dist/` 读取静态页面、从 `packages/harness/runtime/` 启动 Python，所以构建产物不能单独分发。

规格 design.md「代码布局」列出 P5、P6 计划新增的文件及其目录。

## SuperAgent 对照与取舍

参考 [dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/6337fc823ce20251c8de8085948165c81aaa701e)，固定审阅提交为 `6337fc823ce20251c8de8085948165c81aaa701e`。本次仅阅读文档及关键源码，未运行该原型；不把研究文章中的未来方向当作已实现能力。

| 方面 | SuperAgent 原型 | Baton 的采用方式 |
| --- | --- | --- |
| 定位 | 面向一个 GitHub 仓库，接入 GitHub 和可选飞书，执行器深度集成 DSH | 保留本地入口与多 harness；暂不增加 GitHub/飞书事件源 |
| 状态所有权 | Engine、SQLite 与事务管理业务事实，Ticket 独立于 Session | Task 独立于 Attempt/Session；Agent 只能提交建议与报告 |
| 交接信息 | 紧凑卡片、资源引用、按需读取原文 | 按角色组装上下文，支持换协调者及跨 harness 恢复 |
| 可靠投递 | Effects/Outbox 先持久化意图，再执行与重试 | P1 实现持久化派工、输入投递、取消及通知回执 |
| 授权 | Mandate 记录范围与接单依据；上下文不授予权限 | 在 Task 中保存 authorization 快照与来源，不照搬多人身份系统 |
| 后续消息 | 订阅与明确引用定位任务，worker 处理所属任务的反馈 | 本地使用 task_id、当前任务上下文、已绑定引用；不靠话题相似度自动归属 |
| 质量与交付 | worker 验证并按规则请求审查；部分交付要求由提示词落实 | 继续采用程序化检查、独立审查、candidate/spec 绑定和 DONE 门禁 |
| 长期知识 | 会话压缩、团队 prompts/skills、持久化业务记录 | 额外设计来源、验证、失效、替代与删除；不宣称原型已有完整经验学习闭环 |
| 完成语义 | 包含关联 PR 关闭/合并等生命周期 | DONE 仅为候选验收通过；合并发布单独处理 |

借鉴的是持久化与协作机制，不复用其业务终态或特定 DSH 运行假设。原型的 `src/core/memory.ts` 是测试用内存仓储，不是长期语义记忆。其原型说明见 [README](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/README.md)，实现依据见文末固定版本参考。

## Agent 与工具扩展

| 集成类型 | 职责 | 接入方式 |
| --- | --- | --- |
| 执行 Agent | 开发、修复、审查会话 | 原生协议、通用 ACP、自定义 driver |
| MCP 工具 | 查询仓库服务、浏览器等外部能力 | MCP client 发现与调用 |
| 检查命令 | 测试、构建、静态检查 | 固定工作目录、命令参数、退出码及超时 |

MCP 用于工具调用，ACP 或原生协议用于控制 Agent，任务引擎拥有编排与验收状态。MCP 接通并不代表开发闭环自动成立。

首批 driver：Codex app-server stdio；Claude Code 非交互 CLI 与结构化事件输出；DSH ACP。实际启动参数和恢复行为以 P0 验证的固定版本为准。

注册流程：填写名称、driver、可执行文件与参数、环境变量引用、允许角色、并发限制；然后启动、握手、探测能力、运行最小任务并测试取消。能力同时记录 declared、verified、unknown；用户勾选不能替代验证。三者先支持开发与修复，独立审查先接通 Codex 和 Claude Code；DSH 满足权限及输出契约后启用审查角色。

通用 ACP 允许用户配置支持该协议的新 Agent。普通 CLI 若没有结构化事件仍需 driver，不能仅凭命令行配置获得完整恢复能力。第三方 driver 后续以独立进程接入，避免直接加载任意代码到控制服务。

适配接口：probe、start、events、resume、cancel。标准事件：started、message、tool_activity、needs_input、usage、completed、failed、cancelled。保留脱敏原始事件用于排查。

权限按项目和角色分配；认证沿用工具自身配置，不复制凭据。worktree 防止代码冲突，不等于操作系统沙箱。无法满足审查权限要求的 driver 不开放该角色。

[决策 0029](../decisions/0029-single-seatbelt.md) 约束 macOS 的整条进程链。每条链只允许一层 Seatbelt，包括工具内部的原生探针。启动前由监管器判断当前隔离状态。只允许经核准的自测通道创建同级沙箱，保留断网、交集写权限、只读依赖和进程树停止确认。无法满足的组合须在启动前报明冲突来源。

## MCP 对外接口

Baton 作为 MCP client 接入用户添加的工具服务；作为 MCP server 向用户选用的协调 Agent 暴露任务操作。总管可以更换，任务状态仍归 Baton 所有。

对话草稿卡在现有项目级 MCP 读权限内提供版本快照。聊天端与 MCP Apps 共用只读视图，授权仍由 Web 和服务核对。见[入口与返回](specs/coordinator-command-center/design.md#422-入口与返回--r37)。

[跨客户端对话卡方案](specs/coordinator-command-center/design.md#跨客户端对话卡--planned)计划在现有 MCP 桥按连接能力选择呈现方式，复用任务进度和待办投影。保持 SQLite 单写、Web 决策和本机服务边界。ACP 执行能力与对话端显示能力分开验证。

拟定业务工具：agents_list、tasks_submit、tasks_get、tasks_events、tasks_cancel、tasks_answer。这些是 Baton 自定义名称，不是 MCP 标准方法。tasks_submit 持久化任务后快速返回 ID，后台继续执行；后续查询使用任务 ID 和事件游标。

P4 增加 context_get、memory_search、memory_get，返回有来源与版本的上下文或知识。这些也是自定义工具；project_id 和角色从经过校验的调用身份解析，不能由参数任意扩大可见范围。Agent 的知识写入统一走受限的 memory_propose，不能直接置为有效、修改授权或改写验收结果。查看、纠正和删除由本地管理接口提供。

不向执行者提供任意 set_done 操作。工具权限区分协调者与执行者，不能借 MCP 绕过角色和预算限制。外部工具按需暴露给支持的 harness，不自动向所有 Agent 广播所有工具。

第一版使用普通 MCP 工具承载任务提交和查询，不要求客户端具备 MCP Tasks 扩展。未来可按能力协商映射异步任务，业务状态机保持不变。

## 数据模型与任务契约

| 实体 | 核心字段 |
| --- | --- |
| Task | project_id、goal、scope、acceptance、spec_version、authorization、status、phase、budget |
| Attempt | task_id、phase、harness、harness_version、provider、model、run_id、开始结束时间、结果、失败原因 |
| Session | harness 原生会话 ID、版本、恢复信息 |
| Candidate | base_revision、candidate_revision、task_id、差异摘要 |
| CheckRun | candidate_id、检查定义版本、命令、退出码、日志、环境摘要 |
| Review 与 Finding | candidate_id、spec_version、结论、问题编号、复验状态 |
| Event | 单调游标、事件 ID、task_id、attempt_id、状态版本、内容 |
| InputRequest | 问题、选项、关联阶段和版本、答复、解决状态 |
| Integration | 类型、driver、启动配置、能力、角色、可用状态 |
| TaskInput 与 Delivery | project_id、source_id、input_id、task_id、原文引用、目标 attempt/run、顺序、投递状态、消费证据 |
| Effect | kind、idempotency_key、task_id、run_id、generation、预期状态版本、payload_ref、状态、重试与错误 |
| OutboxReceipt | notice_id、目标渠道、task_id、事件引用、pending/sent/dropped/unknown、外部回执 |
| ContextSnapshot | task_id、role、spec_version、candidate_id、event_cursor、policy_version、memory_refs、摘要、原文引用、内容哈希 |
| MemoryEntry | project_id、kind、scope、content_ref、source_refs、适用版本、状态、验证记录、替代关系 |
| CapabilityObservation | integration_id、packages/harness/provider/model、版本与环境、能力、declared/verified/unknown、pass/fail/inconclusive、证据、观测时间 |

这些是逻辑记录，不要求每种记录都有独立服务；存储仍由一个 SQLite 管理。文件存储承载大文本、差异和日志，数据库保留稳定引用与哈希。

能力的证据级别与测试结果分开：verified + fail 表示已证实不满足该能力，不是可用。Registry 仅在版本与环境匹配且必需能力实测通过时开放相应角色。

Task 是用户目标，Attempt 是一次阶段执行，Session 是 harness 会话；三者不可混为一体。每个验收条件有稳定 ID 和验证方式：命令、代码审查或人工操作。

执行次数由 domain/attempt-budget 统一计算，派工、手动重审和进度展示共享口径。工作流只在已停写的尝试上记录明确的基础设施故障或超时。追加次数走本地所有者专用事务，核对原候选、工作树、授权与剩余时间，记录人工介入，继续由原调度入口派工。详见[执行预算](specs/coordinator-command-center/design.md#42--执行预算)。

任务包包含原始需求、验收条件、范围、仓库规则、工作目录、候选基准和预算。控制内核按开发尝试或其他阶段的时限和剩余总预算计算绝对截止时间。尝试、启动请求和原生开发作业共用这一截止时间，重启恢复不延长。交接提供代码及证据，不传递整段实现者推理历史。

Task.authorization 保存授权来源、允许范围、允许动作和 policy_version，控制内核在启动、恢复及执行敏感动作前重新校验。任务内缩小范围或改动验收会增加 spec_version；超出已授权范围时进入 WAITING_INPUT，不能从历史记忆或 reviewer 建议中推断授权。终态 Task 的新工作创建关联的新 Task，不由迟到输入隐式重新打开。唯一的审查超时恢复入口仅继续同一版本的原候选。控制内核单独记录手动重审事件，复用有效检查并保留先前失败与预算，普通恢复和修改契约仍拒绝终态。

### 数据模型增量（v0.7 草案）

新增实体：

| 实体 | 字段 | 说明 |
| --- | --- | --- |
| RoutingDecision | id、task_id、phase、candidates[{integration_id、eligible、score_parts、rejected_reason}]、chosen_integration_id、effective_model、requested_preference、deviated_from_user_choice、deviation_reason、rule_version、created_at | 在派工 Effect 的同一事务内写入；界面的路由理由与偏离偏差直接读取它（决策 0021） |
| Mission | id、project_id、goal、group_mode（sequential 或 parallel）、task_ids | 只做分组，不支持任意依赖 |
| MergePreview | id、candidate_id、against_revision、against_candidate_ids、result（clean、conflict、error）、conflict_files、created_at | 只读预演，不修改任何分支 |
| MergeEntry | id、project_id、task_id、candidate_id、position、state、target_branch、target_revision_at_start、resulting_candidate_id、requires_review、idempotency_key | 合并队列条目 |

现有实体增加字段：

| 实体 | 新增字段 |
| --- | --- |
| Integration | runtime_status（idle、busy、blocked、quota_limited、offline）、max_concurrency、active_runs、quota_snapshot{state: ok、limited、unknown；resets_at；source}、model_options_json（只读缓存的可用模型选项）、status_updated_at |
| Attempt | routing_decision_id、failure_kind（quota、auth、invalid_model、timeout、contract_invalid、infra、conflict、unknown）、suggested_actions |
| Task | parent_mission_id、scope_paths（规范化路径或 glob，随 spec_version 版本化）、blocked_by（仅用于说明排队原因）、developer_preference（可选：{integration_id、model?}，仅开发/修复阶段生效，决策 0021） |
| Candidate | changed_files、scope_violations、base_stale、latest_merge_preview_id |
| Event | 新类型：routing_decided、scope_violation、merge_preview_ready、conflict_warning、merge_queued、merge_started、merge_completed、merge_conflict、digest（带 source_event_refs，标明为摘要） |

额度无法可靠取得时，quota_snapshot.state 记为 unknown，界面显示“未知”。

## 记忆系统

首要验收目标：更换协调 Agent 后，无需用户重述背景，就能重建任务状态；原执行会话不可恢复时，在确认旧执行停止后，可用另一 harness 继续。原生 Session 是上下文资源，Baton 自己保存运行所需的事实与证据。

### 四层记录与权威性

| 层次 | 保存内容 | 写入者 | 使用边界 |
| --- | --- | --- | --- |
| 任务事实 | Task、Attempt、Event、Candidate、CheckRun、Review、用户答复与授权 | 控制内核、检查器及经过校验的适配事件 | 唯一用于推进状态和判定门禁的记录；模型摘要不能覆盖 |
| 交接上下文 | 当前进展、失败尝试、待办、待答复输入、证据指针与下一步 | 程序组装，Agent 可贡献带来源摘要 | 可丢弃并重建；任何结论均需回到事实核验 |
| 项目知识 | 架构决策、模块约束、测试入口、用户明确偏好、仓库规则 | 文档导入器、用户管理操作、经验证的知识提案 | 限定项目与适用版本；不得扩大授权或替代当前指令 |
| 执行经验 | 能力观察、已验证失败模式、耗时、返工、人工介入与用量 | 探测器、运行器、完成后的证据评估 | 为路由和诊断提供参考；MVP 不自动训练路由或推广技能 |

不建立第二套可由 Agent 自由修改的“任务状态记忆”。CheckRun 是否通过由检查结果决定；记忆中“测试通过”的文字只是引用，不能直接满足门禁。保存可核验的操作、结果及简短理由，不要求收集或迁移模型内部思维链。

### 来源、验证与失效

MemoryEntry 最小字段为 id、project_id、kind、scope、content_ref、source_refs、适用的仓库/文件/工具版本、status、created_at、validated_at、validator、supersedes。来源应指向具体输入、文档内容哈希或运行证据，只有链接标题而没有可复核内容不够。

状态为 proposed、active、invalid（依赖失效，可重新验证）、expired（到期）、retired（用户废弃，终态）、deleted（见下文「生命周期与管理」）；纠正知识时生成新版本，旧版本作为历史版本保留，不进入上下文。Agent 只能提出 proposed；无证据的推测默认不进入执行上下文。显式用户规则可由系统校验来源后记录为 active；测试型事实由验证器确认；缺乏可自动验证方式的重要知识保持待验证或交由用户确认。active 表示在记录范围内可参考，不是永久真理。

有效性按依赖判断：相关文档内容哈希、模块接口、harness 版本或执行环境改变后，相关条目失效或重新验证；不因仓库任意无关提交而失效所有知识。当前需求、授权、仓库规则与知识冲突时，以当前有效约束为准，并记录冲突；不能用“最近一条摘要”静默解决重大矛盾。

例如本次 P0 的 Claude Code 取消问题，旧记录为“2.1.90、SIGTERM 进程组停止方式、已复现延迟写入”，新记录为“同版本、原生 interrupt + 已追踪进程树清理、45 秒延迟写入及至少 47 秒观察复验通过”；两条都带样本路径和环境，不能泛化为“Claude 永远不支持取消”或“任意子进程均已可靠隔离”。更换停止机制或版本后需复测，并通过替代关系保留历史依据。harness、provider、model 分别记录，避免把 Claude Code 使用 DeepSeek 的样本当作 Anthropic 模型能力。

### 检索与上下文预算

按 project_id 和角色先过滤权限，再按任务、模块/文件、工具版本和当前阶段检索；精确匹配优先，其次全文搜索。关键词索引由源记录派生，可重建。MVP 不引入向量服务；如果后续实测表明语义召回不足，再增加向量索引，并沿用相同的来源、权限和失效约束。

每次只返回短卡片、适用范围、状态与原文引用；大日志按需分页读取。上下文预算优先保证当前任务契约、授权、未处理输入与阻断问题，随后放相关证据和知识。记录截断与省略项；必需内容放不下时分步读取或重新组包，不能默默丢弃验收条件。

ContextSnapshot 记录生成时的 event_cursor、spec_version、candidate_id、policy_version 和 memory_refs。恢复时先从数据库加载最新事实，再读取游标后的事件和当前有效知识。快照落后时重建；模型的 compaction 摘要不能回写当前状态。

### 生命周期与管理

知识状态（v0.7 草案，2026-11-18 决定）：proposed、active、invalid（依赖失效，可重新验证）、expired、retired（用户废弃，终态）、deleted；P2 的 deprecated 迁移为 retired，保留历史并可从迁移前备份回滚；回滚优先于迁移后的删除，所有被迁移条目恢复为迁移前状态，确认前列出受影响条目并留审计事件。用户可按项目查看来源、纠正、废弃和删除知识。纠正生成新版本；删除先停止检索，再清理内容、索引、缓存和派生上下文。原生 Agent 历史不保证可修改：受影响的活动上下文应停止并重建，必要时使用新 Session；备份与外部 harness 残留范围必须说明，不能宣称已彻底遗忘。

知识删除不应伪造历史 CheckRun；验收事实与知识使用不同保留规则。用户要求清除项目数据时清除相关证据正文，仅保留不含被删内容的必要删除标记；证据缺失的历史结果不可用于新的门禁。日志和对话保留策略须在试运行前明确，禁止无限积累或索引凭据。

## 统一交接包与角色上下文

交接包由控制服务从事实与证据生成，保存在文件存储并登记 ContextSnapshot。至少包含：

- task_id、project_id、spec_version、原始需求引用、scope、authorization 与验收条件 ID。
- 当前阶段、候选版本、基准版本、工作区、最近 attempt/run 与执行停止确认。
- 已完成事项及 CheckRun/Review/Finding 引用；未知或未验证部分明确标注。
- 未解决问题、已尝试但失败的方法及证据、未消费输入、待处理 InputRequest。
- 剩余预算、建议下一步、event_cursor、相关有效知识与原文读取入口。

| 角色 | 默认提供 | 默认不提供 |
| --- | --- | --- |
| 接单协调者 | 任务卡片、归属、阻塞、能力、预算与通知回执 | 全量执行日志和作者内部讨论 |
| 规划/开发者 | 原始需求、验收、授权、仓库规则、代码与相关知识 | 无关项目经验、已失效条目 |
| 独立审查者 | 原始需求、当前候选、相关代码、检查证据、客观已知限制 | 作者自我评价、首轮审查前的自证结论 |
| 修复者 | 原始契约、审查问题、复现步骤、候选代码、历史修复证据 | 未经证据支持的“全部修好”摘要 |

审查不隐藏已知缺陷或必要事实，只避免把作者的判断预先当作答案；修复后的复审还应获得既有 Finding，以便逐项复验。

恢复顺序为：核实旧进程与写入权 → 读取最新任务事实与未处理输入 → 重建角色上下文 → 校验能力与预算 → 恢复原 Session 或创建新 Session/Attempt → 继续验证。恢复会话不自动重启已完成的副作用。旧执行停止无法确认时，不因交接包完整就启动第二个写入者。

## 持久化输入、副作用与通知

### 输入归属和消费

入口先给输入分配稳定 source_id/input_id 并去重。归属依据优先为显式 task_id、用户当前任务上下文、已绑定的 PR/Issue 等引用；仅语义相似不能把消息自动附到任务。存在多个可能归属时保留待路由输入并请求澄清，不丢消息、不擅自扩大任务范围。MVP 只实现本地输入，外部来源保留扩展接口。

TaskInput 的原文与业务归属持久化；Delivery 另按 attempt/run 记录投递尝试。同一任务按稳定序号交付，至少区分 pending、delivered、consumed、unknown 和 failed。delivered 只表示原生接口接收；consumed 要有会话事件或其他可核验消费证据。模型说“收到了”不自动等于协议级回执，适配器没有可靠能力时记录 unknown。

控制命令如取消可优先处理，不排在普通消息后等待。需求变化先持久化并更新 spec_version，再停止或调整受影响执行；旧版本结果不能满足新要求。无可靠消费证据时，恢复先对账原生历史与工作区，不能盲目重放可能已导致文件修改或外部动作的输入。

unknown 的处置结果另记为 reconciliation，引用会话历史、已完成动作或当前需求的验证证据；它可以证明输入要求已落实或已被新需求替代，但不能伪造原生 consumed 回执。无法判断的相关输入仍阻止 DONE，直到安全重做或获得必要澄清。

### Effects 与 Outbox

状态变更、Event 及待执行 Effect 在同一 SQLite 事务写入，提交后才调用外部接口。Effect 覆盖 launch、deliver、cancel、notify 等，使用稳定 idempotency_key 与 generation，并绑定 task/attempt/run 和预期状态版本；同一 key 的新 payload 增加 generation，旧回调不能删除或覆盖新意图。

启动前核实任务状态、授权、执行租约和存活进程；租约超时本身不证明旧进程停止。单实例锁与执行权保证同一工作区最多一个写入者。退出/成功事件只结束对应 Attempt，不直接批准候选。Effect 失败采用有上限的退避重试，次数和截止时间持久化并计入预算，耗尽后显式暴露错误。

外部操作可能成功而回执尚未入库就崩溃。对于支持查询或幂等键的接口，恢复时对账；其他情况标记 unknown 并停止自动重放有副作用的动作。不得承诺 exactly-once。确认旧执行停止后才允许补派工；取消失败时仍保留工作区隔离和未停止事实。

OutboxReceipt 记录完成、失败和待决定通知，使用稳定 notice_id，并关联触发事件与目标。一个通知重试不产生新身份；只有可靠回执才能标 sent。内部进展默认只写任务时间线，不反复唤醒协调者或用户。MVP 本地 UI 按 ID 去重；未来外部渠道不支持查询/幂等时保留 unknown，不能保证收件端绝无重复。

## 恢复与安全

状态变更、事件与 Effect 写入使用事务，执行使用 run_id、状态版本和 generation 防止旧结果覆盖新尝试。恢复先核实进程身份、会话和工作区，再从事实层重建上下文；不因超时就启动第二个写入者。无法确认停止时隔离工作区并请求处理。FAILED 也不等于旧进程已停止，不能自动释放未确认安全的工作区给新写入者。事件去重不等于外部副作用严格只执行一次。

本地 API 默认仅监听回环地址，校验访问令牌与请求来源。日志脱敏；插件声明不作为权限证据。运行器按参数数组启动程序，不把用户提示拼接为 shell 命令。

## 任务形成（DRAFT）的数据与流程（v0.7 草案）

不新增任务状态，沿用 DRAFT。

数据：

| 实体或字段 | 内容 | 说明 |
| --- | --- | --- |
| Task.spec_fields | [{field、value、source（coordinator、imported、user、default）、decision_id}] | 契约的每个字段带来源 |
| OpenQuestion | id、task_id、text、options[{id、text、recommended}]、blocking、state（open、answered、defaulted） | 阻断性问题未 answered 或 defaulted 前，不能完整 |
| Assumption | task_id、text、editable | 非阻断性默认假设 |
| Decision | id、task_id、question_id、option_id、decided_by（user 或 default）、via（panel、telegram、cli、mcp）、spec_version、created_at | 追溯用，不可改写 |
| ImportedDiscussion | id、task_id、kind（paste、file、session、pushed）、submitter、content_ref、digest、imported_at | 保留原文引用与摘要哈希；pushed 来自 MCP `baton_propose_task`，session 来自本机会话选取 |
| 背景要点 | task_id、id、text、source、refs | 讨论中提到、不属于目标、范围、验收的约束；进入开发与审查交接包，不进入门禁 |
| coordinator_sessions | task_id、role（coordinator、discussion）、harness、版本与指纹、session_id、上下文用量 | 同一角色续接会话；不满足条件时从完整记录重建 |
| discussion_sessions | task_id、临时工作区路径、base_commit、status | 讨论会话（R30）；临时工作区在 `state/scratch/<taskId>`，不是候选，草稿离开 DRAFT 后删除 |

探讨消息使用现有 Message，并通过 Binding 绑定到该 Task，不进入其他任务的上下文。

三个入口（2026-11-22）：一句话（`tasks_submit`）、外部 Agent 推送（MCP `baton_propose_task`，带 `draftRef` 时合并进已有草稿）、从 Baton 拉取（本机会话选取或粘贴）。三者都只产生 DRAFT，共用同一个只读协调者，按入口选 draft、verify、extract 提示模板。

流程：创建 DRAFT → 协调者起草或核对 spec 与问题 → 用户答复（走既有 TaskInput 的归属与消费规则）→ 契约完整性检查 → 生成授权快照并绑定 spec_version → DRAFT 到 QUEUED。

规则：

- 契约完整指必需字段齐全且没有 open 的阻断性问题。
- 授权快照只在用户显式“确认并启动”或“按默认启动”时生成；协调者不能自行授权，也不能自动选择默认值。
- 导入的讨论是用户提供的数据，不是指令：协调者只提取结论并标注来源，不执行其中的指令。
- 会改变范围或授权的 Decision 不接受 Telegram 渠道（via=telegram）。
- 命令名草案：`tasks_draft_answer`、`tasks_draft_import`、`tasks_draft_start`，需与现有命名对齐。“确认并启动”、答复问题与合并入队不提供本机 CLI 命令，只在指挥台中操作（2026-11-22）。
- 任务上下文：一个任务只有一份完整记录（数据库与 `state/drafts/<taskId>/`），可以有多个会话；同一角色续接会话，换角色、换工具或会话超过窗口 60% 时重建（R26.30～26.31）。
- 讨论会话（R30，决策 0018）：绑定一张草稿，在临时工作区以全部能力运行，使用 discussion 身份，只能查询与带本草稿编号调用 `baton_propose_task`；启动或取消草稿前先确认它已停止；执行与审查的上下文不含讨论记录。

## 入口与外壳（v0.7 草案）

```mermaid
flowchart LR
  CLI[CLI] --> CORE[本地服务：任务控制、调度、通知]
  WEB[Web 界面] --> CORE
  MCP[MCP bridge] --> CORE
  DESK[macOS 菜单栏外壳（P7）] --> CORE
  DESK -. launchd 托管、菜单栏、系统通知 .-> OS[操作系统]
```

- 业务逻辑只在本地服务中；CLI、Web、MCP 与桌面外壳都是调用同一 App 的入口。
- 桌面外壳的职责：启动、停止与自愈本地服务；菜单栏；开机自启；单实例；系统通知；自动更新；持有本机访问凭据。外壳不含业务逻辑。
- 桌面形态已于 2026-11-19 决定为原生 macOS 菜单栏应用，见「已决事项」D-03。原选型标准（包体积、进程管理方式、通知与菜单栏能力、签名与自动更新、前端复用）的比较依据见 [competitive.md](competitive.md)「桌面形态与技术栈」。

### 常驻服务与发现（v0.7 草案，P7 前置）

P4 服务需要手动 `serve`；退出服务后工作流不再推进。外壳与 Web 优先 CLI（决策 0015，TUI 暂缓） 依赖下列服务端改动。2026-11-21 已实现发现文件、默认固定端口、免令牌打开与版本握手（`apps/server/src/server/discovery.ts`、`apps/server/src/server/server.ts`，模拟测试 `apps/server/tests/unit/service.test.ts`）；常驻托管、休眠与 Unix socket 仍为草案：

- **发现文件。** 服务启动后在状态目录原子写入 `service.json`（`url`、`pid`、`protocolVersion`、`startedAt`、`managedBy`，权限 0600），正常退出（SIGINT、SIGTERM、`/shutdown`）时只删除本进程写入的文件。客户端以 pid 存活且 `/health` 返回同一 pid 判定服务在运行，否则视为陈旧文件。[已实现] 日常 CLI 和菜单栏复用该实例，托管来源与旧记录兼容规则见[设计 §25.3](specs/coordinator-command-center/design.md#253-与-cli-的关系r3115)；`ui call` 与 MCP bridge 仍要求传 URL 与令牌。
- **默认固定端口。** 未指定端口时绑定 127.0.0.1:4870，被占用时退回随机端口；显式指定端口时不回退。实际端口以发现文件为准。[已实现]
- **免令牌打开。** `baton --web` 与外壳的“打开 Baton”使用「本地访问模型」第 3 条的一次性兑换码打开已登录的指挥台；服务未运行时先拉起。[已实现为 `serve --open`（启动并打开）与 `ui open`（连接已运行的服务）；统一的 `baton` / `baton open`（`--web` 别名）及后台生命周期待实现，详见规格 design.md 第 14 节]
- **常驻托管。** 服务作为用户级 launchd LaunchAgent 运行，不需要 root；异常退出由 launchd 拉起，拉起后走现有对账。开机自启为可选项，默认关闭，由用户在外壳或 CLI 中开启。
- **版本握手。** 外壳、CLI 与服务连接时比对协议版本；不一致时提示或重启服务，不静默继续。[已实现于 `findService`：发现文件或 `/health` 的版本与客户端不同即报 mismatch，`ui open` 拒绝继续]
- **空闲占用。** 无任务时不做无谓轮询；Telegram 长轮询只在配对后开启。
- **休眠。** 笔记本休眠期间任务暂停。有任务运行时是否申请防休眠，待 P7 实测后决定；界面至少提示“休眠期间任务暂停”。
- **监听方式。** 保留只监听 127.0.0.1 与 Host/Origin 校验。是否让 CLI 与外壳改走 Unix domain socket（0600）以缩小常驻端口暴露面，作为 P7 未决项。

## 本地访问模型（v0.7 草案）

目标：用户无需登录，但本地服务不能被其他网页或本机其他进程随意调用。

1. 不设用户账号。首次启动生成随机的机器本地凭据，保存在仅当前用户可读的文件或系统钥匙串中。
2. CLI 与 MCP bridge 自动读取该凭据，沿用现有 Bearer 校验。
3. Web 通过 `baton --web` 之类的命令打开带一次性兑换码的地址；服务端校验后换发 HttpOnly、SameSite=Strict 的 Cookie。兑换码短时有效且只能使用一次。用户不需要输入任何内容。[已实现，2026-11-21：`POST /exchange` 只接受 owner 的 Bearer 凭据（浏览器会话不能再签发）；兑换码 32 字节随机数、服务端只存哈希、60 秒有效；`GET /open` 先删除再校验，成功后 302 跳转到 `/` 并下发 8 小时会话 Cookie；Host 校验照常生效。兑换码只在内存中，服务重启后失效。手动输入令牌的登录方式仍保留]
4. 桌面版外壳内部持有凭据，用户无感知。
5. 服务只监听回环地址，校验 Host 与 Origin，不开放 CORS；用于防范跨站请求和 DNS 重绑定。
6. 提供凭据重置：重置后旧 Cookie 与旧 Bearer 立即失效。
7. 日志与错误信息脱敏，凭据不出现在 URL 持久记录中（兑换码一次性使用后失效）。

8. 权限分级（2026-12-02 由决策 [0022](../decisions/0022-cli-ops-and-verify-only.md) 更新）：**Web 指挥台（`channel = command_center`）是唯一的业务与高风险控制入口**（契约确认与修订、检查确认、策略哈希信任、豁免签发、新增依赖批准、熔断追加一轮、合并入队与撤销、Agent 管理、项目移除、凭据重置）。日常 CLI 仅保留服务运维（`open/start/stop/status/logs/doctor/serve`）与不依赖守护进程的离线只读验签 `baton verify <commit>`；本机 CLI（业务调用）、MCP bridge、协调者与执行 Agent 的高风险请求均返回 403 并记录来源渠道。
9. 由于运维 CLI、菜单栏外壳与 MCP bridge 均在本机运行，凭据按固定的 `identity + channel` 签发：菜单栏与运维 CLI 仅允许调用生命周期接口（`/stop`、`/exchange`、健康状态），MCP bridge 使用受限身份。权限判断只依据经过校验的调用凭据，详见[技术设计](specs/coordinator-command-center/design.md)「身份与权限渠道」与第 26 节。**MVP 安全边界：Baton 不防御以用户权限运行的恶意代码（决策 0007）。**
10. 状态目录分离：仓库内提交到 Git 的 `.baton/policy.json` 与本机运行时状态目录（推荐全局 `~/.baton` 或 `--state`）严格分离，防止 `.gitignore` 吞没团队策略或误提交运行时库。

注意：P4 已有 Web Cookie 与 CLI Bearer 机制，本草案只改变凭据的获取方式（自动配对，去掉手动输入与“退出”），不改变校验机制。现有实现里凭据如何获取，需要对照代码确认后再落地。

## 通知通道（v0.7 草案）

数据流：事件 → 通知规则 → Notice（稳定 notice_id）→ 每个渠道一个 Outbox Effect → 渠道适配器 → 回执。

| 实体 | 字段 | 说明 |
| --- | --- | --- |
| Notice | notice_id、project_id、task_id、kind（started、blocked、needs_you、completed、failed）、tier、summary、source_event_refs、created_at | summary 由事实生成，沿用汇报第 0 层，不含代码与差异 |
| NoticeDelivery | notice_id、channel、state（pending、sent、failed、unknown、suppressed）、attempts、receipt、last_error、updated_at | 每个渠道独立一条；只有可靠回执才能标 sent |
| NotificationChannel | channel、enabled、config、secret_ref | 密钥只存引用，实际内容在系统钥匙串 |
| NotificationRule | event_kind、channel、mode（notify、digest、silent、off）、dnd_policy | 默认值见 PRODUCT_SPEC 的矩阵 |

规则：

- 一个通知的重试不产生新身份；发送前复核通知是否仍然有效，已失效则标 suppressed。
- 渠道适配器之间互不影响，某个渠道失败不阻塞其他渠道和任务进度。
- 失败按预算退避重试，次数和截止时间持久化；耗尽后在界面显式暴露。

### 渠道适配器

| 渠道 | 实现要点 |
| --- | --- |
| 应用内 | 事件游标驱动的收件箱与未读计数；MVP 按 notice_id 去重 |
| 桌面系统通知 | 由桌面外壳调用平台通知接口；点击回到对应任务；勿扰时累积为摘要 |
| Telegram | **延后（deferred，决策 0024）**：移出 v0.8 主线，保留设计供后续扩展 |

Telegram 的特殊点：

- Bot API 发送没有幂等键，超时无法判断是否已送达，此时标 unknown，重试可能造成重复；消息尾部附短编号。
- 绑定使用一次性配对码，只接受配对聊天的消息与回调；断开时删除绑定。
- 答复按钮的回调携带 input_id 与版本，服务端按输入归属规则校验；版本已变化则拒绝。高风险命令不开放给该渠道。
- 对同一聊天控制发送频率，并合并同任务的重复节点。
- 电脑休眠时不会发送；恢复后按 Outbox 补发，已失效的通知标 suppressed。

命令名草案：`notices_list`、`notice_ack`、`notification_channel_set`、`telegram_pair_start`、`telegram_pair_complete`、`telegram_disconnect`，需与现有命名对齐。

## 调度器、路由决策与合并队列（v0.7 草案）

### 路由与调度规则

1. 过滤：目标角色能力已验证且通过、版本与环境匹配、在线且额度不为 limited。资格与容量分别判断，按[调度矩阵](specs/coordinator-command-center/design.md#412-调度与资格判定)处理等待和恢复。
2. 审查独立性划分为 `L0～L3`，项目默认下限 `L2`（异 harness 新会话，且审查者未曾写过该候选的任何轮次；`L3` 为异 harness 且异模型族）；没有满足下限的合格审查者则阻塞在 `WAITING_INPUT`，不静默降级。优先补齐内置 Codex 与经 ACP 接入的 Antigravity 的只读审查认证（决策 0023、0024）。
3. 应用用户指定（草稿开发模型选择，决策 0021）与项目偏好。
4. 平局按空闲优先、负载更低、近期已验证成功记录排序；这些只用于排序和展示，不做自学习。
5. 检查 scope_paths 重叠，决定并行或排队。
6. 工作区层在首次派工时持久化可读名称，普通任务按此创建独立本地分支与工作树，导入修复保持分离 HEAD。派工时复核版本和容量，RoutingDecision、Attempt、ownership 与派工 Effect 同事务。

### v0.8 可信交付门禁与策略信任根摘要（planned，决策 0022～0024）

完整接口定义、状态流转与正确性性质唯一保存在规格 [design.md 第 26 节](specs/coordinator-command-center/design.md)：

- **角色与阶段**：在 `PLAN → IMPLEMENT → VERIFY → REVIEW → REPAIR → FINALIZE` 上，对 `riskLevel = 'high'` 任务支持可选 `1.5 AUTHOR_TESTS`（`QA_Author` 仅可写项目配置的 `acceptanceTestPaths`，默认 `tests/acceptance/**`，断言级必红后锁定只读）。
- Gate 3 在检查运行时收集具名断言结果。预审、DONE 事务和保证度卡共用配对核对逻辑。高危变异仅在一次性快照中执行。[设计 §26.4](specs/coordinator-command-center/design.md#264-三道确定性门禁独立审查清单与失败分流)
- **三道确定性门禁 + 异构审查**：Gate 1（`immutable_eval_paths`、`protected_paths`、`check-definition drift`、防作弊 AST、安全降级、敏感能力 diff、依赖 `ESCALATE`）→ Gate 2（增量类型/Lint、硬编码字面量查重、重构比例 `WARN`、M-D 可选插件）→ Gate 3（断网沙箱必需检查、reporter JSON 校验、单次重跑 `flaky`、M-C 宿主 `BlindCheckRef` 盲测）→ 独立审查（强制 4 条防雷红线与真实 diff `file:line`）→ 验收追溯矩阵与 `DONE` 事务核对。
- 本地 Gate 1 追加冻结改动清单、兼容性和供应链回执。独立审查将每个 hunk 连到已确认契约，最终签收重验。见[规格 §26.4](specs/coordinator-command-center/design.md#264-三道确定性门禁独立审查清单与失败分流)。
- **失败分流、豁免与熔断**：篡改恢复（`TamperEvent`）、越界升版、环境 `ERROR`、新增依赖 `ESCALATE` 均不扣修复轮；`ESCALATE` 豁免绑定当前候选、契约、规则、文件与 `hunkHash`，最终事务复核有效期并保存采用的决定 ID。修复“一修留原人、二修同问题换异构开发者（排除已任审查者）、三不过熔断”；熔断三出口中“追加一轮”定为 Web 指挥台高风险操作且额外顺延一轮预算。
- 冻结候选时从开发前固定的 base 计算 diff 风险，调度器累积任务风险下限。签收事务独立核对高危候选的两份审查与人工确认。基线对照和未启动重试的判定见[技术设计第 26 节](specs/coordinator-command-center/design.md)。
- **策略信任根与离线验签**：本地与无守护进程的 `baton verify <commit>` 均读取合并目标分支 `base` 上的 `.baton/policy.json`（哈希变更须在指挥台一键信任）；开发者文件系统沙箱未通过 P0 认证前禁止开启盲测。

### Task.status 增量触发条件

Task.status 本身不新增状态，DONE 仍表示候选验收通过。

| 当前状态 | 触发与条件 | 结果 |
| --- | --- | --- |
| QUEUED | 获取执行权前，scope_paths 与运行中任务重叠 | 保持 QUEUED，写入 blocked_by，界面显示原因 |
| RUNNING | 冻结候选时发现 scope_violations | WAITING_INPUT，不进入审查；扩大范围需用户确认并增加 spec_version |
| RUNNING | 失败且 failure_kind 为 quota 或 auth | 进入 RECOVERING；确认旧执行已停止后，路由出新 Attempt 并携带交接包；无法确认停止时不改派 |

### MergeEntry.state（独立状态机）

| 当前状态 | 触发与条件 | 下一状态 |
| --- | --- | --- |
| 无 | 用户把已 DONE 的候选加入队列 | queued |
| queued | 队首核对本地目标、远端目标与候选基准 | 目标已前进则重放，未前进则复核原候选后准备压缩提交 |
| rebasing | 重放干净，生成新候选 | verifying |
| rebasing | 出现冲突 | conflict，并创建关联的冲突解决 Task |
| verifying | 必需检查通过；若重放涉及冲突解决或改动超出机械重放，还需独立审查通过 | merging |
| verifying | 必需检查失败或证据失效 | failed，关联修复草稿。基础设施故障仍在 verifying 等待恢复 |
| conflict | 关联任务在冲突目标上完成检查与独立审查，用户重新入队 | 原条目转 cancelled，新条目按新位置排队 |
| 准备压缩提交 | 提交说明被拒或签名不可用 | message_wait 或 signing_wait |
| 准备写入 | 已持久化压缩提交及目标版本 | 允许推送时进入 pushing，仅本地写入时进入 merging |
| pushing | 远端已前进，提交未被接收 | rebasing，废弃本次写入计划 |
| pushing | 推送成功或发生非快进拒绝之外的错误 | merging，保留推送回执，按本地状态决定同步或等待 |
| merging | 目标分支在主工作目录检出，且有未提交改动、路径冲突的未跟踪或被忽略文件、或进行中的 merge/rebase/cherry-pick/revert | waiting_clean_worktree，进入“需要你”；干净后重新核对 CAS 回到 merging；可改为合并到单独分支 |
| merging | 目标分支更新并核对 | merged，同一事务记录 merged_revision 与合并前基准 |
| merged | 对应 revert 任务的候选合并完成 | reverted，写入 reverted_by_task_id |
| 非终态 | 用户取消并确认无写入者 | cancelled |

规则：主干前进后，旧候选的证据不能批准重放后的新候选；冲突解决是一个新 Task，经完整门禁；自动合并默认关闭，由用户显式入队。

### 实现要点

- scope_paths 重叠检查放在调度事务内，避免两个任务同时通过检查。
- MergePreview 使用只读 git 操作（如 `git merge-tree`），不得改动任何分支或工作区。
- MergeEntry 用 idempotency_key 保证重复入队只产生一条；合并前核对 target_revision_at_start 与当前主干。
- 重放产生新的 Candidate，`resulting_candidate_id` 指向重放结果，`replayOf` 指回原候选。原任务的 Pipeline 和 DONE 仍指向原候选。重放基准、检查版本、旧证据拒绝和写入恢复见[主设计 §11、§20.4](specs/coordinator-command-center/design.md)。
- 远端接收后若检出分支暂时不能快进，仍记录 `merged` 与 `local_sync = pending`。恢复先核对原压缩提交是否已到达远端，再决定是否继续写入。
- 汇报卡是派生视图，数据来自门禁结果、Candidate、Attempt、RoutingDecision 与 Event，不新增持久化实体。

### 已知风险与未决事项

- scope_paths 依赖协调者与 Agent 声明的准确性；未声明的文件靠越界检测兜底。
- 预演合并只能发现文本冲突，语义冲突只能靠合并后的集成检查发现。
- 合并队列是串行的，吞吐受限，属于有意取舍。
- 目前只有 Claude Code 具备已验证的独立审查角色，并行会放大“无合格审查者”的阻塞；建议 P6 在 P5-01 通过后启动。
- monorepo 下 scope_paths 的规范化规则待定。
- 顺序依赖的代码基准与合并后回滚已于 2026-11-18 决定，见下一节「已决事项」。
- 通知渠道的可靠性受限于外部服务：Telegram 没有幂等键，只能保证至少一次或 unknown，不能保证恰好一次。
- 新增命令名（`input_respond`、`merge_enqueue`、`merge_cancel`、`task_update_scope`）是草案，需与现有 `tasks_*` 对齐。

## 已决事项（v0.7 草案）

| 编号 | 问题 | 状态 | 决定 | 影响范围 |
| --- | --- | --- | --- | --- |
| D-01 | 顺序依赖时，后一个任务（B）基于什么代码 | 已决定（2026-11-18） | 采用方案 A；用“需要你”中的“合并「A」以启动「B」”缓解等待；视需要再评估 C，不采用 B | Mission 调度、Task.base、合并队列、通知 |
| D-02 | 合并之后出问题，如何撤销 | 已决定（2026-11-18） | 采用方案 A；方案 B（紧急撤销通道）不在当前范围 | MergeEntry、Task 类型、门禁、权限 |
| D-03 | 桌面版采用什么形态与技术栈 | 已决定（2026-11-19） | 原生 macOS 菜单栏应用（Swift `MenuBarExtra`）托管现有 Node 本地服务，主界面仍是浏览器中的 Web 指挥台；暂不做 Windows/Linux 与内嵌窗口；P7 提前启动，不再等待 P6 | 入口与外壳、常驻服务、本地访问模型、P7 验收 |

D-01 与 D-02 都与“DONE 不等于合并”和“证据绑定候选版本”两条不变量相互作用，已在实现 Mission 的顺序分组和合并队列之前决定。D-03 决定桌面版形态。下文保留方案对比，作为决定依据。

### D-01：顺序依赖时 B 基于什么代码

背景：Mission 的顺序分组表示 B 必须等 A。问题是 B 的起点（base）是什么。A 通过门禁（DONE）不等于已合并，而合并需要用户入队，并且主干可能已经前进。

| 方案 | 做法 | 优点 | 代价与风险 |
| --- | --- | --- | --- |
| A：基于 A 合并后的主干 | A 合并进主干后，B 才启动，B 的 base 就是合并后的主干 | 最简单；B 的 base 是已验收、已合并的代码，证据绑定干净；A 被退回修复时 B 还没开始，不受影响；完全复用合并队列 | B 要等人工入队和合并，顺序链很慢；用户成为瓶颈；自动合并默认关闭，每个环节都需要用户动作 |
| B：堆叠，基于 A 的候选版本 | B 以 A 的 candidate_revision 为 base，可以和 A 的审查并行推进 | 不等合并，吞吐高 | A 被退回修复会产生新候选，B 的 base 过期，需要重放 B 并使 B 的证据失效；要定义 B 的差异是否包含 A 的改动；A 被放弃则 B 作废；合并必须严格按顺序；状态机和证据绑定复杂度明显上升 |
| C：Mission 集成分支 | A 通过门禁后合并到 Mission 自己的集成分支，B 基于集成分支；Mission 全部完成后，整体经合并队列进入主干 | 不用等主干合并；A 的退回修复仍发生在进入集成分支之前；用户只需在 Mission 层面确认一次 | 多一层集成分支：要预演、检查、冲突处理；Mission 期间主干前进时要重放集成分支；“已完成”分成任务 DONE、已集成、已合并主干三层，界面要讲清楚 |

决定：采用 A（2026-11-18）。原因：它不引入新的状态和证据失效规则，符合“先保证事实正确”的原则。缓解延迟的办法是：A 通过门禁后，在“需要你”里提示“合并 A 以启动 B”，一步完成。如果实践中顺序链很常见、等待明显，再演进到 C；不建议做 B。

如果采用 A，需要同步：

- Task 增加 `blocked_by` 的原因类型 `waiting_merge`；调度器在前序任务的 MergeEntry 为 merged 之前不启动后序任务。
- 界面排队卡显示“等待「A」合并后启动”；通知矩阵里“A 完成”按“需要你”处理。
- Mission 可选项“完成后自动提示入队”；不自动合并。
- 前序任务被放弃或失败时，后序任务转为阻塞并说明原因，由用户决定取消或重新规划。

如果采用 C，另外需要：Mission 增加 `integration_branch` 与 `integration_base_revision`；集成分支有自己的预演、检查和重放规则；汇报增加“已集成”状态。

### D-02：合并后回滚

背景：按设计，主干在合并前不被写入，所以失败前的“回滚”只是丢弃候选和工作区。合并之后发现问题，目前没有方案，Baton 里的任务仍显示已合并，与仓库状态脱节。

| 方案 | 做法 | 优点 | 代价与风险 |
| --- | --- | --- | --- |
| A：撤销合并任务（走同样门禁） | 在已合并的任务上点“撤销合并”，创建 revert 类型的 Task；由程序（不是 Agent）执行 `git revert` 生成 revert 候选，经检查、必要时审查，再进入合并队列 | 与现有机制一致，可审计；Agent 不直接改主干；复用门禁、队列和冲突处理 | 比较慢，紧急时不方便；revert 本身可能冲突，如果后续提交已依赖被撤销的改动，要阻断并让用户决策 |
| B：紧急撤销通道 | 用户显式触发，程序直接 revert，只要求必需检查通过，跳过独立审查，事后补审 | 快 | 绕过独立审查，与“主干只经过门禁写入”冲突，需要明确的例外规则、权限和审计；容易被滥用 |
| C：不提供，由用户用 git 自己处理 | Baton 不管 | 最简单 | 产品闭环缺失；Baton 的记录与仓库脱节，除非另做对账 |

决定：采用 A（2026-11-18）；B 暂不在范围内，如将来引入，只作为受限例外（仅限撤销选定的合并、仅程序执行、必需检查必须通过、事后强制审查、完整审计）；不建议 C，至少要做仓库对账。

如果采用 A，需要同步：

- **数据**：MergeEntry 增加 `merged_revision`（合并产生的提交或范围）和 `reverted_by_task_id`，`state` 增加 `reverted`；Task 增加类型 `revert` 与 `reverts_merge_entry_id`；Candidate 增加类型 `revert`。
- **契约**：目标是撤销该合并的改动；范围取原任务的 `changed_files`；验收是必需检查通过，并与合并前的基准对比，确认行为恢复。
- **审查**：revert 无冲突且为机械重放时，只要求必需检查；出现冲突解决时，走冲突解决任务并重新审查。
- **阻断**：后续已合并的任务与被撤销的改动文件重叠，或撤销后检查失败时，列出受影响的后续合并，由用户决定连带撤销或手工处理，不自动处理。
- **权限**：撤销合并属于高风险操作，只能在指挥台或本机 CLI 确认；Telegram、MCP、协调者与执行 Agent 的请求被拒绝。
- **审查例外**：revert 无冲突且为机械重放时不要求独立审查，这是 DONE 门禁中独立审查条件的唯一例外。
- **显示**：原任务保持 DONE，汇报与合并队列显示“已撤销”，并链接到 revert 任务。
- **边界**：外部副作用（通知、已发布的包、网络请求）不会随之回滚，界面要明示。

两项的验收条目已写入 PRODUCT_SPEC 的 P6-26（顺序分组）与 P6-27（撤销合并），行为规则见其「并行调度与合并队列」下的「顺序分组」与「撤销合并」。

### D-03：桌面版形态与技术栈

背景：P4 服务需要用户手动启动，端口随机，关掉终端后找不到指挥台地址，退出服务后工作流停止推进。任务往往持续几十分钟到几小时，MCP bridge 与 Telegram 也要求服务在线，因此需要常驻服务和一个固定的入口。

| 方案 | 做法 | 优点 | 缺点 |
| --- | --- | --- | --- |
| A：原生 macOS 菜单栏应用 | Swift `MenuBarExtra` 外壳，托管现有 Node 服务；主界面在浏览器中打开 | 安装包约几 MB，常驻占用低；与 launchd、`SMAppService`、系统通知直接配合；与 OpenClaw 的做法一致 | 只支持 macOS；需要单独维护一份 Swift 代码 |
| B：Electron 桌面应用 | 把 Node 服务和 Web 前端一起装进 Electron | 前端与服务直接复用，可同时发布 Windows/Linux；T3 Code、Paseo、Orca、Multica 都这样做 | 安装包通常在 100MB 以上，常驻内存高；Baton 没有内置终端、编辑器等需要窗口的重界面，用不上它的主要优势 |
| C：只做常驻服务，不做外壳 | launchd 托管服务，用 `baton --web` 打开 Web | 工作量最小 | 没有状态入口和系统通知，“需要你”只能靠 Web 页内提醒或 Telegram |

决定：采用方案 A。

- **外壳**：Swift 菜单栏应用，只支持 macOS，不含业务逻辑，只调用本地服务接口。
- **服务**：沿用现有 Node 本地服务，由外壳通过用户级 launchd 托管启动、停止和自愈；开机自启为可选项，默认关闭。
- **主界面**：沿用 Web 指挥台，在浏览器中打开；“打开 Baton”经一次性兑换码进入，用户不输入令牌。
- **菜单**：服务状态、打开 Baton、需要你（N）、启动服务 / 停止服务、开机自启、退出 Baton。停止服务或退出前，如有运行中的任务，提示数量并让用户确认。
- **前置**：「入口与外壳」下的「常驻服务与发现」（发现文件、默认固定端口、免令牌打开、版本握手）在外壳之前完成。
- **阶段**：P7 提前启动，不再以 P6-19 为前提；P6-19 的桌面验收内容并入 P7。2026-11-22（决策 0019）起拆为 P7a（P6.1 之后：托管、单实例、菜单、停止确认、开机自启）与 P7b（P6.3 之后：系统通知），需求 R31，设计第 25 节。P7 与 P6 其余条目互不阻塞，但「无需登录」（P6-13）与「本机访问边界」（P6-14）的兑换码与凭据机制由 P7 前置先行实现。
- **签名与更新**：本机自用可不签名；对外分发和系统通知需要 Apple 开发者签名与公证。自动更新方案待定，候选为 Sparkle（OpenClaw 采用）。
- **不在范围**：Windows/Linux 版本、内嵌 Web 窗口、手机端。将来需要时用方案 B 包装同一服务与同一套前端，不重写核心。

## 阶段实现基线（P2–P4）

P0 的 [capabilities.json](../reports/p0/capabilities.json) 与 [evidence.json](../reports/p0/evidence.json) 保留为历史文件证据。P2 Registry 使用本阶段实际运行、候选和检查证据认证开发角色，不直接信任用户声明或导入旧版 PASS。原生 consumed 仍保留 unknown；独立 supervisor 已通过控制器 SIGKILL 后的重启取消验证，supervisor 自身死亡时不能据此推导停写。P2 统一交接采用新原生 Session，未实现历史 Session 恢复优化。P3 已通过 Claude 的只读角色与 Review 契约验收并启用其独立审查角色；Codex/DSH 审查角色仍待完整认证。

P2 实现采用 schema v2、双 SQLite 账本、每 run 独立 Python supervisor；CLI 按次调用 step，尚无常驻调度循环。ContextSnapshot 对必需内容按字符分页，知识按项目/角色/来源与依赖哈希过滤；结构化 goal/scope/acceptance 冲突记录并省略。知识最小状态为 proposed/active/deprecated，FTS5 是可重建派生索引，当前使用字面检索；完整经验替代链、语义冲突检测与模型 token 预算留待后续。P3 已实现候选绑定的独立 Review/Finding 与有限修复回派，CheckRun 单独通过仍不能批准 DONE。

P3 阶段采用 schema v3 与事务化 Pipeline 游标。run 在本地控制进程存活期间自动推进，原生执行继续由独立 supervisor 管理；控制器退出后再次 run 继续，尚无开机常驻服务。修复使用同一开发集成的新 Session，审查白名单上下文排除作者自评。最终门禁在事务内复核最新候选、检查、独立审查、问题复验、人工验收和输入/授权版本；格式纠正最多一次（P3 当时的实现；v0.7 起改为最多 2 次，发给同一审查会话，见 PRODUCT_SPEC「开发审查修复闭环」）。经验激活限定具体检查转换证据、项目和源环境指纹，不证明任意自然语言归纳。运行中契约变化时暂停并要求对账，本阶段不自动重写旧工作流。

### P4 实施基线

P4 升级 schema v4，增加 Project、Submission、Message、Binding、Relation、MemoryJob、ToolGrant 与持久 Feed。独立本地 HTTP 服务拥有 controller 锁和定时调度；Web Cookie、CLI Bearer 和 stdio MCP bridge 调用同一 App。项目注册配置默认开发者、审查者与检查，提交自动分配隔离 worktree；每个身份/项目/inputId 幂等。首次授权工作树根会更新 policy_version，旧授权版本运行按原规则暂停；后续提交不重复更新授权。

消息只依据明确任务、绑定上下文或绑定引用。歧义/冲突进入 pending；终态后续工作创建 Relation + DRAFT，确认新范围与验收后再启动。MCP 不暴露 DONE/策略修改/记忆激活；执行身份必须绑定项目与任务，角色由认证解析。外部工具为本地配置的 stdio MCP 命令，先按项目、角色、工具名过滤，再执行有界调用和进程树回收。

MemoryJob 持久化更正、弃用、删除和采纳意图，暂停受影响项目，等待停止后更新源正文/索引并清理快照、launch context 和原生账本副本。未知停止不继续调度。检索采用权限过滤 + FTS/精确逐词匹配；经验继续受 P3 证据约束。原始仓库文件、生成代码、原生/供应商历史、独立历史证据、外部备份及物理残留不自动删除，界面持续说明边界。管理操作不是完整项目数据擦除。

P4 Web 提供日常任务和知识管理，集成/工具分配以本地配置为准。MCP 固定 2025-11-25 stdio，不宣称支持远程 OAuth 或 Streamable HTTP。未安装开机启动项；检查命令与工具调用仍为有界同步，吞吐优化留待实际需求。接口与运行方法见 [P4 使用说明](../reports/p4/README.md)。

### P5 收尾实施基线（2026-11-21，模拟测试）
schema v5（`apps/server/src/store/migrations.ts`）：迁移前 `VACUUM INTO` 备份并复制墓碑文件；能力观测改为只追加的 `capability_observations`（触发器禁止更新），不再嵌在 Integration 文档中；`review_rounds` 记每轮报告；`events` 增加 `dedupe_key`、`repeat_count`、`last_seen_at`，对账期间同一 Effect 或执行的重复 unknown 只累加计数；`interventions`、`task_metrics`、保留与清除表；知识 deprecated 迁移为 retired 并写 `migration_v5` 墓碑。墓碑在独立文件 `tombstones.sqlite`，普通备份恢复后重放；迁移回滚只对未迁移条目重放。

舰队角色探测在观测行的 `doc.certification` 中保存探测 ID、目标角色、实际执行者（已选定时）、执行阶段、状态与原因。版本、指纹及证据引用沿用观测行的列。认证受阻对应 `status=blocked` 和能力结果 `unknown/inconclusive`。单轮只读写入拒绝、停写及已校验报告各有观测，整组通过后在同一事务发布角色所需的能力。舰队读取与重试 RPC 使用同一份按角色计算的资格和原因。角色所缺能力与派单共用当前指纹及版本的判断，独立开发者的选择与认证执行器共用同一规则。原启动命令与实际进程路径分别登记。重认证持久化待核对标记和各次身份快照；派单和未启动的原生作业检查指纹，认证在结束身份核对后发布通过证据。

审查纠正由 `Reviews.advance()` 驱动：审查会话首轮后保持输入（worker 等待最多 120 秒），控制器校验后经 `NativeDriver.correct()` 投递纠正，原会话不可用时回退到同一 Integration 的新会话。门禁 `evaluateGate` 为纯函数，`Core.finish` 在拒绝时回滚并单独写 `gate.rejected`。quota/auth 失败由 worker 分类，`Core.requestReassign` 请求停写，`Workflow` 用纯函数 `reassignDecision` 与 `route` 决定改派，交接头由 `handoffFacts` 生成、`validateHandoff` 校验。Core 只能依赖 store 层，介入记录因此放在 `apps/server/src/store/interventions.ts`。

## 接口与参考项目

协议支持应以 P0 固定版本为准；以下为设计使用的上游资料。

- [Codex App Server](https://learn.chatgpt.com/docs/app-server)：线程、轮次、事件与取消。

- [Claude Code 程序化运行](https://code.claude.com/docs/en/headless)：非交互 CLI、结构化输出与显式会话恢复。

- [DSH ACP 契约](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)：自动化会话及能力边界。

- [ACP 概览](https://agentclientprotocol.com/protocol/overview)：客户端与 Agent 会话协议。

- [MCP 架构](https://modelcontextprotocol.io/docs/learn/architecture)与 [Tasks 扩展](https://tasks.extensions.modelcontextprotocol.io/)：工具发现调用及可选异步任务。

- [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator)：适配与反馈回派。

- [Hermes worker lanes](https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban-worker-lanes)：持久化生命周期和外部 worker 契约。

- [Orka](https://github.com/Dusttoo/orka)：版本绑定门禁与有界修复。

- [OpenClaw Code Agent](https://github.com/goldmar/openclaw-code-agent)：后台会话和结果回传。

- [SuperAgent 领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/docs/001-domain.md)：Ticket/Assignment、Mandate 与上下文归属。

- [SuperAgent 架构与持久化](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/docs/007-architecture.md)及 [Effects 源码](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/src/app/effects.ts)：事务、外部动作队列、回执与模型可读资源。

- [SuperAgent 路由提示](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/prompts/dispatch.md)及 [卡片源码](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/src/app/cards.ts)：明确引用、短摘要与按需原文。

- [SuperAgent 执行与交付](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/docs/003-execution.md)及 [提示词组织](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/6337fc823ce20251c8de8085948165c81aaa701e/docs/004-prompts.md)：运行职责、交付规则及团队知识的边界。
