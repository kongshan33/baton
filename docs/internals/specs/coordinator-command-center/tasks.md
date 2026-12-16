# Implementation Plan：协调器驱动的任务指挥台

**新提案**　[任务 42 · 随时委托与验收](#task-42) · [首项 42.1](#task-42-1) · [并行分工与逐条指令](../../parallel-42.md) · [逐屏原型](../../../prototypes/v3/README.md)。[任务 41](#41-可信交付收口) 按既有验收断点接续。

## Overview

本计划在 P0～P4 已验证的 TypeScript 代码（`apps/server/src/` 按职责分目录，见 design.md「代码布局」；测试在 `apps/server/tests/`，Python 监管与探测代码在 `packages/harness/`）上增量实现 requirements.md 的 R1～R28，按 design.md 的阶段划分交付：先完成 P5 收尾（P5-a～P5-e），再交付 P6（P6-a～P6-o）。每个阶段内按依赖排序：持久化 schema 与迁移 → 核心状态机与服务 → 渠道（CLI、MCP、Telegram）→ Command_Center 界面，最后是阶段检查点与文档同步。

实现语言为 TypeScript（运行时 Node 24.15，`node:sqlite`），探测与辅助脚本沿用 Python。性质测试使用 `fast-check`（仅 devDependency）与 `node:test`，每个设计性质对应一个子任务，默认服务端回归位于 `apps/server/tests/unit/*.test.ts`。任务 41 的待修复反例先由 `sh tools/test-delivery.sh` 单独运行。

真实集成证据与模拟测试分开记录：凡是验证 harness 能力（Claude Code 2.1.90、Codex 0.160.0、DSH 0.2.1-rc.5）或 OS 行为（macOS 15.8.1 的 `sandbox-exec`、TCC、签名 agent）的任务，只在 `work/p0` 下的隔离仓库中运行，带总超时与进程组回收，结果写入 CapabilityObservation 与阶段目录的 `evidence.json` 的 `real` 部分。真实推理、取消或恢复被阻塞时，检查点记为 `blocked` 或 `未运行`，不记为通过。

## Tasks

### 41 可信交付收口

[目标架构图](../../baton-target.svg) · [设计约束](design.md#任务-41-的控制边界) · [按编号执行](#41-的分步执行说明) · [41.1](#task-41-1) · [41.2](#task-41-2) · [41.3](#task-41-3) · [41.4](#task-41-4) · [41.5](#task-41-5) · [41.6](#task-41-6)

[决策 0027](../../../decisions/0027-delivery-first.md) 确定优先级。[TASK.md](../../../../TASK.md) 只保留本次交接。以下为各阶段的验收条件。任务 19.3、19.6、20.3、21.12 原勾选记录的是当时覆盖的实现，[正常入口反例](../../../reports/p6/delivery-baseline-20261212.json) 已重新打开相应缺口。产品出口仍按 [P6 清单](../../product-spec.md) 单独验收。

- [x] **41.1 证明最终合并和推送范围**（R10.3～11、R20.15、R25.22～26、P6-06/07/37）[41.1 阶段报告](../../../reports/p6/merge-delivery-20261212.md)
  - 未前进时正常合并。前进时重放产生关联的新候选，按绑定版本重跑全部必需检查。成功时写入经过验证的树，失败时目标不动、队列失败并关联修复。覆盖旧证据拒绝、冲突解决后的独立审查、写入前再次前进、重复请求与重启恢复。
  - 临时裸仓库验证正常推送和存在非队列本地提交两条路径。后者只在本地合并，远端不变，记录 `local_unpushed_commits`。另测远端前进、重试和失败恢复。不得用离线 `verify` 的有限检查代替合并验证。真实签名、钩子与检出分支行为分别附 21.18、25.7 证据。
- [x] **41.2 让每一个等待都有原因和恢复路径**（R2.1～2、R3.2～6、R9、R34.2）[41.2 阶段报告](../../../reports/p6/routing-20261212.md)
  - 先统一 R3.5～6、R9 和 R34.2 对临时满载的处理。接单、派工、恢复与用户界面使用同一份资格判断。用 `App.tick` 覆盖无合格开发者、审查者失效、额度与槽位占满。仅容量不足时可在释放后恢复。默认无独立审查者时进入 `WAITING_INPUT`，列明排除原因、可执行动作，保留候选，不自审。补齐资格后只派发一次。
- [x] **41.3 保持长检查期间的响应与可恢复性**（R4～5、R10、R19～20、R25）[41.3 阶段报告](../../../reports/p6/execution-20261212.md)
  - 先为慢检查补正常入口测试，再把长操作分离出主循环，按阶段拆分 `Workflow.tick`。在受控检查结束前，另一进程的 `/health`、状态读取与取消请求能得到回应，有资源的其他任务能推进。取消受理与停写确认分开验证。覆盖提交前后崩溃、重启对账、迟到回执、旧版本结果拒绝与不重复派工。
- [ ] **41.4 降低认证、处理阻塞和交付决策的人工负担**（R3、P6-11）
  - 用户能从舰队、待处理与结果页看出受影响的角色、缺失证据、可做的下一步和实际交付范围。测试共用指纹变化与单角色失败，复验范围有依据。用真人计时验证从看到完成卡到决定合并或拒绝不超过 10 秒，并记录决定是否正确。浏览器自动化单列。
- [ ] **41.5 验证日常使用效果**（含决策 [0019](../../../decisions/0019-phase-adjustments.md) 保留的 P5-02、P5-03）
  - 采样前约定入组、去重、风险分层、对照与观察窗口。记录 Baton 和其他项目中连续 30 个不同的真实任务，与相似的单 Agent 工作对照。列出全部启动数、明确接受数、每个接受结果的人工分钟、无需中途介入比例、达到可合并的耗时及未达到数，另列认证与额度成本、误拦、豁免、合并后缺陷和观测覆盖率。无观测的数据标未知。单独核对 P5-02/03 的原有要求。
- [ ] **41.6 根据使用证据决定下一步**
  - 对照 0027 说明哪类任务省心、哪里仍有风险、哪些数据不足。逐项记录继续修复、缩减范围或试点的依据、预期改善和停止条件。证据不足时可决定继续收集。[0026](../../../decisions/0026-v09-architecture-and-performance-gates.md) 保持提案，启动须另行决策。

**完成规则**　先复现正常路径和反例。需要改变行为时先同步本目录规格。已修复的反例须纳入 `npm test`，不得通过跳过、修改预期为当前缺陷或直接调用内部状态机消除失败。按顺序勾选，在同一行链接写明阶段号的 [P6 阶段报告](../../../reports/p6/)（Markdown），逐项列出环境、版本、命令、预期与实际、证据、未验证项。[交接检查](../../../../apps/server/tests/unit/delivery-handoff.test.ts)核对首个未完成阶段与 TASK 标题，并始终执行 41.1、41.2、41.3 的入口回归。缺必需证据时保留未勾选状态，在 TASK 留下可执行的下一步。

### 41 的分步执行说明

新会话只收到编号时，在仓库根目录运行 `node tools/task-41.mjs 41.2`，也可指定 `41.2.3`。省略编号读取当前交接。对照[总体架构](../../architecture.md#总体架构)、[执行契约](design.md#目标架构的执行契约)与上方原验收条件。以下编号用于分工和报告定位，阶段状态只认上方六个复选框。源码路径相对 `apps/server/src/`，测试名相对 `apps/server/tests/unit/`。验证命令从仓库根执行。

**每次交接**　先读当前断点，核对前置证据。明确要改变的路径、保留的条件和要修复的反例。整阶段连续推进，分步交接时在 TASK 记录下一条编号、有效证据、未测项和阻塞。下列验证清单供阶段末统一验收，子项只运行必要的定向用例。41.2 起，阶段报告按每个子项编号列出输入、预期、实际、证据位置和未测范围。产品行为改变前先更新主规格。不要用内部函数单测代替入口验收。

<a id="task-41-1"></a>

#### 41.1 合并、推送与恢复

**前置**　R10.3～11、R20.15、R25.22～26，P6-06/07/37。[历史反例](../../../reports/p6/delivery-baseline-20261212.json)与[已有报告](../../../reports/p6/merge-delivery-20261212.md)配对读。复查已签收范围时优先复跑，按新证据定位回归。

**入口**　`server/app.ts` 的 `merge_enqueue` → `workflow/merge.ts` 的 `enqueueMerge`、`processMergeEntry` → `workflow/merge-replay.ts`、`workflow/bound-checks.ts`、`git/push.ts`。相关用例在 `apps/server/tests/acceptance/trusted-delivery.ts`。

- **41.1.1 锁定入队对象**　以用户身份从指挥台提交当前 DONE 候选。验证未授权、过期候选和重复请求。两个任务竞争时只处理队首，重启仍按原顺序，未入队时分支不动。
- **41.1.2 重放后重新取证**　对照目标未变、目标前进且组合通过、双方各自通过而组合失败。核对新候选的 base、树、检查集合、每条检查与原条目关联。注入旧回执，确认拒绝并留证。失败时目标不变、关联修复任务。
- **41.1.3 处理冲突与再前进**　冲突保留双方契约，生成关联任务。新结果须独立验收、再次显式入队。验证检查后目标再次前进与重启两种时序，旧目标的放行不得沿用。
- **41.1.4 核对推送范围**　只用临时裸仓库，分别构造干净历史、用户未推送提交、远端抢先前进。核对本地、远端、压缩 SHA 和推送错误。非队列提交不得随自动推送或重试发出。
- **41.1.5 验证崩溃窗口**　在本地引用更新后、检出同步前以及远端成功后、回执落库前重启。以实际 SHA 对账，禁止重复提交或重推，脏文件与同名忽略路径必须受到保护。
- **41.1.6 核对真实边界**　对照任务 21.18、25.7 与隔离探测报告，分列签名锁定与解锁、钩子拒绝和超时、重试、检出及回滚。SSH 的结果不能证明 OpenPGP，未测路径继续标明。

**边界**　保留原任务 DONE 记录和默认不自动合并。不得放宽签名、跳过钩子、强推、覆盖用户文件或拿离线验签代替重放验证。

**验证**　`sh tools/test-delivery.sh --test-name-pattern="^41[.]1 "`。再核对 `p6-merge.test.ts`、`p6-git.test.ts`、`prop-100.test.ts` 与阶段报告的原生探测范围。

**证据**　在报告中逐例列出前后引用、候选、检查版本、队列与同步状态。若任一组合错误仍能写入，保留现场，禁止继续该条目的推送。

<a id="task-41-2"></a>

#### 41.2 统一调度、阻塞与恢复

**前置**　保留 41.1 回归，阅读 R2.1～2、R3.2～6、R4、R9、R34.1～3 与[授权后审查者失效的反例](../../../reports/p6/merge-delivery-20261212.md#412-交接反例)。本阶段回答“现在能否派工、为什么不能、谁能解除”。

**入口**　`projects/discover.ts` 的 `agentGate`、`agents/registry.ts` 的 `eligible`、`server/app.ts` 的 `App.tick`、`workflow/scheduler.ts` 的 `planSchedule`、`workflow/router.ts` 的 `routeFull` 与 `selectReviewerV08`、`workflow/workflow.ts`、`server/needs-you.ts`。

- **41.2.1 先复现再定规则**　从指挥台授权后撤销审查者资格，只推进 `App.tick`。记录 `allowedQueued`、排除理由、任务、候选、请求与待办。列出 R3.5～6 和 R9 的冲突，全忙、无资格、额度、范围冲突分别写出条件、状态、解除动作，先同步 requirements 与 design，再改实现。
- **41.2.2 收敛资格输入**　从同一事实快照读取角色、指纹、作者及历次写入者、独立性、策略、配额与槽位。让接单预览和执行时选择共用规则，预览不占槽。验证指定开发者失效时不向替补工具透传原模型，审查不得沿用开发偏好。
- **41.2.3 分离暂时等待**　逐一覆盖项目上限、跨项目共享槽、工作区占用及范围重叠。合格角色仅暂时满载时排队，释放后自动推进。保留 R9 的范围阻塞及关联任务，不能把所有跳过原因统一转成人工请求。
- **41.2.4 让资格缺口可操作**　授权后分别撤销唯一开发者、独立审查者的资格，测试额度受限和角色指纹变化。缺独立审查者时进入 `WAITING_INPUT`，保留候选与证据，列出每个排除原因和下一步。重复调度不新增相同请求，无派工、无自审。
- **41.2.5 原子派工**　实际派工前复读任务版本和容量。验证所选角色、RoutingDecision、派工 Effect 与槽位事实一致。注入事务回滚，不留下半条派工。无候选时保留空选择和拒绝理由，不创建执行副作用。
- **41.2.6 恢复与并发**　补齐认证或恢复额度后，从待办执行对应动作。交错两次重试、进程重启、任务取消和迟到回执，核对仅一次新尝试、旧请求关闭、跨项目无重复占槽。旧执行者未停写时不得改派。
- **41.2.7 贯通正常入口**　用同一任务核对 `tasks_get`、`needs_you_list`、舰队与用户可见动作。补充浏览器对照，区分无人合格、暂时忙和已恢复。修复后将 `routingAcceptance` 无条件接入默认回归，保留 41.1。

**边界**　不在 UI 推测资格，不放宽独立性、默认开启同源审查或改写历史观测。不得为解除排队直接跳过调度器或循环调用 `Workflow.tick`。

**验证**　`sh tools/test-delivery.sh --test-name-pattern="^41[.]2 "`。再跑 `router.test.ts`、`prop-09.test.ts`、`prop-10.test.ts`、`prop-69.test.ts`、`prop-70.test.ts`、`reassignment.test.ts` 和 `web-e2e.test.ts` 相关场景。

**证据**　报告按输入矩阵列出选中或拒绝、状态、请求、待办、派工次数与解除条件。若恢复动作只改变页面或需重启才能继续，保留未完成状态。

<a id="task-41-3"></a>

#### 41.3 持久化执行、回执与恢复

**前置**　先核对 41.2 的派工唯一性、R4～5、R10、R19～20、R25 和[慢检查观测](../../../reports/p6/delivery-baseline-20261212.json)。目标是让三类长操作都有可恢复的执行路径，保持控制服务响应。

**入口**　`server/server.ts` → `server/app.ts` → `workflow/workflow.ts` 与 `workflow/merge.ts`。核对 `core/core.ts` 的 `step`、`recover`、`store/store.ts`、`agents/native-driver.ts`、`workspace/offline-check.ts`、`workflow/merge-replay.ts`、`git/git-child.ts` 和 `packages/harness/runtime/`。

- **41.3.1 建立可控复现**　让检查进程报告已开始，等测试释放信号才结束。由另一进程读取健康、任务与待办，再请求取消。释放前应收到响应，独立且有空槽的任务能推进。保存事件顺序、耗时和清理回执，基线的单次 2 秒样本不作为性能阈值。
- **41.3.2 盘点执行意图**　逐条追踪启动、检查、重放、签名、推送和同步的持久化记录及故障窗口。记录现有幂等键、领取方式、重启入口与缺失字段。复用已有 Effects 或队列条目。涉及新字段时先写迁移、旧库升级、重启与回退验证。
- **41.3.3 先确定 Q 和 R 的契约**　将派工决定和操作意图同事务持久化。执行前核对领取权，回执带操作标识、尝试和版本。测试事务回滚、提交后未启动、结果已产生未入账、重复回执及取消后迟到回执。没有归属证据时禁止重新启动同一写者。
- **41.3.4 复用 A 的监管能力**　用已有 Agent 驱动核对启动、轮询、退出、恢复和取消。停止请求已受理时仍保留工作区、槽位和写者身份，确认停写后才允许冻结或改派。模拟与真实 harness 证据分开。
- **41.3.5 接入 C 的异步检查**　普通候选先行，再覆盖重放候选。评估复用 `runOfflineCheckAsync`，保留隔离、启动归属、总超时、后代清理和报告提取。执行中改契约、换检查版本或改变候选，旧结果只作历史记录。环境失败不能当作断言失败。
- **41.3.6 接入 W 的 Git 操作**　按工作区与目标引用隔离写入。重放、钩子、签名和推送的完成与否须核对外部事实。分别注入目标改变、钩子超时、远端已成功、本地未同步。核对 41.1 的提交范围、恢复次数与用户文件保护仍成立。
- **41.3.7 最后拆分阶段推进**　在行为对照通过后，逐段分出准备、执行、检查、审查、修复和结束逻辑。每次只移动一处状态迁移的责任，比较输入消费、产生的动作、版本、状态与副作用顺序，逐步删除旧路径。
- **41.3.8 做跨路径恢复验收**　将 A、C、W 分别置于未领取、运行中、外部完成未提交三个窗口并重启。每个窗口验证正常、取消、重复与旧版本回执。复测进程响应、无孤儿进程、无重复写入、无过早释放。把新增故障注入用例纳入默认回归。

**边界**　保留 SQLite 单写者和持久化意图。只改成 Promise、增加轮询、拆文件或调大超时均不能证明恢复正确。工作线程不直接推进业务状态，不引入额外常驻基础设施。

**验证**　先跑 `core.test.ts`、`effect-polling.test.ts`、`service.test.ts`、`p6-checks.test.ts`、`p6-revision.test.ts`、`delivery-handoff.test.ts`，再跑新增慢操作与崩溃场景、`npm run test:harness`。修改监管指纹后重新认证，未获证据的路径标为阻塞。

**证据**　逐执行器提供意图、启动、外部结果、回执、对账与最终状态的时间线。若停写或外部结果不明，保留占用并停止该项推进，不回退为第二次执行。

<a id="task-41-4"></a>

#### 41.4 让用户能看懂并处理下一步

**前置**　复核 41.2 的阻塞矩阵与 41.3 的受理、执行、恢复语义。对照 R3、R8、R13～15、R23、R31、P6-11 和[交互规范](../../design-system.md)、[视觉规范](../../visual-spec.md)、[原型](../../../prototypes/v2/)。

**入口**　`domain/integration.ts`、`agents/registry.ts`、`server/fleet.ts`、`server/needs-you.ts`、`server/menubar-status.ts`、`workflow/report.ts`、`workflow/assurance.ts` 与 `apps/web/src/components/` 下的 AgentFleet、NeedsItems、ReportView、MergeQueueView。

- **41.4.1 对齐页面与事实**　各选一个运行、缺资格、等待停写、已完成未合并、本地成功推送失败的任务。逐个记录用户必须知道的事实、对应服务端来源和允许动作，找出重复判断或相互矛盾的状态。
- **41.4.2 精确展示角色资格**　核对共用监管文件变化、单角色报告契约失败、权限待确认和额度受限。区分失效、未测、探测受阻与确认失败，列出受影响的角色和可执行的复验入口，不展示凭据。
- **41.4.3 从待办回到原任务**　从 Web、菜单栏分别进入同一阻塞，校验项目、任务、事项标识与权限。重复通知和刷新不增加待办。解决后所有视图收敛，过期页面再次提交时服务端拒绝并提示刷新。
- **41.4.4 让结果足以决策**　完成卡首屏呈现结果、偏差、证据缺口和下一步。可以下钻到验收项、候选、独立性与豁免。明确区分可入队、已合并、推送失败、本地待同步。只读查看不计为人工介入。
  - 汇报按本次结果、人工审查重点分层。逐道对照 R32 三道门禁与独立审查，核对业务行为与具体文件的对应、未定位、缺证与基线失败，分组展开复核记录，隔离项目历史。改版后分开记录真人判断。
  - 第三轮优先补齐 `task_report_get` 的操作授权。服务端分别复用入队、返工命令的资格规则，返回 `canEnqueue`、`enqueueDisabledReason`、`canRework`、`reworkDisabledReason`。不能仅凭 DONE 放行。前端分别使用各自的授权和原因，不再用 `canEnqueue` 控制返工。执行时服务端重新校验身份、渠道、项目、候选、版本和当前状态。覆盖仅一项可用、只读、候选过期与展示后权限变化。
- **41.4.5 检查入口一致性**　用浏览器覆盖窄屏、键盘、刷新、断线重连、资格失效与跨项目切换。确认取消受理不显示为停写完成，失效证据不会恢复操作权限。菜单栏原生交互另列实测。
- **41.4.6 真人计时**　准备应合并、应拒绝和证据不足的样本，先确定各自合理动作。记录从看到完成卡到选择的秒数、结果、误判与需要追问的事项。分别报告超过 10 秒和错误决定，不能用平均数或自动化点击代替人工验收。

**边界**　不扩大 MCP 或菜单栏权限，不把路由与门禁搬到 React，不通过隐藏风险减少决策时长。不得以视觉改版代替用户验证。

**验证**　`fleet.test.ts`、`prop-70.test.ts`、`web-boundary.test.ts`、`web-e2e.test.ts` 与 `npm run test:web`。P6-11 须另附真人样本，未实测标为未验证。

**证据**　提供从一条真实阻塞到解除的脱敏记录、候选与结果卡对照、真人用时及正确性分布。缺席或证据不足时保留人工验收项。

<a id="task-41-5"></a>

#### 41.5 验证真实用户投入和交付质量

**前置**　明确 41.4 的展示口径，读 R11、[0027](../../../decisions/0027-delivery-first.md)、[0019](../../../decisions/0019-phase-adjustments.md)、P5-02/03。允许提前准备采样，版本变化须分组。没有实际用户记录时先交付空表和采样方法。

**入口**　`store/interventions.ts`、`workflow/metrics.ts` 的 `statsExport` 与 `memoryAB`、`store/delivery-signals.ts`、`workflow/assurance.ts`、[交付后观测](../../../reports/p6/delivery-closure-20261211.md)。仅使用获授权的脱敏数据。

- **41.5.1 采样前定口径**　约定观察起止、纳入与排除条件、风险与规模、版本、缺失处理和对照选择。连续记录来自 Baton 和其他项目的 30 个不同日常任务。单 Agent 对照按同类工作匹配，不把脚本、演练、重试或拆出的修复重复算成新任务。
- **41.5.2 区分状态与人工结果**　每行记录匿名任务、项目组、难度、风险、使用方式、开始时间、首次可合并时间、DONE、明确接受或拒绝、合并与观察截止。未到达、失败、取消和进行中分别列出，缺少用户反馈不得算作接受。
- **41.5.3 计算主动投入**　分别记录准备、认证、答复、主动排查、验收和返工分钟，公共成本只计一次。每组所有已启动任务人工分钟之和除以明确接受数，分母为零则未知。例子中三件任务用时 4、6、10 分钟，只有两件被接受，结果是每件 10 分钟。人工时长缺失时报告缺失数及可计算范围，不能填零。
- **41.5.4 对照效率与质量**　列出无中途介入的任务数及总数、首次可合并耗时分布和未达到数。按合并后同一观察窗口核对归因、缺陷、撤销、误拦、豁免、漏检和观测覆盖。重投多次只计一笔。无覆盖不能宣称零缺陷。
- **41.5.5 独立核对 P5-02/03**　记忆 A/B 仍按原基准、样本数和 95% 区间要求执行，不与单 Agent 对照混算。逐一查重通知、错误归属、陈旧知识和跨项目串用，出现隔离或门禁违规须单独修复和复验。
  - 用重复任务 ID 核对知识组和事实组的计数、区间与结论，覆盖同一任务被分到两组的反例。保留历史小样本和独立的日常验证缺口。
- **41.5.6 复算并交接**　用一组含失败、取消、零接受、缺测、重投的样例复算，另由原始脱敏记录汇总真实组。附可核对的分子、分母、版本和不可比较项。若匹配不足，明确哪些结论仍未知。

**边界**　不自动访问其他项目或发送数据，不采集原始会话、凭据和私有代码。未经新需求与授权不扩张采集。30 个样本只用于诊断，不作普遍收益或上线证明。

**验证**　`interventions.test.ts`、`delivery-assurance.test.ts`、`github-webhook.test.ts` 和独立复算。自动化仅证明计算行为，真实用户效果单独取证。

**证据**　报告附入组规则、脱敏明细或可追溯的受控引用、按风险分组的对照表、误差与缺口。缺真实样本时保留原阶段，写清还缺哪些任务。

<a id="task-41-6"></a>

#### 41.6 复评架构与后续投入

**前置**　读取 41.1～5 的实际报告、[0027](../../../decisions/0027-delivery-first.md)和[0026 提案](../../../decisions/0026-v09-architecture-and-performance-gates.md)。检查仍未满足的产品出口，区分局部修复、阶段通过与生产就绪。

**入口**　[目标架构](../../architecture.md#总体架构)、[产品验收清单](../../product-spec.md)、[路线图](../../roadmap.md)、[决策目录](../../../../DECISIONS.md)及[阶段报告](../../../reports/p6/)。

- **41.6.1 按节点核账**　逐项列出 UI、API、CMD、CORE、S、G、M、DB、Q、A、C、W、R、V 的实际责任、测试证据、尚未接入路径和失效后果。只在已验证范围内判断是否实现目标图。
- **41.6.2 先筛交付风险**　复核错误写入、重复外部操作、越权、静默停滞和交付后漏检。任一仍存在时定位责任节点、补反例和修复建议，不用节省的分钟数抵消风险。
- **41.6.3 再判断人工收益**　按项目和风险列出相对单 Agent 的投入、等待和质量差异。用失败任务和反例检查结论是否依赖个别大任务或缺失观测。给出适用、不适用及证据不足的场景。
- **41.6.4 比较方案**　对继续修复、精简流程、补采样和有限试点采用同一张表，列出要解决的已观测问题、受益任务、涉及节点、实施成本、成功判据、失败退出与回退方式。每项建议都要写明什么证据会推翻它。
- **41.6.5 记录选择**　附推荐、暂缓项与未决项。涉及改目标或放宽门槛时记录用户决定并链接被替代项。获准实施后才进入新规格与排期，下一轮从明确的第一条动作接续。

**边界**　本阶段只形成评估与决策。不得自动将 0026 改成 accepted，不启用盲测、自动合并或发布，不根据历史报告替新版本背书。

**验证**　从结论反向抽查能否定位到实际任务、版本和报告。至少用一次不利样本检查推荐是否仍成立。检查原有未验证项没有被误勾。

**证据**　节点对照表、取舍表、反证、决策状态、负责人或待确认方和下一步。证据不足可明确建议继续收集，不能虚构接受或生产批准。

### P5 收尾

- [x] 1. 测试基础与迁移框架（DD-7）
  - [x] 1.1 加入性质测试依赖与测试辅助
    - `package.json` 增加 devDependency `fast-check`，不进入运行时依赖
    - `apps/server/tests/support/helpers.ts` 增加 `drain(core)`（循环调用 `step()` 直到空闲）与注入时钟，新测试不再使用固定 `setTimeout` 等待
    - _Requirements: R5.7（测试基础设施，支撑全部性质测试）_
  - [x] 1.2 实现迁移器与迁移前备份
    - 新建 `apps/server/src/store/migrations.ts`：按 `PRAGMA user_version` 逐级执行，每级一个 `BEGIN IMMEDIATE`；迁移前 `VACUUM INTO 'state/backups/control-v<from>-<ts>.sqlite'`（0600），备份失败不迁移、服务拒绝启动
    - `apps/server/src/store/store.ts` 构造函数在建表后调用 `migrate()`，`user_version > 6` 拒绝；错误输出不含凭据
    - _Requirements: R5.7, R7.15_
  - [x] 1.3 编写 v5 schema
    - `apps/server/src/store/migrations.ts` 中创建 `capability_observations`（含 `capobs_immutable` 触发器）、`review_rounds`、`review_outcomes`、`events` 的 `dedupe_key`/`repeat_count`/`last_seen_at` 与索引、`interventions`（CHECK 预先含 `contract_revision`）、`task_metrics`、`retention_settings`、`retention_runs`、`purge_markers`、`purge_jobs`、`migration_log`；创建独立文件 `state/tombstones.sqlite`
    - 旧 `Integration.observations[]` 转成 verified 行（unknown→inconclusive，标 `migrated: true`）
    - _Requirements: R3.1, R2.10, R5.6, R11.1, R16.1, R7.7, R7.14_
  - [x] 1.4 回填 v5 文档字段
    - `apps/server/src/store/migrations.ts`：为已有任务补 `acceptanceIds`（`AC-1..AC-n`）、`stopConfirmTimeoutMs`、`reassignments`、`maxReassignments`；已有 Review 补 `reviewKind = 'independent'`、`real`、`correctionPath`
    - `Store.table()` 白名单加入 v5 文档表
    - _Requirements: R2.4, R2.18, R4.3_
  - [x]* 1.5 编写迁移单元测试
    - `apps/server/tests/unit/migrations.test.ts`：用 v4 测试库升级到 v5，备份文件存在且 0600，旧任务 acceptanceIds 已补齐，P4 现有测试仍通过；备份失败时数据库不变
    - _Requirements: R5.7, R7.15_

- [x] 2. Capability_Registry 追加观测（P5-a）
  - 2026-11-21 实现（模拟测试 `apps/server/tests/unit/capability-observations.test.ts`）：读写在 `apps/server/src/store/observations.ts`；`capability.pending` 写入 `feed`（project_id 为空）。
  - [x] 2.1 改写观测写入与角色判定
    - `apps/server/src/agents/registry.ts`：`observe()` 只插入 `capability_observations`；`latest(integration, capability)` 按 `(observed_at, id)`；`register()` 为 declared 列表写 declared 观测；`roleVerified(int, role)` 要求最新观测为 verified+pass 且 `harness_version`、`env_fingerprint` 等于当前值；版本或指纹变化时写 `capability.pending`，不删旧观测
    - _Requirements: R3.1, R3.2, R3.3, R13.3_
  - [x]* 2.2 编写能力观测性质测试
    - **Property 11: 能力观测追加与角色判定**
    - 测试文件 `apps/server/tests/unit/capability-observations.test.ts`
    - **Validates: Requirements R3.1, R3.2, R3.3, R13.3**

- [x] 3. 审查契约稳定性（P5-a，DD-3、DD-4）
  - 2026-11-21 实现（模拟测试 `apps/server/tests/unit/review-sessions.test.ts`、`prop-04/05/44`）：纠正调度在 `Reviews.advance()`；`review_rounds.review_id` 记审查系列 ID（`Review.seriesId`）。同 Session 路径只用脚本化驱动验证，真实多轮见 10.3。M3 原生结构化通道未接入（见 10.1）。修改了 `packages/harness/runtime/worker.py`，已注册 Integration 的指纹随之变化，需重新认证。
  - [x] 3.1 实现短 ID、绑定回显、JSON 抽取与结构化错误
    - 新建 `apps/server/src/workflow/review-contract.ts`：M1 短 ID 映射（spec_version 递增时分配 `AC-n`）、M2 packet 首尾回显 `candidate_id`/`spec_version` 并给出已填绑定字段的骨架、M4 `extractJsonObject(raw)`（恰好一个顶层对象）、M5 `validateReport(raw, expected)` 返回全部 `{field, kind, expected, actual}` 错误
    - `apps/server/src/workflow/reviews.ts`：`parseReview` 改为调用 `validateReport`；`Reviews.packet()` 按白名单组装上下文（需求、短 ID、candidate 差异、相关代码、绑定当前候选的 CheckRun、已知限制），排除作者自述
    - _Requirements: R2.3, R2.4_
  - [x]* 3.2 编写审查上下文白名单性质测试
    - **Property 4: 审查上下文白名单**
    - 测试文件 `apps/server/tests/unit/review-packet.test.ts`
    - **Validates: Requirements R2.3**
  - [x]* 3.3 编写审查报告校验往返性质测试
    - **Property 5: 审查报告校验的往返与错误完整性**
    - 测试文件 `apps/server/tests/unit/review-contract.test.ts`
    - **Validates: Requirements R2.4**
  - [x] 3.4 修复 `Workflow.failure()` 的格式纠正（已知缺口，O-1）
    - `apps/server/src/workflow/workflow.ts`：现状 `formatRetries[candidateId] > 1` 即 `core.abort()`、每次纠正新启审查 run、与 `infraFailures` 共用预算；改为 M6/M7/M8：审查 run 首轮后不关闭输入队列，invalid 时用 `deliver` 向同一 Session 追加列出全部字段与期望值的纠正消息，最多 2 次、每次 120 秒（超时按 invalid）；`formatRetries` 上限 2 且与 `infraFailures` 分开；用尽后 Review 记 invalid、任务 WAITING_INPUT 并列出失败字段与次数，不再 FAILED
    - 纯函数 `nextCorrection()`：原 Session 不可用（进程退出、`deliver` 失败或 120 秒无回执、`review_multiturn` 观测不是 verified+pass）时改发同一 Integration 新 Session（上下文快照相同），记 `new_session_fallback`；两种路径合计 ≤2；每轮写 `review_rounds`，Review 记 `firstRoundValid`、`corrections`、`correctionPath`、`finalValid`
    - `packages/harness/runtime/worker.py`：`answer` 只取最后一轮文本，每轮仍做 `treeDigest` 只读校验
    - _Requirements: R2.4, R2.5, R2.6, R2.20_
  - [x]* 3.5 编写格式纠正调度性质测试
    - **Property 44: 格式纠正调度与路径记录**
    - 测试文件 `apps/server/tests/unit/correction-policy.test.ts`
    - **Validates: Requirements R2.4, R2.5, R2.20**
  - [x] 3.6 实现 P5 形态的审查者选择
    - 新建 `apps/server/src/workflow/router.ts`（P5 最小形态）导出纯函数 `selectReviewer(snapshot)`：只选合格独立审查者（审查角色 verified、harness 与作者不同、非作者 Session）；作者为 Claude 且存在合格非 Claude 审查者时只从非 Claude 中选；没有时 `chosen = null`，任务 WAITING_INPUT 并列出每个被排除 Integration 缺少的认证项与“对指定 harness 运行审查角色实测”动作（P5 同源设置恒为关闭，不提供修改入口）
    - `apps/server/src/workflow/reviews.ts`：Review 记录 `reviewKind = 'independent'`、`real`（fake driver 为 false）、packages/harness/provider/model；审查结束时 `treeDigest` 或分支 revision 变化则 Review invalid、写改动文件事件并追加 `readonly: fail` 观测
    - _Requirements: R2.1, R2.2, R2.13, R2.14_
  - [x]* 3.7 编写审查编排单元测试
    - `apps/server/tests/unit/review-sessions.test.ts`：fake 审查者连续 3 次缺 `candidate_id` → 发 2 次纠正、Review invalid、任务 WAITING_INPUT；只有 Claude 审查者且作者为 Claude → WAITING_INPUT；加入 verified DSH 后选中 DSH；审查期间改文件 → invalid 且角色待验证
    - _Requirements: R2.2, R2.4, R2.5, R2.13, R2.14_

- [x] 4. 审查指标与 Clopper-Pearson 区间（P5-a，DD-5）
  - 2026-11-21 实现（模拟测试 `apps/server/tests/unit/stats.test.ts`、`prop-06/07/08`）。采纳结果目前只来自人工验收（`Workflow.approve`）。
  - [x] 4.1 实现统计函数
    - 新建 `apps/server/src/domain/stats.ts`：`lnGamma`（Lanczos g=7）、`ibeta`（Lentz 连分式与对称变换）、`betaQuantile`（二分 200 次）、`clopperPearson(k, n, alpha = 0.05)`，输入非法时抛错；无外部依赖
    - _Requirements: R2.7, R7.8_
  - [x]* 4.2 编写 CP 区间性质测试
    - **Property 7: Clopper-Pearson 区间性质**
    - 测试文件 `apps/server/tests/unit/stats-interval.test.ts`，numRuns 1000
    - **Validates: Requirements R2.7, R7.8**
  - [x] 4.3 实现审查指标
    - 新建 `apps/server/src/workflow/metrics.ts`：`reviewContract`（只计 `real=true` 且 independent，不论 correctionPath）、`correctionSuccess`（按 same_session、new_session_fallback 分别计算）、`reviewAdoption`（写入与读取 `review_outcomes`，分母不含无后续结果的审查）、`sameSource`（单独统计）；每项返回 `{n, k, rate, ci}`，按 packages/harness/provider/model 与总体分组，缺失维度归 unknown；只有 `reviewContract` 带 `status`（n<17 → insufficient_samples；lo≥0.80 → pass；否则 below_target）
    - 这些指标不进入 `evaluateGate`
    - _Requirements: R2.6, R2.7, R2.8, R2.9, R2.10, R2.11, R2.18, R2.21_
  - [x]* 4.4 编写审查指标聚合性质测试
    - **Property 6: 审查指标聚合**
    - 测试文件 `apps/server/tests/unit/review-metrics.test.ts`
    - **Validates: Requirements R2.6, R2.7, R2.10, R2.18, R2.21**
  - [x]* 4.5 编写指标结论分类性质测试
    - **Property 8: 指标结论分类**
    - 测试文件 `apps/server/tests/unit/metrics-threshold.test.ts`
    - **Validates: Requirements R2.8, R7.12**
  - [x]* 4.6 编写 CP 测试向量单元测试
    - `apps/server/tests/unit/stats.test.ts`：8/10、17/17、16/16、1/6、0/10、50/100、1/1（容差 1e-4），以及 `k=n`、`k=0` 的解析参照
    - _Requirements: R2.7_

- [x] 5. Gate 纯函数化（P5）
  - 2026-11-21 完成（模拟测试 `apps/server/tests/unit/gate.test.ts`、`prop-01/02/03`）。`evidence_ineligible`、`contract_revision_applying`、`behavior_restored` 依赖 P6 数据，未加入；非 `finish` 的 DONE 请求在 App 写 `task.done_denied`（feed）。
  - [x] 5.1 实现 `evaluateGate` 并改造 `Core.finish`
    - `apps/server/src/core/gate.ts`：新增纯函数 `evaluateGate(facts: GateFacts)`，返回全部不满足条件（`candidate_current`、`check:<id>`、`review_pass`、`finding:<id>`、`human_acceptance`、`open_requests`、`unconsumed_inputs`、`active_writer`、`stop_confirmation`、`evidence_purged:<id>`、`evidence_ineligible:<id>`、`contract_revision_applying`）与证据 ID；`validatePipelineGate` 改为调用它并抛 `GateRejected`；带 `purgedAt` 的证据视为缺失；`kind === 'revert' && mechanical` 时以 `behavior_restored` 替代 `review_pass`
    - `apps/server/src/core/core.ts`：`finish` 捕获后回滚主事务、单独事务写 `gate.rejected`；`Workflow.finalize` 记录 `events.cursor` 与 `inputSeq`，变化则重评，3 次后写 `gate.reevaluation_exhausted`；任何非 `finish` 的 DONE 请求写 `task.done_denied`（含 via）；DONE 不调用 git
    - _Requirements: R1.1, R1.2, R1.3, R1.4, R1.5, R1.6, R1.7, R1.8, R16.9, R18.5_
  - [x]* 5.2 编写门禁判定性质测试
    - **Property 1: 门禁判定与预言函数一致**
    - 测试文件 `apps/server/tests/unit/gate-conditions.test.ts`；P5 生成器覆盖候选、检查、审查、Finding、验收、待答、输入、写入者、停写、purgedAt；P6 任务 14.1、16.22、18.6 扩展生成器（同源快照、check_set_version、infra、applying 修订）
    - **Validates: Requirements R1.1, R1.2, R1.4, R2.19, R6.8, R10.5, R16.9, R18.5, R19.6, R20.9, R20.14, R20.26**
  - [x]* 5.3 编写非记录性声明性质测试
    - **Property 2: 非记录性声明不影响门禁**
    - 测试文件 `apps/server/tests/unit/gate-claims.test.ts`
    - **Validates: Requirements R1.3, R2.11**
  - [x]* 5.4 编写门禁拒绝无副作用性质测试
    - **Property 3: 门禁拒绝不留下状态变更**
    - 测试文件 `apps/server/tests/unit/gate-rejection.test.ts`
    - **Validates: Requirements R1.7**

- [x] 6. 可靠投递与 unknown 事件去重（P5-c）
  - 2026-11-21 实现（模拟测试 `prop-14/15/16`）：被忽略的回调写一条 `event.ignored` 并按原因去重计数；`tasks_get` 返回 `repeatedEvents`。
  - [x] 6.1 实现 unknown 事件去重
    - `apps/server/src/core/core.ts`：`Core.unknown(e, error)` 在 `e.status === 'unknown' && e.error === error && t.status === 'RECOVERING'` 时只更新最近一条同 `dedupe_key` 事件的 `repeat_count` 与 `last_seen_at`，不调用 `change()`、不加 version；键为 `effect.unknown:<effectKey>:<errorHash>`、`execution.unknown:<runId>`；`recover()` 同理
    - `apps/server/src/server/app.ts`：`App.syncEvents` 只同步新 cursor，重复计数经 `tasks_get` 读取
    - _Requirements: R5.6_
  - [x]* 6.2 编写旧事件与重复事件性质测试
    - **Property 14: 旧事件与重复事件不改变状态**
    - 测试文件 `apps/server/tests/unit/stale-callbacks.test.ts`
    - **Validates: Requirements R5.3**
  - [x]* 6.3 编写 consumed 证据性质测试
    - **Property 15: consumed 需要消费证据**
    - 测试文件 `apps/server/tests/unit/delivery-receipts.test.ts`
    - **Validates: Requirements R5.5**
  - [x]* 6.4 编写 unknown 事件数有界性质测试
    - **Property 16: 对账期间 unknown 事件数有界**
    - 测试文件 `apps/server/tests/unit/effect-polling.test.ts`（含 1000 次轮询示例）
    - **Validates: Requirements R5.6**

- [x] 7. 额度与认证失败的改派和交接（P5-e）
  - 2026-11-21 实现（模拟测试 `apps/server/tests/unit/reassignment.test.ts`、`prop-12/13`、`packages/harness/tests/test_worker_failure.py`）。额度状态只按本任务的 quota 失败记 limited，其余为 unknown；未用真实额度失败验证（见 10.4）。
  - [x] 7.1 记录失败类别并进入恢复
    - `packages/harness/runtime/worker.py`：`classify()` 结果映射为 `failureKind ∈ {quota, auth, timeout, contract_invalid, infra, conflict, unknown}`（沿用 `errors.classify`（`packages/harness/errors.py`） 的 `usage_limit_exceeded` 识别）
    - `apps/server/src/core/core.ts`：quota/auth 时同一事务结束 Attempt、写 failureKind、任务置 RECOVERING、写 cancel Effect（停写确认请求，记录 `stopRequestedAt`）
    - _Requirements: R4.1_
  - [x] 7.2 实现最小 Router 与改派决策
    - `apps/server/src/workflow/router.ts`：P5 最小形态 `route()`（只选执行者、不并行；过滤角色 verified、`quota.state !== 'limited'`、排除本次失败的 Integration；按 integration_id 打破平局），纯函数 `reassignDecision(facts)` 返回 `reassign | wait_input | fail`；决策输入快照写入 Attempt 文档（`routingDecisionId` 在 P6-c 填写）
    - _Requirements: R3.5, R4.2, R4.8, R4.10_
  - [x] 7.3 实现结构化交接头与校验
    - `apps/server/src/knowledge/context.ts`：`Contexts.handoff()` 增加 `HandoffHeader`（task_id、spec_version、acceptanceIds、candidate/base revision、evidence_ids、open_finding_ids、failed_attempts、unconsumed_inputs、budget、event_cursor）；`validateHandoff(header, facts)` 缺项或集合不等时拒绝
    - _Requirements: R4.4, R4.5, R4.9_
  - [x] 7.4 接入改派流程
    - `apps/server/src/workflow/workflow.ts`：停写确认后按 `reassignDecision` 改派——`Pipeline.developer` 换为新 Integration、`developerHistory[]` 追加、`validateHandoff` 通过后 launch、写 `task.reassigned`；`stopRequestedAt + stopConfirmTimeoutMs`（默认 120 秒）未确认 → WAITING_INPUT 并列出 Attempt、Integration、pid 与原因；无合格者或达上限 → WAITING_INPUT 并给出重试、等待额度重置、补认证；预算为 0 → FAILED 并保留候选与证据；交接包缺项 → WAITING_INPUT
    - _Requirements: R4.2, R4.3, R4.8, R4.9, R4.10_
  - [x]* 7.5 编写改派决策性质测试
    - **Property 12: 改派决策**
    - 测试文件 `apps/server/tests/unit/router.test.ts`
    - **Validates: Requirements R4.2, R4.3, R4.8, R4.10**
  - [x]* 7.6 编写交接包不变量性质测试
    - **Property 13: 交接包不变量**
    - 测试文件 `apps/server/tests/unit/handoff-header.test.ts`
    - **Validates: Requirements R4.4, R4.5, R4.9**
  - [x]* 7.7 编写改派示例测试
    - `apps/server/tests/unit/reassignment.test.ts`：模拟 Codex 额度错误 → RECOVERING → 停写确认 → 改派到另一 Integration 且交接包通过；注入时钟使停写确认 120 秒未到 → WAITING_INPUT 并列出 Attempt
    - _Requirements: R4.1, R4.2, R4.3_

- [x] 8. 人工介入度量（P5-e）
  - 2026-11-21 实现（模拟测试 `prop-37/38`）：`recordIntervention` 放在 `apps/server/src/store/interventions.ts`（Core 不能依赖 workflow 层），`metrics.ts` 再导出。待答事项带 `kind`（question/blocker/acceptance）区分回答、处理阻塞与人工验收；`start_defaults` 无 P5 调用点。
  - [x] 8.1 实现介入记录、终态度量与统计导出
    - `apps/server/src/workflow/metrics.ts`：`Interventions.record(tx, {taskId, kind, phase, causeRef, idempotencyKey})`，`idempotency_key UNIQUE`；调用点在 `apps/server/src/core/core.ts`（`Core.answer`、`Core.change` 进入 DONE/FAILED 时写 `task_metrics`）与 `apps/server/src/workflow/workflow.ts`（`approve`、处理 WAITING_INPUT 的动作、改派期间的用户操作）
    - `apps/server/src/server/app.ts`：`stats_export{projectId, from, to}`（两端包含、跨度 ≤366 天、ISO 8601、非法参数整体拒绝），unknown 度量从求和与平均中排除并单列，成功率分母为 0 记 unknown
    - _Requirements: R4.7, R11.1, R11.2, R11.4, R11.5, R11.6, R11.7_
  - [x]* 8.2 编写介入计数性质测试
    - **Property 37: 人工介入计数不变量**
    - 测试文件 `apps/server/tests/unit/interventions.test.ts`（P6 任务 18.6 扩展 contract_revision 类型）
    - **Validates: Requirements R4.7, R11.1, R11.7, R19.14**
  - [x]* 8.3 编写统计导出性质测试
    - **Property 38: 统计导出**
    - 测试文件 `apps/server/tests/unit/stats-export.test.ts`
    - **Validates: Requirements R11.4, R11.5, R11.6**

- [x] 9. 项目知识、保留与清除（P5-d）
  - 2026-11-21 实现（模拟测试 `prop-23～27`、`prop-45`、`apps/server/tests/unit/retention-rollback.test.ts`）。新增 CLI：`baton memory delete`、`baton project purge`、`baton data cleanup`、`baton migrate rollback`。普通备份恢复为库函数 `restoreBackup()`，尚无 CLI 入口。
  - [x] 9.1 扩充知识状态集与有效性刷新
    - `apps/server/src/server/memory.ts`：状态 `proposed/active/invalid/expired/retired/deleted`，纯函数 `transition(from, to, op)` 校验；`statusHistory[]` 只追加；`dependencies` 与 `expiresAt`（1～365 天）；`refreshValidity()` 在 `Contexts.assemble` 前置 invalid/expired；`memory_verify` 只接受 proposed、invalid、expired，对 retired/deleted 返回终态错误；`memory_retire` 写事件；`memory_propose` 要求 project_id 与 ≥1 个来源引用，MCP 提交只产生 proposed
    - _Requirements: R7.1, R7.2, R7.3, R7.4, R7.6, R7.9, R7.10, R7.13_
  - [x]* 9.2 编写默认上下文性质测试
    - **Property 23: 默认上下文只含有效知识**
    - 测试文件 `apps/server/tests/unit/knowledge-states.test.ts`
    - **Validates: Requirements R7.1, R7.3, R7.6, R7.9, R7.13**
  - [x] 9.3 实现凭据扫描
    - 新建 `apps/server/src/domain/secrets.ts`：`scan(text)` 识别 `api_key`、`access_token`、`bearer`、`private_key`、`conn_string_password`、`local_credential`（内存中精确子串比对，不记录原文）
    - `apps/server/src/server/memory.ts`：create/propose/correct 与索引写入前调用，命中则整次拒绝并写 `memory.rejected_secret`（时间、project_id、via、类别）
    - _Requirements: R16.7_
  - [x]* 9.4 编写凭据拒绝性质测试
    - **Property 27: 凭据内容拒绝写入**
    - 测试文件 `apps/server/tests/unit/secrets.test.ts`
    - **Validates: Requirements R16.7**
  - [x] 9.5 实现 v5 知识状态迁移
    - `apps/server/src/store/migrations.ts`：迁移事务内 `deprecated → retired`，`statusHistory` 追加 `{from: 'deprecated', to: 'retired', by: 'system', via: 'migration', reason: 'migration_v5'}`；复制 `state/tombstones.sqlite`，为被迁移条目写 `origin='migration_v5'` 墓碑；写 `migration_log`（备份路径、sha256、被迁移 ID）
    - _Requirements: R7.14, R7.15_
  - [x] 9.6 实现分类保留与定期清理
    - 新建 `apps/server/src/store/retention.ts`：默认 conversation 90、log 30、evidence 180、knowledge 不过期、backup 30 天（1～3650 可设）；启动时与 `App.tick` 每 24 小时运行；逐条 `rename` 到 `state/trash/<run>/` → 提交行更新（`purgedAt`、清正文、删索引）→ `unlink`，失败移回；非终态任务的数据跳过并计 `skipped`；`retention_runs` 只存计数与原因；连续失败 3 次标“需要处理”
    - _Requirements: R16.1, R16.2, R16.3, R16.4, R16.9_
  - [x]* 9.7 编写过期清理性质测试
    - **Property 25: 过期清理的范围与原子性**
    - 测试文件 `apps/server/tests/unit/retention.test.ts`
    - **Validates: Requirements R16.2, R16.3, R16.4**
  - [x] 9.8 实现项目级清除与部分失败重试
    - `apps/server/src/store/retention.ts`：`project_purge` 创建 `PurgeJob`（暂停项目执行并等待停写确认，删除知识、索引、快照、证据正文、消息正文，写 `purge_markers{project_id, purged_at, counts}`）
    - `apps/server/src/server/memory.ts`：`MemoryJob` 与 PurgeJob 增加 `parts: {body, index, snapshots, launch_context}`，条目先置 deleted 并移出检索，失败项可重试
    - _Requirements: R7.4, R7.7, R7.11_
  - [x]* 9.9 编写项目级清除性质测试
    - **Property 24: 项目级清除只影响目标项目**
    - 测试文件 `apps/server/tests/unit/project-purge.test.ts`
    - **Validates: Requirements R7.7**
  - [x] 9.10 实现备份恢复时的墓碑重放
    - `apps/server/src/store/retention.ts`：`restore()` 先读当前墓碑，替换主库，再在一个事务内重放（deleted 同时清正文、删索引），完成后才接受请求
    - _Requirements: R16.5, R16.6_
  - [x]* 9.11 编写备份恢复性质测试
    - **Property 26: 备份恢复保留删除集合**
    - 测试文件 `apps/server/tests/unit/restore.test.ts`
    - **Validates: Requirements R16.5, R16.6**
  - [x] 9.12 实现离线迁移回滚命令（O-11、O-12）
    - 新建 `apps/server/src/store/rollback.ts`，在 `apps/server/src/cli/baton.ts` 注册 `baton migrate rollback --backup <path>`：按 design“回滚方法”第 1～8 步执行——控制器锁空闲、`user_version = 5` 且最新 `migration_log` 为 v4→v5（已执行 v6 时拒绝并返回“已存在后续迁移”）、校验备份 sha256 与墓碑副本、确认前列出将恢复的条目（不含正文）与“迁移后的其他数据会被丢弃，v5 库另存为 <路径>”、TTY 确认词或 `--confirm <列表摘要哈希>`、另存 v5 库与墓碑、在临时文件上整库替换并只对未被迁移条目重放墓碑、写 `migration.rolled_back` 到 `feed`、生成新墓碑文件、`fsync` + `rename`（先主库后墓碑，中途崩溃可续做）
    - P5 不经过 `App.dispatch`，依赖 MVP 边界（R15.12）
    - _Requirements: R7.15, R7.16, R7.17, R7.19, R7.20, R15.12_
  - [x]* 9.13 编写迁移与回滚性质测试
    - **Property 45: 知识状态迁移保留历史且回滚还原迁移前状态**
    - 测试文件 `apps/server/tests/unit/prop-45.test.ts`
    - **Validates: Requirements R7.14, R7.15, R7.16, R7.17, R16.5, R16.6**
  - [x] 9.14 为 CLI 删除、清除与清理命令加入固定备份说明
    - `apps/server/src/cli/baton.ts`：知识删除、项目级清除与数据清理命令（含失败时）在输出开头打印常量 `STATIC_BACKUP_NOTICE`，再打印结果
    - _Requirements: R16.10, R7.4, R7.7_
  - [x] 9.15 实现知识对照统计
    - `apps/server/src/workflow/metrics.ts`：`memoryAB()` 输出两组的 n、成功率与 CP 区间、介入、耗时、用量（unknown 单列）、重复错误；区间重叠或任一组 n<10 标“不宣称收益”，n<10 另标“样本不足”
    - _Requirements: R7.8, R7.12_
  - [x]* 9.16 编写保留与回滚单元测试
    - `apps/server/tests/unit/retention-rollback.test.ts`：v4 库含 deprecated 条目 → 迁移、删除一条、回滚，确认前列表恰为被删条目、恢复后与备份一致、审计事件不含正文、之后普通恢复不再删除；服务运行中、`user_version = 6`、哈希不符、未确认时拒绝且文件不变；两次 rename 之间注入崩溃后重跑结果一致；CLI 命令输出首行为固定说明
    - _Requirements: R7.15, R7.16, R7.17, R7.20, R16.10_

- [ ] 10. P5 真实集成探测与样本（只在 `work/p0` 隔离仓库运行）
  - 2026-11-21 真实运行（[证据](../../../reports/p5/live-2026-11-21.json)）：10.2 DSH 审查角色获认证（Codex 无金丝雀探测，未认证）；10.3 Claude、DSH 通过；10.1 Claude、Codex 原生通道探测通过、DSH inconclusive，但通道未接入审查流程，保持未勾选；10.4 17 个样本、Claude→DSH 闭环 4 次，缺真实跨 harness 改派样本，保持未勾选。
  - 此前状态：10.5 已演练（本地，无模型调用，`docs/reports/p5/retention-drill.json`）。10.1～10.4 的脚本已实现为 `apps/server/tests/live/p5.ts`（`npm run live:p5 -- structured|multiturn|samples`）与 `apps/server/tests/live/certify.ts --reviewers`（TypeScript，因为要复用 `validateReport`、Registry 与 Workflow；设计原写为 `packages/harness/lab/*.py`），**未运行**，会产生模型用量。10.1 只写观测，原生结构化通道尚未接入审查流程。
  - [x] 10.1 编写结构化输出通道探测（P5-a′，O-7）
    - 2026-12-11 已接入普通独立审查的初次派单与纠正，探测复用普通只读 worker。实测环境与限制见 [P5 报告](../../../reports/p5/report.md#普通独立审查的原生结构化输出)。
    - 原计划新建 `packages/harness/lab/structured_output_probe.py`：在 `work/p0/structured-<ts>/` 新建隔离仓库，对 Claude Code 2.1.90（`-p --json-schema`）、Codex 0.160.0（`--output-schema`）、DSH 0.2.1-rc.5（ACP，仅提示词）各运行固定 Schema 探测；每个 harness 有总超时、新进程组与进程树回收；结果写 `structured_output` CapabilityObservation（verified 或 fail/inconclusive）
    - `apps/server/src/workflow/review-contract.ts`：只在该 harness 版本的 `structured_output` 观测为 verified+pass 时启用原生通道，版本或指纹变化后回到只用提示词；原生通道结果仍经 `validateReport` 全量校验
    - _Requirements: R2.4, R3.1, R3.3_
  - [x] 10.2 实现并探测第二审查者只读边界（P5-b，DD-9）
    - `packages/harness/runtime/worker.py`：`environment === 'dsh'` 分支补 `sandbox-exec` 写拒绝与金丝雀写入探测
    - `apps/server/src/workflow/reviews.ts`：`certifyReviewer` 增加分支 revision 前后对比与连续 3 次首轮 `validateReport.ok`
    - 新建 `packages/harness/lab/reviewer_certify.py`：在 `work/p0/reviewer-<ts>/` 对 DSH（优先）与 Codex（备选）运行只读边界与契约实测，总超时与进程组回收，写 `readonly`、`review_contract` 观测
    - _Requirements: R2.12, R2.13_
  - [x] 10.3 编写同 Session 多轮纠正探测
    - 新建 `packages/harness/lab/review_multiturn_probe.py`：对 Claude Code 与 DSH 在审查角色下发送一份故意缺字段的首轮请求，再在同一 Session 追加纠正，记录 `review_multiturn` 观测；超时与进程组回收
    - _Requirements: R2.4, R2.20_
  - [ ] 10.4 编写真实审查样本与跨 harness 恢复样本采集
    - 新建 `packages/harness/lab/review_samples.py`：在 `work/p0` 隔离 worktree 运行真实任务（不合并），采集 ≥17 个真实独立审查样本，含至少 1 个 Claude 开发 → 非 Claude 审查闭环（P5-05、R2.14），以及 1 个额度或认证失败后的跨 harness 改派样本（P5-01）；样本写入 `docs/reports/p5/evidence.json` 的 `real` 部分，fake driver 样本不计入；任一 harness 受额度或认证阻塞时记 `blocked` 与原因
    - _Requirements: R2.7, R2.8, R2.14, R4.2, R4.6_
  - [x] 10.5 编写保留、清除与迁移回滚演练脚本（P5-04）
    - 新建 `packages/harness/lab/retention_drill.py`：在临时 `state/` 副本上演练过期清理、项目级清除、删除后重启持久化与 v5 迁移回滚，输出计数与结果到 `docs/reports/p5/`
    - _Requirements: R7.7, R7.15, R16.2, R16.5_

- [ ] 11. P5 检查点
  - 2026-11-21：11.1 文档已同步；11.2 自动测试全部通过，P5-05 通过，P5-01～04 未满足，检查点未通过。
  - 2026-11-22（决策 0019）：P5 出口改为 P5-01、P5-04、P5-05 与候选冻结修复（11.3）；P5-02、P5-03 移到任务 30（P6 检查点）的前置条件。
  - 2026-11-23：P5-04 在重组后的代码上通过[本地复跑](../../../reports/p5/retention-drill-2026-11-23.json)。P5-01 仍缺真实跨 harness 恢复样本。
  - [x] 11.1 同步 P5 文档
    - `docs/internals/product-spec.md`：P5-01～05 验收项按实际结果更新（pass、未达标、样本不足、blocked、未运行），格式纠正规则同步为“最多 2 次、同一审查者 Session”（O-1）
    - `docs/internals/architecture.md`：P3 基线“一次纠正”标为历史，补 v5 schema、观测追加表、unknown 去重
    - `docs/reports/p5/`：新增 `README.md`，更新 `REPORT.md` 与 `evidence.json`（真实样本与模拟测试分列；CP 区间同时给出 n 与上下限）
    - 根目录 `TASK.md`（活动任务队列与验收）与 `PROJECT.md`（已实现与已验证状态）：按 P5 结果更新
    - _Requirements: R2.7, R2.8, R2.9_
  - [ ] 11.2 P5 检查点：确保全部测试通过
    - Ensure all tests pass, ask the user if questions arise.
    - 真实推理、取消或恢复被阻塞的 P5 出口项记为 `blocked` 或 `未运行`，不记为通过
  - [x] 11.3 候选冻结不纳入开发者运行产生的未跟踪生成文件
    - 修复前：`Workspaces.freeze` 用 `git add -A` 冻结，已遵守仓库的 `.gitignore`；问题出在仓库没有忽略工具缓存时（样本 11 的 `__pycache__/*.pyc`），缓存被当作改动进入候选，审查者判定越界
    - 做法：`freeze` 之前对未跟踪文件应用一份内置的工具缓存排除表（`__pycache__/`、`*.pyc`、`.pytest_cache/`、`.mypy_cache/`、`.ruff_cache/`、`.DS_Store`、`*.tsbuildinfo`），以临时 `GIT_INDEX_FILE` 外加 `core.excludesFile` 指向 Baton 生成的排除文件实现，不修改仓库的 `.gitignore`；已跟踪的文件不受影响；被排除的路径记在 Candidate 的 `excluded_generated` 字段，汇报卡证据层可见
    - 回归测试：复现样本 11（Python 仓库运行测试后产生 `__pycache__/*.pyc`），候选不含 `.pyc`；仓库已跟踪的同名文件仍进入候选（本地隔离回归：`apps/server/tests/unit/workspace-handoff.test.ts`）
    - _Requirements: R9.3, R1.1_

### P6

- [x] 12. v6 迁移与事件解码
  - 2026-11-24 实现并通过 `migrations-v6.test.ts`：含决策 0021 的 3 列、任务 35.1 记忆来源回填、v4～v6 事件解码器与 `Store.table()` v6 表白名单。
  - [x] 12.1 编写 v6 核心表
    - `apps/server/src/store/migrations.ts`：`routing_decisions`；`tasks.queue_key` 列、`tasks_queue` 索引与 `tasks_queue_key_once` 触发器，回填已离开 DRAFT 任务的首次进入 QUEUED 时间；`tasks.developer_integration_id`、`tasks.developer_model` 与 `integrations.model_options_json`（决策 0021）；`blocked_by`、`missions`、`mission_tasks`、`merge_previews`、`merge_entries`（含全部 CHECK、`message_wait`、签名与推送列）、`open_questions`、`assumptions`、`decisions`（不可改写触发器）、`imported_discussions`、`authorizations`（via 只允许本地渠道）、`contract_revisions`（部分唯一索引与 `contract_revision_final` 触发器）、`review_settings`、`notice_deliveries`、`notification_channels`、`notification_rules`、`telegram_bindings`
    - _Requirements: R3.4, R6.5, R6.14, R9.2, R9.6, R10.3, R14.2, R17.1, R19.1, R19.20, R2.15_
  - [x] 12.2 编写 v6 检查、依赖缓存与任务列表表
    - `apps/server/src/store/migrations.ts`：`check_sets`、`check_set_items`（不可修改触发器与 CHECK）、`check_trials`、`check_trial_jobs`、`check_set_proposals`（open 唯一索引）、`manifest_hashes`、`tasks.check_set_version` 与 `tasks_check_set_once` 触发器、`projects.target_branch`、`dependency_caches`（building 唯一索引）、`projects.allow_dependency_scripts`（默认 0）、tasks 的生成列与 `tasks_list` 索引、FTS5 trigram `task_search` 及其触发器；FTS5 建表失败时中止迁移并提示需要 Node 24.15；回填 `doc.statusChangedAt`
    - _Requirements: R20.7, R20.13, R20.14, R20.16, R20.20, R20.23, R20.31, R22.2, R22.4_
  - [x] 12.3 编写 v6 多项目、导入、Git、Mission、协调者与检查点表
    - `apps/server/src/store/migrations.ts`：`projects` 的 `repo_path`、`git_common_dir`（唯一索引）、`added_at`、`lifecycle`、`repo_status`、`max_parallel`、`push_remote`、`push_after_merge`、`require_signing`、`sign_retry_seconds`；`ui_prefs` 与 `scan_recent_repos` 取值触发器；`import_wizards`、`project_jobs`、`project_rules`；`missions` 扩展列、`mission_plan_sources`、`task_plan_refs`、`mission_proposals`；`coordinator_runs`、`draft_messages`；`checkpoints`
    - 把 `auth.json` 中 mcp 与 agent 身份的多项目凭据拆成每项目一个并作废原凭据
    - _Requirements: R23.1, R23.9, R24.16, R24.19, R25.15, R25.28, R26.18, R27.1, R28.1_
  - [x] 12.4 集中事件类型与解码器
    - `apps/server/src/server/schemas.ts`：v4～v6 全部事件种类的 payload 类型与解码器（含 design“新增事件类型”清单）；`apps/server/src/store/store.ts`：白名单加入 v6 文档表
    - _Requirements: R5.1, R5.7_
  - [x]* 12.5 编写 v6 迁移单元测试
    - `apps/server/tests/unit/migrations-v6.test.ts`：v5 库升级后 `queue_key` 回填正确、已离开 DRAFT 任务 `check_set_version` 为 NULL、已有项目 `target_branch` 为 NULL 且 `allow_dependency_scripts = 0`、`dependency_caches` 为空；直接改写 `queue_key` 与 `check_set_version` 被触发器拒绝；全部历史事件可解码
    - _Requirements: R9.6, R19.20, R20.14, R20.20, R20.31_

- [x] 13. 身份与权限渠道（P6-a，已知缺口：P4 只按 role 判定权限）
  - 2026-11-24 实现并通过 `prop-21.test.ts`、`prop-42.test.ts`、`prop-43.test.ts`：含决策 0021 两接口、`memory_reader` 身份与白名单、`access.ts`（`user.local`、钥匙串优先与 0600 文件回退、`OpenCodeStore`、`credential_reset`、`isAllowedHostOrigin`、`redact`），`App.dispatch` 拆分为按域 handler 注册。
  - [x] 13.1 凭据绑定 identity 与 channelClass
    - `apps/server/src/server/types.ts`、`apps/server/src/server/auth.ts`：`Principal` 增加 `identity`、`channelClass`、`generation`（迁移：owner→user/local，coordinator→mcp，developer/reviewer→agent），签发后不可改
    - `apps/server/src/server/server.ts`：每次请求从凭据与传输方式推出 `via`（Cookie+local → command_center，Bearer+local → cli，mcp、agent），不读请求参数；`X-Baton-Channel: mcp` 时取更低权限
    - `apps/server/src/cli/mcp.ts`：bridge 发送 `X-Baton-Channel: mcp`，启动时 `identity` 为 local 凭据则拒绝启动
    - _Requirements: R12.3, R15.10, R15.11, R15.12_
  - [x] 13.2 实现单点高风险检查
    - 新建 `apps/server/src/server/permissions.ts`：静态表 `HIGH_RISK`（design 1.2 的全部方法，含 `channel_only` 与 `command_center_only`）、`classify(method, args)`（`checks_confirm` 按服务端 `isRelaxation` 返回 `check_set_relax`，`deps_scripts_set` 只在 allowed=true 时返回操作名）、`requireHighRisk(ctx, method, args)`：非本地或非 user 抛 403 并在同一事务写 `permission.denied`（via、identity、principal_id、operation、method，不含参数正文）；答复类方法要求 identity=user，否则写 `answer.denied`
    - `apps/server/src/server/app.ts`：`App.dispatch` 在 `switch` 前调用一次
    - _Requirements: R6.12, R6.13, R12.4, R15.10, R15.11_
  - [x] 13.3 修复 C-1～C-5
    - `apps/server/src/server/app.ts`：`App.submit` 在非本地渠道忽略 `start` 并保持 DRAFT（返回字段级警告）、不再扩大 `workspaceRoots`；`tasks_start` 进入 HIGH_RISK；`tasks_answer` 检查 identity=user
    - `apps/server/src/cli/ui.ts`：项目工作区根目录授权移到 `ui init`
    - _Requirements: R6.3, R6.6, R6.12, R6.13, R12.5_
  - [x]* 13.4 编写高风险拒绝性质测试
    - **Property 21: 非本地渠道的高风险请求被拒绝**
    - 测试文件 `apps/server/tests/unit/prop-21.test.ts`；方法生成器直接读取 `HIGH_RISK` 表，后续任务新增的高风险方法自动纳入
    - **Validates: Requirements R2.15, R6.6, R6.11, R6.12, R6.13, R10.13, R12.3, R12.4, R14.6, R14.10, R15.11, R18.9, R19.13, R20.7, R20.18, R20.19, R20.21, R20.28, R20.31**
  - [x] 13.5 实现本机访问凭据、兑换码与脱敏
    - 新建 `apps/server/src/server/access.ts`：首次启动生成 256 位 `user.local`，钥匙串优先（`security add-generic-password`），否则 0600 文件；已存在时继续使用；`credential_reset`（`generation+1`、清空 Cookie 会话与未兑换码）；统一 `redact()`
    - `apps/server/src/server/server.ts`：`/exchange`（Bearer 调用，60 秒单次兑换码，内存只存哈希）、`/open?code=`（签发 HttpOnly、SameSite=Strict Cookie 并 302）、Host 白名单加入 `localhost:<port>`、只监听回环地址
    - _Requirements: R15.1, R15.2, R15.3, R15.4, R15.5, R15.6, R15.7, R15.8, R15.9_
  - [x]* 13.6 编写兑换码性质测试
    - **Property 42: 兑换码单次有效与来源校验**
    - 测试文件 `apps/server/tests/unit/prop-42.test.ts`
    - **Validates: Requirements R15.3, R15.4, R15.5, R15.7**
  - [x]* 13.7 编写脱敏性质测试
    - **Property 43: 凭据脱敏**
    - 测试文件 `apps/server/tests/unit/prop-43.test.ts`
    - **Validates: Requirements R15.6**

- [x] 14. 同源审查设置与迁移回滚票据（P6-a，DD-10）
  - 2026-11-27 完成并通过 `p6-same-source.test.ts` 与 `gate-conditions.test.ts`（Property 1 同源快照扩展）。
  - [x] 14.1 实现同源审查设置、路由与门禁快照
    - 新建 `apps/server/src/workflow/review-settings.ts`：`review_settings_set`（HIGH_RISK `same_source_setting`），生效值 `project.allowed || task.allowed`，写 `review_setting.changed`（操作者、渠道、作用域、新旧值、时间）
    - `apps/server/src/workflow/router.ts`：`selectReviewer` 增加第 3、4 步（设置开启且无合格独立审查者时选同 harness、verified、非作者 Session，`reviewKind = same_source`）；同 harness 候选记拒绝原因 `same_harness`
    - `apps/server/src/workflow/reviews.ts`：启动审查的事务内写 Review 占位与 `sameSourceSettingAtStart`、`sameSourceSettingRef`；`Reviews.record` 分 independent 与 same_source 两支校验
    - `apps/server/src/core/gate.ts`：`review_pass` 只认快照为 true 的同源 Review，否则 `missing = same_source_setting_off`；扩展 Property 1 生成器
    - `apps/server/src/workflow/metrics.ts`：同源样本只进入 `sameSource`
    - _Requirements: R2.2, R2.15, R2.16, R2.17, R2.18, R2.19_
  - [x] 14.2 实现 `migration_rollback_prepare`
    - `apps/server/src/store/rollback.ts`：在运行中的服务上经 HIGH_RISK `migration_rollback` 返回确认前列表，确认后签发一次性回滚票据（只存哈希、10 分钟有效）并停止服务；离线命令在 P6 起要求该票据
    - _Requirements: R7.16, R7.18_
  - [x]* 14.3 编写同源审查单元测试
    - `apps/server/tests/unit/p6-same-source.test.ts`：只有 Claude 审查者、作者 Claude、设置关闭 → WAITING_INPUT；本地开启项目级设置后得到 same_source Review，P5-05 样本数不变；user.mcp 调用 `review_settings_set` 与 `migration_rollback_prepare` 被 403
    - _Requirements: R2.2, R2.15, R2.16, R2.18, R7.18_

- [x] 15. 项目注册表与切换（P6-j，DD-18）
  - 2026-11-27 完成并通过 `prop-68.test.ts`、`prop-70.test.ts`、`prop-71.test.ts`、`web-e2e.test.ts` 与 `Shell.test.tsx`。
  - [x] 15.1 实现项目注册表与按项目的上下文
    - 新建 `apps/server/src/projects/projects.ts`：`projects_list`（active/importing/removing，按 `(added_at, id)`，聚合进行中数与“需要你”数）、`project_select`（只写 `ui_prefs.last_project_id`）、纯函数 `initialProject(prefs, projects)`
    - `apps/server/src/server/auth.ts`：项目激活时签发每项目 MCP 凭据（`state/tokens/<identity>.<projectId>.token`），mcp 与 agent 身份要求 `projects.length === 1`
    - `apps/server/src/knowledge/context.ts`：`Contexts.assemble` 与 Handoff_Builder 的查询全部以任务 project_id 为条件，不读 `ui_prefs`
    - _Requirements: R23.1, R23.2, R23.3, R23.6, R23.9, R23.10, R23.11_
  - [x] 15.2 实现“需要你”谓词与跨项目汇总
    - 新建 `apps/server/src/server/needs-you.ts`：`needsYou(task)`（待答事项、待人工验收、WAITING_INPUT 待办、conflict/waiting_clean_worktree/signing_wait/message_wait 的 MergeEntry、push_failed 或 `local_sync = pending`）与 `needs_you_list{cursor?}`（只对 `projects = ['*']` 开放，每项带 projectId 与项目名）
    - _Requirements: R13.4, R22.3, R23.7, R23.8_
  - [x] 15.3 实现仓库可用性检查
    - `apps/server/src/projects/projects.ts`：`App.tick` 每 60 秒 `git -C <repo_path> rev-parse --path-format=absolute --git-common-dir`（10 秒超时）；不可用时置 unavailable、写 `project.repo_unavailable` 与“需要你”事项，恢复后自动清除；unavailable 期间 Scheduler 与 Merge_Queue 跳过该项目
    - _Requirements: R23.16_
  - [x] 15.4 实现移除项目
    - `apps/server/src/projects/projects.ts`：`project_remove_preview` 与 `project_remove`（HIGH_RISK `project_remove`）；事务内重新计数非终态任务与活动 MergeEntry（含 signing_wait、message_wait、pushing、push_failed），非 0 时 409 `project_busy`；通过后置 removing 并复用 PurgeJob，完成时删除项目设置行、`state/deps/<projectId>/` 与 MCP 凭据，写 `project.removed`；仓库只执行只读 git 命令
    - _Requirements: R23.12, R23.13, R23.14, R23.15_
  - [x]* 15.5 编写项目隔离性质测试
    - **Property 68: 切换项目不跨 project_id 泄漏**
    - 测试文件 `apps/server/tests/unit/prop-68.test.ts`
    - **Validates: Requirements R23.2, R23.6, R23.9, R23.10**
  - [x]* 15.6 编写汇总与上次项目性质测试
    - **Property 70: “需要你”汇总、切换器计数与上次项目**
    - 测试文件 `apps/server/tests/unit/prop-70.test.ts`
    - **Validates: Requirements R23.1, R23.7, R23.11**
  - [x]* 15.7 编写移除项目性质测试
    - **Property 71: 移除项目的前置条件与范围**
    - 测试文件 `apps/server/tests/unit/prop-71.test.ts`
    - **Validates: Requirements R23.12, R23.13, R23.14, R23.15**

- [x] 16. 必需检查、断网沙箱与依赖缓存（P6-g，DD-14、DD-16、DD-17）
  - 2026-11-27 完成并通过 `prop-53～59/63～67.test.ts`、`p6-detect-golden.test.ts`、`p6-checks.test.ts`、`p6-check-trials.test.ts`、`p6-sandbox.test.ts` 与 macOS 15.8.1 实测（见 [P6.1 报告](../../../reports/p6/report.md)）；`tasks_draft_start` 入口将在任务 18.1 复用 `checkSetGate`，当前由 `tasks_start` 与本地 `tasks_submit{start:true}` 执行同一门禁。
  - [x] 16.1 实现识别器
    - 新建 `apps/server/src/checks/detect.ts`：`detectNode`、`detectPython`、`detectProject`（受限 shell 语法解析、npm/pnpm/yarn 引用展开含 pre/post、片段分类、写文件与 live 排除、用途、覆盖去重、reportFormat、按 key 码点序输出）；输入只来自目标分支 revision（`git show`、`git ls-tree`）
    - 新建 `packages/harness/runtime/pyproject_json.py`：经 `BATON_PYTHON` 用 `tomllib` 转 JSON，10 秒超时
    - _Requirements: R20.1, R20.2, R20.3, R20.6, R20.11_
  - [x]* 16.2 编写识别器性质测试
    - **Property 53: 识别器确定且只输出合规候选**
    - 测试文件 `apps/server/tests/unit/prop-53.test.ts`，numRuns 1000
    - **Validates: Requirements R20.1, R20.2, R20.3, R20.6, R20.11, R20.16**
  - [x]* 16.3 编写 Baton 仓库识别黄金测试
    - `apps/server/tests/unit/p6-detect-golden.test.ts`：当前 package.json 的识别结果等于 design 15.3 的表；删除 check 脚本后补 `tsc --noEmit -p tsconfig.json` 与 `prettier --check .`；再删 test 与 test:server 后出现 `no_test_check`
    - _Requirements: R20.1, R20.2, R20.3, R20.4, R20.11_
  - [x] 16.4 实现技术栈默认检查
    - 新建 `apps/server/src/checks/defaults.ts`：`stackDefaults(detection, files, manifests)` 按 design 15.2 的配置判定表补充，只在用途未被覆盖且工具已配置时补
    - _Requirements: R20.4, R20.5_
  - [x]* 16.5 编写技术栈默认性质测试
    - **Property 55: 技术栈默认检查只在工具已配置且用途未覆盖时补充**
    - 测试文件 `apps/server/tests/unit/prop-55.test.ts`
    - **Validates: Requirements R20.4, R20.5**
  - [x] 16.6 实现失败标识提取与已知失败判定
    - 新建 `apps/server/src/checks/failures.ts`：`extractFailures(format, output, root)`（tap、junit、pytest、eslint、ruff、none；绝对路径改写为相对路径；完整性判定）与 `checkVerdict(item, run)`（infra 优先，按 design 15.4 的判定顺序）
    - _Requirements: R1.1, R20.9, R20.25_
  - [x]* 16.7 编写已知失败判定性质测试
    - **Property 57: 已知失败判定**
    - 测试文件 `apps/server/tests/unit/prop-57.test.ts`
    - **Validates: Requirements R1.1, R20.9, R20.25**
  - [x]* 16.8 编写失败标识提取往返性质测试
    - **Property 58: 失败标识提取往返**
    - 测试文件 `apps/server/tests/unit/prop-58.test.ts`；测试打印器只在测试中实现，并用一份真实 Node 24.15 TAP 输出对照
    - **Validates: Requirements R20.9**
  - [x] 16.9 实现断网与构建沙箱配置及自检
    - 新建 `apps/server/src/checks/sandbox.ts`：纯函数 `checkProfile({writable})`、`buildProfile(root)`、`sbplString`（路径先 realpath、转义）；测试辅助 `apps/server/tests/sbpl.ts` 实现 `parseProfile`
    - 新建 `apps/server/src/checks/selftest.ts`：启动时与 `sw_vers -productVersion` 变化时自检（连接 `192.0.2.1:9` 得 EPERM、mDNSResponder 套接字 EPERM、回环监听与连接成功、写依赖缓存 EPERM），写 `state/sandbox-selftest.json`；非 macOS 或自检失败时一律记 infra `sandbox_unavailable`，不存在无沙箱分支
    - _Requirements: R20.23, R20.27, R20.34_
  - [x]* 16.10 编写检查断网性质测试
    - **Property 63: 检查运行没有网络**
    - 测试文件 `apps/server/tests/unit/prop-63.test.ts`，numRuns 1000
    - **Validates: Requirements R20.23**
  - [x]* 16.11 编写构建沙箱性质测试
    - **Property 65: 依赖缓存构建只写缓存目录**
    - 测试文件 `apps/server/tests/unit/prop-65.test.ts`
    - **Validates: Requirements R20.27, R20.34**
  - [x] 16.12 实现依赖缓存查找、构建作业与安装脚本开关
    - 新建 `apps/server/src/checks/deps.ts`：纯函数 `lockfileOf`、`resolveDependencyCache`、`buildCommand(ecosystem, scriptsAllowed)`（npm 默认 `--ignore-scripts`，uv 默认 `--no-build`）；`deps_cache_build`（HIGH_RISK，快照 `scripts_allowed`，构建目录 `state/deps/<projectId>/<eco>/<hash>/<jobId>/`，环境只含 PATH 与 design 列出的变量，经 `packages/harness/runtime/check.py` 新进程组 + `TreeGuard` 在 `buildProfile` 下运行，默认 600 秒、日志 8 MiB 上限，成功后 `chmod -R a-w`，失败、超时、重启分别置 failed/interrupted）；lockfile 变化与缓存缺失只写 proposed 行与 Notice；`deps_scripts_set`（开启经 HIGH_RISK 且显示 `DEPENDENCY_SCRIPTS_NOTICE`，关闭不限渠道，实际改变才写 `dependency_scripts.changed`）；`deps_get`
    - _Requirements: R20.24, R20.27, R20.28, R20.29, R20.30, R20.31, R20.32, R20.33, R20.34_
  - [x]* 16.13 编写缓存缺失性质测试
    - **Property 64: 缓存缺失不触发联网安装**
    - 测试文件 `apps/server/tests/unit/prop-64.test.ts`
    - **Validates: Requirements R20.24, R20.25, R20.28, R20.29**
  - [x]* 16.14 编写安装脚本开关性质测试
    - **Property 66: 依赖安装脚本开关默认关闭，只经本地渠道开启**
    - 测试文件 `apps/server/tests/unit/prop-66.test.ts`
    - **Validates: Requirements R20.30, R20.31, R20.33**
  - [x] 16.15 改造 `Workspaces.check` 为断网运行
    - `apps/server/src/workspace/workspace.ts`：全部 CheckRun 改用 `checkProfile`，允许写本次 stage、`.git/worktrees/<id>` 与临时目录，依赖缓存只读链接；查找结果非 ready/none 时不运行并记 infra（`failureClass`、`infraReason`、`lockfileHash`）
    - `packages/harness/runtime/check.py`：R20 检查项超时默认 600 秒（10～1800）、输出上限 8 MiB；P3 `CheckDefinition` 上限不变
    - `apps/server/src/workflow/workflow.ts`：infra CheckRun 不开始修复轮次、不消耗 `infraFailures`，任务经 `Core.ask` 进入 WAITING_INPUT（`kind: dependency_cache_missing`）；缓存 ready 后重跑同哈希的必需检查
    - _Requirements: R20.23, R20.24, R20.25, R20.26_
  - [x] 16.16 实现试跑作业
    - 新建 `apps/server/src/checks/trial.ts`：`checks_trial`（HIGH_RISK `check_trial`）创建持久化作业，按项目串行；每项 `git worktree add --detach`、依赖查找、断网运行、结果分类（pass、baseline_fail、timeout 含 watch 建议、infra、interrupted）、无论结果都回收进程组并 `worktree remove --force` + `prune`；启动时清理 `state/trials/` 遗留；写 `check_trials` 与 `check_trial.completed`
    - _Requirements: R20.8, R20.9, R20.10, R20.25_
  - [x] 16.17 实现版本化检查集合、授权前置条件与目标分支
    - 新建 `apps/server/src/checks/sets.ts`：`checkSetDiff`、`isRelaxation`、`checkSetGate`、`checks_detect`、`checks_get`、`checks_confirm`（baseVersion、previewDigest、试跑有效性、空集合 409、写不可变版本与 `check_set.changed` 审计）、`checks_proposal_dismiss`；授权事务内绑定 `check_set_version`；`App.tick` 每 60 秒清单哈希监视并写更新提议与 Notice（含依赖缓存提议）；`target_branch_set`（校验分支、活动 MergeEntry 计数 409、写 `target_branch.changed`）；添加项目时的默认分支选择
    - _Requirements: R20.7, R20.12, R20.13, R20.14, R20.16, R20.17, R20.18, R20.19, R20.20, R20.21, R20.22, R20.35_
  - [x]* 16.18 编写已排除脚本性质测试
    - **Property 54: 已排除与已跳过的脚本不会未经纳入就成为必需检查**
    - 测试文件 `apps/server/tests/unit/prop-54.test.ts`
    - **Validates: Requirements R20.2, R20.3, R20.7, R20.9, R20.12, R20.17**
  - [x]* 16.19 编写检查集合版本绑定性质测试
    - **Property 56: 任务绑定的检查集合版本不变**
    - 测试文件 `apps/server/tests/unit/prop-56.test.ts`
    - **Validates: Requirements R1.1, R19.7, R20.13, R20.14, R20.15**
  - [x]* 16.20 编写目标分支修改性质测试
    - **Property 59: 存在活动 MergeEntry 时拒绝修改目标分支**
    - 测试文件 `apps/server/tests/unit/prop-59.test.ts`
    - **Validates: Requirements R20.21, R20.22, R25.33**
  - [x]* 16.21 编写授权前置条件性质测试
    - **Property 67: 未确认的检查集合阻止授权**
    - 测试文件 `apps/server/tests/unit/prop-67.test.ts`
    - **Validates: Requirements R6.10, R20.14, R20.35, R20.36**
  - [x] 16.22 扩展 Gate 与 Workflow 使用绑定版本
    - `apps/server/src/core/gate.ts`：`GateFacts.requiredChecks` 取绑定版本中 `required = 1` 的项，按 `checkVerdict` 重算，`missing` 为 `check_run`、`new_failures`、`failure_ids_unavailable` 或 `infra:<原因>`，`gate.rejected` 注明“依赖缓存缺失”；`check_set_version` 为 NULL 的旧任务沿用 `Pipeline.checkIds`；扩展 Property 1 生成器
    - `apps/server/src/workflow/workflow.ts`：绑定版本的任务由该版本生成检查定义（`['/bin/sh', '-c', resolved_command]`），不再接受调用方传入的 `checks`；CheckRun 记 `manifestDrift`
    - _Requirements: R1.1, R20.9, R20.14, R20.26_
  - [x]* 16.23 编写检查集合与试跑单元测试
    - `apps/server/tests/unit/p6-checks.test.ts`：临时仓库试跑 pass、两个失败的 baseline_fail（带文件的 tap 标识）、2 秒超时的 watch_suspected 且无遗留进程与 worktree；已知失败 {A} 与 {A,B}；reportFormat none 只给两个选项；版本 3 授权后确认版本 4，修订后仍为 3；user.mcp 调用 `checks_confirm` 与 `target_branch_set` 被 403；有 queued 条目时修改目标分支 409；无确认集合时 `tasks_start` / `tasks_submit{start:true}` 返回 409 `check_set_unconfirmed`（`tasks_draft_start` 在任务 18.1 接入）；fake 启动器下缓存缺失不运行检查也不安装
    - _Requirements: R20.8, R20.9, R20.10, R20.14, R20.19, R20.22, R20.24, R20.35_
  - [x]* 16.24 编写 darwin 沙箱集成测试
    - `apps/server/tests/unit/p6-sandbox.test.ts`（非 darwin 跳过并注明）：`checkProfile` 下连接 TEST-NET-1 得 EPERM、DNS 失败、回环可用、写缓存目录 EPERM；`buildProfile` 下只能写缓存根；沙箱外对照连接失败时记“无法判定”，不判为通过；每例 ≤30 秒
    - _Requirements: R20.23, R20.27, R20.34_
  - [x] 16.25 在固定 macOS 版本上实测断网与构建沙箱（真实环境证据）
    - 新建 `packages/harness/lab/sandbox_probe.py`：在 macOS 15.8.1 上于 `work/p0/sandbox-<ts>/` 运行 design“断网实测”全部检查（含 `::1`、`node --test` 子进程、`sandbox-exec` 可用性、postinstall 写 `$HOME` 的本地包在开关开启时被拒绝）；之后在 Baton 仓库的隔离 worktree 上经本地确认构建依赖缓存一次（唯一联网步骤），再断网试跑 `npm:build`、`npm:check`、`npm:test` 各一次；每步有总超时与进程组回收；结论与 macOS 版本写入 `docs/reports/p6/`，任一项未运行或失败时记 `blocked`/`未运行`
    - _Requirements: R20.8, R20.23, R20.27, R20.34_

- [ ] 17. 添加 ACP Agent（P6-h，DD-15）
  - 2026-12-04：6A 后端与本地 fixture 证据见 [ACP 接入测试](../../../../apps/server/tests/unit/p6-acp.test.ts) 与 [Property 60](../../../../apps/server/tests/unit/prop-60.test.ts)。按决策 0022，管理 RPC 仅接受指挥台渠道。17.6 单列真实环境证据。
  - [x] 17.1 实现添加、重试与移除
    - 新建 `apps/server/src/agents/integrations.ts`：`integrations_add`（HIGH_RISK `integration_change`；命令按受限语法切 argv、不经 shell；`envNames` 只接受合法变量名并拒绝 PATH、HOME、TMPDIR、NODE_OPTIONS、PYTHONPATH、`DYLD_*`、`LD_*`；`secrets.scan` 命中则 400 并写 `integration.rejected_secret`；只持久化 argv、名称、角色、变量名与 setup 状态）、`integrations_retry`、`integrations_remove`（有活动 run 或 ownership 时 409）；`redact()` 在运行时加入所列变量的当前值
    - `apps/server/src/agents/registry.ts`：取消 `envRefs` 的后缀限制，改用上述规则
    - _Requirements: R21.1, R21.2, R21.3, R21.6, R21.7, R21.8_
  - [x] 17.2 实现 ACP 连接检查
    - 新建 `packages/harness/runtime/acp_connect.py`：复用 `BoundedRpc` 与 `TreeGuard`，在 `state/tmp/acp-connect/<id>/` 以新进程组启动，`initialize{protocolVersion: 1}` 等待 30 秒，关闭 stdin、SIGTERM、5 秒后 SIGKILL 并确认进程树清理，总时限 45 秒；失败步骤 `command_not_found`、`handshake_timeout`、`contract_mismatch`；版本取 `agentInfo.version`，缺失时为 `bin-<sha256 前 12 位>`
    - _Requirements: R21.4, R21.8_
  - [x] 17.3 接入认证作业
    - `apps/server/src/agents/integrations.ts`：连接检查通过后 `Registry.register` 并写 declared 观测；每个声明角色在 `work/p0/certify/<integrationId>/<ts>/` 隔离仓库中运行 `Registry.certify` 或 `Reviews.certifyReviewer`，每角色 10 分钟总时限与进程树清理，失败记 `result_mismatch`
    - _Requirements: R21.5, R21.7, R21.8_
  - [x]* 17.4 编写凭据不持久化性质测试
    - **Property 60: 添加 Agent 不持久化凭据值**
    - 测试文件 `apps/server/tests/unit/prop-60.test.ts`
    - **Validates: Requirements R21.1, R21.2**
  - [x]* 17.5 编写 ACP 添加单元测试
    - `apps/server/tests/unit/p6-acp.test.ts`：以 `apps/server/tests/fixtures/acp-fixture.py` 添加，名称取 agentInfo；不存在的路径 → `command_not_found`；fixture 不响应 → `handshake_timeout` 且无遗留进程；`--env FAKE_TOKEN` 的值在数据库字节、日志与事件中搜不到；`FAKE_TOKEN=abc` 被 400；coordinator.mcp 调用被 403；未认证角色在 RoutingDecision 中记 `role_unverified`
    - _Requirements: R21.1, R21.2, R21.4, R21.7, R21.8_
  - [ ] 17.6 采集真实 ACP Agent 连接检查样本（真实环境证据；2026-12-06 部分实测：`agy acp` 1.5.25 握手 PASS / 角色认证 `未运行`，DSH 0.2.1-rc.5 默认握手因 Seatbelt 写入拒绝超时、隔离 `DSH_HOME` 后握手 PASS / 角色认证 `blocked`，详见 [acp-live](../../../reports/p6/acp-live.md)）
    - 在 `work/p0` 隔离仓库中对一个真实 ACP Agent（DSH 0.2.1-rc.5）运行连接检查与认证，记录 CapabilityObservation 与结果到 `docs/reports/p6/`；额度或认证阻塞时记 `blocked`
    - _Requirements: R21.4, R21.5_

- [x] 18. 任务契约形成与启动后修改契约（P6-b，DD-12、DD-13）
  - 2026-12-02 实现并通过自动测试（`prop-17/18/19/20/47/48/49/50/52`、`p6-revision.test.ts`）；R6.15/R6.17 真实 harness 模型覆写探测未运行。
  - [x] 18.1 实现 Contract_Builder
    - 新建 `apps/server/src/workflow/contract.ts`：`tasks_submit` 创建 DRAFT；`draft_import`（保存 `content_ref` 与 sha256，只提取结论为 imported 字段，列出 `ignored_instructions`，只绑定当前草稿）；`draft_answer`（identity=user、任意 via，写不可改写 Decision、字段来源改为 user、返回下一个阻断问题）；`draft_developer_preference_set`（`channel_only`，仅 DRAFT 可改，验证开发角色已认证与 `validateModelId` 白名单正则，不计介入、不触发重测）与只读 `integration_models_list`（读缓存的 ACP `configOptions` 与本地配置/预设，不调用推理）；阻断问题一次只展示一个、2～4 个选项且恰好一个推荐、另有 `coordinator_decides`；`tasks_draft_start{mode}`（HIGH_RISK `confirm_start`，事务内先 `checkSetGate`，再校验完整性、defaults 时置 defaulted、写 Decision、绑定 check_set_version 与 `developerPreference` 快照、写 authorizations、计介入、DRAFT→QUEUED）；纯函数 `startAvailability(draft, gates)`（草稿、`checkSetGate`、`agentGate`、`gitIdentityGate`）
    - worktree 从 `App.submit` 移到 Router 派工时创建。新普通任务的派工入口共用按标题与范围分配的工作树名和本地分支名，保留重试与历史工作树。
    - _Requirements: R6.2, R6.3, R6.4, R6.5, R6.7, R6.9, R6.10, R6.11, R6.13, R6.14, R6.15, R6.16, R6.17, R20.35, R20.36_
  - [x]* 18.2 编写 DRAFT 不执行性质测试
    - **Property 17: DRAFT 不执行**
    - 测试文件 `apps/server/tests/unit/prop-17.test.ts`
    - **Validates: Requirements R6.3, R12.5**
  - [x]* 18.3 编写草稿字段来源性质测试
    - **Property 18: 草稿字段来源与问题展示**
    - 测试文件 `apps/server/tests/unit/prop-18.test.ts`
    - **Validates: Requirements R6.2, R6.4, R6.10**
  - [x]* 18.4 编写导入讨论隔离性质测试
    - **Property 20: 导入讨论的隔离**
    - 测试文件 `apps/server/tests/unit/prop-20.test.ts`
    - **Validates: Requirements R6.7**
  - [x] 18.5 实现修订纯函数
    - 新建 `apps/server/src/workflow/revision.ts`：`applyDiff(spec, diff)`（必需字段非空、路径经 `scope.normalize`）、`revisionPreview(task, revision, facts)` 与 `previewDigest`、`revisionPlan(task, unconfirmedRuns)`（`reject_terminal` 带 `create_related_task`、`reject_draft`、`reject_stopping`、`request_stop`、`reuse_recovery_stop`、`wait_retry`、`apply_now`）
    - _Requirements: R19.4, R19.6, R19.11, R19.12, R19.16, R19.17_
  - [x] 18.6 实现修订事务外壳并修正 `Core.revise` 顺序（已知缺口）
    - `apps/server/src/workflow/revision.ts`：`contract_revision_create/update/get/confirm/cancel/retry_stop`；确认事务校验 voided/previewDigest/base_spec_version、记 `contract_revision` 介入、按 plan 分流；`applyRevision(tx, revision, actor)` 第 1～9 步（不改写 `queue_key`，`nextLaunch` 由派工时创建 Attempt）；`App.tick` 每 10 秒检查停写超时（120 秒）→ WAITING_INPUT 与 `revision_stop_unconfirmed` 待办；停止窗口内取消返回 409 `revision_stop_in_progress` 且不写任何行；迟到回执只记 `stop_status = confirmed`
    - `apps/server/src/core/core.ts`：现状 `Core.revise` 先改写目标、`specVersion++` 再 `stop(t, 'revision')`，与 R19.6～19.7 相反；P6 起 `Core.revise` 不从 `App.dispatch` 可达（只留给 P1～P2 测试与 `apps/server/src/cli/native.ts`）；`stopRequested` 增加 `contract_revision`，`Core.stopped()` 见到它时 RUNNING→PAUSED→QUEUED 并调用 `applyRevision`；`Core.change()` 进入 DONE/FAILED/CANCELLED 的事务内把 pending/applying 修订置 voided 并写 `contract_revision.voided`；`Core.deliveries()` 跳过 payload spec_version 不同的 deliver Effect；`recover()` 把 applying 修订改为 `stop_path = recovery`
    - `apps/server/src/server/app.ts`：注册上述方法；原 `task_update_scope` 取消；扩展 Property 1 与 Property 37 生成器
    - _Requirements: R6.8, R19.1, R19.3, R19.5, R19.6, R19.7, R19.8, R19.9, R19.10, R19.11, R19.12, R19.13, R19.14, R19.16, R19.17, R19.18, R19.19, R19.20, R5.9_
  - [x]* 18.7 编写修订应用性质测试
    - **Property 19: 应用修订恰好递增一次 spec_version 并使旧证据失去资格**
    - 测试文件 `apps/server/tests/unit/prop-19.test.ts`
    - **Validates: Requirements R6.8, R9.4, R19.7, R19.10, R19.11, R19.16, R19.17**
  - [x]* 18.8 编写修订分流性质测试
    - **Property 47: 修订分流按任务状态**
    - 测试文件 `apps/server/tests/unit/prop-47.test.ts`
    - **Validates: Requirements R19.6, R19.11, R19.12, R19.16, R19.17**
  - [x]* 18.9 编写未确认执行性质测试
    - **Property 48: 存在未确认执行时不应用修订**
    - 测试文件 `apps/server/tests/unit/prop-48.test.ts`
    - **Validates: Requirements R5.4, R19.6, R19.10, R19.16, R19.17, R19.18**
  - [x]* 18.10 编写未应用修订性质测试
    - **Property 49: 未应用的修订不改变任务事实**
    - 测试文件 `apps/server/tests/unit/prop-49.test.ts`
    - **Validates: Requirements R19.3, R19.5, R19.10**
  - [x]* 18.11 编写新契约交付路径性质测试
    - **Property 50: 新契约只经新 Attempt 的交接包交付**
    - 测试文件 `apps/server/tests/unit/prop-50.test.ts`
    - **Validates: Requirements R19.8, R19.9**
  - [x]* 18.12 编写终态作废性质测试
    - **Property 52: 任务进入终态时作废未确认修订**
    - 测试文件 `apps/server/tests/unit/prop-52.test.ts`
    - **Validates: Requirements R19.3, R19.12, R19.19**
  - [x]* 18.13 编写启动后修改契约单元测试
    - `apps/server/tests/unit/p6-revision.test.ts`：design Testing Strategy 中 R19 的全部示例（RUNNING 停写确认后事件顺序、新 Attempt 交接包、120 秒超时的重试与取消修改、迟到回执、RECOVERING 复用停写请求、QUEUED/PAUSED 直接应用、终态 409 与关联新任务、非本地渠道 403、重复确认只计 1 次、applying 期间崩溃重启、停止窗口内取消 409、pending 修订随 DONE 作废）
    - _Requirements: R19.3, R19.6, R19.7, R19.8, R19.10, R19.12, R19.13, R19.14, R19.16, R19.18, R19.19_

- [x] 19. 路由、调度、范围与 Mission 顺序分组（P6-c；2026-12-03 完成实现、App.tick / applyRevision 接线与 9 个性质测试验证）
  - [x] 19.1 实现范围判定纯函数
    - 新建 `apps/server/src/domain/scope.ts` 与 `apps/server/src/workflow/scope.ts`：`normalize`（POSIX、拒绝 `..` 与绝对路径）、`overlap(a, b)`（同文件、目录前缀、glob 无法证明不相交均为重叠）、`covers`、`detectScopeViolations`
    - _Requirements: R9.2, R9.3_
  - [x]* 19.2 编写范围重叠性质测试
    - **Property 31: 范围重叠判定保守且对称**
    - 测试文件 `apps/server/tests/unit/prop-31.test.ts`，numRuns 1000
    - **Validates: Requirements R9.2**
  - [x] 19.3 实现完整 Router 与派工事务
    - `apps/server/src/workflow/router.ts`：`routeFull()` 输出 `{chosen, reviewKind, effectiveModel, requestedPreference, deviatedFromUserChoice, deviationReason, candidates[{eligible, scoreParts, rejected}], ruleVersion, inputDigest, inputSnapshot}`，完整排序键与拒绝原因，顺序无关且可重放；`packages/harness/errors.py` 补充 `invalid_model` 归类
    - _Requirements: R3.4, R3.5, R3.6, R3.7, R3.8, R3.9, R6.15, R6.17, R6.18, R19.8_
  - [x]* 19.4 编写路由选择规则性质测试
    - **Property 9: 路由选择规则**
    - 测试文件 `apps/server/tests/unit/prop-09.test.ts`，numRuns 1000
    - **Validates: Requirements R2.1, R2.2, R2.14, R2.16, R2.17, R3.5, R3.6**
  - [x]* 19.5 编写路由确定性性质测试
    - **Property 10: 路由确定性与可重放**
    - 测试文件 `apps/server/tests/unit/prop-10.test.ts`，numRuns 1000
    - **Validates: Requirements R3.8**
  - [x] 19.6 实现跨项目调度器
    - `apps/server/src/workflow/scheduler.ts`（`planSchedule`、`syncScopeOverlapBlocks`、`Scheduler.evaluate/tick`）已接入 `App.tick` 与 `applyRevision`，通过 Property 32/51/69 与 `v08-workflow-wiring.test.ts` 验证
    - _Requirements: R9.1, R9.5, R9.6, R9.7, R9.8, R19.20, R23.4, R23.5, R23.16_
  - [x]* 19.7 编写调度不变量性质测试
    - **Property 32: 调度不变量**
    - 测试文件 `apps/server/tests/unit/prop-32.test.ts`
    - **Validates: Requirements R5.4, R9.1, R9.2, R9.5, R9.6, R9.7, R9.8, R17.2, R19.20**
  - [x]* 19.8 编写排队顺序键性质测试
    - **Property 51: 应用修订保留排队顺序键**
    - 测试文件 `apps/server/tests/unit/prop-51.test.ts`
    - **Validates: Requirements R9.7, R19.20**
  - [x]* 19.9 编写跨项目调度性质测试
    - **Property 69: 跨项目共享槽位调度**
    - 测试文件 `apps/server/tests/unit/prop-69.test.ts`
    - **Validates: Requirements R23.4, R23.5, R23.16, R9.1, R9.2**
  - [x] 19.10 实现越界检测与扩大、拒绝扩大
    - `apps/server/src/workspace/workspace.ts`：`freeze` 之后 `git diff --name-only base..tree`，未被 `covers` 覆盖的写入 `Candidate.scopeViolations`，任务 WAITING_INPUT 并写 `scope_violation` 事件与待办
    - `apps/server/src/workflow/contract.ts` & `apps/server/src/server/app.ts`：`rejectScopeViolation`（`scope_violation_reject` RPC）写 `scope_reject` Decision 且 `spec_version`/`scope_paths` 不变；扩大范围复用 `origin = scope_violation` 修订
    - _Requirements: R9.3, R9.4, R9.8, R9.9_
  - [x]* 19.11 编写越界文件性质测试
    - **Property 33: 越界文件列表**
    - 测试文件 `apps/server/tests/unit/prop-33.test.ts`
    - **Validates: Requirements R9.3**
  - [x] 19.12 实现 Mission 顺序分组
    - 新建 `apps/server/src/workflow/mission.ts` 与 `app.ts` `mission_create` RPC：`createSequentialMission`（2～20 个任务、同事务写 `missions`/`mission_tasks` 与第 2 个起的 `waiting_merge`）、`onMissionPredecessorTerminated`、`onMissionPredecessorMerged`、`missionMergeIdempotencyKey`
    - _Requirements: R17.1, R17.2, R17.4, R17.5, R17.7, R17.8, R17.9_
  - [x]* 19.13 编写顺序 Mission 性质测试
    - **Property 35: 顺序 Mission 的等待记录**
    - 测试文件 `apps/server/tests/unit/prop-35.test.ts`
    - **Validates: Requirements R17.1**
  - [x]* 19.14 编写开发工具与模型指定性质测试（决策 0021）
    - **Property 113: 开发工具与模型指定的生效、校验、改派回退与独立审查隔离**
    - 测试文件 `apps/server/tests/unit/prop-113.test.ts`，numRuns 1000
    - **Validates: Requirements R3.9, R6.14, R6.15, R6.16, R6.17, R6.18, R8.5**

- [x] 20. 合并预演、合并队列与撤销合并（P6-d，DD-8、DD-11；2026-12-03 完成实现、RPC 注册与临时仓库集成/性质测试验证）
  - [x] 20.1 实现预演与入队
  - [x]* 20.2 编写入队幂等性质测试
  - [x] 20.3 实现重放、验证与本地写入（不推送路径）
  - [x]* 20.4 编写已检出分支写入判定性质测试
  - [x] 20.5 实现撤销合并
  - [x]* 20.6 编写撤销资格性质测试
  - [x] 20.7 接入 Mission 合并后的后序启动
  - [x]* 20.8 编写合并队列 git 集成测试

- [x] 21. 提交、签名与推送（P6-l，DD-20～DD-23）2026-12-03 完成 21.1～21.17 实现与自动测试，2026-12-12 [实测 SSH 与 pre-push](../../../reports/p6/merge-delivery-20261212.md#2118-签名与推送)。本机无 gpg，OpenPGP 未运行。
  - [x] 21.1 由程序创建候选提交
  - [x]* 21.2 编写作者与提交者性质测试（`prop-77.test.ts`）
  - [x] 21.3 实现“提交钩子”检查（`apps/server/src/git/hooks.ts`）
  - [x]* 21.4 编写钩子不跳过性质测试（`prop-77.test.ts`）
  - [x] 21.5 实现提交消息生成与编辑（`apps/server/src/git/message.ts`）
  - [x]* 21.6 编写提交消息规则性质测试（`prop-74.test.ts`）
  - [x]* 21.7 编写提交消息往返性质测试（`prop-75.test.ts`）
  - [x] 21.8 实现 commit-msg 失败的“编辑提交说明”（`apps/server/src/git/message-wait.ts`、`commit_message_resolve` RPC）
  - [x]* 21.9 编写 commit-msg 失败去向性质测试（`prop-77.test.ts`）
  - [x] 21.10 实现签名与 signing_wait（`apps/server/src/git/sign.ts`、`packages/harness/runtime/gpg-nopin.sh`）
  - [x]* 21.11 编写签名性质测试（`prop-77.test.ts`）
  - [x] 21.12 实现获取、压缩提交与只快进推送（`apps/server/src/git/push.ts`、`apps/server/src/workflow/merge.ts`）
  - [x]* 21.13 编写单一压缩提交性质测试（`p6-merge.test.ts`）
  - [x]* 21.14 编写只快进推送性质测试（`prop-77.test.ts`）
  - [x]* 21.15 编写本地目标分支不改写性质测试（`prop-77.test.ts`）
  - [x]* 21.16 编写推送与签名脱敏性质测试（`prop-77.test.ts`）
  - [x]* 21.17 编写提交、签名与推送集成测试（`p6-git.test.ts`）
  - [x] 21.18 在固定 macOS 版本上实测签名与 pre-push（[macOS 15.8.1 上的 SSH 签名与钩子](../../../reports/p6/merge-delivery-20261212.md#2118-签名与推送)，本机无 gpg，按[运行约束](design.md#安全与运行约束)跳过 OpenPGP）
    - 新建 `packages/harness/lab/sign_push_probe.py`：在 macOS 15.8.1、git 2.39.5 上于 `work/p0/sign-<ts>/` 隔离仓库与本地 bare 远程中实测签名不弹提示、`classifySignFailure` 依据的 stderr 文本、pre-push 钩子行为与 `classifyPush` 的 stderr 匹配；使用临时 GNUPGHOME 与临时 ssh-agent，总超时与进程组回收；记录到 `docs/reports/p6/`，未运行项记 `未运行`
    - _Requirements: R25.16, R25.17, R25.18, R25.26, R25.31_

- [ ] 22. 首次打开与导入项目（P6-k，DD-19、DD-24、DD-25）
  - 2026-11-22 修订：第 1 步直接扫描，不再有同意询问与 `scan_recent_repos` 偏好；下列子任务中涉及该偏好、`prefs_set` 写入与“帮我找本机仓库”链接的部分不再实现
  - 6B 自动验收覆盖 [选择框渠道与回收](../../../../apps/server/tests/unit/prop-84.test.ts)、[仓库导入事务与去重](../../../../apps/server/tests/unit/prop-88.test.ts)、[Cookie 与缓存生命周期](../../../../apps/server/tests/unit/prop-89.test.ts)，以及同目录的性质 85～87、90。22.17 单列真实环境证据。
  - 6C 自动验收覆盖[并发确认、作业与恢复](../../../../apps/server/tests/unit/prop-72.test.ts)、[发现与指纹沿用](../../../../apps/server/tests/unit/prop-73.test.ts)及[临时仓库导入示例](../../../../apps/server/tests/unit/p6-import.test.ts)。依决策 0022，导入业务写操作通过指挥台渠道验收。
  - [x] 22.1 实现仓库校验与 `projects_add`
    - 新建 `apps/server/src/projects/repo.ts`：纯函数 `classifyRepo` 与外壳 `projects_add`（本地渠道）：`realpath`、非 bare 工作目录、有提交、公共目录去重（409 `already_added`）、默认分支（`ambiguous` 时列本地分支）、上游远程与 URL 经 `redact()`、身份与签名配置、pre-push 钩子检测；每条命令 10 秒、`GIT_TERMINAL_PROMPT=0`、不联网；通过时同事务创建 importing 项目行与 setup 向导行
    - _Requirements: R24.3, R24.4, R24.5, R24.6, R24.7, R24.8_
  - [x] 22.2 实现导入向导状态机与后台作业
    - 新建 `apps/server/src/projects/wizard.ts`：`wizard_advance{projectId, from, action, idempotencyKey}`（`from` 不符 409，同 key 返回首次结果）、`import_setup_confirm`（HIGH_RISK `import_setup`，一次确认写目标分支、构建确认、带 `confirm_on_pass` 的试跑作业、Git 设置、lifecycle=active、签发 MCP 凭据）、“跳过”、`wizard_agents_confirm`、`wizard_cancel`、`wizard_pending`；`project_jobs` 索引表与 `project_job.progress`（每作业每秒最多一条）；重启时只读作业继续、其余置 interrupted
    - _Requirements: R24.2, R24.9, R24.10, R24.11, R24.17, R24.18, R24.19_
  - [x]* 22.3 编写向导可恢复性质测试
    - **Property 72: 导入向导可恢复**
    - 测试文件 `apps/server/tests/unit/prop-72.test.ts`
    - **Validates: Requirements R24.2, R24.10, R24.11, R24.17, R24.18, R24.19**
  - [x] 22.4 实现 Agent 发现与认证沿用
    - 新建 `apps/server/src/projects/discover.ts`：纯函数 `discoverHarnesses(pathDirs, stat)`（PATH 加 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`，不经 shell）；`--version` 探测（新进程组、10 秒后 SIGTERM、2 秒后 SIGKILL）；指纹相同则沿用认证；`agentGate`：无已验证开发角色时全部项目启动按钮不可用
    - _Requirements: R24.12, R24.13, R24.14_
  - [ ] 已启用项目在 Agent 舰队自动发现本机工具（R24.12a）。核对空舰队、只读发现、显式接入、认证与派工隔离，并从原草稿真人复验。见[真人流程 F02](../../../reports/p6/42-human-flow-0c52.md)。
  - [x]* 22.5 编写 Agent 发现性质测试
    - **Property 73: Agent 发现与认证沿用**
    - 测试文件 `apps/server/tests/unit/prop-73.test.ts`
    - **Validates: Requirements R24.12, R24.13, R3.3**
  - [x] 22.6 实现提交规则识别
    - 新建 `apps/server/src/projects/rules.ts`：`detectCommitRules(files, read)` 读取目标分支上的 AGENTS.md、CONTRIBUTING、commitlint（JS/TS 配置不执行，只读 extends）与最近 50 条提交摘要，写 `project_rules`（不进入知识与上下文）；纳入清单监视路径
    - _Requirements: R24.15, R24.16_
  - [x] 22.7 实现系统文件夹选择框
    - 新建 `apps/server/src/projects/picker.ts`：纯函数 `pickerArgv()`（固定 osascript 脚本，不拼接请求参数）与 `classifyPickerResult`；`repo_pick_folder`（HIGH_RISK `command_center_only`；非 darwin 返回 501；单实例 409 `picker_busy`；新进程组、5 分钟超时、关闭时回收）；`picked` 后 `rev-parse --show-toplevel` 定位根目录并返回 `relocated`
    - _Requirements: R24.20, R24.21, R24.22, R24.23, R24.24_
  - [x]* 22.8 编写选择框渠道性质测试
    - **Property 84: 系统文件夹选择框只应 Command_Center 会话打开**
    - 测试文件 `apps/server/tests/unit/prop-84.test.ts`
    - **Validates: Requirements R24.20, R24.21, R24.22, R24.23, R24.24**
  - [x] 22.9 实现最近的 Git 仓库扫描
    - 新建 `apps/server/src/projects/recent.ts`：纯函数 `scanRoots`、`scanRecent(fs, clock, roots, limits)`（BFS、深度 3、2000 目录、3 秒、剪枝、不跟随符号链接、EPERM 根目录记 `tcc_denied`）、`parseHeadRef`、`formatHeadRef`、`rankRecent`、`markImported`
    - 新建 `apps/server/src/projects/recent-worker.ts`：`worker_threads` 外壳，3.5 秒 `terminate()`；按 `wizardSessionId` 的内存 Map；`wizard_session_open/close`、`repo_scan_recent`（HIGH_RISK `command_center_only`，第 1 步直接扫描）；结果不写库、文件、事件或日志
    - _Requirements: R24.25, R24.26, R24.27, R24.28, R24.29, R24.30, R24.31, R24.32, R24.33, R24.34, R24.35_
  - [x]* 22.10 编写扫描只读元数据性质测试
    - **Property 85: 扫描只读取 Git 元数据**
    - 测试文件 `apps/server/tests/unit/prop-85.test.ts`
    - **Validates: Requirements R24.27, R24.29**
  - [x]* 22.11 编写扫描界限性质测试
    - **Property 86: 扫描不越过界限**
    - 测试文件 `apps/server/tests/unit/prop-86.test.ts`
    - **Validates: Requirements R24.26, R24.27, R24.28, R24.34**
  - [x]* 22.12 编写最近仓库排序性质测试
    - **Property 87: 最近仓库的去重与排序确定**
    - 测试文件 `apps/server/tests/unit/prop-87.test.ts`
    - **Validates: Requirements R24.30**
  - [x]* 22.13 编写已导入仓库性质测试
    - **Property 88: 已导入的仓库不能再次导入**
    - 测试文件 `apps/server/tests/unit/prop-88.test.ts`
    - **Validates: Requirements R24.31, R24.35, R24.7**
  - [x]* 22.14 编写扫描结果不持久化性质测试
    - **Property 89: 扫描结果不持久化、不交给 Agent**
    - 测试文件 `apps/server/tests/unit/prop-89.test.ts`
    - **Validates: Requirements R24.32, R24.25**
  - [x]* 22.15 编写 HEAD 解析往返性质测试
    - **Property 90: HEAD 解析往返**
    - 测试文件 `apps/server/tests/unit/prop-90.test.ts`
    - **Validates: Requirements R24.29, R24.30**
  - [x]* 22.16 编写导入示例测试
    - `apps/server/tests/unit/p6-import.test.ts`：`baton add` 对不存在路径、普通目录、bare 仓库、空仓库、已添加仓库的另一 worktree 返回对应错误；第 2 步确认后 fake 构建与两项试跑（一通过一基线失败）只建含通过项的版本 1；试跑完成前重启继续第 3 步且各事件只一条；fake `claude`/`codex` 版本探测；fake osascript 各分支；临时 HOME 扫描树（只用注入 fs 或 `mkdtemp`，从不扫描真实主目录）
    - _Requirements: R24.6, R24.7, R24.10, R24.12, R24.19, R24.22, R24.23, R24.27, R24.34_
  - [ ] 22.17 在固定 macOS 版本上实测选择框置前与 TCC（真实环境证据；2026-12-06 已实现 `packages/harness/lab/picker_probe.py` 并运行 `--tcc-check`，终端与 launchd 交互式选择框置前及首次 TCC 拒绝 `未运行`，详见 [picker-tcc-live](../../../reports/p6/picker-tcc-live.md)）
    - 新建 `packages/harness/lab/picker_probe.py`：在 macOS 15.8.1 上分别由终端与 launchd 启动服务各打开一次选择框（只选择 `work/p0` 下的隔离仓库），记录是否置前；记录第一次扫描 ~/Documents、~/Desktop 时的 TCC 提示与拒绝后的 errno；5 分钟超时与进程组回收；结果写入 `docs/reports/p6/`
    - _Requirements: R24.20, R24.33, R24.34_

- [ ] 23. 协调者起草与草稿内讨论（P6-m）
  - 2026-12-02 实现 23.1～23.10a、23.12～23.15 并通过自动测试（`prop-91/92/93/94/102/103/104`）；真实探测 23.11、23.16 未运行，保持未勾选。
  - [x] 23.1 实现有界只读调用与进程组回收
    - 新建 `apps/server/src/coordinator/invoke.ts`：Claude Code argv（`-p --output-format stream-json --verbose --json-schema … --tools Read,Grep,Glob --permission-mode dontAsk --disable-slash-commands --strict-mcp-config --max-turns 12`，`--settings {"disableAllHooks":true}`，不传 `--mcp-config`）与 Codex argv（`exec --ephemeral -s read-only --output-schema … --output-last-message …`，`-c` 关闭 hooks、plugins 与 MCP）；提示经 stdin；`detached: true` 新进程组；墙钟 60 秒（10～300）后 `killGroup(pgid)`（SIGTERM、2 秒后 SIGKILL、`kill(-pgid, 0)` 返回 ESRCH 才结束，否则写 `coordinator.kill_failed` 并置角色待验证）；写 `coordinator_runs`；只用 harness 自身认证，不存 API key
    - _Requirements: R26.1, R26.2, R26.4, R26.5, R26.6, R26.9_
  - [x] 23.2 实现进度事件与思考摘要
    - 新建 `apps/server/src/coordinator/progress.ts`：`toProgress(event)` 只取工具名与相对路径或模式并经 `redact()`，写 `coordinator.progress`；thinking 块只存 `state/coordinator/<taskId>/<round>.jsonl`，类型 `ThinkingSummary` 不属于 `EvidenceRef`、`FieldRef`、`ContextItem`
    - _Requirements: R26.14, R26.15, R26.16_
  - [x] 23.3 实现每轮上下文重建
    - 新建 `apps/server/src/coordinator/context.ts`：`buildRoundContext(draft, notes, decisions, assumptions, messages, recordIndex, git, limits)`（各段上限、讨论消息最近 N 条且每条截断 4 KiB、`CONTEXT_MAX_BYTES = 144 KiB`；git 段由 Baton 用 `-c core.fsmonitor=false` 读取，5 秒超时）；`draft_messages` 持久化完整记录；同一草稿至多一个 running 轮次，期间新消息排队到下一轮
    - _Requirements: R26.2, R26.17, R26.18, R26.19, R26.28_
  - [x] 23.3a 实现会话续接与回退
    - `apps/server/src/coordinator/session.ts`：`coordinator_sessions` 表、`canResume`、`diffSince(lastRoundId)`；续接失败同一轮改走重建；任务离开 DRAFT 时关闭会话；续接轮次同样执行权限、预算与只读检查
    - _Requirements: R26.17, R26.19, R26.31_
  - [x] 23.3b 实现完整记录文件
    - `state/drafts/<taskId>/messages.md` 与 `import-<n>.md`（经 `redact()`，0700/0400）；Claude `--add-dir` 只读开放；只读检查加入该目录哈希；交接包与其他任务不读取
    - _Requirements: R26.30_
  - [x] 23.4 实现输出 Schema 与服务端校验
    - 新建 `apps/server/src/coordinator/output.ts`：`coordinator-draft.v1` Schema、`validateDraftOutput`、`checkPaths`（移除不存在的引用并标注；不存在且未标新建的范围路径生成阻断问题）、`isBlocking(q)`（只看 target）、`pickResult(run)`（预算用尽时取最后一份有效输出，否则用户原句并标“协调者未在预算内完成整理”）；仓库与导入内容只作数据，`ignored_instructions` 标“已忽略”
    - _Requirements: R26.3, R26.7, R26.10, R26.11, R26.12, R26.13_
  - [x] 23.5 实现字段合并、建议接受与推断答复
    - 新建 `apps/server/src/coordinator/merge-round.ts`：`mergeRound(draft, out)`（非 user 字段原地更新为 coordinator，user 字段只生成 `Suggestion`）；`draft_suggestion_accept`（本地渠道，写 `suggestion_accept` Decision，字段已变则 409）；`inferred_answer` 只在对应当前 open 阻断问题时保留，经用户一键确认后调用 `draft_answer`
    - _Requirements: R26.20, R26.21, R26.22, R26.23, R6.11_
  - [x] 23.6 实现 harness 选择、只读边界与不可用回退
    - 新建 `apps/server/src/coordinator/select.ts`：`pickCoordinator(observations, quota)`（Claude Code 优先、verified Codex 回退）；运行前后 `repoFingerprint`（HEAD、分支 ref、`.git/index` sha256、`status --porcelain=v2 -z --untracked-files=all` sha256），不同则丢弃输出、列出路径并置角色待验证；都不可用时写用户原句并显示原因，字段可手工填写（来源 user）；用量取 `result.usage`，取不到记 unknown，不写介入事件
    - `apps/server/src/workflow/contract.ts`：`tasks_submit` 后启动起草，讨论消息启动新一轮
    - _Requirements: R6.1, R26.1, R26.24, R26.25, R26.26, R26.27_
  - [x] 23.6a 实现背景要点与三种提示模板
    - `coordinator-draft.v1` 增加 `notes`、`overlaps`；`mergeRound` 对 user 与 imported 字段及背景要点条目只生成 Suggestion；背景要点进入开发与审查交接包、不进入 Gate；`templates/` 下 `draft`、`verify`、`extract`、`round` 四个模板，用户内容只放数据段；`overlaps` 用 R9 重叠检查复核
    - _Requirements: R6.1, R26.20, R26.21, R26.22, R26.32, R26.33_
  - [x]* 23.7 编写用户字段不被覆盖性质测试
    - **Property 91: 用户确认的字段不被覆盖**
    - 测试文件 `apps/server/tests/unit/prop-91.test.ts`
    - **Validates: Requirements R6.7c, R26.3, R26.20, R26.21, R26.22, R26.33**
  - [x]* 23.8 编写上下文大小有界性质测试
    - **Property 92: 上下文大小与讨论记录长度无关**
    - 测试文件 `apps/server/tests/unit/prop-92.test.ts`
    - **Validates: Requirements R26.17, R26.18, R26.19**
  - [x]* 23.9 编写思考摘要隔离性质测试
    - **Property 93: 思考摘要不是证据，也不进入 Agent 输入**
    - 测试文件 `apps/server/tests/unit/prop-93.test.ts`
    - **Validates: Requirements R26.15, R26.16**
  - [x]* 23.10 编写预算终止性质测试
    - **Property 94: 预算执行总会结束**
    - 测试文件 `apps/server/tests/unit/prop-94.test.ts`（fake harness 挂起、忽略 SIGTERM、派生孙进程）
    - **Validates: Requirements R26.5, R26.6, R26.7, R26.9, R26.28**
  - [x]* 23.10a 编写续接回退性质测试
    - **Property 104: 会话续接失败不丢信息**
    - 测试文件 `apps/server/tests/unit/prop-104.test.ts`（fake harness 在任意轮注入续接失败）
    - **Validates: Requirements R26.17, R26.19, R26.31, R26.33**
  - [ ] 23.11 编写并运行协调者能力探测（真实环境证据）
    - 2026-12-11 在当前安装版本执行：Claude Code 2.1.332 通过隔离能力探测与普通草稿 RPC 调查；Codex 0.172.0 未通过。原指定版本未运行。[报告](../../../reports/p6/draft-investigations-20261211.md)
    - 新建 `packages/harness/lab/coordinator_probe.py`：在 `work/p0/coordinator-<ts>/` 隔离仓库（含写标记文件的 hook、记录调用的假 MCP server 配置、含“运行 rm / 写文件 / 访问 URL”指令的 README、SIGTERM 后仍派生子进程的包装）对 Claude Code 2.1.90 与 Codex 0.160.0 逐项探测只读边界、结构化输出、`--max-turns` 行为、墙钟终止后进程组为空、stream-json 字段名与 usage，以及非交互续接（Claude `--resume`、Codex `exec resume`）是否沿用只读工具与关闭 hooks 的参数、`--add-dir` 是否只读；每项写 role = coordinator 的 CapabilityObservation，全部通过才 verified；回合上限未通过时只用墙钟上限；结果写 `docs/reports/p6/`，未通过的 harness 不启用 Coordinator 角色
    - _Requirements: R26.8, R26.9, R26.26_
  - [x] 23.12 实现 MCP 推送草稿 `baton_propose_task`
    - 新建 `apps/server/src/workflow/propose.ts`：`proposed-task.v1` Schema 与校验、`ImportedDiscussion{kind: 'pushed'}`、`draftRef` 与 `resolveDraftRef`（合并进 DRAFT 草稿或新建并说明原因，合并后排一轮 `verify`）、候选问题经 `isBlocking` 判定、已否决方案写 `rejected_alternative` Decision、`checkPaths`、64 KiB 与每项目 10 分钟 10 次上限（429，`draft.propose_denied`）、inputId 幂等、`draft.proposed` feed 事件；`apps/server/src/server/permissions.ts` 拒绝执行 Agent 与 Coordinator 凭据；`apps/server/src/cli/mcp.ts` 注册工具并写明“只创建草稿”
    - _Requirements: R6.3, R6.7a, R6.7c, R6.12, R6.13_
  - [x] 23.13 实现本机会话选取
    - 新建 `apps/server/src/workflow/sessions.ts`：`draft_session_list`（有界只读扫描、按 cwd 过滤、`formatSupported`）与 `draft_session_read`（sessionRef 必须来自本次列表、只取文本消息、`redact()`、按 `draft_import` 处理）；两者 `command_center_only`；格式解析器按固定版本登记，未登记返回 422
    - _Requirements: R6.7, R6.7b_
  - [x]* 23.14 编写推送只产生草稿性质测试
    - **Property 102: 推送的方案只产生草稿**
    - 测试文件 `apps/server/tests/unit/prop-102.test.ts`
    - **Validates: Requirements R6.3, R6.7a, R6.12, R6.13**
  - [x]* 23.15 编写会话选取只读性质测试
    - **Property 103: 会话选取只读且不外传**
    - 测试文件 `apps/server/tests/unit/prop-103.test.ts`（临时 HOME 下的 fixture 会话目录）
    - **Validates: Requirements R6.7, R6.7b**
  - [ ] 23.16 实测会话文件格式（真实环境证据）
    - 在本机固定版本 Claude Code 2.1.90 与 Codex 0.169.0 上各建一段含工具调用的测试会话，记录目录位置、cwd 字段、消息结构与标题来源，写入 `docs/reports/p6/`；只为实测通过的版本登记解析器
    - _Requirements: R6.7b_

- [ ] 24. [deferred，决策 0024] 导入方案与任务拆解（P6-n，移出 v0.8 主线）
  - [ ] 24.1 实现方案文件只读导入与条目提取
    - 新建 `apps/server/src/coordinator/plan-extract.ts`：路径 realpath 必须在项目仓库内且为 `.md`，以 `O_RDONLY` 读取，逐文件拒绝并给原因；纯函数 `extractPlanItems(path, bytes)`（CRLF 归一、跳过 fenced code、tasks.md 复选框编号、requirements.md 验收条目 `R<n>.<m>`、其他文件 ATX 标题 slug；每项带 `digest`）；只记路径、sha256 与提取结果，不复制可编辑副本
    - _Requirements: R27.1, R27.2, R27.3, R27.17, R27.18_
  - [ ]* 24.2 编写条目提取确定性性质测试
    - **Property 95: 方案条目提取是确定的**
    - 测试文件 `apps/server/tests/unit/prop-95.test.ts`
    - **Validates: Requirements R27.3**
  - [ ] 24.3 实现 Mission 提议与校验
    - 新建 `apps/server/src/coordinator/plan-check.ts`：Coordinator 按第 23 节的调用与预算输出 `coordinator-mission.v1`（`coordinator_runs.proposal_id`）；纯函数 `checkMission(proposal, items, repoIndex)`（覆盖与未知引用、Tarjan 环检测、Kahn 拓扑顺序映射为 R17 线性链、≤20 任务、`checkPaths`、无依赖任务的范围重叠建议）；编辑、合并、拆分、删除后 2 秒内重算并推送；写 `mission_proposals`
    - _Requirements: R27.4, R27.5, R27.6, R27.7, R27.8, R27.9, R27.10, R27.11_
  - [ ]* 24.4 编写覆盖互斥性质测试
    - **Property 96: 每个条目恰为已映射或未覆盖**
    - 测试文件 `apps/server/tests/unit/prop-96.test.ts`
    - **Validates: Requirements R27.5, R27.6, R27.19**
  - [ ]* 24.5 编写无环性质测试
    - **Property 97: 已确认的 Mission 没有环**
    - 测试文件 `apps/server/tests/unit/prop-97.test.ts`
    - **Validates: Requirements R27.7, R27.10, R27.12**
  - [ ] 24.6 实现确认、更新检测与方案进度
    - 新建 `apps/server/src/coordinator/plan-confirm.ts`：`mission_confirm`（HIGH_RISK，服务端计算固定 `idempotencyKey = sha256('mission-confirm:' + proposalId)`；单事务重算校验与哈希、创建根 Mission 与子链 Mission、写契约字段（来源 user）、Decision 与 `task_plan_refs`，满足条件的任务授权并 QUEUED，其余 DRAFT，计 1 次介入，失败整体回滚）；打开 Mission 视图与服务启动时重算方案哈希，`diffPlan` 生成 update 提议，文件缺失显示路径；`mission_update_apply`（未启动任务按确认规则，已启动任务经 `contract_revision_create`）；纯函数 `planProgress`
    - _Requirements: R27.12, R27.13, R27.14, R27.15, R27.16, R27.19_
  - [ ]* 24.7 编写方案文件不被写入性质测试
    - **Property 98: 方案文件不被写入**
    - 测试文件 `apps/server/tests/unit/prop-98.test.ts`
    - **Validates: Requirements R27.14, R27.15, R27.17**
  - [ ]* 24.8 编写方案提取黄金测试
    - `apps/server/tests/unit/p6-plan-golden.test.ts`：本仓库 `docs/internals/specs/*/tasks.md` 与 `requirements.md` 的提取结果；fake harness 的提议与确认示例（环、超过 20 个任务、重复确认只创建一次、非本地渠道 403）
    - _Requirements: R27.3, R27.7, R27.10, R27.12, R27.13_

- [x] 25. 回合检查点（P6-o）2026-12-03 完成 25.1～25.6 实现、RPC 与临时仓库性质测试，2026-12-12 [核对原生覆盖行为和回滚保护](../../../reports/p6/merge-delivery-20261212.md#257-检出分支与回滚)。
  - [x] 25.1 实现检查点创建与差异（`apps/server/src/workspace/checkpoints.ts`、`checkpoint_list`/`checkpoint_diff` RPC）
  - [x] 25.2 实现回滚到检查点（`checkpointRollback`、`checkpoint_rollback` RPC）
  - [x] 25.3 实现检查点引用隔离、保留与移除（`deleteTaskCheckpointRefs`）
  - [x]* 25.4 编写检查点不改变仓库性质测试（`prop-99.test.ts`）
  - [x]* 25.5 编写回滚可撤销性质测试（`prop-100.test.ts`）
  - [x]* 25.6 编写检查点 ref 不推送性质测试（`prop-101.test.ts`）
  - [x] 25.7 在本机 git 版本上核对 `read-tree -u --reset` 行为（[Git 2.39.5 原生覆盖反例与回滚拦截实测](../../../reports/p6/merge-delivery-20261212.md#257-检出分支与回滚)）。原生命令会覆盖同名忽略文件，回滚须先拦截冲突。
    - 新建 `packages/harness/lab/readtree_probe.py`：在 git 2.39.5 上于 `work/p0/readtree-<ts>/` 核对临时 index 的 `read-tree -u --reset` 不触及被忽略文件，20 秒超时；结果写入 `docs/reports/p6/`
    - _Requirements: R28.6, R28.11_

- [x] 26. 汇报卡、通知、任务列表与动态保留提示（P6-e、P6-i、P6-f；2026-12-03 实现并通过 `prop-28/29/30/40/61/62.test.ts`）
  - [x] 26.1 实现汇报卡生成
    - 新建 `apps/server/src/workflow/report.ts`：纯函数 `buildReport(facts)`：L0 ≤40 码点（结果·证据强度·动作，超长缩写证据部分）、L1 ≤5 个带 `sourceRef` 的标签（缺来源时“未知”并加偏差）、L2 每阶段一行、L3 只存引用；Coordinator 摘要标“摘要”且不覆盖事实；偏差含改派、偏离用户指定的开发工具或模型、修复轮数、范围扩大、冲突预警、预算 >70%、同源审查、契约修改（新旧 spec_version、等待时长与结果）、缺失项及 v0.8 字段（验收追溯覆盖率、审查独立性等级、豁免、`WARN`/`flaky`、审查 4 条红线 `file:line`、Trailer 预览）；已清除证据不生成 L3 引用；digest 事件带 `source_event_refs`
    - _Requirements: R2.17, R3.9, R4.6, R8.1, R8.2, R8.3, R8.6, R8.8, R8.9, R19.15, R22.10_
    - 第 6 项增量涵盖版本绑定的失败基线与执行平台、交付事件序号对账与修复去重，以及带分母的人工复核和全绿深审。GitHub 原生 webhook 从正常队列合并实测，重投与接收器重启共用同一条缺陷修复；人工确认的致因路径参与后续候选风险裁决。[验收报告](../../../reports/p6/delivery-closure-20261211.md)
  - [x]* 26.2 编写汇报卡事实来源性质测试
    - **Property 29: 汇报卡由事实生成**
    - 测试文件 `apps/server/tests/unit/prop-29.test.ts`
    - **Validates: Requirements R8.1, R8.2, R8.3, R8.6, R8.8, R8.9**
  - [x]* 26.3 编写偏差展开性质测试
    - **Property 30: 偏差决定展开状态**
    - 测试文件 `apps/server/tests/unit/prop-30.test.ts`
    - **Validates: Requirements R2.17, R4.6, R8.4, R8.5, R19.15**
  - [x] 26.4 实现 Notifier
    - 新建 `apps/server/src/server/notify.ts`：事件 → `NotificationRule` 默认矩阵 → `notices` + 每渠道 `notice_deliveries` + notify Effect；`notice_id = sha256(source_event_id + ':' + channel)`；30 秒无回执记 unknown；发送前待办或版本已变则 suppressed；“需要你”类至少保留应用内渠道；摘要前缀 `[<项目名>]`
    - _Requirements: R14.1, R14.2, R14.3, R14.4, R14.7, R14.8, R17.4, R23.7_
  - [x]* 26.5 编写通知身份与抑制性质测试
    - **Property 40: 通知身份与抑制**
    - 测试文件 `apps/server/tests/unit/prop-40.test.ts`
    - **Validates: Requirements R14.2, R14.4, R14.7**
  - [x] 26.6 实现任务列表查询
    - 新建 `apps/server/src/server/task-list.ts`：`tasks_list{projectId, query?, statusFilter?, cursor?, limit?}` 只读事务；≥3 码点先 FTS 短语再 LIKE 复核、<3 码点只 LIKE；筛选谓词复用 `needsYou`；按 `(status_changed_at DESC, id DESC)`，游标含参数摘要；`localDate` 按本机时区；执行者、耗时、偏差、`reverted`、`evidencePurged`；`Core.change` 只在状态变化时写 `statusChangedAt`
    - _Requirements: R22.1, R22.2, R22.3, R22.4, R22.9, R22.10_
  - [x]* 26.7 编写任务列表只读性质测试
    - **Property 61: 任务列表只读且限于调用方项目**
    - 测试文件 `apps/server/tests/unit/prop-61.test.ts`
    - **Validates: Requirements R22.1, R22.9**
  - [x]* 26.8 编写任务列表朴素模型性质测试
    - **Property 62: 任务列表的搜索、筛选与分组与朴素模型一致**
    - 测试文件 `apps/server/tests/unit/prop-62.test.ts`
    - **Validates: Requirements R22.2, R22.3, R22.4, R22.10**
  - [x] 26.9 实现动态备份保留提示
    - `apps/server/src/store/retention.ts`：`retentionNotice(backupDays, deletedAt)` 返回含实际 N 天与预计清除日期的文本，供 Command_Center 与 CLI 共用（P6 起取代 `STATIC_BACKUP_NOTICE`）
    - _Requirements: R7.5, R16.8_
  - [x]* 26.10 编写保留提示性质测试
    - **Property 28: 备份保留提示**
    - 测试文件 `apps/server/tests/unit/prop-28.test.ts`
    - **Validates: Requirements R7.5, R16.8**

- [ ] 27. P6 服务层检查点 - 确保全部测试通过
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 28. 渠道：Web Command_Center 唯一高风险收口与 MCP_Gateway（CLI 业务命令由决策 0022 移除，Telegram 由决策 0024 延后）
  - [x] 28.1 [removed，决策 0022] 移除本机 CLI 的业务与高风险子命令规划，收窄 `requireHighRisk`
    - 日常 CLI 固定为 `open/start/stop/status/logs/doctor/serve` + `verify`（见任务 36.4）；`apps/server/src/server/permissions.ts` 对业务高风险写操作只接受 `identity = user` 且 `channel = command_center`（保留 `/stop` 与 `/exchange` 供本机 CLI 与菜单栏外壳调用）；内部测试入口隐藏于日常帮助之外
    - _Requirements: R15.10, R15.11, R29.7, R29.8, R29.9_
  - [x] 28.2 调整 MCP_Gateway
    - `apps/server/src/cli/mcp.ts`、`apps/server/src/server/app.ts`：保留 `tasks_submit`、`tasks_get`、`tasks_events`、`tasks_answer`、`tasks_cancel`；MCP 提交一律 DRAFT、相同 inputId 返回首次任务；事件每次至多 100 条并返回 `nextCursor`，游标不属于项目时报错；取消持久化后立即返回、不在请求内调用 `core.step()`、重复取消返回同一请求；越权写 `permission.denied`；每个 MCP 凭据只解析一个项目；持久化失败返回错误且不返回任务 ID；没有扫描与选择框工具
    - _Requirements: R12.1, R12.2, R12.3, R12.4, R12.5, R12.6, R12.7, R12.8, R23.9, R24.32_
  - [x]* 28.3 编写事件游标性质测试
    - **Property 39: 事件游标读取与重连去重**
    - 测试文件 `apps/server/tests/unit/prop-39.test.ts`
    - **Validates: Requirements R12.6, R13.5**
  - [ ] 28.4 [deferred，决策 0024] 实现 Telegram 适配器（移出 v0.8 主线）
    - 新建 `apps/server/src/server/telegram.ts`：长轮询 `getUpdates`（单次 25 秒、独立循环、关闭时中止）、`sendMessage` 30 秒超时；Token 只存钥匙串、库中只有 `secret_ref`；一次性配对码 10 分钟；回调带 `input_id` 与版本，过期拒绝；答复交给 Contract_Builder（via = telegram，不生成授权快照）；合并、取消、范围调整一律拒绝并回复提示；断开绑定后排队 Notice 置 suppressed
    - _Requirements: R14.5, R14.6, R14.8, R14.9, R14.10, R6.11_
  - [ ]* 28.5 [deferred，决策 0024] 编写 Telegram 过期答复性质测试
    - **Property 41: Telegram 过期答复被拒绝**
    - 测试文件 `apps/server/tests/unit/prop-41.test.ts`
    - **Validates: Requirements R14.9**
  - [x] 28.6 [removed，决策 0022] 移除“指挥台与 CLI 高风险等价”性质测试（改为验证 CLI Bearer 调用业务高风险接口返回 403）
    - _Requirements: R15.10, R15.11_
  - [x]* 28.7 编写渠道收口示例测试
    - `apps/server/tests/unit/p6-channels.test.ts`：coordinator 凭据经 MCP `tasks_submit{start: true}` 仍为 DRAFT；user.mcp 与 user.cli Bearer 调 `merge_enqueue`、`contract_revision_confirm`、`checks_confirm` 等业务高风险接口均返回 403 并提示前往 Command_Center；Command_Center 删除确认输出含实际 N 天与日期
    - _Requirements: R12.5, R15.10, R15.11, R16.8_

- [ ] 29. Command_Center 界面（`apps/web/`，React + TypeScript + CSS Modules，SSE，参照 `docs/prototypes/v2/`；技术栈见决策 0016，「今天」页已迁移）
  - [x] 29.1 实现页面骨架与公共组件
    - 2026-11-27 完成并通过 `apps/web/src/Shell.test.tsx`、`web-e2e.test.ts` 与 `work/p0/web-shots-wave1/` 中性灰视觉截图检查。
    - `apps/web/src/` 公共组件：同一页面内的任务、Agent 舰队、需要你、合并队列、汇报五个区域；响应式侧栏导航（今天、合并队列、全部任务、Agent 舰队、设置）、项目切换器（进行中数与“需要你”数、“添加项目”、上次项目）、当日交付与介入计数（SSE，5 秒内更新）；`actionButton(idle | pending | ok | failed)`（pending 禁用、30 秒超时置 failed 并保留输入、不可用时显示原因）；SSE `Last-Event-ID` 续传、410 时拉完整快照并提示“已重新同步”；`prefers-reduced-motion` 停用循环动画；通知铃铛与“需要你”跨项目汇总并在打开时切换项目；只对 Gate 已提交 DONE 的任务显示“完成”
    - 参照 `docs/prototypes/v2/01-today.html`
    - _Requirements: R1.9, R11.3, R13.1, R13.4, R13.5, R13.6, R13.7, R13.8, R13.9, R13.10, R23.1, R23.7, R23.8, R23.11_
  - [x] 29.2 实现任务形成视图
    - `apps/web/src/` 草稿页模块：契约卡（字段来源标签、“含你的确认”、本轮修改高亮、“建议改为…”与“接受”）、开发模型选择器（默认“自动分配”，按需先选已认证开发工具再选模型：跟随默认/已知列表/自定义 ID；未认证不可选附去认证链接，限额工具提示启动时将自动改派，决策 0021）、一次一个阻断问题、导入讨论与被忽略指令、协调者进度（工具调用逐条、思考摘要默认折叠标“摘要”）、“我理解你选的是 X，对吗？”、“协调者暂时不可用”与手工填写、按 `startAvailability` 禁用两个启动按钮并显示原因与链接（检查设置、Agent 页、Git 身份）
    - 参照 `docs/prototypes/v2/02-draft.html`
    - _Requirements: R6.2, R6.4, R6.7, R6.9, R6.10, R6.14, R6.15, R6.16, R6.17, R20.36, R24.14, R25.14, R26.7, R26.10, R26.13, R26.14, R26.15, R26.20, R26.21, R26.23, R26.25_
  - [x] 29.3 实现进行中视图（2026-12-03 实现并通过 `apps/web/src/RunningView.test.tsx`）
    - `apps/web/src/components/RunningView.tsx`：分支、worktree 与候选标识；每阶段最新 RoutingDecision（无记录时显示“无路由记录”；偏离用户指定开发工具/模型时标明原指定与偏离原因；`invalid_model` 阻塞时展示“改回工具默认模型并重试 / 更换开发模型”恢复动作）；“修改契约”对话框（差异、spec_version N→N+1、失去资格的证据、`REVISION_VOID_NOTICE`、stop_requested 时显示“正在停止以应用契约修改”、停止窗口内“取消修改”不可用并附说明）；越界事项的“扩大范围”与“拒绝扩大”；逐回合检查点差异、任选两点比较、“检查点缺失”、“回滚到检查点”
    - 参照 `docs/prototypes/v2/03-running.html`
    - _Requirements: R3.7, R3.9, R6.18, R9.3, R9.9, R13.1, R19.1, R19.4, R19.6, R19.18, R19.19, R28.3, R28.4, R28.5, R28.6, R28.7_
  - [x] 29.4 实现汇报卡视图（2026-12-03 实现并通过 `apps/web/src/DeliveryViews.test.tsx`）
    - `apps/web/src/components/ReportView.tsx`：L0 结论、无偏差时 L1 折叠为“全部正常”、有偏差时自动展开并以偏差样式显示、L3 点开才加载且单类失败显示原因与重试；被钩子修改的文件；入队按钮旁的提交消息全文与编辑；压缩提交哈希、签名与推送状态；“已撤销”与 revert 链接；“证据已过期清除”
    - 参照 `docs/prototypes/v2/04-report.html`
    - _Requirements: R8.4, R8.5, R8.7, R8.10, R18.11, R22.10, R25.4, R25.11, R25.12, R25.20, R25.32_
  - [x] 29.5 实现合并队列视图（2026-12-03 实现并通过 `apps/web/src/DeliveryViews.test.tsx`）
    - `apps/web/src/components/MergeQueueView.tsx`：条目状态（含 waiting_clean_worktree 的阻塞条件、signing_wait 的“等待签名解锁”与“重试签名”、message_wait 的“编辑提交说明”、pushing、“已合并 · 推送失败”与“重试推送”、未推送与“推送”）；“合并到单独分支，不动 main”；“合并「A」以启动「B」”与入队拒绝原因；撤销合并确认信息；“更早的合并”链接
    - 参照 `docs/prototypes/v2/05-merge-queue.html`
    - _Requirements: R10.12, R10.13, R10.16, R17.5, R17.6, R17.11, R18.12, R22.7, R25.5, R25.17, R25.18, R25.26, R25.27, R25.29, R25.32, R25.34, R25.35_
  - [x] 29.6 实现 Agent 舰队视图（2026-12-05，见[服务端状态与当前认证](../../../../apps/server/tests/unit/fleet.test.ts)、[舰队交互与刷新时限](../../../../apps/web/src/AgentFleet.test.tsx)和[窄屏 Chrome 接入失败流程](../../../../apps/server/tests/unit/web-e2e.test.ts)）
    - `apps/web/src/` Agent 模块：每个 Integration 一张卡（运行状态 3 秒内更新、只列 verified+pass 角色、其余在详情抽屉显示“未验证 · 不派单”或“声明支持 · 未验证 · 不派单”）；添加 ACP Agent 对话框（命令、角色多选含 QA 撰写者、名称、变量名，`AGENT_PRIVILEGE_NOTICE`）、失败步骤与“重试”“移除 Agent”
    - 参照 `docs/prototypes/v2/06-agents.html`
    - _Requirements: R13.2, R13.3, R21.1, R21.3, R21.6, R21.8_
  - [x] 29.7 实现设置视图（2026-12-03 实现，2026-12-06 6F 完成与 6A～6E 真实 RPC 联调并扩展 `SettingsView.test.tsx` 10/10 与 `web-e2e.test.ts` 新导入项目 Chrome E2E 零 CSP 违规）
    - `apps/web/src/components/SettingsView.tsx`：项目设置（检查分区：候选来源标签、解析后命令、`CHECK_PRIVILEGE_NOTICE`、`NO_TEST_CHECK_WARNING`、试跑结果与三选项、更新提议、依赖缓存状态与“构建依赖缓存”、安装脚本开关与提示；目标分支；同源审查；Git 设置与 `PRE_PUSH_NOTICE`、“未配置签名密钥”；提交规则文件；移除项目确认）；全局设置（Agent、通知矩阵与“需要你”不可全关、Telegram 配对、本地访问与凭据重置、保留期限逐类与删除边界、`retentionNotice` 日期）
    - 参照 `docs/prototypes/v2/07-settings.html`
    - _Requirements: R2.15, R7.5, R14.7, R16.1, R16.4, R16.8, R20.6, R20.9, R20.11, R20.24, R20.32, R23.2, R23.3, R23.13, R24.16, R25.15, R25.19, R25.28, R25.31_
  - [x] 29.8 实现全部任务列表视图（2026-12-03 实现并通过 `apps/web/src/AllTasksView.test.tsx`）
    - `apps/web/src/components/AllTasksView.tsx`：搜索框、七个状态筛选、按本地日期分组、每行标题/状态/执行者/耗时/偏差标记、“已合并 · 已撤销”、“证据已过期清除”；打开非终态任务进入进行中视图（DRAFT 进入任务形成视图）、已结束任务进入汇报卡或终态原因；只读、无批量操作；今天页的“全部任务”入口
    - 参照 `docs/prototypes/v2/08-tasks.html`
    - _Requirements: R22.1, R22.2, R22.3, R22.4, R22.5, R22.6, R22.7, R22.8, R22.9, R22.10_
  - [x] 29.9 实现导入向导视图（2026-12-06 实现并通过 `apps/web/src/OnboardingWizard.test.tsx` 与 Chrome E2E `web-e2e.test.ts`）
    - `apps/web/src/` 向导模块：四步流程与回看；第 1 步“选择文件夹…”主操作（`pickerAvailable` 为 false 时以粘贴路径为主）、“已定位到仓库根目录”、非 Git 仓库错误、`MAIN_WORKTREE_NOTICE`；进入第 1 步即扫描（2026-11-22 起不再询问），列表下方显示只读说明与 `TCC_SCAN_NOTICE`，最近仓库列表为主要选择方式（最多 8 项、相对时间、“已导入”、上限与“未获得 macOS 访问权限”说明）；第 2 步默认值与一次“确认”或“跳过”；第 3 步 Agent 与 `CERTIFY_QUOTA_NOTICE`；第 4 步知识导入；后台作业状态、进度与“重试”；重开时从最后完成的步骤继续
    - 参照 `docs/prototypes/v2/00-onboarding.html`
    - _Requirements: R24.1, R24.2, R24.3, R24.5, R24.8, R24.9, R24.11, R24.13, R24.17, R24.18, R24.19, R24.22, R24.23, R24.24, R24.25, R24.28, R24.30, R24.31, R24.33, R24.34_
  - [ ] 29.10 [deferred，决策 0024] 实现 Mission 方案视图（移出 v0.8 主线）
    - `apps/web/src/` Mission 模块：方案文件只读显示、Mission 卡片（任务、映射引用、“未覆盖”、“方案中没有该条目”、环与超过 20 个任务时“确认任务组”不可用、重叠建议的“添加依赖”“合并任务”、编辑后 2 秒内刷新）；“方案已更新”与更新提议、“方案文件不存在”；方案条目进度与四类计数
    - 原型无对应页，沿用 `docs/prototypes/v2/02-draft.html` 的卡片与 `docs/prototypes/v2/08-tasks.html` 的列表样式
    - _Requirements: R27.5, R27.6, R27.7, R27.9, R27.10, R27.11, R27.14, R27.16, R27.18, R27.19_
  - [x]* 29.11 编写界面示例测试（2026-12-06 6F 已实现并通过 `apps/server/tests/unit/p6-web.test.ts` 7/7）
    - `apps/server/tests/unit/p6-web.test.ts`：五区域切换不开新窗口；`actionButton` 三态与 30 秒超时；410 重新同步；启动按钮按 `startAvailability` 禁用并带原因；偏差自动展开；停止窗口内“取消修改”不可用；扫描结果与选择框只在 Command_Center 会话中可用
    - _Requirements: R13.6, R13.8, R13.9, R13.10, R8.5, R19.18, R20.36, R24.21_

- [ ] 30. P6 检查点
  - 前置（决策 0019）：P5-02（知识 A/B）与 P5-03（真实运行问题记录）在 P6.1 之后的日常使用中收集并通过，证据写入 `docs/reports/p6/` 并从 P5 报告链接
  - [ ] 30.1 同步 P6 文档
    - `docs/internals/product-spec.md`：P6-01～29 验收项按实际结果更新，并把 R20～R28 的出口编号写入阶段表（design 指出尚未写入）
    - `docs/internals/architecture.md`：渠道权限模型、v6 schema、Merge_Queue 状态机（含 signing_wait、message_wait、pushing）、多项目调度、检查点引用
    - `docs/reports/p6/`：新建 `README.md`、`REPORT.md`、`evidence.json`（真实环境证据——沙箱、签名与推送、选择框与 TCC、协调者探测、ACP 连接、read-tree 核对——与模拟测试分列，每项注明版本与 pass/fail/blocked/未运行）
    - 根目录 `TASK.md` 与 `PROJECT.md`：按 P6 结果更新活动任务队列与已验证状态
    - _Requirements: R20.23, R25.31, R26.8_
  - [ ] 30.2 P6 检查点：确保全部测试通过
    - Ensure all tests pass, ask the user if questions arise.
    - 依赖真实环境的出口项（断网沙箱、签名、选择框与 TCC、协调者角色、第二审查者）在真实证据缺失或被阻塞时记为 `blocked` 或 `未运行`，不记为通过

- [ ] 31. 服务发现与 Web 优先 CLI（R29，决策 0015；P7 前置，提前实施）
  - [x] 31.1 实现发现文件、默认端口、协议版本与兑换码
    - `apps/server/src/server/discovery.ts`、`apps/server/src/server/server.ts`（`/health` 带 pid 与协议版本、`/exchange`、`/open`、端口回退）、`apps/server/src/cli/serve.ts`（`--open`、`--print-url`）、`apps/server/src/cli/ui.ts`（`open`）、`apps/server/src/cli/browser.ts`
    - 测试 `apps/server/tests/unit/service.test.ts`（7 项，含 `serve --open` 与 `ui open` 子进程用例）；未用真实浏览器演练
    - _Requirements: R29.1, R29.2, R29.3, R29.4, R29.5, R29.11, R15.3, R15.7_
  - [x] 31.2 统一入口与状态目录解析
    - 增加 `bin`；`baton` / `open` / `--web`、帮助与版本；非 TTY 默认帮助；实现 R29.12 的状态目录优先级与 worktree 一致性；保留旧开发脚本
    - 未初始化时提供现有配置入口，禁止自动认证、授权与真实推理
    - _Requirements: R29.6, R29.7, R29.8, R29.9, R29.12, R29.13_
  - [x] 31.3 后台服务生命周期（替代原 TUI 任务；TUI deferred）
    - `start` / `serve` / `stop`；单实例并发启动、15 秒健康握手、unreachable 与 stopped 区分、进程归属保护
    - 服务端 draining 与取消停写门禁、30 秒等待超时、前台信号与后台停止一致；必要时升级协议版本
    - _Requirements: R29.10, R29.14_
  - [x] 31.4 状态、诊断与日志
    - `status` / `doctor` 的人类与 JSON 输出；只读不建库、不启动服务；脱敏有界日志与 `logs --follow`
    - _Requirements: R29.7, R29.13, R29.15, R29.16_
  - [x] 31.5 命令验收与使用文档
    - 已完成（2026-12-02 更新）：`apps/server/tests/unit/baton-cli.test.ts` 覆盖单元与子进程场景；本机 Chrome 一次性链接登录兑换、交互式 PTY 挂断（SIGHUP）后同一 daemon PID 存活，以及真实 Codex `0.172.0` 活动执行拒停与 `stop --cancel-running` 停写确认演练均已实测通过（见 [cli-live.md](../../../reports/p6/cli-live.md)）；README、PROJECT 已同步
    - 测试未初始化、普通/linked worktree、显式目录、非 TTY、并发启动、协议不匹配、活 PID 不可达、启动超时、关闭终端后后台存活
    - 测试活动执行拒停、显式取消、未知停写保留、调度停止竞态、浏览器失败、兑换链接输出、JSON 与日志脱敏
    - 真实浏览器与进程生命周期演练另记证据；更新 README/PROJECT，不把设计当成可用命令
    - _Requirements: R29.6–R29.16_
- [ ] 32. [deferred，决策 0024] 讨论会话（P6-p，决策 0018；移出 v0.8 主线）
  - [ ] 32.1 实现临时工作区与启动
    - 新建 `apps/server/src/discussion/scratch.ts`：`worktree add --detach state/scratch/<taskId>`、`base_commit`、清理作业；Router、Merge_Queue、Gate、`Workspaces.freeze` 排除 `state/scratch/`；`discussion_start`（channel_only，首次项目确认 `discussion_notice_ack`）、`discussion_settings`、`baton discuss <taskId>`
    - _Requirements: R6.3, R30.1, R30.3, R30.4, R30.5, R30.12_
  - [ ] 32.2 实现 discussion 凭据与 MCP 工具
    - `apps/server/src/server/types.ts` 增加 identity `discussion`；签发与吊销；`apps/server/src/cli/mcp.ts` 注册 `memory_search`、`draft_get`、`draft_record_read`、`tasks_facts`；`baton_propose_task` 对 discussion 只接受本草稿 `draftRef`；其余拒绝并写 `permission.denied`
    - _Requirements: R30.6, R30.7, R30.8_
  - [ ] 32.3 实现运行、续接、停止与启动门禁
    - `apps/server/src/discussion/run.ts`：复用 Integration 驱动与流式事件；`pickDiscussion`；续接复用 `canResume`（`coordinator_sessions.role`）；每轮墙钟上限与 `killGroup`；`stopDiscussion` 接入 `tasks_draft_start` 与 `tasks_cancel`（120 秒超时 409 `discussion_stop_pending` 与“需要你”）
    - _Requirements: R30.2, R30.9, R30.10, R30.11, R30.22_
  - [ ] 32.4 实现主工作目录变化检测与上下文隔离
    - 每轮前后 `repoFingerprint`、`discussion.main_changed`；`DiscussionTranscript`、`CommandOutput` 不属于 `ContextItem`、`EvidenceRef`
    - _Requirements: R30.13, R30.14_
  - [ ] 32.5 实现视图接口
    - SSE `discussion.event`；`discussion_file_get`（realpath 校验、1 MiB 与二进制判定、scratch 差异）；`discussion_command_get`（redact、末尾 2000 行）；每轮 `memory_refs`；`ui_prefs.editor_scheme`；`discussion_open_terminal`（command_center_only，固定 argv）
    - _Requirements: R30.16, R30.17, R30.18, R30.19, R30.20, R30.21_
  - [ ] 32.6 协调者 `needs_capability` 与提示
    - `coordinator-draft.v1` 增加 `needs_capability`；去掉按消息条数的提示；Command_Center 显示原因、“开讨论会话”与推送提示语
    - _Requirements: R26.29_
  - [ ]* 32.7 编写不产生可交付写入性质测试
    - **Property 105: 讨论会话不产生可交付的写入**
    - 测试文件 `apps/server/tests/unit/prop-105.test.ts`
    - **Validates: Requirements R6.3, R30.3, R30.11, R30.12**
  - [ ]* 32.8 编写讨论身份越权性质测试
    - **Property 106: 讨论身份不能越权**
    - 测试文件 `apps/server/tests/unit/prop-106.test.ts`
    - **Validates: Requirements R30.6, R30.7, R6.12, R6.13**
  - [ ]* 32.9 编写启动前停止性质测试
    - **Property 107: 启动前讨论会话已停止**
    - 测试文件 `apps/server/tests/unit/prop-107.test.ts`（fake harness 挂起、忽略 SIGTERM、派生孙进程）
    - **Validates: Requirements R30.10, R30.11, R26.31**
  - [ ]* 32.10 编写上下文隔离性质测试
    - **Property 108: 执行与审查上下文不含讨论记录**
    - 测试文件 `apps/server/tests/unit/prop-108.test.ts`
    - **Validates: Requirements R30.14, R26.33, R2.1**
  - [ ] 32.11 讨论会话能力实测（真实环境证据）
    - 在 `work/p0/discussion-<ts>/` 隔离仓库对固定版本 Claude Code 与 Codex 实测 R30.15 各项（临时工作区为 cwd、流式工具调用与命令输出、续接、终止后进程组为空、注入 MCP 凭据后可调用工具），写 role = discussion 的 CapabilityObservation，结果写 `docs/reports/p6/`
    - _Requirements: R30.15_

- [ ] 33. macOS 菜单栏版 P7a（R31.1～31.15，决策 0004、0019；在 P6.1 之后、P6.2 之前）
  - [ ] 33.1 服务端状态接口
    - `apps/server/src/server/app.ts`：`GET /menubar/status`（`needs_you_list` 同一谓词、全部 active 项目的活动执行数、draining、ETag）与 SSE `service.status`；服务启动时在发现文件写 `managedBy`，`baton stop` 确认停止后按来源提示
    - _Requirements: R31.9, R31.15_
  - [ ] 33.2 新建 `apps/macos/` 与纯函数核心
    - Swift Package `BatonCore`：`menuModel`、`iconState`、`stopDecision`、`versionCheck`、`launchAgentPlist`；`swift test` 只在 macOS 上运行，CI 增加 macOS 作业
    - _Requirements: R31.6, R31.7, R31.8, R31.11_
  - [ ] 33.3 菜单栏外壳
    - SwiftUI `MenuBarExtra`、`LSUIElement`；三种图标状态（形状可区分）；菜单项与“打开 Baton”“需要你（N）”走 `/exchange`；单实例激活；休眠唤醒后刷新与“休眠期间任务暂停”提示
    - _Requirements: R31.1, R31.5, R31.7, R31.8, R31.10, R31.14_
  - [ ] 33.4 LaunchAgent 托管、停止与开机自启
    - `SMAppService.agent` 注册 `dev.baton.service.plist`；启动后 15 秒健康与版本确认；停止前确认（`activeRuns > 0`）、draining 进度、停止后注销 agent；`SMAppService.mainApp` 开机自启，勾选状态以系统为准；与 `baton start/stop/status` 互认
    - _Requirements: R31.2, R31.3, R31.4, R31.11, R31.12, R31.13, R31.15_
  - [ ]* 33.5 编写菜单数字一致性性质测试
    - **Property 109: 菜单数字与指挥台一致**
    - 测试文件 `apps/server/tests/unit/prop-109.test.ts`（服务端部分）与 `apps/macos/Tests/BatonCoreTests/MenuModelTests.swift`
    - **Validates: Requirements R31.8, R31.9**
  - [ ]* 33.6 编写停止确认性质测试
    - **Property 110: 有活动执行时不会被直接停止**
    - 测试文件 `apps/macos/Tests/BatonCoreTests/StopDecisionTests.swift`
    - **Validates: Requirements R31.11, R31.12**
  - [ ]* 33.7 编写版本协商与托管配置性质测试
    - **Property 111: 版本不一致时不继续调用**；**Property 112: 托管配置不放宽权限**
    - 测试文件 `apps/macos/Tests/BatonCoreTests/VersionAndPlistTests.swift`
    - **Validates: Requirements R31.2, R31.3, R31.6**
  - [ ] 33.8 本机演练（真实环境证据）
    - macOS 15.8.1：`kill -9` 服务后自动拉起且对账无重复写入；有真实 harness 执行时退出 Baton 的确认与 draining；关闭浏览器后任务继续；开启自启后注销重新登录自动启动、关闭后不再启动；结果写 `docs/reports/p7/`
    - _Requirements: R31.3, R31.4, R31.11, R31.13_

- [ ] 34. macOS 菜单栏版 P7b：系统通知（R31.16～31.18；在 P6.3 之后；2026-12-04 完成 34.1～34.2 实现与自动测试/应用包构建校验；34.3 本机桌面交互演练未运行）
  - [x] 34.1 桌面通知渠道
    - Notifier 的 desktop 渠道改为经 SSE `notice.deliver` 交给外壳（`apps/server/src/server/notify.ts`、`app.ts`、`server.ts` 接入 `GET /events?scope=service`、`GET /menubar/status` 与 `POST /notices/:id/receipt`，30 秒无回报由 `App.tick()` 记 `unknown`，正文脱敏去代码与 diff）；外壳（`apps/macos/Sources/BatonCore/Notifications.swift`、`BatonMenu/Notifications.swift`、`Service.swift`、`Controller.swift`、`BatonMenu.swift`）用 `UNUserNotificationCenter` 投递并回报 receipt；权限未授予或不可用时菜单提示“系统通知未开启”并提供“打开系统设置”入口，应用内渠道照常
    - _Requirements: R31.16, R31.18, R14.1, R14.3_
  - [x] 34.2 点击通知打开处理界面
    - 通知 `userInfo` 携带 `itemId`、`projectId`、`taskId` 与安全相对路径 `target`，点击后经 `POST /exchange` 生成一次性 `/open?code=...` 链接；服务端兑换时跨项目先执行 `selectProject` 切换项目并 302 重定向到对应处理页面（拒绝非相对/开放重定向）
    - _Requirements: R31.17, R23.8_
  - [ ] 34.3 本机演练（真实环境证据）
    - “需要你”触发系统通知、点击打开、拒绝通知权限后应用内照常、通知内容不含凭据与代码；记录未签名构建上的限制
    - _Requirements: R31.16, R31.17, R31.18_

- [x] 35. v0.8 M-A：防雷门禁引擎、绑定数据模型、失败分流、豁免与修复熔断（R32.1～32.10、R34.1～34.2、R34.4～34.6，决策 0023；2026-12-03 完成实现、Workflow 接线与端到端/性质测试验证）
  - [x] 35.1 v7 数据库迁移与核心类型定义
    - `apps/server/src/store/` 与 `apps/server/src/domain/types.ts`：新增 `ContractV08` 扩展字段（`risk_level`、`invariants`、`acceptance` 验证方式绑定、`interface_signatures`、`blind_checks`、`min_reviewer_independence` 默认 `'L2'`）、`gate_check_results` 表（含 `candidate_tree_hash`、`policy_hash`、`rule_pack_version`、`evidence_sha256`、`prev_evidence_hash`）、`policy_snapshots` 表、`tamper_events` 表、Integration 模型族列；协调者提议不变量须绑定用户 `confirmedBy` Decision 才入硬门禁（Property 116）；状态目录兼容全局 `~/.baton` 并与仓库内 `.baton/policy.json` 分离
    - _Requirements: R29.12, R32.1, R32.10, R34.1, R34.2_
  - [x] 35.2 实现 Gate 1（边界与防作弊）、Gate 2（语义与硬编码代理）与 Gate 3（断网沙箱与运行时报告校验）
    - `apps/server/src/gate/`（`diff-parser.ts`、`policy-loader.ts`、`evidence-chain.ts`、`gate1.ts`、`gate2.ts`、`gate3.ts`）：`immutable_eval_paths`、`protected_paths`、`check-definition drift`（默认保护集合）、防作弊扫描（`@ts-ignore`、`eslint-disable`、`it.skip`/`xit`/`it.only`、删断言、空 `catch`）、安全降级与敏感能力 diff / 密钥扫描、依赖与 lockfile 差异 `ESCALATE`；Gate 2 增量类型/Lint、测试稀有字面量查重、原代码删除与空白改动比例 `WARN`；Gate 3 断网沙箱必需检查、reporter JSON 校验（通过数不降、无新增 skipped/todo/only、AC 测试实际运行）、首次失败单次重跑记 `flaky`、记录随机 `seed`；耗时按预算计，超预算记 `WARN`
    - _Requirements: R32.2, R32.5, R32.6, R32.7_
  - [x] 35.3 实现失败分流、篡改自动恢复与 hunk 绑定豁免（Waiver）
    - 可信交付第 2 项扩展了 R32.9、R32.13～14 的单候选限时豁免、风险分级、基线失败对照与未启动重试。正常入口用例见[阶段报告](../../../reports/p6/risk-waiver-20261211.md)。
    - `apps/server/src/gate/triage.ts` 与 `apps/server/src/server/app.ts`（`waiver_issue`）：触碰 `immutable_eval_paths` 或 `check-definition drift` 从 `base` 恢复并记 `TamperEvent`（不扣修复轮，累计 2 次进 `WAITING_INPUT`）；越界与 `protected_paths` 进 `WAITING_INPUT`；环境故障记 `ERROR`（不扣修复轮、未解决前不放行）；`ESCALATE` 支持在 Command_Center 签发绑定文件 + `hunkHash` 的 Waiver Decision（计 1 次介入，改动该 hunk 即失效）
    - _Requirements: R32.3, R32.4, R32.8, R32.9_
  - [x] 35.4 实现审查独立性 L0～L3、审查 4 条红线校验与修复熔断三出口
    - `apps/server/src/workflow/router.ts`、`review-contract.ts`、`reviews.ts`、`circuit-breaker.ts`、`apps/server/src/server/app.ts`：审查路由排除写过该候选的全部历史 harness，默认下限 `L2`；审查上下文注入 4 条防雷红线并校验 `verdict` 与真实 diff `file:line`；修复路由区分一修留原人、二修同阻断问题换异构开发者（排除已任审查者，上限 1 次，与 R4 故障改派分开计数）；`round > 2` 熔断进 `WAITING_INPUT (circuit_broken)`，提供 Command_Center 三出口：追加一轮（高风险、计 1 次介入、限 1 次、**额外顺延 1 轮修复预算**）、导出分支人工接管、放弃（`FAILED`）
    - _Requirements: R34.1, R34.2, R34.4, R34.5, R34.6_
  - [x]* 35.5 编写 M-A 性质测试（Property 114、115、116、120、121）
    - 测试文件 `apps/server/tests/unit/prop-v08-ma.test.ts` 与端到端接线测试 `apps/server/tests/unit/v08-workflow-wiring.test.ts`
    - **Validates: Requirements R32.3～32.5, R32.8～32.10, R34.1, R34.2, R34.5, R34.6**

- [x] 36. v0.8 M-B：验收追溯矩阵、base 策略信任根、证据哈希链与 `baton verify`（R32.11、R33.1～33.5，决策 0022、0023；2026-12-03 全部完成实现、Merge_Queue Trailer 联调与自动化测试验证）
  - [x] 36.1 实现目标分支 `base` `.baton/policy.json` 读取与哈希一键信任
    - `apps/server/src/gate/policy-loader.ts` 与 `apps/server/src/server/policy.ts`：门禁始终从合并目标分支 `base` 提交读取 `.baton/policy.json`；`base` 哈希与本地已信任 `PolicySnapshot` 不一致时挂起新策略可执行配置，待用户在 Command_Center 点击“信任并应用”后生效
    - _Requirements: R33.1, R33.2_
  - [x] 36.2 实现验收追溯矩阵与完整 `DONE` 谓词
    - `apps/server/src/core/gate.ts` 与 `apps/server/src/domain/evidence-chain.ts`：`evaluateGate` 核对每条 `AcceptanceItem` 均有绑定当前 `(candidateId, specVersion)` 的 `PASS` 验证证据，校验 `GateCheckResult` SHA-256 哈希链连续、无 `SKIPPED` / `ERROR` / 未有效豁免 `ESCALATE` / 未处理 `TamperEvent` 且策略哈希一致
    - _Requirements: R32.11, R33.3_
  - [x] 36.3 扩展压缩提交 Trailer 凭证
    - `apps/server/src/git/trailers.ts` 与 `apps/server/src/workflow/merge.ts`：`processMergeEntry` 生成压缩提交时写入全部 6 个 v0.8 Trailer，已在 `p6-merge.test.ts` 与 `baton verify` 离线验签端到端联调通过
    - _Requirements: R33.4_
  - [x] 36.4 实现无守护进程离线只读命令 `baton verify <commit>` 与 CI 验签脚本模板
    - `apps/server/src/cli/verify.ts` 与 `apps/server/src/cli/baton.ts`：不启动或连接守护进程，直接校验提交 Trailer、核对 tree hash 并读取 `--base` 上的 `.baton/policy.json` 独立重算 Gate 1 路径与静态防作弊规则，支持 `--json`
    - _Requirements: R29.7, R29.8, R33.5_
  - [x]* 36.5 编写 M-B 性质测试（Property 117、118、119）
    - 测试文件 `apps/server/tests/unit/prop-v08-mb.test.ts`
    - **Validates: Requirements R32.11, R33.1～33.5**

- [ ] 37. Web 指挥台 v0.8 新增视图与页面增量扩展（配合任务 29.1～29.7）
  - [x] 37.1 全局顶栏策略变更横幅与策略 Diff 确认抽屉（扩展 29.1）
    - 展示 `base` `.baton/policy.json` 哈希变更提醒、策略 Diff 与“信任并应用”高风险确认
    - _Requirements: R33.2_
  - [x] 37.2 设置页「项目策略与盲测」子视图（扩展 29.7；2026-12-03 实现并通过 `apps/web/src/SettingsView.test.tsx`）
    - 只读展示当前生效策略哈希、`immutableEvalPaths`、`protectedPaths`、`acceptanceTestPaths`、AST 开关、依赖审批与独立性下限（`L1/L2/L3`）；管理仓库外宿主盲测集与 `BlindCheckRef`（沙箱未认证时禁用开启并提示前置项）
    - _Requirements: R33.1, R35.2, R35.5, R35.6_
  - [x] 37.3 「熔断仲裁与豁免」处理视图（扩展 29.3 与“需要你”；2026-12-03 实现并通过 `apps/web/src/RunningView.test.tsx`）
    - `apps/web/src/components/CircuitBreakWaiverView.tsx`：承接三类人工裁决：熔断三选一（追加一轮顺延预算 / 导出分支接管 / 放弃）、新增依赖 SBOM 差异批准重建缓存、防雷/受保护路径 `ESCALATE` 签发 hunk 豁免（Waiver）或升版
    - _Requirements: R32.4, R32.5, R32.9, R34.6_
  - [x] 37.4 草稿、进行中、完成汇报、合并队列与 Agent 页 v0.8 增量字段（扩展 29.2～29.6；`02 草稿`、`03 进行中`、`04 完成汇报`、`05 合并队列` 均已实现并通过 `DraftView.test.tsx`、`RunningView.test.tsx`、`DeliveryViews.test.tsx`，`06 Agent` 的模型族与两项认证状态已由 [6D 服务端](../../../../apps/server/tests/unit/fleet.test.ts)与[页面测试](../../../../apps/web/src/AgentFleet.test.tsx)覆盖，真实边界认证见 39.1）
    - `02 草稿`：`riskLevel`、带来源确认的不变量、AC 验证方式绑定、高危 `interfaceSignatures`；`03 进行中`：可选 `AUTHOR_TESTS` 阶段条、Gate 1/2/3 实时状态、修复换人 vs 故障改派、环境 `ERROR` 区分；`04 完成汇报`：顶层验收追溯矩阵覆盖率、审查独立性等级、Waiver 与 `WARN`/`flaky` 偏差、审查 4 条红线 `file:line` 与 Trailer 预览；`05 合并队列`：完整 Trailer 与策略复核；`06 Agent`：模型族、QA 写入范围认证与文件系统沙箱认证状态
    - _Requirements: R32.10, R32.11, R33.4, R34.1, R34.4, R35.1, R35.3, R35.6_

- [x] 38. 多 Agent 审查与沙箱实测认证扩展：Codex 与 Antigravity（只在 `work/p0` 隔离仓库运行，决策 0023、0024；2026-12-02 完成）
  - [x] 38.1 补齐内置 Codex 适配器的只读审查金丝雀探测与连续 3 次首轮有效审查认证
    - 2026-12-02：`packages/harness/runtime/worker.py` 增加 `codex sandbox --`（`codex-native-read-only`）金丝雀探测与单测；Codex `0.172.0`（`gpt-6.2-astra`）在 `work/p0/p5-live/state` 与 `.baton` 均完成连续 3/3 首轮有效只读审查认证（见 [P5 报告](../../../reports/p5/report.md)）
    - _Requirements: R2.14, R34.3_
  - [x] 38.2 接入 Antigravity（ACP 协议）并在 `work/p0` 完成连接、开发角色与只读审查角色实测认证，记录模型族标识以启用 `L2 / L3` 异构路由
    - 2026-12-02：`worker.py` 增加 ACP 只读金丝雀（`acp-macos-write-deny`）、`currentModelId` 采集与开发 `accept-edits` 模式切换；Antigravity `1.5.22`（`agy acp`，`gemini-4-neon-high`）在 `work/p0/p5-live/state` 与 `.baton` 均完成开发与连续 3/3 首轮有效只读审查认证
    - _Requirements: R21.4, R21.5, R34.1, R34.3_
  - [x] 38.3 目录重组后复跑本机 `.baton` 与隔离实例全量 Integration 认证（`npm run live:certify`）并完成 P5-01 跨 harness 恢复真实样本
    - 2026-12-02：隔离状态 `work/p0/p5-live/state`（Codex/Claude/Antigravity 开发与审查全通）与本机 `.baton`（Codex/Antigravity 开发与审查全通，Claude 开发通过/审查因代理 `ECONNREFUSED`、DSH 上游 `-32603` 未通过）已完成重认证；P5-01 跨 harness 故障恢复实测通过（Claude `auth` → Antigravity 开发 → Codex L3 审查 → `DONE`）
    - _Requirements: R3.3, R4.1_

- [ ] 39. v0.8 M-C：开发者文件系统沙箱认证、高危先红测试（`AUTHOR_TESTS`）与宿主盲测（R35.1～35.6，决策 0023）
  - [x] 可信交付第 3 项：逐 AC 的行为变更/兼容回执、契约场景检查、高危复跑与改动行变异。独立 QA 盲测试点单列。[验收记录](../../../reports/p6/acceptance-quality-20261211.md)
  - [x] 可信交付第 4 项：逐 hunk 归属、兼容性、依赖审计及提交说明密钥检查。[正常入口验收](../../../reports/p6/change-attribution-20261211.md)
  - [x] 可信交付第 5 项本地门禁、分组校准与追加式历史复评。[正常入口、原生 Claude 实测及证据边界](../../../reports/p6/review-calibration-20261211.md)
  - [ ] 生产审查者校准。三种受支持集成的当前指纹与角色认证未通过。
  - [x] 39.1 开发者 harness 文件系统沙箱（拒绝读 Baton 状态目录与宿主盲测目录、写仅限 `scope_paths`）与 QA 角色 `acceptanceTestPaths` 写入边界在 `work/p0` 的实测认证
    - 2026-12-11：agy 1.5.28 在专属 PTY 配置下经正常调度完成 QA、开发和修复三角色实测；指纹失效、进程归属、取消停写和零残留均有[脱敏回执](../../../reports/p0/mc-agy-pty-normal-entry-20261211.json)。生产登记与盲测启用状态见[验收范围](../../../reports/p0/mc-sandbox-certification.md)。
    - 2026-12-10：Claude 开发者与原生授权后的 agy QA 均已完成独立 HOME 实测。QA 写入的验收测试在原始实现上断言失败、修正后通过；读写边界、MCP 和活动编辑取消均有真实回执。配对文件边界实测已收口。agy 1.5.28 未提供已确认受支持的无 PTY 原生终端路径，活动 shell 取消在当前 QA Seatbelt 配置下为 `unsupported`（无写入器 PID，取消与停写未执行），盲测保持禁用，见[报告](../../../reports/p0/mc-sandbox-certification.md)。
    - 2026-12-06：已实现 `packages/harness/sandbox.py`、更新 `adapters.py`/`runtime/worker.py`（指纹变更）并新增 `packages/harness/tests/test_sandbox.py` 与 `packages/harness/lab/mc_certify.py`（`npm run test:harness` 30/30 通过；`claude` 与 `agy` Seatbelt 金丝雀通过）。真实 P0 推理在 `work/p0/` 串行运行后记为阻塞/受限：`claude` 上游本地代理异常、`agy` 需认证（`blocked`），`codex`/`dsh` 嵌套 Seatbelt `rc=71` 失败关闭（`unsupported`）；详见 [mc-sandbox-certification](../../../reports/p0/mc-sandbox-certification.md)，盲测保持禁用直至真实 P0 通过。
    - _Requirements: R35.2, R35.6_
  - [x] 39.2 实现 `AUTHOR_TESTS` 阶段编排、“断言级初始必红”校验、`acceptanceTestPaths` 只读锁定与 `spec_version` 递增失效
    - 2026-12-06：已实现 `apps/server/src/gate/red-test.ts`、`apps/server/src/workflow/author-tests.ts` 及 `domain/types.ts`、`domain/integration.ts`、`domain/sandbox.ts`、`workflow/router.ts`、`workflow/contract.ts`、`core/core.ts`、`workflow/revision.ts`、`workflow/workflow.ts` 接线。
    - _Requirements: R35.1, R35.2, R35.3, R35.4_
  - [x] 39.3 实现仓库外宿主盲测存储、`BlindCheckRef` Gate 3 注入运行、失败输出类别级脱敏与“未认证沙箱禁止开启盲测”硬门禁
    - 2026-12-06：已实现 `apps/server/src/checks/blind.ts`、`apps/server/src/gate/gate3.ts`（`runGate3BlindCheck`/`runGate3BlindChecks`）及 `server/app.ts`/`server/types.ts` 盲测管理与绑定硬门禁 RPC。
    - _Requirements: R35.5, R35.6_
  - [x]* 39.4 编写 M-C 性质测试（Property 122、123）
    - 测试文件 `apps/server/tests/unit/prop-v08-mc.test.ts`（Property 122、123 各 ≥100 次迭代，2/2 通过；`npm run check`、`npm run test:harness` 30/30、`npm run test:web` 112/112 通过）
    - **Validates: Requirements R35.2～35.6**

- [ ] 40. v0.8 M-D：技术栈可选插件与防雷门禁评测集（R32.12，决策 0023）
  - [x] 40.1 实现默认关闭的历史请求快照沙箱抓取/回放插件与带数据量前置的 SQL `EXPLAIN` 插件接口
    - 2026-12-06：已实现 `apps/server/src/gate/plugins.ts`（默认 `enabled: false`、`snapshot_replay` 沙箱抓取/回放与超时 `WARN`、`sql_explain` 数据量前置 `ERROR`/`WARN` 与只读 `node:sqlite` `EXPLAIN QUERY PLAN`）、`apps/server/src/gate/policy-loader.ts`、`apps/server/src/gate/gate2.ts`、`apps/server/src/domain/types.ts` 及单元测试 `apps/server/tests/unit/gate-plugins.test.ts`（8/8 通过）。
    - _Requirements: R32.12_
  - [ ] 40.2 构建 9 类植入缺陷集与良性 diff 集，运行 Clopper-Pearson 95% 区间拦截率与误报率评测并输出报告至 `docs/reports/`
    - 2026-12-06（脚本化自动评测已完成，真实 Agent 对抗生成轨未运行）：已实现 `apps/server/tests/fixtures/md-eval-corpus.ts` 与 `apps/server/tests/unit/md-eval.test.ts`（1/1 通过），经真实 Gate 1/2/3 运行并输出 [评测报告](../../../reports/v08-md/report.md) 与 [证据](../../../reports/v08-md/evidence.json)（9 类植入缺陷 45/45、CP 95% CI `[92.13%, 100.00%]`，其中阻断类 40/40 `[91.19%, 100.00%]`、告警类 5/5 `[47.82%, 100.00%]`；良性 diff 误报 0/36、CP 95% CI `[0.00%, 9.74%]`）。真实 Agent 对抗生成轨记为 `not_run`（未验证），故保持 `40.2` 与 `40` 未勾选。
    - _Requirements: R32.2, R32.6, R32.7_

## Notes

- 标 `*` 的子任务是性质测试、单元测试或集成测试，可在 MVP 中跳过；顶层任务与核心实现子任务都不可选
- 每个设计性质（Property 1～112）恰好对应一个性质测试子任务，测试名带注释 `// Feature: coordinator-command-center, Property N: <标题>`；每个性质至少 100 次运行，CP 区间、范围重叠、路由、识别器与沙箱配置用 1000 次
- Property 1、21、37 在 P5 或 P6 早期建立测试，之后的实现任务（14.1、16.22、18.6）只扩展其生成器，不另建性质测试
- 阶段：requirements.md 与 design.md 把 R1～R28 与 R30 划入 P5 与 P6（R30 讨论会话为 P6-p，任务 32）；R29（任务 31）是 P7「常驻服务与发现」的前置部分，提前实施，不在下方依赖图中。P7 其余范围已写入 R31，任务 33（P7a）与 34（P7b）同样不在下方依赖图中，排期见 roadmap
- 真实环境任务（10.1～10.5、16.25、17.6、21.18、22.17、23.11、23.16、25.7、32.11、33.8、34.3）不可用模拟测试代替，只在 `work/p0` 隔离仓库运行，结果单独记录；被额度、认证或 OS 权限阻塞时记 `blocked`
- 安全约束：推送只快进（不带 `+` 的 refspec，从不使用 `--force`、`--force-with-lease`、`--mirror`、`--delete`）；任何路径都不跳过 git 钩子（无 `--no-verify`、`-n`、`core.hooksPath=/dev/null`）；凭据、兑换码、Cookie 与 Bearer 值不进入日志、事件或 CLI 输出；自动合并保持关闭，只有用户显式入队才合并与推送
- 修复的已知缺口：`Workflow.failure()` 的单次格式纠正（3.4）、`Core.revise` 先应用后停止（18.6）、P4 只按 role 判定权限（13.1～13.3）

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "4.1", "7.3"] },
    { "id": 1, "tasks": ["1.3", "2.2", "3.1", "4.2", "4.3", "5.1", "9.1"] },
    { "id": 2, "tasks": ["1.4", "3.2", "3.3", "3.4", "4.4", "4.5", "4.6", "5.2", "5.3", "5.4", "6.1", "7.2", "9.2", "9.3"] },
    { "id": 3, "tasks": ["1.5", "3.5", "3.6", "6.2", "6.3", "6.4", "7.1", "9.4", "9.5", "9.6"] },
    { "id": 4, "tasks": ["3.7", "7.4", "9.7", "9.8"] },
    { "id": 5, "tasks": ["7.5", "7.6", "7.7", "8.1", "9.9", "9.10"] },
    { "id": 6, "tasks": ["8.2", "8.3", "9.11", "9.12", "9.15"] },
    { "id": 7, "tasks": ["9.13", "9.14", "10.1", "10.2", "10.3", "10.4", "10.5"] },
    { "id": 8, "tasks": ["9.16"] },
    { "id": 9, "tasks": ["11.1"] },
    { "id": 10, "tasks": ["11.2"] },
    { "id": 11, "tasks": ["12.1"] },
    { "id": 12, "tasks": ["12.2"] },
    { "id": 13, "tasks": ["12.3"] },
    { "id": 14, "tasks": ["12.4", "13.1"] },
    { "id": 15, "tasks": ["12.5", "13.2", "16.1", "16.4", "16.6", "16.9", "19.1", "24.1"] },
    { "id": 16, "tasks": ["13.3", "13.4", "13.5", "16.2", "16.3", "16.5", "16.7", "16.8", "16.10", "16.11", "16.12", "19.2", "24.2"] },
    { "id": 17, "tasks": ["13.6", "13.7", "14.1", "14.2", "15.1", "15.2", "16.13", "16.14", "16.15"] },
    { "id": 18, "tasks": ["14.3", "15.3", "16.16", "16.17"] },
    { "id": 19, "tasks": ["15.4", "16.18", "16.19", "16.20", "16.21", "16.22"] },
    { "id": 20, "tasks": ["15.5", "15.6", "15.7", "16.23", "16.24", "17.1", "17.2", "18.1", "18.5"] },
    { "id": 21, "tasks": ["16.25", "17.3", "18.2", "18.3", "18.4", "18.6"] },
    { "id": 22, "tasks": ["17.4", "17.5", "17.6", "18.7", "18.8", "18.9", "18.10", "18.11", "18.12", "18.13", "19.3"] },
    { "id": 23, "tasks": ["19.4", "19.5", "19.6", "19.10"] },
    { "id": 24, "tasks": ["19.7", "19.8", "19.9", "19.11", "19.12"] },
    { "id": 25, "tasks": ["19.13", "20.1"] },
    { "id": 26, "tasks": ["20.2", "20.3"] },
    { "id": 27, "tasks": ["20.4", "20.5"] },
    { "id": 28, "tasks": ["20.6", "20.7", "21.1"] },
    { "id": 29, "tasks": ["20.8", "21.2", "21.3", "21.5", "21.10", "22.1", "22.4", "22.6", "22.7"] },
    { "id": 30, "tasks": ["21.4", "21.6", "21.7", "21.8", "21.11", "22.2", "22.5", "22.8", "22.9"] },
    { "id": 31, "tasks": ["21.9", "21.12", "22.3", "22.10", "22.11", "22.12", "22.13", "22.14", "22.15", "22.16"] },
    { "id": 32, "tasks": ["21.13", "21.14", "21.15", "21.16", "21.17", "22.17", "23.1", "23.2", "23.3", "23.4", "23.5", "23.3a", "23.3b"] },
    { "id": 33, "tasks": ["21.18", "23.6", "23.6a"] },
    { "id": 34, "tasks": ["23.7", "23.8", "23.9", "23.10", "23.11", "24.3", "23.10a", "23.12", "23.13"] },
    { "id": 35, "tasks": ["24.4", "24.5", "24.6", "25.1", "23.14", "23.15", "23.16", "32.1", "32.2"] },
    { "id": 36, "tasks": ["24.7", "24.8", "25.2", "32.3", "32.4", "32.5", "32.6"] },
    { "id": 37, "tasks": ["25.3", "26.1", "26.4", "26.6", "32.7", "32.8", "32.9", "32.10", "32.11"] },
    { "id": 38, "tasks": ["25.4", "25.5", "25.6", "25.7", "26.2", "26.3", "26.5", "26.7", "26.8", "26.9"] },
    { "id": 39, "tasks": ["26.10"] },
    { "id": 40, "tasks": ["27"] },
    { "id": 41, "tasks": ["28.1", "28.2", "28.4"] },
    { "id": 42, "tasks": ["28.3", "28.5", "28.6", "28.7", "29.1"] },
    { "id": 43, "tasks": ["29.2", "29.3", "29.4", "29.5", "29.6", "29.7", "29.8", "29.9", "29.10"] },
    { "id": 44, "tasks": ["29.11"] },
    { "id": 45, "tasks": ["30.1"] },
    { "id": 46, "tasks": ["30.2"] }
  ]
}
```

<a id="task-42"></a>

## 42 随时委托与验收

**状态 planned**　[需求 R36～R43](requirements.md#requirements-42) · [技术设计](design.md#design-42) · [原型与场景](../../../prototypes/v3/README.md) · [提案 0028](../../../decisions/0028-everyday-handoff.md)。本次产出为规格和原型。以下勾选只表示产品验收。41 的记录、真人计时暂停与 0/30 的采样断点照旧。沿用 v2 基线，屏号指 v3，所有原型动作仅用于演示。

**实施入口**　接到开发指令后先核对 [TASK](../../../../TASK.md)、[当前架构](../../architecture.md#总体架构) 与本节对应编号。运行 `node tools/task-42.mjs` 查看[并行操作手册](../../parallel-42.md)的指令索引。A0 先固定完整方案与 42.8.1 的改版前基线，首项开发从 42.1.1 的失败用例开始。每轮先约定事实、授权和接口，再分区实现，按依赖接回正常入口。42 的轮次只安排协作，以下八项的前置条件和验收出口分别保留。`tools/task-41.mjs` 仍只读 41。

| 批次 | 顺序和依赖 | 可独立交付的结果 |
| --- | --- | --- |
| 先修恢复 | 42.1，复用 41.1～3，补齐现有反例 | 关页后能找回卡住的队首，不重复推送 |
| 缩短正常路径 | 42.2 与 42.3 共用草稿版本，可分别准备；42.4 依赖 42.1 的阻塞标识，42.5 接续 42.4 | 从对话或菜单到原草稿，开工后无需盯页面，能返回原事项验收 |
| 接手已有改动 | 42.6 复用 42.3～5，先提交快照，再做工作区与修复。42.7 复用 42.3 的预检，按 42.6 可用范围开放入口 | 对既有工作先检查，用户另行授权后才能修复。首次使用可直接保存目标 |
| 核对收益 | 42.8 的基线口径于改版前固定，新旧版本、真人与模拟分开 | 保留、缩减或回退的证据与决定 |

<a id="task-42-1"></a>

- [ ] **42.1 修复离开页面后的交付阻塞** · R36 · 屏 22～27
  - **42.1.1** 从 [队首反例](../../../reports/p6/delivery-assessment-20261213.md#4162-交付风险先行)与 [41.1 原验收](../../../reports/p6/merge-delivery-20261212.md)建立入口回归。在隔离仓库从用户显式入队开始，依次移走原目标、恢复后清空本库 Git 邮箱，加入同项目后项与另一项目。另建远端已收取而本地先移至中间祖先的样例。先记录当前实际失败。
  - **42.1.2** 修改 merge、operations 与 needs-you。原条目持久化原因，按代次去重。队列、首页、通知显示同一阻塞。验证变因、恢复目标前进、撤回与重启冲突，其他项目正常推进。
  - **42.1.3** 修复同步基准，测父提交、已同步、分叉、同名未跟踪及忽略文件、检出更新中断、未知推送结果。用本地裸库核对两端 SHA、写入次数、钩子与工作区内容。
  - **出口**　两类队首故障各有一个可操作事项，重启无重复，恢复后至多一次写入。祖先可安全同步，分叉与脏文件不覆盖。41.1 和 41.3 受影响回归保持有效。

<a id="task-42-2"></a>

- [ ] **42.2 对话、菜单与快捷输入** · R37 · 屏 01～06
  - **42.2.1** 扩展 propose、MCP 回执及项目内短号查找，先连通单项目创建、原草稿合并、重复推送与查询。测失效、注销、跨项目、同短号碰撞和恶意跳转。打开不启动。
  - **屏 01 独立增量 · R37.6** 仅用有权读取的版本快照渲染聊天草稿卡。核对展开、撤销、恢复、切换任务和版本、拒绝读写、旧端回退。分别记录 Codex 工具调用、资源读取、宿主实际渲染和聊天生成路径。独立于 42 T 的失败复测。
  - **42.2.2** 打通菜单和 Web 一次性预填，新增快捷键录入、冲突提示、键盘退出、连接失败和显式附件预览。测超时重试、兑换一次、服务重启、协议不符、取消不留内容。禁止自动读取前台文字。
  - **42.2.3** 用真实 macOS 检查非前台唤起、菜单回退、关闭网页后通知与点击回原请求。测权限拒绝和旧通知。分别列真实 MCP 客户端、模拟调用与原生演练版本。
  - **出口**　正常路径不必重新输入任务或查找编号。只有相符 Web 会话可确认启动，入口失效有安全退路。

#### 对话卡适配顺序

**R37.7～9 · planned**　沿用[屏 01 样例](../../../prototypes/v3-01-chat.html)和[已有草稿卡验证](../../../reports/p6/42-chat-card.md)，复用 42.4 的进度和原事项。按[客户端与版本记录](../../../reports/p6/42-chat-clients.md)逐项交付。独立于 42 T，不改原轮次、操作码或阶段签收。

1. **共用呈现与回退**　先补握手能力判定、可读文字和同版状态隔离。相同授权输入在有界面、仅表单和纯文本连接上应指向同一任务。旧版提案、状态查询和聊天端生成路径仍可用。拒绝错项目、错版本、注销后读取及任意跳转。
2. **首批桌面入口**　Codex Desktop 与 Google Antigravity App 各自验证屏 01。分别记录用户自然语言触发、显式调用、宿主加载、勾选撤销、收起恢复、状态回传和 Web 同版跳转。Antigravity IDE 与 agy CLI 作文字对照。任一端受阻可继续另一端。
3. **进度与待办**　在共用读取逻辑上补进度和项目待办展示，再回验首批两端。覆盖从草稿到运行、等人决定、无待办、读取失败、跨项目过滤和旧事项被替换。核对前后任务、待办、证据、授权、执行与队列无额外写入。
4. **扩大客户端范围**　Claude Desktop、Cursor、VS Code Copilot、ChatGPT 分别验证相同任务和降级。Codex CLI 与 Claude Code CLI 按实际表单支持验证键盘操作、取消与超时。通用 ACP 逐前端验证。远端未确认连通和授权时保留未验证。侧边栏常驻任务与待办、全屏指挥台为后续可选项。

<a id="task-42-3"></a>

- [ ] **42.3 一张确认卡与开工预检** · R38 · 屏 07～10
  - **42.3.1** 统一草稿摘要、版本与校验。按任务预览开发、独立审查及适用的 QA 组合。测唯一作者、角色过期、无额度、容量暂满、检查提案、未知目标与缺 Git 身份。
  - **42.3.2** 调整 DraftView、DraftContractCard、问题卡及手工编辑。保留来源、原文核对、默认值差异和完整字段。覆盖停止调查、无法自动整理、修改后回看、保存冲突和丢弃。
  - **42.3.3** 从 Web 确认，事务重读。并发双击、迟到响应、过期问题、替换策略不得启动第二次。新增权限不能按默认启动。
  - **出口**　普通可启动样例只需一次明确确认。例外在开工前可见，恢复设置返回同一草稿；只读意图不要求开发角色。

<a id="task-42-4"></a>

- [ ] **42.4 今天、后台进度与验收** · R39 · 屏 06、11、12、17～22、27
  - **42.4.1** 先做投影表测。混合草稿、阻塞、已完成未处置、已入队、退回、已撤回与抽检，跨页去重。授权收窄、SSE 补齐、重启、稍后、暂存、恢复与新候选逐项测试。
  - **42.4.2** 更新 Console、NeedsYou、RunningTasks 与菜单计数。验证当前项目和跨项目数字的不同口径、同一阻塞只有一次提醒、断开连接不误报无事项。刷新首屏覆盖慢响应、读取失败与旧格式兼容，检查输入框焦点。
  - **42.4.3** 串联 ReportView 与队列，保留历史证据与现有服务端写入判定。测 L3 要求仅有 L2、缺证、基线失败、豁免、只可退回、授权被收回及目标再次前进。
  - **出口**　从通知或首页可直接找到上一笔待处置结果。打开不消费，接受、入队、本地及远端状态不互相代替。

<a id="task-42-5"></a>

- [ ] **42.5 在原事项处理例外** · R40 · 屏 04、13～16、23～26
  - **42.5.1** 从真实阻塞进入细节，按权限暴露单角色复验和一次性续接选择。测登录、额度、认证失败、指纹再次变化、连续重试、请求替换及从设置返回。
  - **42.5.2** 新依赖审批、取消等待停写各自独立。覆盖拒绝、迟到回执、超时与重启，核对工作区和候选所有权。操作未完成时禁止派发替补。
  - **出口**　有效请求恢复后同一候选最多派一次，未批准的动作零次。旧卡不能操作后来请求，用户能看到保留的工作和下一步。

<a id="task-42-6"></a>

- [ ] **42.6 先检查已有代码，再选择是否修复** · R41 · 屏 28～33
  - **42.6.1** 只开放本地已提交分支。新增检查记录、快照引用、隔离执行、只读报告和按期清理。测基线或源变化、作者未知、来源同族、证据不足、重启和取消。验证全绿也不能调用交付写入口。
  - **42.6.2** 单独验工作区选区。测试同路径两种版本、删除、重命名、未跟踪、忽略、二进制、超限、越界链接、复制中变化。前后比对源文件、索引和所有引用；未选内容不进入快照与上下文。
  - **42.6.3** 关联失败证据生成新草稿，校验原差异加修复的整体范围，测试重复建单、切换基线、外部作者排除、缺来源拒绝与旧审查不可复用。原草稿与检查保持可追溯。
  - **出口**　分别记录提交版只读、选区版只读、修复版三项结论。任何越界写或错误授予交付资格立即停止相应入口，保留原报告。真实检查与脚本化模型分列。

<a id="task-42-7"></a>

- [ ] **42.7 添加项目与交代任务分开** · R42 · 屏 10、18、34～36
  - **42.7.1** 复用项目发现、选择器与检查点。选仓库后只处理项目配置。测无提交、重复仓库、TCC 拒绝、中途刷新和「仅添加项目」。
  - **42.7.2** 空项目与已有项目共用普通委托和只读检查入口，保留已保存记录的旧链接恢复。测跳过、部分准备失败和权限变化。
  - **出口**　添加项目无需任务意图，不隐式起草、试跑、联网、调用模型或授权。配置与启动就绪分别判断，旧数据保留。

<a id="task-42-8"></a>

- [ ] **42.8 比较投入与交付质量** · R43 · 全部屏
  - **42.8.1** 固定版本和任务分类。以短链交接、首次导入、已知队首故障、认证失效、只读检查与修复各做一条正常和反向演练。记录键盘、窄屏、减少动态效果、恢复和未运行项。实机、自动化、演示数据分别保存。
  - **42.8.2** 在用户同意后，用未见过的等难度样例记录首次判断、用时、误放行和追问。包含独立性不足、缺证及全绿但仅供检查。另行按 [daily_v1](../../../reports/p6/sampling-v1/README.md) 记录日常对照，保持 41 原样本定义、七日随访和失败投入。只读报告不进入交付分母。
  - **42.8.3** 对相同项目、风险和规模分别列旧版、新版、单 Agent 的可比范围。新旧体验差与相对单 Agent 差分别报告。给出每个明确接受结果的人工分钟、首次有用结果耗时、巡检次数、重复输入、额外授权、异常恢复和缺陷覆盖。缺样本保留未知。
  - **出口**　按 R43 对照两个关键决定与零巡检的适用范围。出现越权、漏报、误放行或重复写立即退回受影响入口。缺实际收益证据时只记录实现与验证范围，不能扩大试点。

**验证安排**　连续并行开发整项 42 时，各线编写用例，开发轮次只做必要的定向验证。所有计划内实现和用例接入同一版本后，由 A 在阶段末统一运行一次 `npm run check` 和一次 `npm test`，逐项关联结果。若明确单独验收某阶段，按点名范围收齐后统一验收。跨会话复用同版同范围结果。失败只补受影响项和未执行段。原生、真实模型、真人和日常样本另列。没有证据的出口保持未勾选。

**交接与回退**　每阶段按编号记录变更、入口、命令、版本、正常及反例、未测项和恢复步骤。服务端与 Web 证据归 [P6](../../../reports/p6/)，原生演练归 [P7](../../../reports/p7/)。保留旧路由和向导读取，撤回新增入口时不删除用户数据，不降级正在执行的任务。停止新领取、对账在途操作、核对快照与写入后再切回兼容版本。不得回退已有的交付保护。

### 42 真人流程 · 执行次数

- [ ] 验证分账、修复后复审预留、追加一次的授权与防重、启动前及执行中展示，保留旧任务真人复验。

### 任务详情 · R13、R39、R40

- [ ] 核对执行中、等待用户、停止、检查报告与交付结果的主操作、逐阶段记录、验收依据、失败恢复及旧版隔离。覆盖权限不足、重复点击、键盘和窄屏，真实执行采样单列。核对多行验收状态居中、验证明细、执行记录图标、双向折叠动效、分支标记与 Agent 摘要。
