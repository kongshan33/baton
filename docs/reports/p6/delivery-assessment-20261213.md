# 41.6 交付风险与后续投入评估

2026-12-13 · **建议先让合并队首的阻塞原因和安全动作可见，再决定是否扩大使用。** 本次只评估。主线仍停在 41.4.6，41.4～41.6 未签收，用户尚未选择方案。

| 判断 | 依据 | 对下一步的影响 |
| --- | --- | --- |
| 当前存在可复现的静默停滞 | 同一已入队任务先后失去目标分支、Git 作者身份。两种条件下各观察 10 次，含重启，队首无进展，待办均为 0。仅显式推进返回 409。[逐次观测](queue-stall-20261213.json) | 先处理已知阻塞，保留原有写入保护。没有证据表明发生了错写，也没有发生率估计 |
| 正确判断仍需真人验证 | [原版](user-decisions-20261213.csv) 3 次都在 10 秒内，1 次错误选择合并。[改版](decision-report-review-20261213.md)只验证了页面行为 | 继续尊重暂不计时的决定。单独保留独立性误读的风险 |
| 无法判断哪类日常任务更省心 | [日常记录](user-impact-20261213.md) 0/30，对照 0。合成例中计入一次失败就会反转成本方向 | 不承诺节省，不据此减门禁、扩面或发布 |

## 41.6.1 按目标架构核账

