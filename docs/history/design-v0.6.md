# Tiko 项目设计与 MVP 实施计划

初始设计来源：[项目 Page](https://chatgpt.com/space/page_b11b112bc1808191b0ad51b18b119830)。本文是本地项目的设计基线；v0.6 本地更新尚未同步回初始 Page。

Tiko 是本地优先的 coding agent 协调器：用户提出目标，系统选择执行者，自动推进开发、验证、独立审查和修复，交付可追溯的代码与验收证据。首批接入 Codex、Claude Code 和 DeepSeek Harness，并允许用户自行添加 Agent 与 MCP 工具。

设计基线：2026 年 11 月 3 日，v0.6。保留四层记忆、跨 Agent 交接、持久化输入与副作用投递，以及从 SuperAgent 借鉴的运行机制；本版落实 P4 统一入口、身份、消息归属与记忆管理。Tiko 是简短、轻快的项目工作名。

当前阶段为 P5 试运行中（未通过）：Tiko 仓库真实 worktree 任务已跑通 dsh→claude DONE、协调者冷启动恢复、知识注入对照与删除/重启演练；codex 样本受账号额度阻塞、claude 开发样本受第二审查者认证缺口阻塞、审查首轮契约 invalid 率偏高。详见 [P5 报告](../reports/p5/report.md)。此前 P4 统一入口、身份、消息归属与记忆管理已验收，74 项自动测试通过。

# 产品目标与 MVP 范围

核心指标是每个验收通过任务的人工介入次数，同时记录总耗时、修复轮数、成功率和可取得的用量。用户不负责在执行者和审查者之间传话。

| 范围 | 决定 |
| --- | --- |
| 运行环境 | 本地单用户，macOS 优先，先支持一个 Git 仓库 |
| 入口 | 本地 Web 界面与调试 CLI |
| 执行方式 | 多任务排队，初始单任务执行，各阶段串行 |
| 工作区 | 每任务独立 worktree；主工作目录中的未提交修改不自动导入 |
| 交付 | 任务分支、候选差异、检查记录与验收报告 |
| 扩展 | 内置适配器、用户注册 ACP Agent、MCP 工具接入 |
| 记忆 | 任务事实、可重建交接上下文、带来源的项目知识与执行经验 |
| 暂缓 | 多机、任意依赖图、自学习路由、插件市场、运行中无缝切换 harness、向量数据库 |

合并与发布是独立操作，不属于自动完成的默认条件。一个任务先对应边界清楚的模块或修复；过大的需求先拆分，不直接启动无限期工作。

MVP 支持确认旧执行者停止后，通过统一交接包在新会话或另一 harness 中继续；不迁移私有会话格式，也不承诺原生上下文无损迁移。即使第一版只打开一个仓库，持久化记录和检索也必须包含 project_id，防止切换项目后串用记忆。

# 用户流程

1. 添加仓库及 Agent，完成可用性检查。

2. 确认项目级测试、构建命令和执行权限。

3. 提交目标、约束与验收条件。协调者补齐任务契约，只有关键歧义才请求输入。

4. 控制服务调度开发、检查、独立审查和修复。

5. 用户查看交付证据，或在阻塞时回答一个具体问题。

界面包含任务列表、任务详情、集成管理和项目设置。任务详情显示当前阶段、执行者、候选版本、验收条件、审查问题、事件时间线和待答复事项。页面关闭后后台仍执行；重连按事件游标恢复。仅完成、失败、需要决定等重要状态触发通知。

# 总体架构

采用 TypeScript、Node.js、SQLite 与本地 Web。任务控制服务独立于界面运行，SSE 推送事件，文件存储承载日志和候选产物。第一版不引入 Redis、微服务或消息中间件。

```mermaid
flowchart TB
  UI[Web 与 CLI] --> CORE[任务控制服务]
  AI[协调 Agent] -->|结构化建议或 MCP 操作| CORE
  CORE --> DB[SQLite 事实 输入 队列 知识索引]
  CORE --> ENGINE[状态机与调度器]
  CORE --> CTX[上下文组装器与记忆查询]
  CTX --> DB
  CTX --> STORE[差异 日志 验收证据]
  CTX -->|角色上下文与交接包| DRIVER
  ENGINE --> EFFECTS[持久化 Effects 与 Outbox]
  EFFECTS --> DB
  EFFECTS --> DRIVER
  ENGINE --> REG[Agent 注册表]
  REG --> DRIVER[原生与 ACP 适配器]
  DRIVER --> RUN[受管理的 Agent 进程]
  ENGINE --> WS[工作区与候选版本管理]
  ENGINE --> CHECK[检查运行器]
  ENGINE --> MCP[MCP 工具网关]
  WS --> STORE
  CHECK --> STORE
  RUN --> STORE
```

协调 Agent 整理需求并建议角色分配；控制服务校验权限、状态、预算并执行。正常阶段流转由程序驱动，不让模型持续轮询。模型不能直接改数据库或自行标记任务完成。

协调分为接单路由与任务内规划两个角色。接单路由只确定任务归属、保留原始输入并处理明确的停止请求；技术分析与验收条件整理在 PLAN 阶段进行。可由同一模型承担两个角色，不要求两个常驻 Agent。长时间执行由运行器负责，协调 Agent 通过事件和短卡片获知结果。

借鉴 AO 的适配和反馈回派、Hermes 的持久化任务生命周期、Orka 的版本绑定验收门禁、OpenClaw 的后台任务与结果回传；实现保持 Tiko 自己的任务契约。

# SuperAgent 对照与取舍

参考 [dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/6337fc823ce20251c8de8085948165c81aaa701e)，固定审阅提交为 `6337fc823ce20251c8de8085948165c81aaa701e`。本次仅阅读文档及关键源码，未运行该原型；不把研究文章中的未来方向当作已实现能力。

| 方面 | SuperAgent 原型 | Tiko 的采用方式 |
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

# Agent 与工具扩展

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

# MCP 对外接口

Tiko 作为 MCP client 接入用户添加的工具服务；作为 MCP server 向用户选用的协调 Agent 暴露任务操作。总管可以更换，任务状态仍归 Tiko 所有。

拟定业务工具：agents_list、tasks_submit、tasks_get、tasks_events、tasks_cancel、tasks_answer。这些是 Tiko 自定义名称，不是 MCP 标准方法。tasks_submit 持久化任务后快速返回 ID，后台继续执行；后续查询使用任务 ID 和事件游标。

P4 增加 context_get、memory_search、memory_get，返回有来源与版本的上下文或知识。这些也是自定义工具；project_id 和角色从经过校验的调用身份解析，不能由参数任意扩大可见范围。Agent 的知识写入统一走受限的 memory_propose，不能直接置为有效、修改授权或改写验收结果。查看、纠正和删除由本地管理接口提供。

不向执行者提供任意 set_done 操作。工具权限区分协调者与执行者，不能借 MCP 绕过角色和预算限制。外部工具按需暴露给支持的 harness，不自动向所有 Agent 广播所有工具。

第一版使用普通 MCP 工具承载任务提交和查询，不要求客户端具备 MCP Tasks 扩展。未来可按能力协商映射异步任务，业务状态机保持不变。

# 数据模型与任务契约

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
| CapabilityObservation | integration_id、harness/provider/model、版本与环境、能力、declared/verified/unknown、pass/fail/inconclusive、证据、观测时间 |

这些是逻辑记录，不要求每种记录都有独立服务；存储仍由一个 SQLite 管理。文件存储承载大文本、差异和日志，数据库保留稳定引用与哈希。

能力的证据级别与测试结果分开：verified + fail 表示已证实不满足该能力，不是可用。Registry 仅在版本与环境匹配且必需能力实测通过时开放相应角色。

Task 是用户目标，Attempt 是一次阶段执行，Session 是 harness 会话；三者不可混为一体。每个验收条件有稳定 ID 和验证方式：命令、代码审查或人工操作。

任务包包含原始需求、验收条件、范围、仓库规则、工作目录、候选基准和预算。交接提供代码及证据，不传递整段实现者推理历史。

Task.authorization 保存授权来源、允许范围、允许动作和 policy_version，控制内核在启动、恢复及执行敏感动作前重新校验。任务内缩小范围或改动验收会增加 spec_version；超出已授权范围时进入 WAITING_INPUT，不能从历史记忆或 reviewer 建议中推断授权。终态 Task 的新工作创建关联的新 Task，不由迟到输入隐式重新打开。

# 记忆系统

首要验收目标：更换协调 Agent 后，无需用户重述背景，就能重建任务状态；原执行会话不可恢复时，在确认旧执行停止后，可用另一 harness 继续。原生 Session 是上下文资源，Tiko 自己保存运行所需的事实与证据。

## 四层记录与权威性

| 层次 | 保存内容 | 写入者 | 使用边界 |
| --- | --- | --- | --- |
| 任务事实 | Task、Attempt、Event、Candidate、CheckRun、Review、用户答复与授权 | 控制内核、检查器及经过校验的适配事件 | 唯一用于推进状态和判定门禁的记录；模型摘要不能覆盖 |
| 交接上下文 | 当前进展、失败尝试、待办、待答复输入、证据指针与下一步 | 程序组装，Agent 可贡献带来源摘要 | 可丢弃并重建；任何结论均需回到事实核验 |
| 项目知识 | 架构决策、模块约束、测试入口、用户明确偏好、仓库规则 | 文档导入器、用户管理操作、经验证的知识提案 | 限定项目与适用版本；不得扩大授权或替代当前指令 |
| 执行经验 | 能力观察、已验证失败模式、耗时、返工、人工介入与用量 | 探测器、运行器、完成后的证据评估 | 为路由和诊断提供参考；MVP 不自动训练路由或推广技能 |

不建立第二套可由 Agent 自由修改的“任务状态记忆”。CheckRun 是否通过由检查结果决定；记忆中“测试通过”的文字只是引用，不能直接满足门禁。保存可核验的操作、结果及简短理由，不要求收集或迁移模型内部思维链。

## 来源、验证与失效

MemoryEntry 最小字段为 id、project_id、kind、scope、content_ref、source_refs、适用的仓库/文件/工具版本、status、created_at、validated_at、validator、supersedes。来源应指向具体输入、文档内容哈希或运行证据，只有链接标题而没有可复核内容不够。

状态为 proposed、active、superseded、invalid、deleted。Agent 只能提出 proposed；无证据的推测默认不进入执行上下文。显式用户规则可由系统校验来源后记录为 active；测试型事实由验证器确认；缺乏可自动验证方式的重要知识保持待验证或交由用户确认。active 表示在记录范围内可参考，不是永久真理。

有效性按依赖判断：相关文档内容哈希、模块接口、harness 版本或执行环境改变后，相关条目失效或重新验证；不因仓库任意无关提交而失效所有知识。当前需求、授权、仓库规则与知识冲突时，以当前有效约束为准，并记录冲突；不能用“最近一条摘要”静默解决重大矛盾。

例如本次 P0 的 Claude Code 取消问题，旧记录为“2.1.90、SIGTERM 进程组停止方式、已复现延迟写入”，新记录为“同版本、原生 interrupt + 已追踪进程树清理、45 秒延迟写入及至少 47 秒观察复验通过”；两条都带样本路径和环境，不能泛化为“Claude 永远不支持取消”或“任意子进程均已可靠隔离”。更换停止机制或版本后需复测，并通过替代关系保留历史依据。harness、provider、model 分别记录，避免把 Claude Code 使用 DeepSeek 的样本当作 Anthropic 模型能力。

## 检索与上下文预算

按 project_id 和角色先过滤权限，再按任务、模块/文件、工具版本和当前阶段检索；精确匹配优先，其次全文搜索。关键词索引由源记录派生，可重建。MVP 不引入向量服务；如果后续实测表明语义召回不足，再增加向量索引，并沿用相同的来源、权限和失效约束。

每次只返回短卡片、适用范围、状态与原文引用；大日志按需分页读取。上下文预算优先保证当前任务契约、授权、未处理输入与阻断问题，随后放相关证据和知识。记录截断与省略项；必需内容放不下时分步读取或重新组包，不能默默丢弃验收条件。

ContextSnapshot 记录生成时的 event_cursor、spec_version、candidate_id、policy_version 和 memory_refs。恢复时先从数据库加载最新事实，再读取游标后的事件和当前有效知识。快照落后时重建；模型的 compaction 摘要不能回写当前状态。

## 生命周期与管理

用户可按项目查看来源、纠正、废弃和删除知识。纠正生成新版本；删除先停止检索，再清理内容、索引、缓存和派生上下文。原生 Agent 历史不保证可修改：受影响的活动上下文应停止并重建，必要时使用新 Session；备份与外部 harness 残留范围必须说明，不能宣称已彻底遗忘。

知识删除不应伪造历史 CheckRun；验收事实与知识使用不同保留规则。用户要求清除项目数据时清除相关证据正文，仅保留不含被删内容的必要删除标记；证据缺失的历史结果不可用于新的门禁。日志和对话保留策略须在试运行前明确，禁止无限积累或索引凭据。

# 统一交接包与角色上下文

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

# 持久化输入、副作用与通知

## 输入归属和消费

入口先给输入分配稳定 source_id/input_id 并去重。归属依据优先为显式 task_id、用户当前任务上下文、已绑定的 PR/Issue 等引用；仅语义相似不能把消息自动附到任务。存在多个可能归属时保留待路由输入并请求澄清，不丢消息、不擅自扩大任务范围。MVP 只实现本地输入，外部来源保留扩展接口。

TaskInput 的原文与业务归属持久化；Delivery 另按 attempt/run 记录投递尝试。同一任务按稳定序号交付，至少区分 pending、delivered、consumed、unknown 和 failed。delivered 只表示原生接口接收；consumed 要有会话事件或其他可核验消费证据。模型说“收到了”不自动等于协议级回执，适配器没有可靠能力时记录 unknown。

控制命令如取消可优先处理，不排在普通消息后等待。需求变化先持久化并更新 spec_version，再停止或调整受影响执行；旧版本结果不能满足新要求。无可靠消费证据时，恢复先对账原生历史与工作区，不能盲目重放可能已导致文件修改或外部动作的输入。

unknown 的处置结果另记为 reconciliation，引用会话历史、已完成动作或当前需求的验证证据；它可以证明输入要求已落实或已被新需求替代，但不能伪造原生 consumed 回执。无法判断的相关输入仍阻止 DONE，直到安全重做或获得必要澄清。

## Effects 与 Outbox

状态变更、Event 及待执行 Effect 在同一 SQLite 事务写入，提交后才调用外部接口。Effect 覆盖 launch、deliver、cancel、notify 等，使用稳定 idempotency_key 与 generation，并绑定 task/attempt/run 和预期状态版本；同一 key 的新 payload 增加 generation，旧回调不能删除或覆盖新意图。

启动前核实任务状态、授权、执行租约和存活进程；租约超时本身不证明旧进程停止。单实例锁与执行权保证同一工作区最多一个写入者。退出/成功事件只结束对应 Attempt，不直接批准候选。Effect 失败采用有上限的退避重试，次数和截止时间持久化并计入预算，耗尽后显式暴露错误。

外部操作可能成功而回执尚未入库就崩溃。对于支持查询或幂等键的接口，恢复时对账；其他情况标记 unknown 并停止自动重放有副作用的动作。不得承诺 exactly-once。确认旧执行停止后才允许补派工；取消失败时仍保留工作区隔离和未停止事实。

OutboxReceipt 记录完成、失败和待决定通知，使用稳定 notice_id，并关联触发事件与目标。一个通知重试不产生新身份；只有可靠回执才能标 sent。内部进展默认只写任务时间线，不反复唤醒协调者或用户。MVP 本地 UI 按 ID 去重；未来外部渠道不支持查询/幂等时保留 unknown，不能保证收件端绝无重复。

# 状态机

status：DRAFT、QUEUED、RUNNING、WAITING_INPUT、PAUSED、RECOVERING、DONE、FAILED、CANCELLED。

phase：PLAN、IMPLEMENT、VERIFY、REVIEW、REPAIR、FINALIZE。

| 当前状态 | 触发与条件 | 下一状态 |
| --- | --- | --- |
| DRAFT | 契约完整且授权执行 | QUEUED |
| QUEUED | 获取执行权 | RUNNING |
| RUNNING | 外部决定或人工验收不可缺少 | WAITING_INPUT |
| WAITING_INPUT | 收到有效答复并重新校验上下文 | QUEUED |
| RUNNING | 暂停请求且执行已停止 | PAUSED |
| PAUSED | 用户恢复 | QUEUED |
| RUNNING | 进程或连接异常 | RECOVERING |
| RECOVERING | 确认旧执行已停止且可恢复 | QUEUED |
| RECOVERING | 查询确认同一 run 仍在运行、当前授权有效且没有结果未知的 Effect | RUNNING |
| RECOVERING | 无法判定或需外部处理 | WAITING_INPUT |
| RUNNING | 当前候选所有门禁满足 | DONE |
| RUNNING 或 RECOVERING | 不可恢复或预算耗尽 | FAILED |
| 非终态 | 取消并确认执行已停止 | CANCELLED |

停止尚未完成时保持实际运行状态并显示 stop_requested。终态不直接被迟到事件改写；非终态任务的阶段重试创建新 Attempt，终态之后重新开展工作创建关联的新 Task/Attempt。修改需求增加 spec_version，重新验证受影响证据。DONE 只表示任务候选通过验收，不表示合并或发布。

# 开发审查修复闭环

```mermaid
flowchart LR
  P[任务整理] --> I[开发]
  I --> C[冻结候选版本]
  C --> V[系统运行检查]
  V -->|通过| R[独立审查]
  V -->|代码问题| F[修复]
  R -->|需修改| F
  F --> C
  R -->|通过| G[最终门禁]
  G --> D[交付]
```

开发者可自测，但系统验证器独立运行配置好的检查。冻结前确认没有执行者继续写入；验证与审查均绑定同一候选版本，检查使用对应快照。基准检查记录已有失败，环境故障不冒充代码缺陷；必需检查不能运行时不判定通过。

审查使用新会话，优先不同 harness，读取原始需求、完整相关代码、差异和检查证据，按角色上下文规则排除作者自我评价。harness 与实际模型分别记录；不同 harness 不代表不同模型，也不自动保证审查独立。审查者不直接修复，执行测试通过验证器完成。

审查契约：verdict 为 pass、changes_requested 或 inconclusive；返回 candidate_id、spec_version、acceptance_results 和 findings。每个问题包含稳定 ID、严重度、位置、触发条件、影响、建议验证。格式非法允许一次格式纠正，仍非法则审查失败。

修复优先恢复原执行者。切换工具前确认旧执行已停止，使用结构化交接包。每次修复产生新候选，重跑必要检查并复验问题及受影响边界。风格建议不得自动扩大范围；新回归可以阻断。

DONE 门禁：当前需求的必需条件都有通过证据，必需检查通过，独立审查通过，无未解决阻断问题，证据绑定当前候选，且没有会影响结果的未处理输入、未对账解决的消费未知输入、待答复事项或活动写入者。最终检查在事务内核对状态版本与已接收输入游标，期间新到的相关输入会使门禁重新评估。人工验收尚未完成时进入 WAITING_INPUT。摘要、旧记忆或历史候选通过均不能替代当前门禁证据。

# 路由预算与恢复

路由先用规则：筛选认证、能力、版本和角色满足的 Agent；应用用户指定及项目偏好；修复保留已有上下文；审查新建独立会话。没有合格审查者时阻塞，不能悄悄改为作者自审。记录选择原因，以后再利用成功率、返工与人工介入数据优化。

初始默认值：代码修复最多 2 轮；每阶段可恢复基础设施重试最多 1 次；单阶段执行 30 分钟；任务执行总计 90 分钟，不含等待用户时间。可配置。用量无法可靠取得时标未知；累计用量不能重复相加。费用限制受上报延迟影响，时间和次数由运行器控制。

状态变更、事件与 Effect 写入使用事务，执行使用 run_id、状态版本和 generation 防止旧结果覆盖新尝试。恢复先核实进程身份、会话和工作区，再从事实层重建上下文；不因超时就启动第二个写入者。无法确认停止时隔离工作区并请求处理。FAILED 也不等于旧进程已停止，不能自动释放未确认安全的工作区给新写入者。事件去重不等于外部副作用严格只执行一次。

本地 API 默认仅监听回环地址，校验访问令牌与请求来源。日志脱敏；插件声明不作为权限证据。运行器按参数数组启动程序，不把用户提示拼接为 shell 命令。

# 分阶段实施计划

| 阶段 | 交付 | 出口条件 |
| --- | --- | --- |
| P0 接口与能力证据 | 三工具固定版本、可复现探测；能力观察与输入消费证据定义；取消、恢复、权限和错误样本 | 通过 P0-01～04；失败能力有明确复现与处置，计划启用的取消路径复测通过 |
| P1 控制内核与事实记忆 | SQLite、Task/Attempt/Event、授权快照、TaskInput/Delivery、Effects/Outbox、执行权、模拟 driver、CLI | 通过 P1-01～06；崩溃窗口、重复/迟到事件与消费未知不造成重复写入或错误完成 |
| P2 实际执行与上下文 | 三适配器、Registry、通用 ACP、worktree、候选、检查器、ContextSnapshot、交接包、项目知识导入与过滤 | 通过 P2-01～06；可重建协调者上下文，完成跨 harness 交接，知识权限与版本有效性可验证 |
| P3 审查修复与经验验证 | Review/Finding、有限回派、版本门禁、角色上下文、经验提案/验证/替代、统计数据 | 通过 P3-01～05；植入缺陷被发现并修复，旧摘要和未验证经验不能批准新候选 |
| P4 统一入口与记忆管理 | Web、输入路由、规则路由、MCP 业务/上下文查询、外部工具分配、记忆查看纠正删除、检索 | 通过 P4-01～05；同一入口完成闭环，消息归属明确，删除与失效覆盖派生上下文 |
| P5 真实试运行与保留策略 | 真实任务、恢复与换工具演练、记忆效果对照、通知/用量指标、数据保留与清理报告 | 通过 P5-01～04；有实际证据证明换协调者不需用户传话，并报告记忆收益与失败案例 |

实施顺序以阶段出口为准，不先建设插件市场、复杂并行或向量服务。P1 的投递状态先通过模拟 driver 验证，P2 再映射到原生协议；不把模拟成功当作真实能力。知识元数据和失效规则在 P2 即落实，P3 扩展经验提炼，P4 增加管理界面。每阶段完成后记录实际支持版本、失败场景及剩余能力。

P0 的 [capabilities.json](../reports/p0/capabilities.json) 与 [evidence.json](../reports/p0/evidence.json) 保留为历史文件证据。P2 Registry 使用本阶段实际运行、候选和检查证据认证开发角色，不直接信任用户声明或导入旧版 PASS。原生 consumed 仍保留 unknown；独立 supervisor 已通过控制器 SIGKILL 后的重启取消验证，supervisor 自身死亡时不能据此推导停写。P2 统一交接采用新原生 Session，未实现历史 Session 恢复优化。P3 已通过 Claude 的只读角色与 Review 契约验收并启用其独立审查角色；Codex/DSH 审查角色仍待完整认证。

P2 实现采用 schema v2、双 SQLite 账本、每 run 独立 Python supervisor；CLI 按次调用 step，尚无常驻调度循环。ContextSnapshot 对必需内容按字符分页，知识按项目/角色/来源与依赖哈希过滤；结构化 goal/scope/acceptance 冲突记录并省略。知识最小状态为 proposed/active/deprecated，FTS5 是可重建派生索引，当前使用字面检索；完整经验替代链、语义冲突检测与模型 token 预算留待后续。P3 已实现候选绑定的独立 Review/Finding 与有限修复回派，CheckRun 单独通过仍不能批准 DONE。

P3 阶段采用 schema v3 与事务化 Pipeline 游标。run 在本地控制进程存活期间自动推进，原生执行继续由独立 supervisor 管理；控制器退出后再次 run 继续，尚无开机常驻服务。修复使用同一开发集成的新 Session，审查白名单上下文排除作者自评。最终门禁在事务内复核最新候选、检查、独立审查、问题复验、人工验收和输入/授权版本；格式纠正最多一次。经验激活限定具体检查转换证据、项目和源环境指纹，不证明任意自然语言归纳。运行中契约变化时暂停并要求对账，本阶段不自动重写旧工作流。

## P4 实施基线

P4 升级 schema v4，增加 Project、Submission、Message、Binding、Relation、MemoryJob、ToolGrant 与持久 Feed。独立本地 HTTP 服务拥有 controller 锁和定时调度；Web Cookie、CLI Bearer 和 stdio MCP bridge 调用同一 App。项目注册配置默认开发者、审查者与检查，提交自动分配隔离 worktree；每个身份/项目/inputId 幂等。首次授权工作树根会更新 policy_version，旧授权版本运行按原规则暂停；后续提交不重复更新授权。

消息只依据明确任务、绑定上下文或绑定引用。歧义/冲突进入 pending；终态后续工作创建 Relation + DRAFT，确认新范围与验收后再启动。MCP 不暴露 DONE/策略修改/记忆激活；执行身份必须绑定项目与任务，角色由认证解析。外部工具为本地配置的 stdio MCP 命令，先按项目、角色、工具名过滤，再执行有界调用和进程树回收。

MemoryJob 持久化更正、弃用、删除和采纳意图，暂停受影响项目，等待停止后更新源正文/索引并清理快照、launch context 和原生账本副本。未知停止不继续调度。检索采用权限过滤 + FTS/精确逐词匹配；经验继续受 P3 证据约束。原始仓库文件、生成代码、原生/供应商历史、独立历史证据、外部备份及物理残留不自动删除，界面持续说明边界。管理操作不是完整项目数据擦除。

P4 Web 提供日常任务和知识管理，集成/工具分配以本地配置为准。MCP 固定 2025-11-25 stdio，不宣称支持远程 OAuth 或 Streamable HTTP。未安装开机启动项；检查命令与工具调用仍为有界同步，吞吐优化留待实际需求。接口与运行方法见 [P4 使用说明](../reports/p4/README.md)。

# MVP 验收清单

每项勾选必须附运行证据、版本、环境、预期与实际结果；部分子项通过不勾选整项。故障注入只能在临时仓库与测试服务进行。勾选状态表示已有对应阶段证据；未勾选项仍待实现或验收。P0 的版本、环境、样本及限制见 [验收报告](../reports/p0/report.md)。

## P0：真实接口边界

- [x] **P0-01** 三工具在固定版本与环境完成代码修改和宿主独立检查；能力记录含实际 harness/provider/model、认证来源类型、命令与证据，不含凭据。所有核心能力区分 declared/verified/unknown，并可追溯到 P0 样本。
- [x] **P0-02** 启动长命令并产生 started 标记后取消；主进程、后代进程及写入均确认停止，超过原延迟时长无迟到写入；无响应与崩溃路径也有处置。Claude 已复现失败必须修复或选定有效替代停止路径后复测。
- [x] **P0-03** 各工具完成跨进程恢复并通过历史事实问答；记录无法恢复时的边界。对输入接收/消费回执逐项确认，缺失能力标 unknown，不能仅以恢复接口成功宣称语义恢复。
- [x] **P0-04** 覆盖未登录/凭据失效、额度或限流、网络故障、超时、非法事件与会话不存在；没有真实样本的故障注明注入方式。临时金丝雀验证拒绝审批、审查写入限制及外部 MCP 禁用；无可靠只读边界的角色保持禁用。

## P1：事实、投递与恢复

P1-01～06 已于 2026-11-02 通过，范围限本机 SQLite、持久化 fake driver 和 CLI，见 [报告与测试证据](../reports/p1/report.md)。该阶段完成时为同步有界驱动和按次调度 CLI；真实 Candidate/CheckRun/Review 随后在 P2/P3 接入，常驻服务仍未实现。完成门禁中的证据真实性在本阶段由测试模拟。

- [x] **P1-01** 在事务提交前后、外部调用完成但回执未入库时模拟崩溃；重启后 Task、Event、Effect 一致，先对账再执行，不重复启动同工作区写入者。无法确定外部动作结果时进入 unknown/恢复处置。
- [x] **P1-02** 同一输入重复到达、回执丢失、投递后重启及不支持消费确认四种场景，分别保留正确归属和顺序；不把 delivered 当 consumed，不静默丢输入或重放有副作用的工作。
- [x] **P1-03** 重复事件、旧 run 的完成事件、旧 generation 的回调不能推进新 Attempt、覆盖新意图或改变终态；需求版本改变使旧证据失去当前门禁资格。
- [x] **P1-04** 重启后保留取消请求、重试次数、预算和输入等待状态；无法确认停止时不释放写入权。模拟驱动下取消可靠，额度耗尽停止自动执行；时间预算不因重启清零。
- [x] **P1-05** 删除派生摘要并重启控制服务，用模拟协调者读取接口，仅由持久化事实恢复任务归属、当前阶段和待处理事项；无需重新输入目标。历史授权不能覆盖当前收紧的权限。
- [x] **P1-06** 相同完成事件重复触发时仅形成一个 notice_id；通知失败按预算重试，模拟本地接收端按 ID 去重，内部进展不形成重复通知。无法核实送达的渠道保持 unknown；真实 UI 验证在 P4 进行。

## P2：适配器、交接与项目知识

- [x] **P2-01** 三工具各产出可冻结候选和独立 CheckRun；停写确认后才冻结。用户通过配置加入一个兼容 ACP Agent，声明能力与实测不符时被降级或拒绝对应角色。
- [x] **P2-02** 更换协调 Agent、清空其聊天历史后，依靠任务卡片与原文引用正确找回目标、验收条件、进度、阻塞和预算；不重复接单。
- [x] **P2-03** 原 Session 不可恢复且旧执行已确认停止后，用新 Attempt 从统一交接包继续；至少验证 Codex→Claude Code、Claude Code→DSH、DSH→Codex 三种方向，并保留全部必需验收条件与未解决问题。
- [x] **P2-04** 在快照生成后修改 spec/candidate/policy，并追加输入；重建时识别过期快照，纳入最新事实及游标后事件。候选初建前 candidate_id 可为空，不能编造“已验证版本”。
- [x] **P2-05** 两个临时项目含同名文件和相似知识，查询结果严格隔离；被废弃或版本不匹配条目不进入默认上下文。当前指令与旧经验冲突时遵循当前约束并记录冲突。
- [x] **P2-06** 长日志与大量历史知识下，组装器保留必需契约、授权和阻断项，给出来源与省略信息；必要内容超预算时分页读取，不静默截断。索引删除后能从有效源重建。

P2 证据见 [验收报告](../reports/p2/report.md) 和 [索引](../reports/p2/evidence.json)。P2-02 通过新协调器实例从零恢复事实验证；P2-03 通过不给后继工具旧 Session 的新会话交接验证；P2-05 的冲突判定目前限定结构化规则。以上不宣称任意模型能正确理解所有自然语言背景。

## P3：审查、修复与经验

- [x] **P3-01** 正常任务通过独立审查；植入测试失败后自动回派并复验；另设“测试通过但遗漏需求”样本，由审查发现。不同 harness 的实际模型分别记录，无合格独立审查者时不降级为作者自审。
- [x] **P3-02** 作者摘要声称通过、旧候选审查通过、缺少人工验收和审查格式非法均不能绕过门禁。修复产生新候选后重新检查并复验 Findings，旧证据不可批准新版本。
- [x] **P3-03** 首轮审查上下文不含作者自我评价，但保留原始需求、客观已知问题及检查证据；修复后的复审能定位既有 Finding 与新版本，不能因上下文裁剪漏掉问题。
- [x] **P3-04** 经验提案没有来源或验证时保持 proposed；有效条目限定环境与版本。修复后复测可生成新条目并替代旧经验，替代不能删除历史失败证据或扩大权限。
- [x] **P3-05** 修复轮数、执行时间或基础设施重试预算达到上限时停止自动循环并给出证据；最终门禁与新输入并发时不遗漏会影响结果的要求，活动写入者未停止时不交付。

P3 证据见 [报告](../reports/p3/report.md) 与 [索引](../reports/p3/evidence.json)。真实闭环使用受控 Python fixture；人工验收、版本竞态、预算耗尽和经验替代使用自动测试，不代表生产项目或真人业务验收已完成。

## P4：入口、消息归属与管理

- [x] **P4-01** 从 Web/CLI 提交、查看和答复同一任务，关闭 UI 后后台继续；重连按游标补齐事件。通过 MCP 提交与查询能看到同一事实状态。
- [x] **P4-02** 显式 task_id、当前任务上下文和已绑定引用正确归属；两个相似任务间的模糊消息保持待路由并询问，不自动按语义相似度附加。已结束任务的新工作创建关联任务。
- [x] **P4-03** 执行者不能通过 MCP 修改 DONE、授权或记忆有效状态；伪造 project_id/role 不能读取其他项目内容。外部工具按项目与角色分配，未授权能力不可由知识文本启用。
- [x] **P4-04** 用户可查看条目来源与适用范围，纠正、废弃和删除；源正文、索引、缓存及派生上下文同步处理。受影响会话重建，原生历史/备份残留限制明确展示，删除后默认检索不再召回该条目。
- [x] **P4-05** 使用中文、英文、文件路径和版本号样本验证精确/全文检索，统计召回失败；权限过滤发生在返回内容之前。无检索命中时不伪造项目事实，不自动安装向量服务。

P4 证据见 [报告](../reports/p4/report.md) 与 [索引](../reports/p4/evidence.json)。检索正向样本 5/5 命中；不推导通用召回率。真实样本仅验证本机固定版本链路。

## P5：真实效果与运行边界

P5 首轮试运行证据见 [报告](../reports/p5/report.md) 与 [索引](../reports/p5/evidence.json)。2026-11-11 在 Tiko 仓库自身 worktree 完成 8 个真实任务：dsh 开发→claude 独立审查 DONE 两例、A/B 知识对照四例 DONE、协调者冷启动恢复与记忆删除演练通过；codex 因外部配额、claude 因 reviewer 认证缺口未完成闭环。以下条目保持未勾选，待补齐证据后再验收。

- [ ] **P5-01** 三工具各有真实任务成功样本，两种跨工具开发/独立审查组合完成闭环；实际运行一次协调者冷启动与一次跨 harness 恢复，用户无需重新解释背景或传递中间结果。
- [ ] **P5-02** 在相同基准快照和版本的代表性任务上，对比仅任务事实与启用相关项目知识的表现；记录验收成功率、人工介入、耗时、用量及重复错误，不以样本不足的平均值宣称收益。
- [ ] **P5-03** 真实运行记录重复通知、错误任务归属、陈旧记忆干扰和跨项目串用事件；凡出现违反隔离或验收门禁的样本均修复复验，不以整体成功率掩盖。
- [ ] **P5-04** 明确对话、日志、任务证据、知识与备份的保留范围及清理方式；演练过期清理、项目删除和恢复。无效知识不被备份恢复后重新激活，凭据不进入知识或索引。

# 接口与参考项目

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

