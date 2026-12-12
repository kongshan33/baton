# 41.3.1、41.3.2 慢操作与恢复准备 · 2026-12-12

## 第一轮整合核对 · 41.2 已验收

支线 `53226f8` 的[原始时间线](slow-operations-prep-20261212.json)和[独立用例](../../../apps/server/tests/acceptance/slow-check.test.ts)均保留原样。以下差异按主线 `dba25c6` 的源码和[已有验收](routing-20261212.md)核对。整合时未重跑慢检查，六项释放前观测仍只属于 `cb16fdf`。用例保持独立，未加入默认回归。

| 支线清单中的假设 | 41.2 签收后的事实 |
| --- | --- |
| B 可派工，快照固定额度正常、并发 4 | [夹具](../../../apps/server/tests/support/scenario.ts#L309)仍只给 `author` 开发资格。[资格快照](../../../apps/server/src/agents/registry.ts#L186)读取认证、指纹、有效额度及跨项目执行权，4 是未配置时的默认值。A、B 分项目且工作区不同，范围互不阻塞，仍共享集成槽位。原记录的占用为零只能说明当时的环境。 |
| 从 `allowedQueued` 推断实际派工 | [App.tick](../../../apps/server/src/server/app.ts#L3533)先规划，[launchPlanned](../../../apps/server/src/workflow/dispatch.ts#L134)再复核版本、驱动与容量。同一事务写决定、尝试、执行权和启动意图。按 [41.2 的关联字段](routing-20261212.md#4127-同一任务的页面与服务端)区分排队、取得执行权和真正启动。B 的启动仍看 `attempt.started`，原时间线没有额外的决定或槽位快照。 |
| 取消和重启的证据范围 | [41.2.6](routing-20261212.md#4126-恢复与并发)已验证模拟 Agent 停写前保留占用、取消与迟到回执不重复派工。[普通候选检查](../../../apps/server/src/workflow/workflow.ts#L1246)仍走[同步调用](../../../apps/server/src/workspace/offline-check.ts#L219)。检查与 Git 操作的三个重启窗口仍只作风险清单。 |

## 支线原始记录 · cb16fdf

> 下文的阶段状态和待核对项以支线观测时为准。41.2 改动过的文件已按原版本链接到对应行，离线可用 `git show cb16fdf:仓库相对路径` 查阅。

**主线仍在 41.2。本支线复现了一个未修复的阻塞问题。** 普通候选检查等待显式释放期间，四个 HTTP 请求均未返回，取消未入账，另一个项目有空槽的任务也未启动。释放后四项均返回 200，且独立任务的启动事件排在取消请求落账之前。

从 [serve 定时器](../../../apps/server/src/server/server.ts#L413) 到 [Workflow.tick](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/workflow.ts#L1353)，普通检查经 [CandidateChecks](../../../apps/server/src/workspace/workspace.ts#L313) 进入 [runOfflineCheck](../../../apps/server/src/workspace/offline-check.ts#L216)。这里的 `spawnSync` 让处理 HTTP 的同一个 Node 线程等待 Python 返回。

工作树 `7169/Baton`，分离 HEAD，基线 `cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d`，起始干净。下列行号均以此版本为准。交付[独立用例](../../../apps/server/tests/acceptance/slow-check.test.ts)、[运行证据](slow-operations-prep-20261212.json)和本文的操作清单。41.3.2 只追踪源码，三个重启窗口均未注入。未执行 41.3.3，未更改默认回归、生产行为或阶段状态。

核对了[决策 0027](../../decisions/0027-delivery-first.md)、[总体架构](../../internals/architecture.md#总体架构)、[任务卡](../../internals/specs/coordinator-command-center/tasks.md#task-41-3)、[需求](../../internals/specs/coordinator-command-center/requirements.md) R4～5、R10、R19～20、R25 和[设计](../../internals/specs/coordinator-command-center/design.md#任务-41-的控制边界) §5～6、7.1、11、15.6～7、20.2、20.4～6。目标路径为 SQLite 单写者记录意图，再由 Agent、检查、Git 执行，控制内核核对外部事实与版本后推进。以下把目标与当前实现分开。

## 41.3.1 可单独运行的反例

[历史观测](delivery-baseline-20261212.json#L283)来自 `fbba994` 上一次与回归并行的诊断。检查主动等 2 秒，tick 2506 ms，重叠的一个健康请求 2680 ms，未重叠请求中位数 2 ms。本用例按事件相对释放的先后判定，历史时长不参与断言。

### 运行与接入

在仓库根目录运行。实测 macOS 15.8.1 x86_64、Apple Git 2.39.5 (Apple Git-154)、Node v24.15.0、SQLite 3.51.3、Python 3.12.0、psutil 7.2.2。沿用现有夹具的 `/usr/local/bin/python3` 和 macOS `sandbox-exec`，监管环境见 [SETUP](../../../packages/harness/SETUP.md)。缺依赖时先执行 `npm ci --ignore-scripts` 并准备 `work/p0/venv`。本次仅编译服务端测试到独立输出目录并定向运行。

```sh
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir work/p0/slow-build &&
  node --test --test-reporter=tap work/p0/slow-build/tests/acceptance/slow-check.test.js
```

- 基线编译成功，测试退出 **1**，1 项失败、0 跳过。失败断言为 `valid responses and independent work must precede release`。TAP 诊断中的 `before.release.verdict` 保留六项布尔预期和实测，`cleanup` 独立记录清理。若未出现开始信号、响应无效或没有清理证明，须单独排查，不能算为本次反例。
- 当前 `test:server` 只发现 `tests/unit/*.test.js`，[专项脚本](../../../tools/test-delivery.sh)只运行 `trusted-delivery.test.js`。主线修复后先用上面的命令复核，再在 [delivery-handoff.test.ts](../../../apps/server/tests/unit/delivery-handoff.test.ts) 无条件导入 `../acceptance/slow-check.test.js` 即可注册，保留 41.1、41.2 回归。若要同时进入专项脚本，可在专项测试文件导入同一模块。本轮未接线。

### 输入、观察和故障保护

1. [服务进程](../../../apps/server/tests/acceptance/slow-check.test.ts#L96)在 `work/p0/slow-check-*` 创建私有 HOME、TMPDIR、临时控制库及两个独立本地仓库，Git 只允许 file 协议。沿用 [scenario](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/tests/support/scenario.ts#L263) 的单开发者、独立审查者和脚本驱动，取消多余种子任务。真实执行检查试跑、确认 v1、草稿授权、服务定时器和沙箱检查。未调用模型。
2. [观察进程](../../../apps/server/tests/acceptance/slow-check.test.ts#L194)经同源 `POST /session` 和 `POST /api` 启动 A。A 冻结到 `stage=check` 后，服务夹具经指挥台 `tasks_draft_start` 把 B 入队。仅 `serve` 的 250 ms 定时器驱动 `App.tick`。B 与 A 分项目、分工作区，无活动 Agent，无未解除的 `blocked_by`，初始 ownership 为 0。当前调度配置有可用开发者，从检查开始到 B 启动未调整资格或容量配置。
3. [检查进程](../../../apps/server/tests/acceptance/slow-check.test.ts#L34)为已确认的必需项 `user:fixture`。试跑和基线的乘法实现返回 5，直接通过。候选返回 6，在沙箱可写的 TMPDIR 原子发布 PID，等待观察者写入沙箱外的 `release`。超出 30 秒按失败退出。检查不能写释放文件。
4. 收到开始信号后，观察者并发发起三个独立连接，随后发取消。用只读 SQLite 连接观察任务、事件游标、占用和该候选的检查记录，即使 HTTP 被阻塞也能分别判断 B 的启动及取消入账。读请求和 B 启动齐备即发取消，最迟等 6 秒。四个响应、B 启动和取消入账齐备即释放，第二段最多 4 秒。这些上限仅用于结束阻塞。请求共用 20 秒截止时间，释放后最多等 10 秒确认收尾。
5. [失败清理](../../../apps/server/tests/acceptance/slow-check.test.ts#L450)在 finally 写释放和关闭信号、终止未完成请求并关闭只读连接。外部 Python 看护复用 [TreeGuard](../../../packages/harness/supervisor.py#L36)，70 秒后也会触发释放和关闭，给服务 6 秒退出，再按进程归属回收，Node 对看护设 85 秒上限。PID 探测只检查存活，绝不凭裸 PID 杀进程。已启动的服务树确认静止后才删除本次目录。

### 预期与实测

[本次证据](slow-operations-prep-20261212.json)的 `reproduction.timeline` 使用观察进程启动后的单调毫秒。服务于 2351 ms 就绪，4425 ms 看到检查开始，14465 ms 显式释放。发送为客户端请求流的 `finish`，响应耗时从创建请求算到读完整个 JSON。文件和数据库时间为首次观察，持久事件的先后以游标为准。

| 观察项 | 预期 | 实测 |
| --- | --- | --- |
| `GET /health` | 检查存活且释放前返回本服务 PID 与 running | 4432 ms 发出，14812 ms 返回 200，耗时 10387 ms |
| `tasks_get(A)` | 检查存活且释放前返回 A | 4432 ms 发出，14816 ms 返回 200，耗时 10386 ms，已是 QUEUED / REVIEW |
| `needs_you_list(p)` | 检查存活且释放前返回待办列表 | 4432 ms 发出，14862 ms 返回 200，耗时 10432 ms，0 项 |
| `tasks_cancel(A)` | 释放前受理，仍在写时只能表示停止请求，停写后可返回 CANCELLED | 10448 ms 发出，14866 ms 返回 200，耗时 4419 ms，CANCELLED / REVIEW |
| B 有空槽时推进 | A 的检查仍存活且未释放时出现 B 的 `attempt.started` | 释放前始终没有，14819 ms 首次观察到，游标 20 |
| A 取消入账 | 释放前持久化 `stop.requested(reason=cancel)` | 14464 ms 仍是 RUNNING / VERIFY，`stopRequested=null`，0 条候选检查记录。14881 ms 首次观察到取消，游标 21 |

**停写和清理另行核对。** A 的开发者在游标 13 启动、14 停止。四次发送时检查 PID 52390 都存活。释放后 14507 ms 首次看到 PID 消失，14528 ms 看到唯一一条该候选的 CheckRun。Seatbelt 检查输出 `released`、退出 0，清理回执包含该 PID 和创建时间，`quiescent=true`，无剩余进程或错误。A 的游标 21、22 分别记录取消请求和 `execution.stopped`，均无 runId。这两条事件无法证明检查因取消被中断。B 在游标 23 停止该次执行，采样时任务仍为 RUNNING / IMPLEMENT，已无 activeRun，ownership 为 0。只验证 B 启动及该次执行收尾。15664 ms 记录服务退出 0，看护跟踪 44 个进程身份，剩余和错误均为空，目录已删除。

**提前失败对照。** 只在未跟踪的临时编译副本中，于 `const reads = [` 之前抛出指定异常。单跑副本按预期退出 1，诊断见 `observerFailureControl`。4653 ms 看到检查开始，4655 ms 从 finally 释放，5012 ms 记录服务退出 0，看护跟踪 38 个进程身份，无剩余或错误，临时目录已删除。副本已移除。此对照验证观察端报错的清理路径，未模拟控制器掉电。

## 41.3.2 只读操作清单

下表按执行顺序列出当前可查记录、领取边界、回执及重启入口。A、C、W 沿用架构图的 Agent、检查和 Git 三种执行器。TypeScript 路径相对 [apps/server/src](../../../apps/server/src)，Python 路径相对 [packages/harness](../../../packages/harness)。缺口是本次静态核对所得，未用故障注入证明。

[domain/types.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/domain/types.ts#L559) 559～605、832～870 显示，现有 Effect 仅覆盖 launch、deliver、cancel、notify。ack 单独接收键与代次，Receipt 自身没有尝试和版本字段。CheckRun 有记录 ID 与候选绑定，缺少本次执行代次和独立领取凭据。合并路径的持久化依据在 merge_entries。

### 控制循环和共享约束

| 位置 | 当前行为 | 恢复时要核对 |
| --- | --- | --- |
| [store/store.ts](../../../apps/server/src/store/store.ts#L17) 17～38、49～97，[store/migrations.ts](../../../apps/server/src/store/migrations.ts#L29) 29～44 | 规范化库路径上的旁路锁用 BEGIN EXCLUSIVE 排他，控制库 WAL / FULL。外层 BEGIN IMMEDIATE，嵌套 SAVEPOINT。提交前异常回滚，提交后故障保留事务。文档按 id 更新，遍历按 rowid，事件按 cursor。ownership 的 workspace 为主键，run_id 唯一。 | 排他锁随控制器退出解除。旧子进程、独立 native 库、文件和远端引用可继续存在，控制库提交本身无法确认外部结果。 |
| [cli/service-runner.ts](../../../apps/server/src/cli/service-runner.ts#L73) 73～107，[server/app.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L3348) 3348～3378 | 常规服务创建共用目录的 NativeDriver。监听前 `recoverChecks` 处理试跑、依赖缓存、导入向导及已就绪依赖请求。 | 此入口没有覆盖普通检查或 Git 在途进程。Agent 的全局 `Core.recover` 在后续工作流推进时执行。R5.7～9 所需的首次写请求前对账与停写仍须验证。 |
| [server/server.ts](../../../apps/server/src/server/server.ts#L413) 165～173、197～204、305～316、413～442，[server/app.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L3380) 3380～3441、3578～3629 | HTTP 与定时器共用事件循环。检查仓库、修订超时和后台工作后，按顺序调用可推进管线的 `flow.tick`，再处理各项目合并队首和周期复查，最后同步事件。 | 任一同步调用等待会推迟下一条管线、后续定时器及 HTTP。分项目 catch 只隔离异常。手动合并 RPC 也可直接进入同步 Git 路径。 |
| [server/app.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L3442) 3442～3577，[workflow/scheduler.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/scheduler.ts#L91) 91～214、264～390，[workflow/router.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/router.ts#L854) 665～669、854～897、955～990 | 按活动任务 activeRun 统计集成，审查取 series 或开发者，其他阶段按开发者。当前快照写死 quota=ok、最大并发 4。项目默认上限 2，规划时检查范围、工作区和共享槽，内存预留。App 按 allowedQueued 准备工作树和管线，可能跳过排队项。 | Router.dispatch 有路线记录与 launch 同事务的分支。此处 App 进入 Workflow，后者直接调用 Core.launch。不能据 Router 的单独实现推定正常派工已绑定所选角色和槽位。41.2.5 待核对。 |
| [server/app.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L2595) 474～523、1857、2310、2595～2610，[server/needs-you.ts](../../../apps/server/src/server/needs-you.ts#L33) 33～52，[core/core.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L753) 685～691、753～801、852～875 | `tasks_get`、`needs_you_list` 读当前事实。取消 RPC 只调用 cancel 并返回。事务记 stop.requested，已领取的活动 run 通常建 `cancel:<runId>`。launch 仍 pending 或无 activeRun 时可直接 stopped，清理旧 Effect 和占用，取消可同事务到 CANCELLED。 | 服务停机清单按 activeRun、ownership 和若干后台作业统计，普通检查和合并子进程没有单独条目。解除事件循环阻塞后，仅凭无 Agent 就确认取消会有提前结束的风险。 |
| [workflow/revision.ts](../../../apps/server/src/workflow/revision.ts#L394) 394～404、464～607、1043～1120，[core/core.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L1154) 1154～1168 | 修订按 ownership 与未停 Attempt 查找执行，按需复用或生成 cancel。应用时提升 specVersion、更新授权、作废既有检查/审查/批准并重置候选及检查游标。 | 普通检查仍在运行时未必有 Attempt。每次 recover 都对 applying 修订重写 recovery 路径和停止请求时间，需复核与 10 秒巡检、R19 超时和迟到结果的交互。 |

### A · Agent 启动、取消和对账

| 位置 | 意图、幂等键与领取 | 外部事实、回执与重启行为 |
| --- | --- | --- |
| [workflow/workflow.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/workflow.ts#L1061) 1061～1122、1135～1159、1303～1337、1605～1688 | 按阶段选驱动，先 ensureSupervisors 再 recover。有活动 run 时处理审查或 step。无 run 时核对契约、输入、策略等。QA、开发/修复、审查分别把 launch 和管线 runId 写入外层事务，审查还绑定快照、候选及系列占位。 | 提交后 step。重启能读回管线和 runId。原生作业的补启动早于本轮业务复核，执行资格和取消的顺序待复核。 |
| [core/core.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L483) 302～337、483～548 | 核对 QUEUED、授权、未决投递、预算和工作区后创建 runId、starting Attempt、activeRun、ownership、attempt.allocated 与 `launch:<runId>`。相同键、run、spec 和 payload 复用，否则 generation 增加。记录版本、策略、配置、工作区、上下文和截止时间。 | 30 秒租约到期不能释放写者。pending 表示尚未领取或已证实未生效，可在恢复后续派。Effect 重试上限 2、截止 60 秒，另有执行预算。 |
| [core/core.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L958) 958～1085、1094～1153 | step 在事务中从全库到期 pending 取一项，取消优先，复查 run、停止、契约及授权等，写 sending、tries、预期版本和策略。事务外 execute，存在 after_claim 和 after_external 两个断点。 | 明确 NotApplied 可退避重试，其他不明结果进入 unknown，同状态轮询去重。ack 校验代次、状态、proof、run、任务与契约版本，取消有版本例外。启动需 sessionId 并记 attempt.started，取消需 stopped=true。停止超预算仍记未确认。 |
| [agents/native-driver.ts](../../../apps/server/src/agents/native-driver.ts#L76) 76～151、153～244、286～343 | 独立 `native.sqlite` 的 jobs 以 runId 唯一。先查注册与指纹，插入 queued，再尝试启动分离监管进程。commands 以 `Effect.key:generation` 去重取消与输入。 | ensureSupervisors 只补 queued，指纹失效可按原文档条件关闭未启动作业。query 读取 launchReceipt，取消取停止证明。投递入队仅表示收到。无 job 或缺启动回执返回 unknown。inspect 对 running 仅探测 PID 存活，对 stopped 要求清理静止。 |
| [runtime/worker.py](../../../packages/harness/runtime/worker.py#L145) 145～177、212～277、295～334，[runtime/acp_worker.py](../../../packages/harness/runtime/acp_worker.py#L29) 29～33，[adapters.py](../../../packages/harness/adapters.py#L90) 90～171 | 每 run 非阻塞 flock，按原 queued 文档条件更新 starting、worker PID 和创建时间。先查取消，再按角色建立会话。受保护 ACP 也进入该主函数。 | running 后取得会话即保存 launchReceipt。轮询截止时间、命令与取消，按协议中断。结束时 close，清理确认才保存 stopped，否则 unknown。worker 死于 starting/running/closing 时无自动重新领取证明，PID 单独存活不能证明身份。 |
| [core/core.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L1169) 1169～1259、1277～1285，[workflow/workflow.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/workflow.ts#L1942) 1942～2040，[workspace/workspace.ts](../../../apps/server/src/workspace/workspace.ts#L443) 443～509 | recover 全库查询 sending/unknown。found 刷新 expectedVersion 后走 ack，明确未生效回 pending，未知保留。活动 run 另查 inspect、completion 和 launch 状态。 | 停止并有 launch 完成、结果证明或停止中的明确未生效，才可收尾。成功另核 spec 和 proof。额度/认证改派、冻结实现候选前复查无占用、各次停写。冻结后事务内再查任务版本和停止，保存 tree、归档摘要、版本、输入及写者。 |

[supervisor.py](../../../packages/harness/supervisor.py#L36) 36～117、119～180 的 TreeGuard 按 PID 与创建时间维护进程归属，周期发现后代，停止时冻结、复查并只清理已归属进程。回报 tracked、remaining、errors、quiescent。该证明范围限于已观察的进程树，不能据此推定未被发现的脱离进程或监管者崩溃后的状态。

### C · 普通检查与重放检查

| 位置 | 当前持久化和执行路径 | 回执、恢复和缺口 |
| --- | --- | --- |
| [workflow/contract.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/contract.ts#L1706) 1706～1793，[store/schema-v6.ts](../../../apps/server/src/store/schema-v6.ts#L194) 194～198，[workflow/bound-checks.ts](../../../apps/server/src/workflow/bound-checks.ts#L31) 31～91 | 授权时绑定不可替换的任务检查集版本，按该版本读取 required 项、命令、超时、报告和已知失败。旧任务空版本保留旧定义。 | 检查项与版本限定所需证据，尚无本次执行的领取记录。普通任务沿用授权版本，目标移动的合并重放另取当前版本。 |
| [workflow/workflow.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/workflow.ts#L1353) 1045～1059、1269～1301、1339～1381、1382～1420，[core/core.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L1455) 1455～1464 | 基线用 baselineCandidateId 和 baselineIds，开发者停写后冻结实现候选，beginChecks 写 candidateId、stage=check、checkIds=[]。每次按已记数组长度选一项，取检查、阶段和剩余预算的较小值，同步调用 ws.check。 | **实测阻塞点**。CheckRun 持久化、core.charge、游标追加分开提交。重启沿数组长度取下一项。finding 的 `taskId:check:definitionHash` 只合并问题，无法去重执行或计费。基础设施失败另走等待。 |
| [workspace/workspace.ts](../../../apps/server/src/workspace/workspace.ts#L230) 188～244、247～345、373～427，[core/gate.ts](../../../apps/server/src/core/gate.ts#L670) 670～685、917～930 | runCheck 校验归档 SHA，分配内存 UUID 和临时目录，解包、准备依赖后调用 runOfflineCheck。可写范围含临时副本与 TMPDIR，日志分离。普通调用未传 control。 | 完成后提取报告，复制日志并记摘要，写 checks 文档，含任务、候选、argv/哈希、itemKey、检查集、平台、结果和清理。树与契约靠候选关联。实际运行后清理不明会留目录。盲测与质量探针另走门禁证据。缺少预先登记的普通执行身份、持久领取和独立完成记录。 |
| [workflow/workflow.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/workflow/workflow.ts#L1180) 648～685、761～788、1180～1220、1460～1494 | QA 首次失败验证和新增验收文件覆盖基线同样经 ws.check。后者另用 acceptanceReplay 的候选、spec 和 checkRunIds 推进。质量探针与盲测分别走 probe 和 checkBlind。 | 这些路径也同步等待。红测证据、覆盖基线、探针与盲测的用途不同，不能按相同 argv 相互替代。本次只让普通实现候选等待。 |
| [workspace/offline-check.ts](../../../apps/server/src/workspace/offline-check.ts#L216) 138～250、277～290，[runtime/check.py](../../../packages/harness/runtime/check.py#L13) 13～74 | 自检后 Seatbelt 执行，Node 同步 spawnSync 的外层上限为检查时限加 15 秒。Python 新会话、TreeGuard、输出合计上限及总超时。 | 普通检查只走 stdout JSON 返回结果，解析失败无法确认静止。仅传 control 时轮询 cancel，并将 jobId 与 cleanup 通过临时文件、fsync、原子改名保存为 receipt.json。该文件不含完整检查判定。 |
| [checks/trial.ts](../../../apps/server/src/checks/trial.ts#L345) 239～269、287～344、345～425 | 对照路径为试跑。用 check_trial_jobs 持久化作业及条目，先记 running，再传 control 调用 runOfflineCheckAsync。按条目 ID 写 check_trials。 | recover 处理非本进程的未完作业，写 cancel 并核对同一 jobId 的静止回执，证明不足保留项目槽和目录。只可复用此机制的既有证据，尚不能据此恢复普通检查的结果。 |
| [workflow/merge-replay.ts](../../../apps/server/src/workflow/merge-replay.ts#L274) 274～362、398～495、499～593 | 合并项 verifying 指向重放候选。按重放版本串行 map 调 CandidateChecks，高风险或有测试验收项时另建基线并覆盖验收文件。门禁上下文 attemptId 为 entry.id。 | 环境故障保留 verifying 和 wait_detail。质量探针、盲测等完成后事务封存风险与门禁，复查通过转 merging。按证据链、候选树、spec、检查集、策略、条目、规则、argv 和检查 ID 复核。无逐项领取或续跑游标，重入 verifying 可重跑整批。 |

### W · 重放、钩子、签名、推送和本地同步

| 位置 | 意图、键与执行权 | 外部事实、回执与重启行为 |
| --- | --- | --- |
| [store/schema-v6.ts](../../../apps/server/src/store/schema-v6.ts#L40) 40～72，[workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L351) 351～450、717～739、2007～2109 | 新入队核对 DONE 与当前候选，保存原候选、目标分支、检查集版本、位置。idempotency_key 全局唯一，重复命中只比项目和任务，未复核候选及消息。项目内 position 唯一。 | 每次从非终结队首继续，按状态决定推进或等待。队首约束没有独立进程的领取代次。每 10 秒复查等待条件及已交付条目。已合并条目的推送重试可在队首检查前处理。 |
| [server/app.ts](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L1721) 1721～1774、3604～3629，[workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L1700) 1700～1757 | 手动 merge_process_next 与定时处理共用 processMergeEntry。已交付条目手动重试须显式 autoPush。另有提交说明编辑与队列取消入口。 | 取消排除 signing、merging、pushing、merged、reverted。表约束有 signing_wait，未见持久化的 signing 运行态。未来并行时需复查能否取消、何时失去写入权。 |
| [workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L740) 560～589、690～715、740～851，[workflow/merge-replay.ts](../../../apps/server/src/workflow/merge-replay.ts#L170) 53～209、211～272 | 计划核对本地、远端、源门禁与身份，写目标、本地和远端起点、远端名、检查集版本。目标偏离原基线时取项目当前版本。原候选缺 commit 时先过钩子补对象，再 merge-tree --write-tree，过重放钩子并建单父提交。 | 冲突或拒绝进入关联处理。saveReplay 先建归档，再同事务保存 replayOf、mergeEntryId、commit、树、版本、resulting_candidate_id、verifying 和事件。重入核对父、树、归档摘要、原候选、契约和输入，目标或版本改变则 resetPlan。归档和对象创建先于入账。 |
| [workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L642) 642～688、803、830、860，[git/hooks.ts](../../../apps/server/src/git/hooks.ts#L105) 105～121、155～299，[git/message-wait.ts](../../../apps/server/src/git/message-wait.ts#L196) 196～273 | 临时工作树执行离线 pre-commit、commit-msg，默认各 300 秒。preCommitKey 绑定 parent、tree、pre-commit 摘要，供编辑说明时判断能否复用。 | commit-msg 拒绝且文件未改时保存 message_wait、阶段、父、树、指纹、文本和输出，等待用户编辑。编辑重验通过后按阶段回 verifying / merging。人工干预幂等键只记干预。未见每次钩子的独立领取和成功回执，重新进入主流程仍可能再跑。 |
| [workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L862) 853～903、2091～2105，[git/sign.ts](../../../apps/server/src/git/sign.ts#L147) 27～68、104～140、147～246，[git/commit.ts](../../../apps/server/src/git/commit.ts#L72) 72～116 | 项目要求或 commit.gpgsign 均可触发必签。无要求时直接 commit-tree。SSH 预检配置和 agent 列表，OpenPGP 走 [gpg-nopin.sh](../../../packages/harness/runtime/gpg-nopin.sh)，签名命令上限 30 秒。 | 失败保存 signing_wait、原因与重试时间。成功核对签名头、目标未移、父和树，事务写 squash_revision、签名状态、说明及 pushing / merging。这里的签名头检查无法证明密码学验签。没有签名调用的独立尝试键。 |
| [git/git-child.ts](../../../apps/server/src/git/git-child.ts#L6) 6～23，[runtime/git_child.py](../../../packages/harness/runtime/git_child.py#L13) 13～47 | 签名、fetch、push 经 spawnSync 启动 Python，外层时限加 10 秒。Python 为 Git 建新会话，用 TreeGuard 监管，合计捕获 1 MiB 后继续排空。 | 124 映射为空状态，未确认静止返回 125。只返回状态和输出，未持久化进程身份与清理详情。merge-tree、普通 commit-tree、update-ref、read-tree 等另走直接同步 Git 路径。 |
| [git/push.ts](../../../apps/server/src/git/push.ts#L257) 46～99、104～122、206～254、257～337，[workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L1042) 573～589、1042～1152 | 检查 fetch 与 push 目的地一致、非镜像，fetch 更新跟踪引用。rev-list 逐 SHA 查同项目同分支已交付记录，拒绝夹带用户提交。先提交 pushing 与 squash，再在临时检出该 SHA 的工作树快进推送，执行 pre-push。fetch 与 push 默认各 120 秒。 | 重启由 finishDelivery 复核树和父。远端已包含该 SHA 则补账。尚未写入时复核门禁、检查版本和签名，恢复时若远端不可知则保留。发送报错后再查远端，已到达可补记，非快进回 rebasing，其他错误可记失败。写 push_result、状态、事件后进入 merging。 |
| [workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L931) 905～962、1187～1197 | 显式重试使用已有 mergedRevision，只有 local_ahead_mq_only 才再次发送。先写 push_status=pushing，后记成功或失败。 | 已交付但推送中的条目经 reconcileDelivered 回查。设计 §20.4 将 squash SHA 列作推送 Effect 键，当前实际依据为 merge_entries 与 SHA，未见独立 Core 推送 Effect 或单次发送的领取凭据。远端包含 SHA 能证明交付，无法证明钩子或传输尝试次数。 |
| [workflow/merge.ts](../../../apps/server/src/workflow/merge.ts#L968) 77～188、968～1040、1153～1212 | writeLocal 核对目标旧值、祖先关系、检出工作树、已跟踪修改、未跟踪和忽略路径碰撞及进行中操作。update-ref 比较并交换，再逐工作树 read-tree -m -u。中途失败有条件回滚并尝试恢复已更新目录。 | 若引用已到 SHA，核对索引是否已一致，或仍在旧树且工作文件未改，才补同步。未发布且引用未写时可重算计划或等待工作树。记录 merged、merged_revision、pre_merge_base 与 local_sync。pending 周期复查后代关系或补写。缺少逐工作树完成与回滚回执。 |

### 三个重启窗口的风险

“未领取”指业务意图已存在、执行者尚未取得执行权。没有独立领取记录的路径只能标出近似边界。“外部完成未入账”也包括已有部分记录、业务迁移尚未完成。下表用于主线安排复核，**均为静态判断**。

| 操作 | 未领取 | 运行中 | 外部完成未入账 |
| --- | --- | --- | --- |
| A 启动 | pending 可按原 run 重查。若已写 sending 但尚未插入 native job，空账本只能判 unknown，可能长期占用。 | queued 有文件锁和条件更新。worker 在 starting、running、closing 失联时归属可能不明。不能按租约或 PID 消失释放。 | 可从 launchReceipt、completion、cleanup 分别补启动、结果、停写。会话已建但尚未写回时缺证据，禁止另起写者。 |
| C 普通检查 | 只有候选和数组游标，重启无法区分未启动与刚拉起。 | 服务同步等待，普通检查无持久 control、PID 归属或活跃条目。控制器退出后原检查与新检查可能重叠。 | stdout 结果可丢。CheckRun 先入库，再记预算，再追加游标，期间中断可能留下孤立记录、重跑或重复扣费。 |
| W 重放建树 | 队首与目标计划可读，无法判断具体步骤是否被领取。 | Git 写对象、钩子与归档期间没有按工作区或目标引用持有的独立执行身份。 | 对象或归档已产生但未 saveReplay 时缺关联，重进可能重建。已存候选须验证绑定与目标再用。 |
| C 重放检查 | verifying 指向候选，缺逐项进度。 | 批量同步执行，旧进程、目标再变、检查集变动或取消时，队列状态不足以证明已停。 | 零散 CheckRun 与最终门禁封存分开，整批可能重跑。旧回执不得放行另一棵树。 |
| W 钩子、签名 | 计划或等待原因可见，缺少本轮调用身份。 | 子进程与临时工作树无独立持久归属，不能靠等待态判定是否仍在写。 | 钩子已执行或签名对象已创建，若结果尚未入账可能重复调用。已知 squash 应先查父、树和签名要求。 |
| W 推送 | pushing 与 SHA 可恢复，新写前仍须复核授权、范围与目标。 | pre-push、传输及接收端写入无法通过单个状态区分。超时或本地退出不足以证明远端失败。 | 先查远端是否已包含原 SHA，已到达只补回执。发送失败且复查也失败、远端被改写或配置变动时结果仍可能不明。 |
| W 本地同步 | merging 与 squash 可恢复，写前仍须查真实引用和全部工作树。 | CAS 与逐工作树更新之间可出现部分成功，回滚也可能遇到用户改动。 | 引用已更新时先核索引与本地文件。远端已成功、本地未同步只补本地。须复核后代引用与多工作树部分成功的判断。 |

跨窗口保留 R4、R5、R19 的约束。停止受理和停写证明分别核对，无法确认时保留占用，禁止冻结、改派或盲目重做。检查证据按任务、阶段、候选树、契约、输入、策略、检查集和具体检查项判定，合并再核目标引用。重复、过期、取消后迟到的结果不得推进新一轮或重复扣费。未提出字段或迁移，后续若需加字段，由主线先安排迁移、旧库升级、重启及回退验证。

### 可复用的既有证据与边界

- [core.test.ts](../../../apps/server/tests/unit/core.test.ts#L11) 11～124、216～328 与 [effect-polling.test.ts](../../../apps/server/tests/unit/effect-polling.test.ts#L19) 覆盖事务故障、旧代次、停写和 unknown 轮询。[P1 报告](../p1/report.md)限定模拟驱动。[native-driver.test.ts](../../../apps/server/tests/unit/native-driver.test.ts#L111) 48、111～192 与 [P2 报告](../p2/report.md#L29)有受控的控制器崩溃、原监管存活与取消证据，未覆盖监管者被杀或整机重启。
- [service.test.ts](../../../apps/server/tests/unit/service.test.ts#L128) 核对健康接口，[p6-checks.test.ts](../../../apps/server/tests/unit/p6-checks.test.ts#L359) 78、359 和 [p6-check-trials.test.ts](../../../apps/server/tests/unit/p6-check-trials.test.ts#L145) 涉及试跑超时、停止和占槽。[P6 报告](report.md)说明试跑和离线环境。[p6-revision.test.ts](../../../apps/server/tests/unit/p6-revision.test.ts#L108) 108、216、302 涉及修订停止顺序、超时及复用。以上未替代本次普通候选检查反例。
- [41.1 报告](merge-delivery-20261212.md)与[正常入口用例](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/tests/acceptance/trusted-delivery.ts#L259) 259～663 已记录 17 项回归，以及隔离 SSH、钩子、本地裸仓库、目标再变、旧证据、远端成功丢回执、CAS 后恢复和用户文件保护。OpenPGP 在该报告中未运行。沿用既有结论的版本和环境限制，本轮未重跑上述用例。

### 41.2 签收后待核对及主线决定

| 依赖 | 待核对条件 |
| --- | --- |
| 41.2.1～2 | 复查脚本角色及指纹、唯一开发者、历史写者和独立审查资格。确认配额与容量来源，按签收后的规则证明 B 有空槽，不依赖当前写死的并发数。 |
| 41.2.3～4 | 分开临时忙、项目上限、占用、范围重叠、无资格和额度受限。对照[撤销审查资格反例](merge-delivery-20261212.md#412-交接反例)，核对 A 的候选、请求、待办和解除动作，避免 B 因别的阻塞被误判。 |
| 41.2.5 | 从实际入口核对已选角色、RoutingDecision、Attempt、launch Effect、槽位及工作区是否同事务、可唯一关联。用签收后的派工事实校准 B 的启动观测，并复查本夹具在两个 tick 间入队的时机。 |
| 41.2.6～7 | 复核重试、撤销、恢复及旧回执交错时的唯一派工、保留占用和释放次序。核对 tasks_get、needs_you_list 与舰队所见事实，保留 41.1 和 41.2 默认回归。 |

主线需确定普通检查取消受理后采用主动中断还是等待有界退出，以及没有持久监管回执时的人工对账依据。还需明确合并队首、显式重试与本地补同步共享同一目标时的排他范围，以及无法确认签名、推送、部分同步结果时允许继续的证据。以上均待主线决定。

本轮只验证独立慢检查及其提前失败清理。未运行全量、真实模型、原生 Agent 恢复、Git 故障实验或 41.2 签收后的复验。未触碰日常服务和数据库，未执行合并、推送或部署。
