# Baton 并行开发执行方案

更新：2026-11-28。面向 2～4 个并行 Agent，每条线使用独立 Git worktree。本文件规划开工、接口交接、文件归属和合流顺序；需求以规格为准，完成状态以阶段报告为准。不把工作波次完成等同于所有跨阶段验收通过。

## 当前起点：Wave 1 已完成，下一轮从 Wave 2 开始

[Wave 1 验证报告](../reports/p6/report.md)记录了任务 12～16、29.1 的实现、自动测试和 macOS 沙箱实测。P6-14、P6-30、P6-34、P6-35 已通过；P6-13、P6-28、P6-31 仍有后续交付项，不重开 Wave 1，也不提前勾选。Web 优先 CLI 的 31.1～31.4 已有实现；31.5 已验证 Chrome 兑换链接和终端挂断后服务仍存活，尚缺真实 harness 活动执行中的默认拒停和 `stop --cancel-running` 停写确认。

Wave 2 的统一开工基线取当前 Wave 1 交付与本计划所在的基线提交（`git log -1 --diff-filter=A --format=%H -- docs/internals/parallel-plan.md`），这样每条线都能在自己的 worktree 读到同一份代码与交接约定。

开发模型的 v6 字段和权限注册、M0 的来源标签迁移（35.1）以及 `memory_reader` 权限骨架已存在，后续线复用，不再做一套。开发模型用 Property 113；M0 用 Property 114～116，已在[记忆任务清单](../../.kiro/specs/cross-agent-memory/tasks.md)区分。M0 的任务 35 仍以独立规格为准；M1、M2 不在本方案排期内。

## Wave 2：P7a 菜单栏、P6.2 草稿闭环与记忆 M0

[决策 0019](../decisions/0019-phase-adjustments.md)的**交付顺序不变**：P7a 验收先于 P6.2。接口锁定后，P6.2 可以提前在隔离分支上写代码、跑模拟测试，不代表 P7a 已通过。首轮最多四条线；Web 在有空位后接力，不开第五条写入线。

| 线 | 任务与边界 | 合流前交付 |
| --- | --- | --- |
| 2A · P7a | 33.1～33.7；原生外壳 `apps/macos/`，服务状态逻辑放独立模块；HTTP/SSE、CLI 启停和发现协议的共享挂接交给集成人。 | 菜单状态、打开指挥台、LaunchAgent、自启、版本协商和受控停止；状态计数复用现有“需要你”谓词，不另算一套。Swift 测试在 macOS 跑。 |
| 2B · 契约与开发模型 | 18、28.2 的草稿/答复相关部分、19.3 的最小模型派工切片及 19.14；独占 `workflow/contract.ts`、`workflow/revision.ts`、本波 `core/core.ts` 与 `workflow/router.ts` 的对应改动。 | DRAFT → 指挥台确认 → 使用指定工具/模型执行；启动后改契约先停写再应用。验证默认不传模型、改派不跨工具传模型名、无效模型进入“需要你”、独立审查不受选择影响。全量调度仍在 Wave 3。 |
| 2C · 协调者与导入 | 23（含 23.12～23.16）；独占 `coordinator/`、协调者探针与本线测试。推送合并调用 2B 的契约接口，不直接改契约模块。 | 一句话起草、外部推送新建或合并到同一草稿、确认后只读拉取；结构化校验、预算终止、续接/重建、来源记录；不得覆盖用户已确认字段。 |
| 2D · 记忆 M0 | 35.2～35.5、35.7～35.9；独占 `knowledge/`、`server/memory.ts` 的 M0 实现、`workflow/metrics.ts` 的对照口径，MCP 注册交给集成人。 | 四个只读检索工具、项目隔离、审查者角色过滤、凭据签发/吊销、≤1 KiB 记忆目录和可追溯的引用记录；不做原文提取或记忆收件箱。 |
| 2E · Web 接力 | 29.2、今天页三个草稿入口、35.6“接入你的 Agent”；等前四线空出一席，独占 `apps/web/`。先用固定接口夹具，再接真实服务。 | 自动分配默认可用；展开后可选开发工具与模型；关键问题、授权失败原因、导入来源和改派提示可见；M0 凭据可管理。讨论会话的执行能力留在 Wave 5。 |

开工前先锁定四份接口：P7a 的状态/启停，契约的读写/授权与恢复，协调者的草稿字段更新与进度事件，M0 的查询身份与返回结构。2B、2C、2D 的公共类型、事件和 MCP 方法名一起校对，但由一个人落盘。开发模型的适配参数由 2B 统一接线，2C 的只读调用不复用该覆盖；若改动触发 harness 指纹更新，待本波相关适配改动合流后再做对应认证和真实探针。