**预期**　沿[总体架构](../../internals/architecture.md#总体架构)的 14 个节点核对命令、裁决、执行、恢复、展示能否衔接。依据[任务卡](../../internals/specs/coordinator-command-center/tasks.md#task-41-6)、[需求](../../internals/specs/coordinator-command-center/requirements.md)、[执行契约](../../internals/specs/coordinator-command-center/design.md#目标架构的执行契约)和[范围决策](../../internals/specs/coordinator-command-center/design.md#416-证据与范围决策)。适用 [0027](../../decisions/0027-delivery-first.md) 的交付优先次序。

**实际**　四段路径均有代码和部分入口证据。合并前置错误从 M 到 DB、V 的传递有实缺，DB 到 V 的日常人工和漏检统计还需外部记录。以下区分实测、源码推断与未测。短标识在同一行所引的报告或附件中展开，任务号、运行号、候选号和 Git 提交分开使用。

### 版本与证据索引

本次工作树为 `875759ae094f81f26fa3cd5e0cbc055a1d2764b9` 加既有 41.5 改动。[统计代码](../../../apps/server/src/workflow/metrics.ts)和[测试](../../../apps/server/tests/unit/stats-export.test.ts)的 Git blob 分别为 `105c8d2fe50aff3e218608d806add346a2cfd1b5`、`e7accdcd5cd87fcf58e77469bd9893a64c2766df`。本轮没有修改产品、用例、策略、架构图或监管指纹。

| 证据与版本 | 实际入口、代表性观测 | 可复用的边界 |
| --- | --- | --- |
| [41.1](merge-delivery-20261212.md) · [附件](merge-delivery-20261212.json) · `fbba994` 加当时工作树 | [指挥台命令与真实 Git](../../../apps/server/tests/acceptance/trusted-delivery.ts) 17/17。目标把上限改为 5 时，乘法候选得到 6，重放失败，保留原 DONE 和关联修复草稿，目标未变。改为 7 时新树通过 v2 的两项检查 | 附件 `sourceSha256` 27/27 对应 `cb16fdf`，现树 10/27 相同。模拟开发与审查，本地裸库及 SSH。未测 OpenPGP 和生产远端 |
| [41.2](routing-20261212.md) · [附件](routing-20261212.json) · `cb16fdf` 后的修改 | 同一正常入口 11/11。任务 `cded2d29`、候选 `a85034fb`、请求 `ee5708cf`，受阻决定 `2396b55a` 无启动，恢复决定 `8e212d28` 只产生审查运行 `ea3b4758`，原检查保留 | `codeSha256` 27/27 对应 `dba25c6`，现树 10/27 相同。脚本执行者和模拟额度，单写者交错顺序 |
| [41.3](execution-20261212.md) · [时间线](execution-20261212.json) · `a7d19a1` → `55e04e7` → `08fd2f9`、`1f65208`，修订 `d894e46`、`2dafd1b` | [慢检查](../../../apps/server/tests/acceptance/slow-check.test.ts)释放前 0/6 → 6/6。[恢复矩阵](../../../apps/server/tests/acceptance/operation-recovery.test.ts)三类执行器各覆盖未领取、运行中、外部完成未入账，分别核对正常、取消、过期，27/27 | 与 `4193663` 对照，操作队列、工作进程、原生驱动、迁移及慢检查用例相同，App、内核、门禁和合并已有后改。[第二轮整合](round-2-integration-20261212.md) `beca4f4` 补取消权限与正式执行投影 |
| [41.4](user-decisions-20261213.md) · [第三轮整合](round-3-integration-20261213.md) | [原版浏览器](decision-browser-20261212.md) `8f9d939`，用例 `b067bec`（源码 SHA-256 前缀 `9a422439`），9 项有通过记录。`f404c0e` 另核菜单与解除阻塞。续签修正 `cd350a4`，三门禁 `d5fea92` → [改版](decision-report-review-20261213.md) `ec51c41`，用例 `5bb53c3`（`aa87f156`），4 项有通过记录 | 包括定向复测。当前[用例](../../../apps/server/tests/acceptance/decision-browser.test.ts)为后版。对比 `ec51c41` 的服务端源码、Web、macOS、监管，仅统计代码变化。原版[真人记录](user-decisions-20261213.csv)另绑定展示脚本 `2ace27f0` |
| [41.5](user-impact-20261213.md) · 本次评估底本 | `080e8dc` 接入的[离线工具和样例](sampling-calculation-20261213.md)经独立复算 5/5 组一致。[daily_v1](sampling-v1/README.md)确定真实记录、分层与归并 | [主表](sampling-template-20261212.csv)及辅助表都只有表头。工具只复算合成数据，不接收真实记录 |

源码摘要相同仅证明相应文件字节未变。以上实测沿用各自的版本、失败记录和复测范围。当前默认回归及新反例另列，不把历史实验升级为当前生产证据。

### 节点对照表

左列按总图编号。源码链接指本次工作树，实测栏的阶段号对应上表。职责按实际调用划分，图中节点不要求各占一个进程。

| 节点与实际入口 | 责任与已验证路径 | 尚缺路径和失效后果 |
| --- | --- | --- |
| UI · [Web 汇报](../../../apps/web/src/components/ReportView.tsx)、[MCP](../../../apps/server/src/cli/mcp.ts)、[菜单](../../../apps/macos/Sources/BatonMenu/Service.swift#L137) | 分渠道显示动作、返回原任务。41.4 任务 `1c85a0bc` 的菜单通过兑换回到原请求 `238e1933`，恢复后计数 1 → 0。改版能区分检查失败和缺证 | 原生路径程序驱动，未手点系统横幅。真人旧版误读独立性，改版正确率未知 |
| API · [服务入口](../../../apps/server/src/server/server.ts)、[权限](../../../apps/server/src/server/permissions.ts#L214) | 核身份、渠道、项目和高风险操作。41.4 R2 `a780e0cc` 页面读后切到 MCP，提交 403，新增条目 0 | 仅覆盖受测入口。若信任旧页面或扩大菜单权限，受限主体可能借用旧授权 |
| CMD · [命令分派](../../../apps/server/src/server/app.ts#L1170)、[报告操作](../../../apps/server/src/workflow/report-actions.ts#L131) | 分别验证入队、返工，重读候选、契约、报告版本。41.4 R3 `fb99c05d` 换目标、R4 `5bf439c2` 换候选均 409，无新写入 | 入队瞬间的授权不能预知后续外部条件。复用旧动作会导致错队或错误返工 |
| CORE · [状态机](../../../apps/server/src/core/core.ts#L1232)、[推进](../../../apps/server/src/workflow/workflow.ts#L959) | [授权启动](../../../apps/server/src/workflow/contract.ts#L1615)后推进、核对恢复与停写。41.4 S1 `3dd5b81c` 已受理，仍占用，确认后才 CANCELLED。41.3 独立任务运行 `bed25974` 一次 | 未穷尽所有修订和故障交错。若把取消受理当停止，会出现双写者 |
| S · [资格](../../../apps/server/src/agents/registry.ts)、[路由](../../../apps/server/src/workflow/router.ts#L620)、[调度](../../../apps/server/src/workflow/scheduler.ts#L89)、[派工](../../../apps/server/src/workflow/dispatch.ts#L134) | [预览与调度共享事实](../../../apps/server/src/workflow/routing-facts.ts)。满载或范围冲突释放后自动推进，资格或额度不足经原请求恢复。41.2 的三次决定仅开发、恢复审查各启动一次 | 未覆盖所有真实指纹和额度轮换。漏核会自审，混淆满载和失效会静默排队 |
| G · [裁决](../../../apps/server/src/core/gate.ts)、[重放证据](../../../apps/server/src/workflow/merge-replay.ts#L171) | 绑定当版候选、契约、策略与检查。41.1 旧检查或旧审查不能批准新树。41.4 改版 `f3690906` 第三道失败，`d51a7ec3` 清掉回执后缺证 | 不能证明检查覆盖所有业务边界或模型不漏检。错误复用旧证据会误放行 |
| M · [队首推进](../../../apps/server/src/workflow/merge.ts#L2161) | 维护独立合并状态、FIFO、冲突、重放与同步。41.1 目标二次前进重新规划，冲突修复后需再入队 | **当前已复现**两种前置错误没有可见阻塞。后续同项目条目有被队首挡住的风险 |
| DB · [事务](../../../apps/server/src/store/store.ts#L18)、[迁移](../../../apps/server/src/store/migrations.ts#L444) | SQLite 保存决定、证据、请求、意图。41.2 回滚无孤立派工，41.3 [v9 → v10 及备份恢复](../../../apps/server/tests/unit/migrations.test.ts)覆盖旧库 | 未验证断电损坏、多内核并写。事务外误记成功可使恢复跳过必要校验 |
| Q · [操作事务与领取](../../../apps/server/src/core/operations.ts#L226) | 业务决定与意图同提交，提交后按归属领取，A 复用 Effect。41.3 未领取重启和领取后启动前的窗口有对照 | 意图未建立时没有可供 Q 重试的工作。本轮反例 `ops=0`，仅增加消费次数无助恢复 |
| A · [原生驱动](../../../apps/server/src/agents/native-driver.ts)、[监管](../../../packages/harness/) | 按尝试和代际执行、上报与确认停写。41.3 脚本矩阵、[原生驱动对端](../../../apps/server/tests/unit/native-driver.test.ts)和 Python 监管 37/37 分开计 | 未逐家复验当前真实模型与工具指纹。错误归属会释放仍在写的工作区 |
| C · [工作进程](../../../apps/server/src/workflow/operation-worker.ts)、[隔离检查](../../../apps/server/src/workspace/workspace.ts) | 普通和重放检查返回关联回执。41.3 外部完成后重启仅记一次，版本变化不推进游标。慢检查 `e49897a8` 确认静止后取消 | 未逐种工具和报告格式注入故障。重复消费会重复计费，过期结果可能污染门禁 |
| W · [Git 执行](../../../apps/server/src/workflow/operation-worker.ts)、[推送](../../../apps/server/src/git/push.ts#L206) | 按计划运行钩子、签名及目标写入。41.1 夹带本地提交被拦，41.3 本地 SSH 拒推后同 SHA 重试 | 未覆盖生产保护分支、所有签名后端和网络分区。盲重试会夹带提交或重做钩子 |
| R · [回执处理](../../../apps/server/src/core/operations.ts#L363)、[恢复探针](../../../tools/probe-operation-restart.mjs) | 重查尝试、版本、占用及外部事实再交 CORE。41.3 `aaf61d8` 的 SIGKILL 记录中 C `b8a15803` 恢复入账，W `c7e94fd3` 取消 | 未验证整机崩溃或所有远端不确定结果。归属不明时仍须保留资源，禁止未经核实重放 |
| V · [待办](../../../apps/server/src/server/needs-you.ts)、[执行投影](../../../apps/server/src/core/execution-view.ts)、[门禁](../../../apps/server/src/workflow/assurance.ts#L56)、[统计](../../../apps/server/src/workflow/metrics.ts) | 从事实生成任务、动作和报告，回到 API 重新校验。41.4 已替换请求 `2aba13de` 拒绝旧操作。41.5 知识对照阻止重复 ID 放大 | 合并前置错误没有待办来源。显式接受、人工用时与完整质量观察窗需另记，缺失时不能推断收益 |

## 41.6.2 交付风险先行

**预期**　只写入有权交付且已验证的内容。遇到不确定性要保留事实、资源和可执行的下一步。**实际**　五类风险中有一类在当前工作树复现。其余结论仅限列出的反例和路径，未测部分均保留未知。

| 风险及责任节点 | 正例、反例与判断 | 仍需守住或补证 |
| --- | --- | --- |
| 错写 · CMD、G、M、W、R | [旧反例](delivery-baseline-20261212.json)审过树 `3d22e47f`，实际树 `84d4f0a7` 的绑定门禁为 0，断言失败仍写入，离线核验却通过。41.1 修复后组合失败、二次前进和夹带提交都被拦下，冲突修复单独审查。原生 Git 曾覆盖同名忽略文件，另有[控制层回滚保护](../../../apps/server/tests/unit/prop-100.test.ts) | 保持 R10、R20、R25 的目标复读、最终树绑定、范围与钩子检查。要扩至真实远端，须另证保护分支与拒推后双方历史，不能只看离线验签 |
| 重复操作 · S、DB、Q、A/C/W、R | 41.2 同一请求重复重试和重启仍只派一次审查。41.3 重复、过期回执未使旧目标生效。SSH 本地拒推后显式重试，两个阶段分别核到同一笔 `ef4cfa5c`、`70fd2979` | 外部完成和本地提交之间仍有窗口。不能承诺任意工具的外部副作用恰好一次。失联要查尝试、进程、引用、接收端和原回执，不能靠新请求重新执行 |
| 越权 · UI、API、CMD、S、G | 41.4 的 403 与 409 阻断旧操作。41.2 拒自审、拒无资格派工。原版真人误判没有发出写请求，不能据此断定越权，也不能靠角色标签证明独立性 | 保持 R2、R3、R12、R34、R10.17。权限在执行时复核，菜单仅返回原事项。[移出依据](../../../apps/web/src/components/MergeQueueView.tsx#L327)为条目授权和活动执行的允许动作，执行记录为空本身无授权效力。生产信任根及独立人审仍需[远端证据](remote-authority-20261211.md) |
| **静默停滞 · M、DB、V、UI** | [41.2 原任务](routing-20261212.json) `d597ab2a` 无合格审查者，40 次调度无请求，该类现会等待输入。**本次队首失去前置条件仍没有待办**，见下表 | 修复应保留 FIFO、跨项目隔离及安全撤回。它与 R9 范围冲突、暂时满载、额度不足和停写未确认的处理不同 |
| 交付后漏检 · G、DB、V | [隔离转发演练](delivery-closure-20261211.md)首投 HTTP 200，本地却无该事件，约 193 秒才提示心跳超时。原生补投 `3858958743683203072` 后水位 4 → 5，修复草稿仍 1 份。[旧审查校准](review-calibration-20261211.md)两入口共用模型与题目，各自漏检 0/4 的 95% 区间上限仍为 60.24% | 只能证明特定传输、去重和评测。按交付记录发生时间、收到时间、连续覆盖和独立归因。无事件、未监测、断流或未满窗都不足以证明无漏检。当前生产漏检率未知 |

### 本轮新增反例 · 已入队，前面没有其他条目

**预期**　目标或提交身份失效时停止写入，能看清原因、受影响条目和下一步。**观测**　[任务 `19318c55`、候选 `a0116dea`、条目 `c363f951`](queue-stall-20261213.json) 在同一隔离仓库依次经历两个条件。两次显式请求之后再次查询，状态和待办仍无变化。

| 同一队首的条件 | 重开前 / 后的 App.tick | 每次读回 | 仅显式 `merge_process_next` 返回 |
| --- | --- | --- | --- |
| 原目标分支改名，原引用缺失 | 5 / 5 | 位置 1/1，`queued`，任务 DONE，待办 0，操作 0 | 409 `target branch missing` |
| 原分支名已恢复，本库 Git 邮箱为空 | 5 / 5 | 位置 1/1，`queued`，任务 DONE，待办 0，操作 0 | 409 `git identity missing` |

- **正常入口**　从仓库根将服务端测试编译到 `work/p0/` 的独立临时目录，仅运行一次文末观测脚本。使用[入口夹具](../../../apps/server/tests/acceptance/trusted-delivery.ts#L49)的 `start(t, undefined, root, {})`，脚本开发与审查，真实本地 Git、SQLite 和检查，无远端。通过 `tasks_submit → draft_edit → tasks_draft_start → App.tick` 达到 DONE，`f.enqueue()` 读取汇报版本，用同一键入队两次得到同一条目。
- **条件和读数**　仅在夹具仓库改名。每次 `f.tick()` 后等 25 ms，读取 `merge_queue_list`、`needs_you_list`、任务、条目、所属 operations 数和 HEAD。5 次后 `f.restart()` 关闭重开库并重建 App，再取 5 次，最后显式推进并读回。第二组先清空本库 `user.email`，再恢复原分支名，中间不推进。附件仅合并字段完全相同的快照，保留每次序号。没有手改业务表来制造阻塞。
- **范围**　每次 `wait_detail`、`blockingReasonText`、预览状态、预览说明、执行状态和压缩提交均为空。原 HEAD `ea00c78a` 未变，`canCancel=true`，最后通过 `merge_cancel` 成功移出。20 次观察来自一个目标，不能当成 20 个任务、两次独立试验或永久停滞证明。未测第二条目、跨项目同时推进、系统重启或该场景的实际屏幕。
- **源码定位**　[队首推进](../../../apps/server/src/workflow/merge.ts#L2161)进入 [advanceMerge](../../../apps/server/src/workflow/merge.ts#L799)，分支缺失或[身份缺失](../../../apps/server/src/workflow/merge.ts#L834)抛出 Conflict。[操作事务](../../../apps/server/src/core/operations.ts#L226)未保存可执行意图或阻塞原因。[显式命令](../../../apps/server/src/server/app.ts#L1742)映射为 409，[App.tick](../../../apps/server/src/server/app.ts#L3718)按项目捕获，服务可以继续，但[待办判定](../../../apps/server/src/projects/projects.ts#L111)不包含普通排队。按 [Web 分支](../../../apps/web/src/components/MergeQueueView.tsx#L548)推断，无后续任务标题和预览说明时会提示“等待前面的合并完成”。同项目后项不能越过队首，这是代码推断。
- **建议的验收反例**　保持两种故障，增加正常队首、第二条目和另一项目对照。原条目按原因只出现一个可追溯事项，变因时更新，重试和重启不重复。给出恢复原目标或补齐本库身份的指引，恢复后复核原授权、当前目标、候选、契约、检查集、独立性和写入范围。目标变化走重放或重新授权。不得猜测另一个目标、改写用户配置或越过队首。验证恢复、过期操作、撤回及迟到回执，只有相符的原意图可继续，旧事项随之失效。运行中仍等停写，签名、写引用、合并、推送保护不变。以上均待批准和验证。

## 41.6.3 人工投入、等待和质量

**预期**　按项目、启动风险和可比版本比较全部启动与同类配对。**实际**　[筛选流水](sampling-v1/screening.csv)未设 T0。下表的 0 只指已获准并入组的记录数。各差异取 Baton 减单 Agent，空分母不报 0。

| 项目 | 启动风险 | Baton / 单 Agent / 有效对 | 每个明确接受的人工分钟差 | 等待、无中途介入与首次可合并差 | 七天覆盖与质量差 |
| --- | --- | --- | --- | --- | --- |
| Baton 自身 | 普通文档 | 0 / 0 / 0 | 未知 | 未知 | 未知 |
| Baton 自身 | 标准 | 0 / 0 / 0 | 未知 | 未知 | 未知 |
| Baton 自身 | 高风险 | 0 / 0 / 0 | 未知 | 未知 | 未知 |
| 其他项目，尚无获准明细 | 普通文档 | 0 / 0 / 0 | 未知 | 未知 | 未知 |
| 同上 | 标准 | 0 / 0 / 0 | 未知 | 未知 | 未知 |
| 同上 | 高风险 | 0 / 0 / 0 | 未知 | 未知 | 未知 |

若有获准记录，其他项目分别展开，风险未知和混合版本另列。沿用 [41.5 方案](sampling-v1/README.md)的 60 天连续入组、每目标 30 天、每笔合并另跟踪 7 天。按项目、类型、风险、规模、难度及相容版本、验收和预算匹配相距不超过 14 天的不同目标，一对一不放回。30 件仅供诊断。

- **人工**　准备、认证、答复、主动排查、验收、返工按人去重，共用投入分摊一次。分子含所有启动，保留失败、取消、在途和无反馈。分母只认明确接受。DONE、可入队、拒绝、本地合并、推送成功各自记账。无接受时报原数和未知，缺时长只报已知下限。只数[操作事件](../../../apps/server/src/store/interventions.ts)会漏掉只读复核，终态导出也会漏掉未完和取消。
- **等待**　按原因及每个任务的时间并集另算被动等待。首次可合并分布须同时列未达到、进行中、已达缺时间和状态未知。41.3 慢检查未释放时健康、读任务、读待办、取消分别用 8、10、83、7 ms，仅说明这次服务可响应，不能换算用户节省的分钟。
- **质量**　[队列展示时间](../../../apps/server/src/workflow/merge.ts#L1779)取更新时间，可能受后续操作影响。[首次合并字段](../../../apps/server/src/store/migrations.ts#L374)在旧库迁移时有回填，要另核原证据。[项目受影响率](../../../apps/server/src/store/delivery-signals.ts#L12)统计已合并或撤销条目中出现信号或撤销的比例，接收时间及当前水位不能还原每笔交付的完整发生窗。应以[逐笔观察](sampling-v1/observations.csv)核缺陷、撤销、漏检、误拦与豁免，各报分母及缺测。

### 用不利样本挑战结论

| 已有样本 | 容易得出的判断 | 纳入反例后的判断 |
| --- | --- | --- |
| 真人 P01，原版 `8f9d939`，见 [A01 三行](user-decisions-20261213.csv) | 10、10、5 秒，超时 0/3，似乎足以简化确认 | K4 任务 `4ab90091`、候选 `80b690dd`，看了历史质量和审查红线后选合并，漏掉该次演练要求 L3 而实际只有 L2。H7 合并、D9 暂缓正确。总体 2/3，限于合并或拒绝的两次选择仅 1/2 正确。暂缓单列，不能代填 P6-11 |
| [改版参与说明](decision-timing-20261213/participant.md)与 Chrome 记录 | 三道门禁可独立展开，似乎已解决原误判 | 新题允许 L2。将来即使三张全对，也只能支持新题条件。独立性是否仍会被忽略需在另获同意后，用未见过的、有不同独立性要求的对照另证。两轮不合并，不改原判分 |
| [合成 sim](sampling-synthetic-20261212.csv) v1 标准，第 1、2 行对 6、7 行 | 配对子集人工为 10 ÷ 2 = 5 对 8 ÷ 1 = 8，差 −3 分钟 | 加回第 3 行未配对的额度失败，含 10 分钟主动投入，变为 20 ÷ 2 = 10 对 8，差 +2 分钟，另有被动等待 40 分钟。单个失败足以反转方向 |
| 同组等待与[观察证据](sampling-synthetic-evidence-20261212.json) | 两侧首次可合并中位均为 20 分钟，似乎等待和质量相近 | 一侧只含 10、30，另 1 件未达。对照只含 20，另 1 件未知。已证无中途介入 1/3 对 1/2，对照还缺 1 件介入判断。合并满窗覆盖 2/2 对 1/2，前者确认缺陷及撤销各 1，后者 d4 断流仍有迟到问题，不能比较确切缺陷率 |
| [合成复算](user-impact-20261213.md) v1 高风险和 v2 | 删除失败或把空格算 0 会得到表面可比的单价 | v1 高风险取消 1、DONE 后拒绝 1，8 ÷ 0 未知。v2 标准至少 6 分钟，缺 2 格，另有在途。v2 两层覆盖均为 0/1，分别无监测和未满窗待归因，不能宣布零缺陷 |

**适用范围**　可复用有明确契约、确认检查及已认证独立审查的隔离任务，验证重放拦截、恢复和待办。**不适用**于将演练或合成数字外推到生产、以短耗时代替正确判断、在来源不明或写者未停时继续交付。**证据不足**以推荐任一项目或风险层改用 Baton 来节省人工。真实样本到位后，除全部启动和配对两表，还应逐件去掉最大投入目标及其对照、单列失败与缺测，再看方向是否稳定。现在无法做真实离群值分析。

**独立出口**　[P5-02/03](user-impact-20261213.md#p5)不并入上表。知识对照曾可用同一 ID 重复充数，当前组内去重、组间重叠拒绝。[历史基准](../p5/report.md)两组各 2/2，95% 区间同为 15.81%～100%，均未达到每组至少 10 个独立样本及知识组区间整体更高的要求。重复通知、错误归属、陈旧知识、跨项目串用四类均无本轮日常观察，不能登记为零。

## 41.6.4 用同一标准比较四个方案

**预期**　先排查错写、重复、越权、静默停滞及漏检，再评价人工、等待、判断正确性与质量覆盖。**实际**　只有队首阻塞有当前版本的直接失败证据。成本按新增工作和外部依赖估计，缺工时与发生频率，不能折算回报。表中条件是建议的验证方式，未获授权，也不替代产品出口。

| 方案 | 已观测问题和受益任务 | 节点与成本 | 成功条件 | 失败退出与回退 | 什么证据会推翻当前排序 |
| --- | --- | --- | --- | --- | --- |
| **继续修复，建议优先** | 队首失去原目标或 Git 身份时无从得知。直接受益的是已显式入队、尚未开始写入的任务，间接受益的是同项目后项 | M、DB、V、UI、CMD，涉及阻塞归属、恢复、撤回和跨入口回归。中等，若须迁移另估 | 两故障均能从正常入口看到同一事项与安全动作。重复推进及重启无重复，恢复后按当版事实最多交付一次，其他项目可前进，无新增写入风险 | 若新增错误写入、越权、重复待办、丢占用或阻断正常队列，停止变更，保留原队列和回执，恢复上一版保护并核实在途事实 | 同版正常入口能稳定给出等价可达的阻塞和恢复，或发现更紧急的错写、越权证据，应重排优先级 |
| **精简流程，暂缓再改** | K4 误读，真人反馈复核负荷高。受益于多证据、多例外任务的人工审查者 | UI、V，复用三门禁、代码位置、缺证及独立性提示，仅比较展示顺序。开发较低，独立真人对照有额外成本 | 在等难度、同独立性条件且未见过的题目上，正确性不下降，误放行不增加，决定和追问负担减小，分别核 P6-11 | 出现新增误放行、忽略豁免或缺证，停止试验，恢复现有分层与明细，保留全部首次判断 | 若改版仍反复误读独立性，应提高优先级。若判断无改善或时间主要耗在认证、额度，则停止该方向 |
| **补采样，建议有来源后开展** | 各层 0 对，失败会改变比较结论。覆盖真实的普通文档、标准和高风险任务，含未接受与未合并 | DB、V 及授权记录人。已有空表，开发成本低，连续记录、配对、独立复算和随访成本较高 | 预登记后连续 30 个不同目标，可追溯无缺号，按层列出配对和未配、全部投入、明确接受、等待及覆盖。分母不足照实报告 | 无授权不开始。撤回授权、断号或失访时停止相应使用，按保管约定处置，保留允许披露的缺口和方法，不填造数据 | 若已有同口径、同版本、可核的授权明细，先复用。若记录负担本身明显改变行为或始终无可比对照，暂停并重审方法 |
| **有限试点，暂不建议** | 日常环境能否复现隔离结果未知。潜在对象仅限可回退、范围小、检查明确且能完整跟踪的低风险任务 | 全链路与项目负责人，需独立授权、监测、人工兜底和回退演练。四案中成本最高 | 先解决已知交付阻塞并核实真人决策和同类基线。另批项目、上限、期限及停止条件。受测范围无关键失守，覆盖完整且对照收益在计入失败后仍稳定 | 任一错写、重复、越权、无声阻塞、失去监测或无法确认停写即停收。保留现场，人工对账，确认停写后回到原流程，已写内容另行授权处置 | 若前置缺口均补齐，低风险同类对照显示稳定收益且质量不降，可重新提请。若单 Agent 同样可靠且成本更低，则取消试点建议 |

**反向检验推荐**　即使只采用对 Baton 最有利的合成配对子集，节省的 3 分钟也无法让队首错误可见。反过来，若静默停滞极少且授权用户能安全撤回，修复收益可能只限于诊断，支持缩小改动范围。当前没有足够依据重做整个调度或合并流程。原版误判与缺失的七天观察也使直接扩大使用缺乏依据。

## 41.6.5 选择状态、待决项与下一步

**预期**　给出可撤回的建议，明确谁决定、谁补证、从哪里继续。**实际**　建议保留现有架构和门槛，优先解决队首静默停滞。在有授权来源时补采样，暂缓精简和试点。尚无用户批准、实施排期或新决策，未替代任何已接受条目。

**若用户选择修复，主线第一步**　在[主规格](../../internals/specs/coordinator-command-center/requirements.md)先写清入队后失去原目标或作者身份的可见状态、事项去重、失效与恢复。对齐 R10.3～12、17，R20.21～22，R25.7、14 和 R13～14。R25.14 已覆盖启动前缺身份，R20.22 禁止有在途队列时直接改目标，仍需说明外部条件变化后如何返回原条目。再按 41.6.2 将两种故障做成正常入口失败用例，确认预期后才改行为。不要把任务 DONE 改回开发中，也不要让用户在队首未处置时改指其他分支。

| 未决或暂缓 | 待确认方和可接续动作 |
| --- | --- |
| 41.4.6、P6-11 | 用户决定何时恢复。届时由主持人运行 `node tools/task-41.mjs 41.4.6`，按[改版主持说明](decision-timing-20261213/facilitator.md)重核展示版本，独立记录[首次选择和用时](decision-timing-20261213/timing.csv)。原版误判、改版计时、独立性对照分别判读 |
| 41.5、P5-02/03 | 用户与记录保管人确认来源、项目、用途及保留期限后登记 T0。主线按 `daily_v1` 核对真实表及配对，独立复算人另核异常。知识基准和四类日常问题单独验收 |
| [产品清单](../../internals/product-spec.md)与[路线图](../../internals/roadmap.md) | P5-01 的 12 月 2 日[实测报告](../p5/report.md)记为通过，产品清单仍开，需由主线核适用版本与出口。P6 清单仅 14、30、34、35 已勾。调度、范围与合并 01～07、37，界面 08～13，渠道 28、检查版本 31 等只沿用局部证据。草稿、导入、撤销、保留与检查点等其他未勾项亦未在本轮重验 |
| P6-12 与汇报卡 | R13.6 要求在控件旁解释原因，P6-12 要求不隐藏。[汇报卡规则](../../internals/design-system.md#汇报卡展开规则v2-起)又规定只有具备资格才显示入队按钮。[现行汇报](../../../apps/web/src/components/ReportView.tsx#L1056)按授权显示原因和操作，41.4 R1 缺目标仍能返工，R2 降权后两个按钮均不出现。请产品方明确无权和临时不可用时的显示要求。保持服务端拒绝，不借此放宽验收 |
| 真实集成及桌面 | 主线和各接入负责人对照[任务清单](../../internals/specs/coordinator-command-center/tasks.md)复核 17.6 ACP、22.17 选择框与 TCC、23.11 协调者、33.8 自愈、34.3 通知。P7-01～06 仍开。P6-19 已并入 P7。按 [0019](../../decisions/0019-phase-adjustments.md) 和 [0025](../../decisions/0025-scope-trim-batch1.md) 保留阶段及范围边界，不因未勾恢复已移出入口 |
| 0026 与扩大范围 | [0026](../../decisions/0026-v09-architecture-and-performance-gates.md) 仍为 proposed。[39.1 隔离认证](../p0/mc-sandbox-certification.md)保留其受测边界，40.2 真实对抗评测未完成。先核 v0.8 真实环境及适用指纹。若将来提案重审，另列缺陷与良性集、置信区间、运行覆盖和人工成本，交用户决定。本轮未启动 v0.9、盲测、自动合并或发布 |

改变目标或放宽门槛须由用户明确决定，记录理由、反例、受影响证据并在[决策目录](../../../DECISIONS.md)链接被替代项。现有主线断点见 [TASK](../../../TASK.md)，无默认转段。

## 阶段验收与反向抽查

**环境**　2026-12-13，macOS 15.8.1 x86_64，Node.js 24.15.0，npm 11.12.1，SQLite 3.51.3，Apple Git 2.39.5，Python 3.12.0。版本适用范围见 41.6.1。检查的是评估能否回到证据，保留当前产品缺口。

| 检查 | 结论可追到的记录 |
| --- | --- |
| `node tools/task-41.mjs 41.6` 及 41.6.1～5 | 逐卡对照图、需求、设计和阶段任务。默认断点仍为 41.4。14 个节点、五类交付风险和四个选项均有对应的证据或缺口 |
| 错写与重复操作 | 从 41.1 的最终树 `84d4f0a7` 回到旧反例，再核 41.1 组合失败和成功重放。41.2 原检查 `01402937` 追到同一候选及一次恢复派工。41.3 附件 `recovery` 的外部完成正常行分别为 A `launch:d6e910d9`、C `8aebb431`、W `faf312d6`。与 `crossProcess` 的两次真实进程中断分列 |
| 当前队首静默停滞 | 从 `c363f951` 追到唯一任务、原候选、HEAD 及撤回。将附件按 `steps` 展开，逐字段比对原始观测，含基线、20 次推进、两次显式错误及读回、最后移出。**反例成立，未修复** |
| 人工与取舍 | 从 P01 首个误判回到原版 CSV 的 `4ab90091`，另对改版所允许的独立性等级。41.5 合成第 3 行改变方向，真实表仍空。由此保留未知，未给出真实收益估计 |
| 默认检查 | `npm run check` 一次通过，服务端及 Web 类型检查、Prettier 均通过 |
| 默认回归 | `npm test` 一次通过，服务端含默认 Chrome 用例 611/611，失败、取消、跳过均为 0。Web 18 个文件 196/196。没有失败复测。构建保留 PostCSS 未传来源和部分压缩包超过 500 kB 的提示 |
| 本次回归内的范围 | 交接与总图、编号读取 4/4。41.1 入口 17/17，41.2 入口 11/11 及浏览器联动 1/1，41.3 慢检查 1/1、恢复矩阵 27/27。41.4 资格、过期请求与汇报动作，41.5 知识对照去重均有通过记录。新队首反例尚未纳入默认回归 |
| 文档与证据 | 反查所引 21 个提交均在主线历史中。核对源文件摘要、样本标识、阶段复选框、引用路径和附录脚本摘要。41.1～3 原签收保留，41.4～6 未勾，`node tools/task-41.mjs` 仍返回 41.4。原有 17 个改动文件除 TASK 新增一条交接外内容未改 |

默认套件包含[架构与任务卡检查](../../../apps/server/tests/unit/delivery-plan.test.ts)以及[阶段交接和既有入口回归](../../../apps/server/tests/unit/delivery-handoff.test.ts)。本轮未另跑前五阶段的专项实验，未访问其他项目或日常数据，未新增真人、真实模型或生产远端验收。无新增产品能力，沿用 [PROJECT](../../../PROJECT.md) 的状态。

<details>
<summary>附录 · 唯一新增隔离观测的复现方法</summary>

在上述版本根目录运行。只对入口夹具创建的临时仓库施加故障。下面保存一次性观测脚本，SHA-256 为 `74a7e63830f9893fddc633bd9d09d5f40b55072c0e54a4b5f92eba21020aeaa5`。新运行会分配新 ID。按条件和字段核对，避免按旧 ID 断言。

```sh
(
set -eu
o=$(mktemp -d work/p0/assessment-41-6.XXXXXXXX)
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir "$o/build"
cat > "$o/queue-assessment.mjs" <<'JS'
import { start } from './build/tests/acceptance/trusted-delivery.js';
import { resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const root = resolve(import.meta.dirname);
const cleanup = [];
const seen = [];
try {
  const f = await start({after: fn => cleanup.push(fn)}, undefined, root, {});
  assert(f.repo.startsWith(root + sep));
  assert.equal(f.g(['remote']), '');
  const q = await f.enqueue();
  const {entryId, original, target} = q;
  const snapshot = (condition, step) => {
    const queue = f.rpc('merge_queue_list', {projectId:'p'}).queue;
    const item = queue.find(e=>e.id===entryId);
    const needs = f.rpc('needs_you_list', {projectId:'p'}).items;
    const row=q.row();
    const ops = f.store.db.prepare("SELECT count(*) n FROM operations WHERE owner=?").get('merge:'+entryId).n;
    return {condition,step, state:row.state, status:f.task(f.taskId).status, count:queue.length, position:item?.position,
      branchPresent:f.g(['branch','--list',f.branch]).length>0,
      waitDetail:row.wait_detail, blockingReasonText:item?.blockingReasonText??null,
      preview:item?.previewStatus??null, note:item?.previewNote??null,
      canCancel:item?.canCancel, execution:item?.execution?.state??null,
      needs:needs.map(n=>n.kind), ops, headIntact:f.head()===target, squash:row.squash_revision??null};
  };
  const diagnosis = async condition => {
    const record={condition, samples:[]};
    for (const step of ['initial','after_restart']) {
      if(step==='after_restart') f.restart();
      for(let i=1;i<=5;i++){ f.tick(); await wait(25); record.samples.push(snapshot(condition,step+'_'+i)); }
    }
    try { record.manual = f.rpc('merge_process_next', {entryId}).state; }
    catch(e) { record.manual = {status:e.status,message:e.message}; }
    record.afterManual=snapshot(condition,'after_manual');
    seen.push(record);
  };
  const before=snapshot('baseline','enqueued');
  f.g(['branch','-m','assessment-temporary']);
  await diagnosis('target_missing');
  f.g(['config','--local','user.email','']);
  f.g(['branch','-m',f.branch]);
  await diagnosis('identity_missing');
  const cancelled=f.rpc('merge_cancel',{entryId}).cancelled;
  const last={state:q.row().state,cancelled,headIntact:f.head()===target,remoteCount:f.g(['remote'])?1:0};
  console.log(JSON.stringify({taskId:f.taskId, candidateId:original.id, entryId,target,before,seen,last}));
} finally { for (const release of cleanup.reverse()) release(); }

JS
node "$o/queue-assessment.mjs" > "$o/readback.json"
)
```

</details>
