# 41.3 持久化执行、回执与恢复 · 2026-12-12

**本机阶段验收通过。** 在原检查释放前六个条件均满足，三执行器重启矩阵 27/27。默认回归初次有 11 项失败，修复后逐项复测通过，完整结果见下文。

本轮从 `main` 的 `a7d19a1` 开始。依据[决策 0027](../../decisions/0027-delivery-first.md)、[总体架构](../../internals/architecture.md#总体架构)、[任务 41.3](../../internals/specs/coordinator-command-center/tasks.md#task-41-3)、[需求 R4～5、R10、R19～20、R25](../../internals/specs/coordinator-command-center/requirements.md)和[执行与回执契约](../../internals/specs/coordinator-command-center/design.md#413-慢操作与状态提交)。复用 [41.2 派工唯一性证明](routing-20261212.json)、[第一轮清单](slow-operations-prep-20261212.md)和[原始时间线](slow-operations-prep-20261212.json)，未改写支线观测。下列各项的版本、命令、运行计数、逐项时间线与限制见[机器可读证据](execution-20261212.json)。

| 版本 | 验证范围 |
| --- | --- |
| `a7d19a1` | 主线行为对照。给第一轮慢检查用例加上最新槽位、选择和派工关联断言，复现原行为 |
| `55e04e7` | 规格、v10 迁移与恢复、服务端投影和公共类型 |
| `08fd2f9`、`1f65208` | 执行与对账实现、默认入口和故障测试。阶段检查启动后补了已合并条目占用保护，改动及关联范围单独验证，见下文 |
| `aaf61d8` | 跨进程 SIGKILL 监管探针，使用默认测试的服务端构建，独立串行执行 |
| `d894e46`、`2dafd1b` | 按 R19.11 修正契约修订分流，增加排队检查的真实入口对照，调整异步队列与浏览器夹具 |

本地 macOS 15.8.1 x86_64，Node.js 24.15.0、npm 11.12.1、Git 2.39.5 (Apple Git-154)、监管环境 Python 3.12.0。测试在临时目录、隔离 Git 仓库与本机 SQLite 上运行。数字只描述本次观测。

## 41.3.1 正常入口与反例

预期在检查释放前，独立进程能得到三个读取和一次取消的有效响应，另一项目有资源的任务能派工，取消请求已入账。[慢检查用例](../../../apps/server/tests/acceptance/slow-check.test.ts)通过服务定时器、HTTP 和 App.tick 观察实际启动。两项目工作区不同，author 在预览中入选、无拒绝、无排队原因，占用 0/4。独立任务 IMPLEMENT 的 RoutingDecision、Attempt、launch Effect 按同一 runId 与决定号只关联到一行。

| 本机观测 | /health | tasks_get | needs_you_list | tasks_cancel | 释放前满足 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 基线，毫秒 | 10382 | 10385 | 10433 | 4421 | 0/6 |
| 首次修复，毫秒 | 8 | 9 | 71 | 6 | 6/6 |
| 默认回归，毫秒 | 8 | 10 | 83 | 7 | 6/6 |

基线四个请求在释放后才返回。首次修复时，检查开始后另一项目启动，取消返回 RUNNING / VERIFY 且 stopRequested 为 cancel，释放前仍见原进程且还没有停写回执。随后进程消失，监管报告 quiescent，最终 CANCELLED。看门进程确认无遗留并移除夹具。判据是事件先后，不设响应毫秒阈值。未测生产并发或长时吞吐。

## 41.3.2 执行意图盘点

沿[第一轮清单](slow-operations-prep-20261212.md)复核实际路径。原有业务记录继续保留各自含义。下表列出此前不能判断的窗口和接入点。

| 执行路径 | 已有键与窗口 | 本轮领取、重启与对账 |
| --- | --- | --- |
| A 启动、轮询、退出、取消 | launch:runId、generation、Attempt、ownership 与独立 jobs。启动后 Effect 可能仍为 sending | [Core](../../../apps/server/src/core/core.ts) 先查原监管者，[NativeDriver](../../../apps/server/src/agents/native-driver.ts) 核对同一启动、任务、版本及配置，清理确认前维持执行权 |
| C 普通、基线、初红、验收、质量与盲测 | Pipeline 和 CheckRun 原来只能说明检查前后，无法判断命令已启动却未入账 | [Workflow](../../../apps/server/src/workflow/workflow.ts) 绑定工作区及冻结物。原候选游标重入，按步骤复用回执，检查号等于执行尝试号 |
| C 合并重放 | verifying、resultingCandidateId、门禁记录。整批中断可能重复执行 | [重放检查](../../../apps/server/src/workflow/merge-replay.ts) 绑定原条目和新候选，按相同检查版本恢复单项，基线与重放分别取证 |
| W 重放、钩子、提交对象、签名 | 队列 id、候选、目标与 message_wait。队列状态无法区分已领取和已完成 | [合并推进](../../../apps/server/src/workflow/merge.ts) 以 Git 公共目录和目标引用互斥，复核钩子指纹、父提交与树。[消息修订](../../../apps/server/src/server/message-edits.ts) 保留通过校验的待处理编辑，断开后仍能接回 |
| W 获取远端、推送与同步 | squash、push_status、local_sync。远端可能已接受，或本地只完成 CAS | 发布前复读允许的提交范围，发布后取回目标。同步查引用、索引、工作区和用户改动，外部结果不明时等待对账 |

## 41.3.3 持久化、领取和回执

预期事务回滚时无外部执行，已提交未领取可重建，已领取不得凭超时重派。[v10 迁移](../../../apps/server/src/store/migrations.ts)把 operations 与原任务或合并条目关联，在未停写的 owner 与 resource 上分别建唯一索引。[旧库验证](../../../apps/server/tests/unit/migrations.test.ts) 7/7，覆盖 v9 备份摘要、升级后重启只迁移一次、从备份恢复 v9 并读回原任务。真实使用时先停服，核对仍在执行的外部操作，再恢复升级前备份。未在用户日常库上回退。

[控制内核](../../../apps/server/src/core/operations.ts)先同事务持久化业务决定与意图，提交后核对当前绑定和输入摘要，条件领取。独立进程用排他文件取得该次启动权，临时文件写完、刷盘后原子改名。回执带操作、尝试、动作、输入与版本摘要、结果、耗时和停写证明。A 复用 Effect 的版本与代际。C、W 核对任务、阶段、候选树及归档、契约、策略、检查版本，合并追加目标分支、起点及 squash。执行进程没有控制库连接，业务表仅控制器写入。

事务回滚未留下游标、操作或工作进程。领取后启动前中断，控制器先竞争同一排他标记，撤销成功后原操作仅换尝试，旧启动得到 EEXIST，只入账一次。已经取得标记却无有效回执时保留占用，旧尝试或绑定摘要错误都不能推进。重复回执不重复扣时、验收或写引用。未测主机断电和存储设备损坏。

## 41.3.4 Agent 监管与停写

预期取消受理后，工作区、槽位及写者身份保留到监管端确认停写。派工仍经 [launchPlanned](../../../apps/server/src/workflow/dispatch.ts)，决定、执行权、尝试和启动意图保持同事务。重启时拒绝失效或已撤销的未启动 job。契约修订对仍在工作的检查也要等确认，超时状态不会被反复恢复覆盖。

- 模拟执行者用三窗口矩阵、41.2 额度及替补用例核对启动次数、重复及迟到回执。A 的正常用例在执行者结束时检查执行权归零，任务后续验收独立判定。
- 本机真实进程使用[原生驱动用例](../../../apps/server/tests/unit/native-driver.test.ts)和 Python 监管测试。默认回归覆盖真实本机 ACP 测试端、只读边界反例、控制器 SIGKILL 后监管进程存活、重启取消阻止延迟写入，以及过期配置的未启动作业关闭。
- `npm run test:harness` 37/37，覆盖脱离父进程的子进程、忽略 TERM、取消与清理。比对 [integrationSignature](../../../apps/server/src/domain/integration.ts) 的运行文件，worker、supervisor、adapters、sandbox 和受保护 ACP worker 与基线相同，未触发代码变更后的重认证。证据文件另列检查及 Git 监管脚本摘要。未调用外部模型、重认证个人配置或改变生产注册。

## 41.3.5 普通检查与重放检查

预期长检查不占用服务事件循环，归属、隔离、报告、时限及后代清理继续有效。先恢复普通任务，再将同一 [CandidateChecks](../../../apps/server/src/workspace/workspace.ts) 用于重放。评估过 runOfflineCheckAsync，它依靠原调用方接收 stdout，控制进程重启时不能单独保存最终结果。采用[独立进程](../../../apps/server/src/workflow/operation-worker.ts)运行既有离线检查器，准备快照、依赖挂载、沙箱与报告提取都在进程内，保留运行总时限与 TreeGuard。盲测不把原始命令和输出写回业务检查记录。

执行中换契约、基线候选或检查版本，旧 CheckRun 标为 ineligible，不能增加检查游标。普通环境不可用进入基础设施等待。重放候选在检查文件已经产生而业务未登记时重启，恢复原尝试且只写一条对应检查，目标再次移动时重新规划。质量、盲测等多步门禁等待下一项时撤回中间裁决与计费。未逐一给每一种报告格式注入进程崩溃。

## 41.3.6 Git 目标与外部事实

预期只发布队列拥有的范围，已成功的写入只补记，停写不明时维持互斥。沿用 [41.1 验收口径](merge-delivery-20261212.md)和[真实入口](../../../apps/server/tests/acceptance/trusted-delivery.ts)。

- 定向 7/7。原目标不变时使用批准的树。目标移动后上限 5 拒绝、7 通过。覆盖干净推送、目标二次变化、推送期间远端前进和远端成功后重启。另测提交消息拒绝、编辑并恢复。默认回归 41.1 入口 17/17 通过，保留范围核验、冲突复审、拒推后显式重试和用户文件保护。
- CAS 和检出间中断，用户文件先保留，确认可安全同步再恢复。远端成功而本地未同步时，读回同一 squash，钩子计数不因重启增加。保留[原生 read-tree 25.7 的碰撞风险](merge-delivery-20261212.md#257-检出分支与回滚)，本轮复用该 Git 版本与探针的原有观测。产品仍核对受影响路径。
- 实际运行 [21.18 探针](../../../packages/harness/lab/sign_push_probe.py)。临时 SSH 密钥锁定进入 signing_wait，解锁后签名、作者及钩子所见 HEAD 均验证通过。首次推送遭钩子拒绝，重试后本地裸库收到同一 SHA。独立 3000 毫秒超时对照确认休眠子进程消失，监管树清空。两次队列钩子对应拒绝和显式重试。仅使用 file 协议，未访问用户密钥或外部远端。缺少 gpg，按[环境约束](../../internals/specs/coordinator-command-center/design.md#安全与运行约束)未运行 OpenPGP。
- 审阅时发现 merged 条目的后续同步仍可持有目标。已在项目移除、清理和分支切换前核对操作占用。[补充对照](../../../apps/server/tests/unit/prop-59.test.ts)先置同步为 unknown，三个入口都拒绝，入账后才可改目标。关联验证 8/8。未测外部托管平台的分支保护和认证。

## 41.3.7 阶段推进对照

预期保持输入、动作、版本、状态和副作用顺序。改动前按任务卡选取 core、effect-polling、service、p6-checks、p6-revision、delivery-handoff，84/84。接通执行后、拆分前再选取 10 个命名用例，涵盖草稿启动、验收配对、Gate 3 缺证、独立性、事务回滚、接管、修订超时、队列和输入幂等，均通过。另一个文件只匹配到测试文件本身，未计为用例。

[Workflow.tick](../../../apps/server/src/workflow/workflow.ts)保留驱动选择、监管恢复与关闭，按准备、初红、开发、检查、审查、结束分别推进，修复与接管沿用既有入口。对照任务 inputSeq 和 specVersion、策略与检查版本、审批前资格复核、Effect 和写者建立顺序、门禁证据齐备后才可结束。测试等待工作进程发布，再通过下一次 App.tick 消费，未直接推进业务状态。独立脚本夹具保留同步执行路径。服务仍会同步读取局部 Git 元数据和冻结普通候选，未对超大仓库的归档延迟做性能承诺。未做每个可能输入序列的形式化等价证明。

## 41.3.8 三类执行器恢复矩阵

[默认回归入口](../../../apps/server/tests/unit/delivery-handoff.test.ts)无条件加载 41.1、41.2、慢检查和[重启矩阵](../../../apps/server/tests/acceptance/operation-recovery.test.ts)。每类执行器分别在未领取、运行中、外部结果已产生但控制器未提交时重启。每个窗口有正常、取消、过期三个分支，重复和错误回执穿插验证，合计 27 例。逐例事实保存在 JSON 的 recovery 中。A 记录操作号、重启前后启动次数与事件顺序。C、W 记录创建、领取、收到结果与消费时刻、尝试、摘要和最终状态。时间字段为空意味着该节点未发生或没有该项记录。C、W 的时间戳为 Unix 毫秒，A 记录事件顺序。

| 执行者 | 正常、重复回执 | 取消 | 过期或不明 |
| --- | --- | --- | --- |
| A | 原 launch 生效一次，重复与错误代际不再推进 | 未领取不启动，其他窗口只停止原运行 | 契约改变拒绝旧结果，停写后才回队 |
| C | 仅原尝试产生一条基线记录，耗时只计一次 | 两次请求后仍等待，原检查结果不能放行 | 错尝试保留占用，恢复原回执才处理。版本不匹配的结果留作历史 |
| W | 正常路径各一次 hooks、sign、sync，恢复后单一父提交 | 重复取消先受理，停写后 cancelled，目标不变 | 错绑定保持 unknown，目标改变回到 rebasing，不沿用旧 squash |

第一轮故障验证 25/28。3 个 C 正常分支把后续 Agent 启动消耗也计入检查耗时。改为检查入账时断言与该次回执耗时相等，并在重复投递后核对 charge 调用次数仍为 1。三个窗口和受影响的消息、环境对照共 5/5。随后另补领取后启动前、候选失效、检查版本失效、重放完成后重启四项，4/4。默认回归取最终矩阵 27/27，三个窗口中目标前进的 W 回执均为 stale，未写入旧目标。补充的排队检查修订用例随后也纳入同一默认入口。

矩阵重启是关闭、重新打开控制库并重建 Core 或 App，外部检查、Git 工作用真实本机进程。A 矩阵使用模拟驱动，操作系统杀进程另由原生驱动及 Core 故障用例覆盖。未给每个 Git 子命令或每个模型供应商各做 27 项注入。已取得启动权却丢失有效回执时仍保留资源，无法仅凭 PID、时间或重试请求解除。

另用[跨进程探针](../../../tools/probe-operation-restart.mjs)在 C 取得启动权、W 创建 pre-commit 控制目录后，分别令隔离控制进程对自身发送 SIGKILL。此时均未产生最终回执。另一进程重新打开同一控制库，首次对账均为 unknown。C 原尝试入账，W 原钩子在取消受理后停写，条目进入 cancelled，每个 owner 只有一条操作。TreeGuard 按创建时间追踪 104 个进程，无遗留或清理错误。详见 JSON 的 crossProcess。

## 命令和最终验证

下列命令在仓库根目录执行。定向测试的编译目录位于 work/p0 下，按轮次分开。此处用 OUT 表示对应目录。重现命令只供定向核查，不要求重跑已通过的阶段。

```sh
node tools/task-41.mjs 41.3
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir "$OUT"
node --test "$OUT"/tests/unit/{core,effect-polling,service,p6-checks,p6-revision,delivery-handoff}.test.js
node --test "$OUT"/tests/unit/migrations.test.js
node --test --test-name-pattern='^41[.]3[.]1 ' "$OUT"/tests/acceptance/slow-check.test.js
node --test "$OUT"/tests/acceptance/operation-recovery.test.js
npm run test:harness
work/p0/venv/bin/python packages/harness/lab/sign_push_probe.py "$OUT"
npm run check
npm test
node tools/probe-operation-restart.mjs
node --test "$OUT"/tests/unit/{prop-59,prop-71,project-purge,layers}.test.js
```

- 阶段末各运行一次。`npm run check` 退出 0。`npm test` 的服务端及 Chrome 593/604，跳过 0，退出 1。41.1 入口 17/17，41.2 入口 11/11，另有同一任务的 Chrome 联动通过。41.3 当时纳入的 33 项全部通过，含迁移、慢检查、旧启动撤销、候选变化、检查版本变化、回滚和 27 项矩阵。
- 11 项失败中，两个合并队列、一个抽检审计和七个舰队浏览器测试仍在固定数量的同步 tick 后取结果。改为让工作进程发布回执，由 App.tick 接收。保留 FIFO、脏工作树、复验顺序、审查拒绝、独立待办和页面交互断言，合并 SHA 直接比对实际 HEAD。
- Property 47 的反例为 QUEUED 且仍有未确认的 run。R19.11 要求没有活动执行才能直接应用，旧属性对 QUEUED 和 PAUSED 一律期待 apply_now。补全需求、设计和属性测试。存在未确认执行时按运行中规则请求或复用停止，取消或预算耗尽时拒绝，停写后保持原状态。新用例通过契约 RPC 在队列基线检查中请求修订，重启后旧检查取消，版本只增加一次，旧结果不入账。
- 定向构建一度因夹具仍引用旧变量 m1 失败，改为比对 Git 的实际 HEAD 后 `npm run build:test` 通过。全部 11 项失败和新增修订用例定向 **12/12**，p6-revision 和 Property 48～51 **9/9**，受影响文件 Prettier 通过。原命令中断未执行的 `npm run test:web` 单独补跑，Vitest 18 个文件 **154/154**。未重复全量。签收后仅核对交接、任务编号和 Mermaid 与 SVG 的节点、方向，4/4 通过。
- 定向复测命令使用 `node --test --test-name-pattern='^listMergeQueue enriches|^tickProjectMergeQueue advances|^Property 47:|^a randomly selected normal delivery|^fleet certification through the native controller:|^41[.]3[.]5 a revision' apps/server/build/tests/unit/{p0-merge-rework,prop-47,web-e2e,delivery-handoff}.test.js`。关联范围使用 `node --test --test-concurrency=1 apps/server/build/tests/unit/{p6-revision,prop-48,prop-49,prop-50,prop-51}.test.js`。

## 服务端交接

已向 C 交接本地字段提交 `55e04e74cb2ba162c646d2065cd3ca471aef803b` 与执行提交 `08fd2f9f34a1d138414b1ebe1f6ec09407866727`。通过 [ExecutionView](../../../apps/server/src/domain/types.ts) 和[只读投影](../../../apps/server/src/core/execution-view.ts)读取 tasks_get.execution 与 merge_queue_list 的 queue[].execution、merged[].execution。无记录时为 null。

| 字段 | 展示含义 |
| --- | --- |
| operationId、attemptId、executor、action | 关联同一次执行。executor 为 agent、check、git，动作包含 launch、check、fetch、hooks、commit、replay、sign、push、sync |
| state | pending 待领取，running 执行，stopping 已请求停写，unknown 证据不足，stopped 已停止 |
| stopRequested、stopConfirmed | 两个独立事实。merge_cancel 返回 cancelled=false 且 stopRequested=true 时仍需等停写确认。stopped 也可能是取消或失败 |
| allowedActions | 仅展示服务端返回的 tasks_cancel 或 merge_cancel。空数组无可执行动作。服务端再校验身份和当前状态，恢复仍由控制器和调度器完成 |

本轮未修改 Web 组件，未合并支线、推送主线、部署或执行下一阶段。真实用户决策与日常效果均未测。