### Wave 2 接口交接（planned）

业务调用沿用 `POST /api` 的 `{method, params}`。身份、项目与渠道由服务端从凭据和传输方式判定。2E 的固定夹具与服务单测共用下列方法名和状态。既有方法保留的权限、项目检查与兼容入口也要纳入回归。

| 提供方 → 消费方 | 请求与结果 | 失败、恢复与接线验收 |
| --- | --- | --- |
| 2A → 原生外壳 | 读发现文件 `service.json` 并用 `GET /health` 核对 pid 与协议。本地用户 Bearer 调 `GET /menubar/status`，返回 `{running, needsYou, activeRuns, draining, notificationsAllowed?}` 与 ETag。计数覆盖可访问的 active 项目，复用 `server/needs-you.ts`。打开用 `POST /exchange`，停止用 `POST /stop {cancelRunning}`。 | 协议不兼容提示升级；有活动执行，普通停止返回 409，确认取消后 202 表示进入排空。取得停写确认并完成退出才注销托管。验证两个项目的计数、服务断线和迟到回执。 |
| 2B → 2C、2E | `tasks_submit` 建 DRAFT，详情读现有 `tasks_get`，补字段来源、问题、偏好和 `startAvailability`。`draft_import` 只绑定当前草稿；`draft_answer` 写 Decision 并返回下一阻断问题。`integration_models_list` 读本地缓存，`draft_developer_preference_set{taskId,integrationId,model?}` 用 null 恢复自动。`tasks_draft_start{taskId,mode}` 的 confirm/defaults 在同一事务绑定 spec、检查集合与偏好快照，再入队。 | 无确认集合返回 409 `check_set_unconfirmed`，不写授权。答复要求 user 身份；启动与答复的交互入口在指挥台，服务保留既有身份/渠道门禁。回归旧 `tasks_start`、`tasks_submit{start:true}` 认证路径，防止绕过同一门禁。无覆盖时派工省略模型参数；跨工具改派清除覆盖。`invalid_model` 进入 WAITING_INPUT，经 `developer_model_recover` 选默认或换模型再入队。 |
| 2B → 2E（执行后修订） | `contract_revision_create/update/get/confirm/cancel/retry_stop`，确认时校验预览摘要和基础契约版本。 | pending 可作废；applying 等停写后才应用和重新排队。120 秒未确认进入 WAITING_INPUT，停止窗口取消返回 409 `revision_stop_in_progress`。验证重启复用恢复停写、迟到回执与重复确认。 |
| 2C → 2B、2E | MCP `baton_propose_task` 按 `proposed-task.v1` 收 `inputId`、可选 `draftRef`、来源、目标、范围、验收和待决问题，重试返回首次草稿 ID。2C 校验输出并按设计 §21.5a 计算字段建议；2B 提供草稿写事务，让字段、导入哈希与 Decision 一起落库。合并完成再排 verify 轮次。`draft_suggestion_accept` 接受建议时复查原值。 | 同项目 DRAFT 才合并，已确认字段只生成建议；授权身份、草稿引用回退规则、64 KiB 与限流见设计 §6、§21。会话拉取限指挥台，经 `draft_session_list` 选取、`draft_session_read` 读取，未知格式返回 422。 |
| 2D → MCP、2E | `memory_search{query,kind?,subject?,paths?,status?}` 最多 10 条；`memory_get{id}` 查详情；`decisions_search{query}` 返回相关段落（≤4 KiB）；`tasks_history{query?,paths?,status?}` 返回任务事实。结果带状态、来源引用，整体包在 `<baton-memory>`，会话记录 `memory_refs`。本地用户通过 `memory_reader_issue/revoke` 管理单项目凭据。 | 项目来自凭据；默认检索 active，retired/deleted 永不返回。reviewer 只见 user/program 的非 assessment 来源，按 ID 索取受限内容返回 403。沿用既有 `memory_propose` 独立写入 proposed。启动目录 ≤1 KiB。 |

**事件交接。** 现有 SSE 为 `GET /events?projectId=…`，以 SSE id 和 JSON 中的 `cursor` 续读，消费者按 `kind` 分派。410 后重取快照再续订。任务表事件由 `App.syncEvents` 投影为含 taskId/coreCursor/status 的通知；消费者需要契约详情时重读任务。

