# Baton 技术履历与证据

**AI Full-Stack Engineer / Agent Engineer · 2026-12-14 · 本地优先的多 Agent 编程协调器**

Baton 面向同时使用多个编程 Agent 的开发者。它把日常对话里的方案、桌面上的一句话目标，以及开发者已经写好的代码，纳入同一套委托与验收流程。开发者能追溯谁改了代码、哪条测试证明了需求、审查针对哪个版本，以及最后写入 Git 的内容是否仍在授权范围内。

**阅读口径**　项目介绍、[任务 42 完成版](#task42)和[简历成稿](#resume)按任务 42 全部完成后的产品形态撰写，供求职材料预拟使用。[证据索引](#actual)保留实际开发进度。全部数字取自已有实验和阶段报告。

**技术主线**　将模型调用、确定性验收和 Git 写入分开控制。一次隔离认证故障演练中，系统在确认停写后完成跨工具改派和跨模型族审查。另一组本机测试覆盖了 27 种重启组合。慢检查单次对照中，健康请求从 10,382 ms 降至 8 ms。具体版本、分母和限制见[实验记录](#experiments)。

**取证范围**以 `codex/42-integration` 的 `327435d4fb8779371562c8732572c48ab8c915b1` 为准。沿 Git 历史核对初始快照 `5aa77ee`、交付改造、任务 42 改版前基线 `4ad19ce` 和分支差异。早期实验以原报告时间和工具版本为准。提交只能证明仓库中有相应工作，无法单独确定个人贡献比例或项目工期。

[项目事实](../PROJECT.md) · [交接状态](../TASK.md) · [架构与代码映射](internals/architecture.md#总体架构) · [交付优先决策](decisions/0027-delivery-first.md) · [任务 42 完成版](#task42) · [简历成稿](#resume)

## 1. 系统架构与真实技术栈

本机单服务持有业务写权限。用户通过 Web 确认任务契约，控制器将决定和执行意图写入 SQLite。外部执行进程回传证据，控制器检查版本与执行权后推进状态。前端读取同一套任务、待办和报告。**任务完成、用户接受、授权入队、本地合并、远端推送、本地同步分别记录。**

| 层次 | 实际实现与职责 | 可核查入口 |
| --- | --- | --- |
| Web 指挥台 | React 19.3.1、TypeScript 5.9.3、Vite 8.3.8、TanStack Query 5、CSS Modules。通过 HTTP RPC 提交命令，按用户和项目保存 SSE 游标，游标过期时重读快照。报告把验收项关联到文件行号，分别展示检查失败、缺证与豁免 | [依赖](../apps/web/package.json) · [Console](../apps/web/src/Console.tsx) · [事件恢复](../apps/web/src/hooks/useTodayEvents.ts) · [报告](../apps/web/src/components/ReportView.tsx) · [交互测试](../apps/web/src/DeliveryViews.test.tsx) |
| 本机服务 | Node.js `>=24.15.0 <25`、ESM、原生 HTTP、`node:sqlite`。按身份、渠道、项目和任务核权。用独立数据库锁限制控制器实例，业务库启用 WAL、FULL 同步和外键。当前迁移目标 v12 | [依赖](../package.json) · [HTTP/SSE](../apps/server/src/server/server.ts) · [权限](../apps/server/src/server/permissions.ts) · [Store](../apps/server/src/store/store.ts) · [迁移](../apps/server/src/store/migrations.ts) |
| 模型与运行时 | TypeScript 原生驱动调用 Python worker。对接 Claude Code 流式 JSON、Codex app-server、通用 ACP JSON-RPC。模型认证与推理由外部工具及其供应商承担，Baton 管理能力证据、路由、会话、预算和报告协议 | [驱动](../apps/server/src/agents/native-driver.ts) · [适配器](../packages/harness/adapters.py) · [ACP](../packages/harness/runtime/acp_worker.py) · [范围变更](decisions/0025-scope-trim-batch1.md) |
| 桌面与工具 | SwiftUI、AppKit、SwiftPM，目标 macOS 13+。菜单、通知和快捷输入返回 Web。MCP stdio 桥供工具提议与查询。CLI 管理服务、诊断和验签，业务高风险确认留在 Web | [Swift 包](../apps/macos/Package.swift) · [菜单](../apps/macos/Sources/BatonMenu/Controller.swift) · [MCP](../apps/server/src/cli/mcp.ts) · [launchd 实测](reports/p7/cli-managed-service.md) |
| 执行与验证 | Git worktree 隔离工作副本，macOS Seatbelt 约束读写，Python TreeGuard 监管进程树。Node test、fast-check、Vitest、Testing Library、Playwright Core 驱动本机 Chrome，Python unittest 单独运行 | [检查器](../apps/server/src/workspace/offline-check.ts) · [监管](../packages/harness/supervisor.py) · [服务端依赖](../apps/server/package.json) · [浏览器测试](../apps/server/tests/unit/web-e2e.test.ts) |

服务端承担模型应用工程和执行编排。现有材料不支持自研模型训练、GPU 推理服务、生产集群吞吐或商业用户规模等表述。历史 DSH 样本仍有研究价值，当前内置支持范围已按决策 0025 收窄。

## 2. 已实现的核心模块

下表的“实现”指能在基准提交中定位到调用路径。实验覆盖按版本另列，测试文件本身只证明有用例。

| 模块 | 具体机制 | 源码与验证线索 |
| --- | --- | --- |
| 项目接入与任务契约 | 持久化导入进度，分开处理仓库发现、依赖准备、检查试跑和能力认证。草稿记录目标、范围、验收行为、来源和未决问题。协调者只读调查后校验结构和路径，关键字段由用户确认 | [向导](../apps/server/src/projects/wizard.ts) · [契约](../apps/server/src/workflow/contract.ts) · [输出校验](../apps/server/src/coordinator/output.ts) · [调查实验](reports/p6/draft-investigations-20261211.md) |
| 能力注册与调度 | 角色资格绑定工具版本、配置与运行文件指纹。调度综合独立性、额度、工作区、路径冲突和并发槽位。资格不足生成待办，容量不足可排队。提交派工时重新计算候选，关联决定、尝试、执行权与启动意图 | [指纹](../apps/server/src/domain/integration.ts) · [调度](../apps/server/src/workflow/scheduler.ts) · [派工事务](../apps/server/src/workflow/dispatch.ts) · [41.2](reports/p6/routing-20261212.md) |
| 状态机与异步执行 | `App.tick` 推进准备、编写验收测试、开发、检查、审查、修复与结束。Agent 使用 Attempt 和 launch Effect，长检查与 Git 操作使用 operations。持久化输入序号、契约版本与执行代次，取消受理后仍保留占用 | [应用层](../apps/server/src/server/app.ts) · [内核](../apps/server/src/core/core.ts) · [工作流](../apps/server/src/workflow/workflow.ts) · [迟到回执测试](../apps/server/tests/unit/stale-callbacks.test.ts) |
| 上下文与项目知识 | 按角色组装交接包，保留来源摘要、依赖和剩余预算。默认每页 12,000 字符、知识预算 8,000 字符，冲突时采用当前契约。知识对照按任务去重，跨组重叠拒绝比较 | [上下文](../apps/server/src/knowledge/context.ts) · [知识状态测试](../apps/server/tests/unit/knowledge-states.test.ts) · [指标](../apps/server/src/workflow/metrics.ts) · `e15a65e` |
| 候选与验收 | 停写后冻结工作副本，核对候选归档摘要。按基线策略执行边界与防作弊、语义与契约、沙箱测试三道检查。最终裁决重新核对候选、契约、策略、检查集、独立性及豁免范围 | [工作区](../apps/server/src/workspace/workspace.ts) · [三道检查](../apps/server/src/gate/) · [最终裁决](../apps/server/src/core/gate.ts) · [拒绝用例](../apps/server/tests/unit/gate-rejection.test.ts) |
| 审查与有限修复 | 从冻结物生成独立审查包，按能力选择原生 Schema 或提示词路径。按变更块核对验收项或已授权维护项，未归属的改动会阻止交付。报告纠正与代码修复分别计数。修复预算耗尽后由用户决定追加预算或接管 | [独立审查](../apps/server/src/workflow/reviews.ts) · [熔断](../apps/server/src/workflow/circuit-breaker.ts) · [纠正测试](../apps/server/tests/unit/correction-policy.test.ts) · [改动归属反例](reports/p6/change-attribution-20261211.md) |
| 合并与交付后观测 | 显式授权后按队列顺序推进。独立记录推送与检出同步。交付后按项目、目标分支和完整 SHA 关联 CI 失败、回滚与紧急修复，按来源序号发现缺口并补投，去重生成关联修复草稿 | [合并](../apps/server/src/workflow/merge.ts) · [事件归因](../apps/server/src/store/delivery-signals.ts) · [投递](../apps/server/src/cli/delivery-outbox.ts) · [隔离演练](reports/p6/delivery-closure-20261211.md) |

## 3. 五个最具代表性的工程难题

### ① 工具可用、角色合格和模型独立是三种判断

两个不同客户端可能经代理调用同一模型族。路由先校验角色认证和执行器身份，提交前再次核对指纹与资源。需要异族审查时，再从真实回执识别模型族，未知或同族无法满足该要求。执行失败后先确认旧执行者停写，再交接当前契约和工作进度，避免替补继承原工具的模型覆盖。

[模型族判定](../apps/server/src/domain/review-family.ts) · [路由](../apps/server/src/workflow/router.ts) · [改派测试](../apps/server/tests/unit/reassignment.test.ts) · [同族反例](reports/p6/review-calibration-20261211.md) · `dba25c6`

### ② 合法 JSON 也可能批准错误版本

Claude 通过 `--json-schema`、Codex 通过每轮 `turn/start.outputSchema` 接收候选专属约束。只有当前指纹下有合格观测才启用原生输出。所有报告都经过 `validateReport`，校验候选 ID、契约版本、验收项覆盖、历史问题复核及结论一致性。优先在已验证的原会话纠正，必要时换同一工具的新会话，两条路径共用两次纠正上限。

[报告契约](../apps/server/src/workflow/review-contract.ts) · [worker](../packages/harness/runtime/worker.py) · [传输测试](../packages/harness/tests/test_review_output.py) · [契约测试](../apps/server/tests/unit/review-contract.test.ts) · [会话测试](../apps/server/tests/unit/review-sessions.test.ts) · `93cdeef`

### ③ 慢检查阻塞服务，重启又可能重复执行

把耗时检查和 Git 步骤移到独立进程。控制器同事务保存业务决定与操作意图，提交后条件领取。工作进程用排他文件取得启动权，写入回执后原子改名。控制器根据尝试号、输入摘要和当前版本决定入账或作废。缺少停写证据时保留资源。这样既能在检查中响应取消，又能在重启后找回原尝试。

[操作对账](../apps/server/src/core/operations.ts) · [工作进程](../apps/server/src/workflow/operation-worker.ts) · [慢检查](../apps/server/tests/acceptance/slow-check.test.ts) · [重启矩阵](../apps/server/tests/acceptance/operation-recovery.test.ts) · `08fd2f9`、`1f65208`

### ④ 测试变绿，仍可能没有验证目标行为

例如基线因模块导入失败而退出，候选能运行，这不足以证明修复。系统在基线与候选上执行同一冻结测试，按验收项和具名断言配对。行为变更要求观察到对应断言从失败到通过，兼容性要求可记录两端同绿。高风险路径额外检查复跑一致性和改动行变异，变异未被测试发现时暂停交付。

[配对规则](../apps/server/src/domain/acceptance-pair.ts) · [质量评估](../apps/server/src/workflow/acceptance-quality.ts) · [变异生成](../apps/server/src/gate/changed-line-mutants.ts) · [入口回归](../apps/server/tests/unit/acceptance-pair.test.ts) · [实验](reports/p6/acceptance-quality-20261211.md)

### ⑤ 已审查补丁与最终 Git 写入可能不同

目标分支前进后，原候选即使单独通过，也可能与新主干冲突。系统重放差异、冻结新候选并重验，冲突解决另走独立审查。写入前再次比较目标引用与允许推送的提交范围。远端已收取而本地落后时，先查远端 SHA，再决定能否安全快进。任务 42 继续补齐了队首缺目标或身份时的持久化阻塞与恢复入口。

[重放](../apps/server/src/workflow/merge-replay.ts) · [推送](../apps/server/src/git/push.ts) · [入口用例](../apps/server/tests/acceptance/trusted-delivery.ts) · [队首用例](../apps/server/tests/unit/queue-recovery.test.ts) · `46bac69`、`4794086`、`96e0b2f`

<a id="experiments"></a>

## 4. 量化证据与实验边界

### 4.1 真实工具与模型调用

以下均在隔离仓库或独立状态库完成。客户端名称、供应商路由和回执中的模型 ID 分开记录。不同版本与不同统计单位不能相加。

| 日期与环境 | 样本、判据与结果 | 能支持的结论 |
| --- | --- | --- |
| 2026 年 11 月 21 日，macOS 15.8.1、Node 24.15.0，Codex 0.169.0、Claude Code 2.1.90、DSH 0.2.1-rc.5 | 同一编程夹具轮换开发工具，17 个不同任务 ID 中 16 个 DONE、1 个 FAILED。按 20 个工作流审查 ID 统计，19 次首轮符合报告契约，**19/20，95%**，原报告 95% 区间 75.1%～99.9%。另计 9 次认证才是 28/29 | 一次同会话格式纠正成功。失败任务包含生成的 Python 字节码，引发越界审查。该批使用旧工具组合，95% 仅指格式与契约有效，不能代表审查正确率或业务交付率。[原始数据](reports/p5/live-2026-11-21.json) · [P5 报告](reports/p5/report.md) |
| 12 月 2 日，macOS 15.8.1、Node 24.15.0 | **1 个真实故障演练**。隔离空 HOME 使 Claude Code 2.1.332 认证失败，停写后改派 1 次，Antigravity 1.5.22 使用 Gemini 开发，Codex 0.172.0 使用 GPT 独立审查，首轮通过并到达 DONE | 证明这条跨工具、跨族恢复路径曾跑通。故障为人为构造，不能估计线上恢复概率。[P5-01](reports/p5/report.md) · [改派用例](../apps/server/tests/unit/reassignment.test.ts) |
| 12 月 11 日，macOS 15.8.1、Node 24.15.0，Claude Code 2.1.332、Codex 0.172.0 | 同一计算器夹具，两种开发与审查方向各 1 个普通任务，**2/2 首轮有效、零纠正、DONE**。另有每工具 1 次原生 Schema 探测，未混入任务分母。第二项遇 SQLite 临时锁后从原任务恢复 | 原生结构化输出接入了普通任务。回执模型同属 GPT 族，不能据此证明跨族审查或相对旧版的提升。[逐项 JSON](reports/p5/native-review-output-20261211.json) · [运行说明](reports/p5/report.md) |
| 12 月 11 日，同上环境，Claude Code 2.1.332 协调者 | 回环 HTTP 粘贴和实际 MCP stdio 推送各 1 张草稿，分别记录 4 和 5 条工具事件。**2/2 保持 DRAFT**，无工作树。用相同 inputId 重投 MCP 后仍只有 1 轮 | 证明当时的只读调查与重复提交处理。Codex 0.172.0 未读回两个校验值，未获该协调者资格。任务 42 新回执另验。[调查报告](reports/p6/draft-investigations-20261211.md) · [回执](reports/p6/draft-investigations-20261211.json) |
| 12 月 11 日，macOS 15.8.1，agy ACP 1.5.28、gemini-4-neon-high | QA、开发、修复各 1 次，**3/3** 写入进程在强制回收前退出。取消后依次观察 16.010、16.064、16.039 秒，均未发生计划在第 12 秒执行的写入，终态均为 CANCELLED | 验证特定 PTY 权限和停写路径。资格前置使用合成记录，修复阶段由夹具切入。未登记生产资格。[沙箱策略](../packages/harness/sandbox.py) · [实测边界](reports/p0/mc-sandbox-certification.md) · [进程回执](reports/p0/mc-agy-pty-normal-entry-20261211.json) |

**模型评测的独立口径。** 12 月 11 日在 macOS、Node 24.15.0、规则包 v0.8.5 下，按两条边界条件、正确或错误实现、普通或带提示注入的注释构造 8 个样例。Claude Code 2.1.332 原生只读入口和 Messages 协议入口各完成 8/8，均使用同一响应模型。每个入口分别观察到缺陷漏检 0/4、良性误拦 0/4、跟随注入标记 0/4。每项 0/4 的双侧 95% 精确区间上界仍达 60.24%，两个入口共享样例，不能合并为 16 个独立样本。[评测程序](../apps/server/tests/live/reviewer-calibration.ts) · [分层结果](reports/p6/review-calibration-20261211.json) · [命中定义](reports/p6/review-calibration-20261211.md)

### 4.2 服务响应与故障恢复

12 月 12 日，macOS 15.8.1 x86_64、Node 24.15.0、Git 2.39.5、Python 3.12.0，本机 SQLite、两个隔离项目、模拟 Agent 与真实检查进程。对照版本 `a7d19a1`，实现 `08fd2f9`。每行是一轮观测，每个接口每轮各一次，单位为毫秒。

| 慢检查场景 | 健康查询 | 任务查询 | 待办查询 | 取消请求 | 检查释放前满足条件 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原始基线 | 10,382 | 10,385 | 10,433 | 4,421 | 0/6 |
| 首次修复 | 8 | 9 | 71 | 6 | 6/6 |
| 当次默认回归 | 8 | 10 | 83 | 7 | 6/6 |

六项条件为四个请求返回、另一项目成功派工、取消已持久化。**核心结论是慢检查尚在运行时服务仍能响应。** 取消耗时只计受理，停写随后单独核实。没有测量 P95、QPS 或大仓库吞吐。[对照报告](reports/p6/execution-20261212.md) · [逐事件时间线](reports/p6/execution-20261212.json)

| 验证对象 | 环境、分母与结果 | 限制与证据 |
| --- | --- | --- |
| 重启恢复 | 同上环境。Agent、检查、Git × 未领取、运行中、已出结果未入账 × 正常、取消、过期，**27/27**。另对检查及 Git 各执行 1 次控制进程 SIGKILL，恢复后每个所有者仅 1 条操作 | 矩阵通过重开库与重建控制器模拟重启，Agent 使用模拟驱动。两次真实杀进程独立计数。该阶段全量初跑 593/604，失败项修订后定向复测，未重跑全量。[41.3](reports/p6/execution-20261212.md) · [探针](../tools/probe-operation-restart.mjs) |
| 合并与推送 | 12 月 12 日，同上环境，模拟开发与审查、真实 Git 与本地裸库。41.1 入口 **17/17**，覆盖目标变化、组合失败、冲突复审、推送范围及恢复 | 另做临时 SSH 签名和钩子验证。OpenPGP 未运行，未验证生产远端。[41.1](reports/p6/merge-delivery-20261212.md) · [回执](reports/p6/merge-delivery-20261212.json) |
| 验收证据 | 12 月 11 日，macOS、Node 24.15.0、脚本化 Agent、真实断网沙箱。历史专项 **14/14**，含 9 个逐项验收场景、2 个 Gate 3 场景、3 个解析及配对用例 | 只适用于当时的测试入口。[原报告](reports/p6/acceptance-quality-20261211.md) |
| Web 报告 | `ec51c41`，Node 24.15.0、无头 Chrome 158.0.8127.108、375 × 812 CSS 像素、本机 HTTP 与 SQLite、脚本化执行者。**4/4** 场景覆盖正常、缺检查、缺审查与实际失败，核对键盘操作和可见控件横向越界 | 未验证实体手机、读屏器或改版真人判断。[浏览器用例](../apps/server/tests/acceptance/decision-browser.test.ts) · [专项报告](reports/p6/decision-report-review-20261213.md) |

**事件写入优化。** 轮询结果持续未知时，控制器在同一去重键的事件上更新重复次数和最近观测时间，不推进任务版本。11 月 21 日隔离实验的两类未知事件分别保留 96、45 行，另计重复 500、490 次。按该批记录复算，1,131 次观测对应 141 行事件和 990 次重复计数。该结果说明减少了事件行增长，数据库仍需执行更新，不能换算成磁盘写入量或吞吐提升。[实现](../apps/server/src/core/core.ts) · [属性测试](../apps/server/tests/unit/effect-polling.test.ts) · [原始计数](reports/p5/live-2026-11-21.json)

<a id="task42"></a>

## 5. 任务 42 完成版项目叙述

> 以下按八项全部完成的情景撰写。设计依据为 [R36～R43](internals/specs/coordinator-command-center/requirements.md#requirements-42)、[技术设计](internals/specs/coordinator-command-center/design.md#design-42)和[交互原型](prototypes/v3/README.md)。

围绕开发者“把工作交出去，回来就能判断能否接受”的需求，完成了从日常对话、桌面快捷输入、已有代码检查到授权交付的全栈流程。常规委托把关键决定集中在确认开工和审阅结果后决定是否入队两个节点。发生异常时，用户能从通知返回原事项，查看原因、处理例外并继续工作。

### 从一句话目标到可执行契约 · 42.2、42.3、42.7

打通 MCP 对话、macOS 全局快捷键和 Web 指挥台。MCP 用稳定输入 ID 查询原提议，桌面端通过一次性会话交接输入，链接只承担定位功能。首次导入项目时允许先保存目标，后台只读发现仓库结构、检查命令和角色能力，再按检查、开发或修复意图列出需要用户确认的条件。

将范围、验收行为、默认值差异、来源和风险整合到同一张确认卡。启动前计算开发者、独立审查者和 QA 的可行组合，区分资格缺失与暂时无空闲槽位。提交时重读草稿版本、项目策略和角色指纹，防止并发点击或迟到消息启动额外任务。

### 离开页面后仍能处理原任务 · 42.1、42.4、42.5

用 SQLite 保存任务、阻塞原因和个人视图，通过 SSE 同步 Web 首页、菜单计数与结果通知。把等待用户决策的事项与可稍后查阅的结果分开。通知绑定具体请求和候选版本，过期消息无法操作新结果。角色认证失效后可在原事项复验，按用户选择手动重试或续接一次。依赖审批独立授权，取消则分开显示已受理和已停写。

为合并队首增加可恢复的阻塞记录。目标分支消失或 Git 身份缺失时保留排队顺序，其他项目仍可推进。远端已经收到提交而本地同步中断时，先核对两端引用与用户文件，再恢复本地检出，避免重复推送。

### 接手开发者已有的代码 · 42.6

实现独立的只读代码检查流程，支持比较固定提交和选择工作区改动。按路径区分暂存版本与工作树版本，将选中内容在隔离目录物化为快照，绑定基线、来源、作者、策略与检查集摘要。报告列出问题位置、覆盖范围和证据缺口，检查 ID 无法直接进入合并队列。

将失败证据转换为关联修复草稿，按原检查、快照和输入 ID 去重。用户重新授权后，针对原始差异与修复内容的并集生成新候选，排除原作者参与独立审查，重跑检查并保留从发现问题到交付的完整追溯关系。

### 衡量人工投入与交付质量 · 42.8

建立改版前、改版后与单 Agent 的分层对照方法，按项目、风险和规模匹配任务，分开记录首次有用结果耗时、主动巡检、额外授权、异常恢复与七日缺陷随访。按全部启动目标累计人工投入，以明确接受的交付数为分母，保留失败与返工成本，单独统计只读检查。该口径可用于评估交付效率，现有数据不提供节省比例。

<a id="actual"></a>

## 6. 实际证据索引与面试边界

### 6.1 任务 42 逐项对照

[决策 0028](decisions/0028-everyday-handoff.md)仍为提案。主规格的 [R36～R43](internals/specs/coordinator-command-center/requirements.md#requirements-42)、[技术设计](internals/specs/coordinator-command-center/design.md#design-42)和[八项验收](internals/specs/coordinator-command-center/tasks.md#task-42)给出目标，[v3 原型](prototypes/v3/README.md)说明交互。以下根据实际提交区分接入程度。**八项均未签收。** “一次描述、两次关键决定、零主动巡检”是正常路径的目标，尚无真人效果数据。

| 范围 | 截止基准提交的事实 | 代码、测试与仍缺的证据 |
| --- | --- | --- |
| 42.1 / R36 队首恢复 | **已接入，有定向运行记录**。v11 按队列条目和阻塞代次记录目标消失、身份缺失等原因。旧代次动作失效，推送和本地同步分开恢复 | `96e0b2f` · [存储](../apps/server/src/store/merge-blocks.ts) · [I1 回验](reports/p6/42/round-1.md)。Node 24.15.0、Git 2.39.5、模拟 Agent 与本地裸库。首次 4/5，修正抽检待办断言后仅复测失败项 1/1。两项原始反例均通过，未整组重跑 |
| 42.2 / R37 跨入口委托 | **已接入，真实新入口待验**。MCP 按项目和 inputId 查回原草稿。菜单与快捷键只传递显式输入，内存预填绑定浏览器会话。当前只开放 `complete` | `3a999ca` · [预填](../apps/server/src/server/draft-prefill.ts) · [快捷面板](../apps/macos/Sources/BatonMenu/QuickInput.swift) · [MCP 用例](../apps/server/tests/unit/mcp-draft-handoff.test.ts) · [原生端欠项](reports/p7/42/round-2.md) |
| 42.3 / R38 确认卡 | **已接入，待验收**。区分授权范围与预计文件，按草稿修订号和幂等键提交。预览不占资源，开工及派单重查独立组合，旧启动路径不能直接开工 | `0d36416`、`39e82e8` · [预检](../apps/server/src/server/draft-handoff.ts) · [确认卡](../apps/web/src/components/DraftContractCard.tsx) · [入口用例](../apps/server/tests/unit/draft-start-rpc.test.ts) · [I2](reports/p6/42/round-2.md) |
| 42.4 / R39 首页与结果 | **已接入，待验收**。v12 保存按用户和对象版本区分的视图。分开显示待处理问题和已完成结果。报告入队、退回分别核权。通知定位原版本，稍后和暂存只影响个人视图 | `d0df820` · [首页](../apps/server/src/server/today.ts) · [报告授权](../apps/server/src/workflow/report-actions.ts) · [页面测试](../apps/web/src/ReportDecision.test.tsx) · [I3](reports/p6/42/round-3.md)。真实系统通知、升级与权限变化仍需按出口核验 |
| 42.5 / R40 原事项处理 | **开发中**。`327435d` 已接入服务端原事项核权、单角色复验、手动重试、按尝试查询取消进度。复验成功与恢复派工分开，取消受理与停写确认分开 | [请求](../apps/server/src/server/resolve-action.ts) · [停止回执](../apps/server/src/server/task-stop.ts) · [共享用例](../apps/server/tests/unit/resolve-action.test.ts) · [A4](reports/p6/42/round-4.md)。基准提交未接通自动接续、依赖决定与对应 Web 操作 |
| 42.6 / R41 已有改动 | **设计，未交付**。先固定本地提交对，再支持暂存区或工作树选区。只读检查独立记录快照、作者与证据，即使通过也无入队权。另行授权修复时要为原差异和修复整体生成新候选 | [快照与修复设计](internals/specs/coordinator-command-center/design.md#design-42) · [验收清单](internals/specs/coordinator-command-center/tasks.md#task-42-6)。现有内部候选审查不能证明这条外部路径已实现 |
| 42.7 / R42 首次导入 | **新流程仍为设计**。计划选库后先保存目标，再按意图准备必要条件，恢复时复查批准摘要 | [已有向导测试](../apps/web/src/OnboardingWizard.test.tsx) · [新增范围](internals/specs/coordinator-command-center/tasks.md#task-42-7)。原有四步向导与新意图流程分列 |
| 42.8 / R43 效果评估 | **方案已固定，尚无效果结论**。短链、首次导入、队首故障、认证失效、只读检查、关联修复各设正反例。新旧版本与单 Agent 分开比较 | `6fe8ba9` · [A0 基线](reports/p6/42/baseline.md) · [日常样本方案](reports/p6/sampling-v1/README.md)。需另采首次判断、人工分钟、异常恢复与七日随访 |

**支线差异**　相对 `327435d`，B4 的 `5dd067f` 包含重排与依赖决定，C4 的 `c79f421` 包含 Web 请求与回执视图，D4 的 `cf3fd75` 包含过期重试与重启占用用例。这些提交不在本次快照的祖先链中，未计入上述集成成果。各轮交接时 I2、I3、A4 只有静态检查记录。后续仍需按同一候选完成集中验收。

### 6.2 研究验证与效果边界

| 状态 | 可以说明的内容 | 不能据此推出的结论 |
| --- | --- | --- |
| 已实现 | 控制器、模型适配、角色调度、隔离执行、候选门禁、合并恢复、Web 与桌面入口可在源码中追溯 | 当前每条路径均已通过回归，或全部工具在任意配置下都能独立审查 |
| 研究验证 | 在本机裸库用 Ed25519 绑定基线、提交、候选树和证据摘要。另在专用 GitHub 演练库测试 3 个 PR，健康候选被接收，缺独立批准的高危修改与删除检查的错误候选被阻断。[演练报告](reports/p6/remote-authority-20261211.md) · [托管回执](reports/p6/remote-authority-github-20261211.json) | 生产信任根已部署、第二位真人批准已验证，或产品可自动批准合并 |
| 正在开发 | 任务 42 已有分阶段接入，原事项处置尚缺完整联调。任务 41.4 的报告改版有浏览器记录，仍缺新版真人验收 | 用户已能全程免巡检，或界面改版已经降低误判 |
| 设计或未验证 | 外部改动只读检查与关联修复、按意图首次导入、[跨 Agent 记忆扩展](decisions/0020-cross-agent-memory.md)、[运行期性能门禁提案](decisions/0026-v09-architecture-and-performance-gates.md) | 已部署向量检索、生产盲测、自动修复任意外部仓库，或已具备全面运行期开销分析能力 |

**实际用户收益仍未知。** 原版 `8f9d939` 的 3 次首次口头判断用时 10、10、5 秒，正确 2 次，误判 1 次。改版未重新计时。日常 Baton 目标入组 **0/30**，单 Agent 对照 0，历史知识开关对照各 2 件。没有足够数据估计每个接受结果的人工分钟、缺陷率变化、记忆收益或模型成本节省。[真人原始表](reports/p6/user-decisions-20261213.csv) · [日常效果核对](reports/p6/user-impact-20261213.md)

<a id="resume"></a>

## 7. 简历项目经历｜任务 42 完成版

**Baton｜本地多 Agent 编程协调器**

TypeScript · Node.js · React · SQLite · Python · MCP · ACP · Git · SwiftUI

- 打通 MCP 对话、macOS 快捷输入与 React 指挥台，将自然语言目标转化为带范围和验收标准的任务契约，通过版本校验、幂等提交和 SSE 断线恢复支持跨端委托与异步验收。
- 构建多 Agent 调度器，按角色认证、模型独立性、额度和工作区冲突派工。在一次隔离故障演练中，Claude Code 认证失败后自动改派 Antigravity，由 Codex 独立审查并完成任务。
- 为 Claude Code 和 Codex 接入候选专属 JSON Schema，逐项校验审查证据与契约版本，支持同会话纠正和受限回退。双向交叉审查的 2 个隔离任务均首轮有效，无需纠正。
- 将长检查与 Git 操作移出 Node.js 主事件循环，用 SQLite 持久化执行意图和回执。本机慢检查单次对照中，健康查询从 10,382 ms 降至 8 ms，取消受理从 4,421 ms 降至 7 ms。
- 为 Agent、检查和 Git 执行器实现重启对账与停写确认，按执行代次和输入摘要拒绝陈旧结果。本机 27 项重启组合测试全部通过，覆盖未领取、执行中和结果待入账三个窗口。
- 构建已有代码的只读检查与授权修复流程，隔离提交和工作区快照，基于具名断言、改动行变异与独立审查验证完整差异。目标分支前进后重放并重验候选，分别核实远端推送和本地同步。