| 生产者 | 事件与消费约定 |
| --- | --- |
| 2A | `service.status` 已登记为空载荷的失效通知。菜单收到后带 ETag 再读汇总，空闲 60 秒兜底。集成人接入仅本地用户 Bearer 可订阅的 `GET /events?scope=service`，复用游标语义，只投递状态失效信号；项目流继续按项目过滤。 |
| 2B | 沿用已登记的 `contract_revision.created/updated/confirmed/applied/cancelled/voided/stop_timeout/rejected`。confirmed 和 applied 分别驱动等待停写、重新读取契约；权限拒绝沿用 `permission.denied` 与 `answer.denied`。 |
| 2C | 新建与拒绝沿用 feed 的 `draft.proposed{taskId}`、`draft.propose_denied{reason?}`；合并写 `draft.merged{taskId}`。新增项目 feed 事件 `coordinator.progress{taskId,roundId,tool,path?,pattern?}`，只传工具名、脱敏相对路径或搜索模式；`coordinator.kill_failed` 记录回收失败。思考摘要仅存运行文件。 |
| 2D | 凭据审计复用 `memory_reader.issued{principalId,projectId}` 与 `memory_reader.revoked{principalId,projectId?}`。事件不携带凭据值；查询引用写入调用会话供统计读取。 |

**公共文件唯一写入人。** 下表路径以 `apps/server/src/` 为根，另注路径以仓库根为准。各线交付领域模块、定向测试及挂接需求，集成人在公共入口一次接入。

| 写入人 | 独占文件及交接 |
| --- | --- |
| 集成人 | `domain/types.ts`、`store/{schema-v6,migrations,store}.ts`、`server/{app,server,schemas,permissions,auth,types,discovery}.ts`、`cli/{baton,mcp,lifecycle,service-runner}.ts`；HTTP/SSE、MCP 注册、发现文件、tick、共享权限和事件注册统一落盘。复用 v6 字段，已部署库的新字段经后续迁移升级。仓库级 CI、公共夹具、层级白名单与阶段记录同归集成人。 |
| 2A | 仓库根 `apps/macos/`、独立的服务状态计算模块及专项测试；向集成人交状态、启停与托管发现的接线需求。 |
| 2B | `workflow/{contract,revision,router}.ts`、`core/core.ts` 与开发模型参数适配、相关测试；对 2C 提供草稿字段与修订写接口。 |
| 2C | `coordinator/`、`workflow/{propose,sessions}.ts`、协调者探针与测试；向 2B 交结构化输出和 verify 轮次入口。 |
| 2D | `knowledge/`、`server/memory.ts`、`workflow/metrics.ts` 与专项测试；交付权限过滤后的查询函数和凭据管理处理器。 |
| 2E | 接力期间独占仓库根 `apps/web/`（含 App、导航、事件订阅、类型和客户端）。其余线用约定的接口夹具交接，由 2E 接真实服务。 |

合流顺序：**2A / P7a → 2B → 2C 与 2D → 2E**。2C、2D 的模块独立，但只有接口和凭据接好才做联调。P7a 跑 33.8，补 31.5 剩余停写演练；P6.2 跑 23.11、23.16、35.10 及固定版本模型覆盖探针。起草页能显示选择器不等于派工已生效：必须用隔离任务验证实际模型、改派和失败处理。P6-31 在本波只补契约修订这一部分，不因为这一部分通过而勾整项。

## Wave 3～6：后续交付与并行边界

| 波次 | 并行线与文件归属 | 汇合顺序与验收 |
| --- | --- | --- |
| **3a · P6.3 调度与交付服务** | A：19 剩余项，独占 `workflow/{scope,router,scheduler,mission}.ts`；B：21，独占 `git/` 提交、钩子、签名和推送；C：20，独占 `workflow/merge.ts` 的预演、队列与撤销；D：26，独占 `workflow/report.ts`、通知和任务列表模块，补统计与数据保留展示所需接口。 | 先锁定调度、合并状态机和 Git 写入契约。A、B 可先落独立部分；C 依赖 B 接口，20/21 的实际队列写入只由集成人接线，D 等事件稳定再合流。验范围重叠排队、改派、独立审查、撤销和签名推送（21.18）；跑第一次 27。 |
| **3b · P6.3 界面与 CLI** | Web：29.3～29.5、29.8，进行中/汇报/队列/全部任务；CLI：28.1，独占 `apps/server/src/cli/` 的本波命令。 | 接上真实服务，再验单写入者、合并前复验、未知值与偏差提示。启动任务、答复问题和加入合并队列不新增 CLI 命令；P6-28 的验收只要求**确实开放于两个渠道**的操作等价，并验证已有 MCP/Telegram 边界。 |
| **3c · P7b 系统通知** | 34；通知投递/回执的服务模块与原生通知客户端可各自开发。 | P6.3 Notifier 稳定后对接，验 34.3：系统通知、拒绝权限时应用内照常、点击后跨项目直达。 |
| **4 · P6.4 上手与扩展** | A：17 + 29.6，ACP 注册和 Agent 页；B：22 + 29.9，`projects/` 导入向导和 Web 导入页；C：24 + 29.10，方案提取、任务组提议与 Web 任务组页；D：28.4～28.7 + 29.7，Telegram 和设置。Web 子页面独占，共用导航、API 客户端和项目切换器由集成人挂接。 | ACP 能力、项目注册与已确认的检查集合先接好，任务组复用既有契约、调度和合并路径，Telegram 复用限定的答复接口。跑 17.6、22.17；补 P6-13、P6-28 余项。 |
| **5 · P6.5 讨论与检查点** | A：32，独占 `discussion/` 的临时工作区、会话与预览服务，复用 M0；B：25，独占检查点模块与本线测试；C：Web 讨论会话与每回合改动界面（分别落在 02/03 对应页面）。 | 先锁定停止确认和生命周期钩子；启动前关闭讨论会话和写入检查点的共享钩子由集成人接线。跑 32.11 和 25.7，验讨论文件不进候选、检查点不推送、回滚后证据不误用。 |
| **6 · 验收收口** | 一条集成线：27 第二次全量回归 → 29.11 界面检查 → 30 P6 总验收。 | 各里程碑证据齐全再勾验收；P6-31 在新版契约修订、队列及支持的 CLI 路径都验证后关闭。旧 `/workspace` 只在功能和入口都已迁走、无剩余依赖后删除，不以波次号替代核对。 |

## Worktree 执行与合流

**划清写入范围。** 每张开工卡写明任务号、同一基线 SHA、准改文件、依赖接口、最小验收命令和接线交接项。`store/{schema-v6,migrations,store}.ts`、`domain/types.ts`、`server/{app,server,schemas,permissions,auth,types}.ts`、`cli/{baton,mcp}.ts`、Web 的公共入口和测试层级白名单按波指定唯一写入人。能在独立模块先做就先做；沿用现有 `check-handlers.ts` 一类的分域模式，不把全面重构 `App.dispatch` 当作起跑条件。若已经有用于新功能的 v6 字段就复用；要新增字段时由集成人先确认已部署库的迁移路径，不让工作线分别改同一迁移。

**每线独立验证，合流重新验证。** 每条线交付自己的定向单测、回归测试、必要的夹具或界面验证。集成人按依赖顺序逐线合入并补共享接线，跑 `npm run check`、`npm run build`、`npm test`；涉及 Python 监管加 `npm run test:harness`，原生外壳在 macOS 跑 `swift test`。一个 worktree 的测试通过不能代替合流后的回归。不自动合并或推送，不跳过 Git 钩子，不在用户主工作目录改动未授权文件。

**真实实验另排、串行执行。** P5-04、P5-05 和 11.3 已有证据；P5-01 仍缺一次真实跨 harness 恢复。并行开发不把这项记为通过，也不靠故意退出用户登录造证据。先核对当前版本与指纹，再按授权在 `work/p0/` 隔离仓库用独立状态目录做真实探测；真实用量调用、启动项和系统权限演练单独排期。当前代码的通过项、未运行项、因额度或权限阻塞项分别记录。P6.1 以后开始积累 P5-02/03；记忆对照组在 M0 可用后按同一基线与任务集组织，日常日志不能替代对照证据。按[决策 0019](../decisions/0019-phase-adjustments.md)，两项仍是 P6 总出口条件。

## 本轮启动清单

代码基线与接口归属已记录。下一步从统一开工点开 2A、2B、2C、2D，空出一席后交给 2E。先验 P7a 再交付 P6.2；M0 与开发模型都用真实行为验收，不只看界面或规格。

Sources: [当前任务](../../TASK.md)、[项目现状](../../PROJECT.md)、[里程碑与依赖](roadmap.md)、[实施任务清单](../../.kiro/specs/coordinator-command-center/tasks.md)、[Wave 1 验证报告](../reports/p6/report.md)、[CLI 实测](../reports/p6/cli-live.md)、[记忆 M0 清单](../../.kiro/specs/cross-agent-memory/tasks.md)、[阶段调整 0019](../decisions/0019-phase-adjustments.md)、[开发模型 0021](../decisions/0021-draft-developer-model.md)。
