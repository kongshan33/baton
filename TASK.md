# 当前交接 · 41.4 用户决策（改版真人验收未验证）

**目标**　在保证实际交付可信的前提下，降低每个用户接受结果的人工时间。目标和取舍见 [0027](docs/decisions/0027-delivery-first.md)，验收逐条对照[任务 41](docs/internals/specs/coordinator-command-center/tasks.md#41-可信交付收口)。本页是唯一执行断点，旧对话无需恢复。

[目标架构](docs/internals/architecture.md#总体架构) · [打开总图](docs/internals/baton-target.svg) · [交付流程](docs/internals/baton-delivery.svg) · [分步任务](docs/internals/specs/coordinator-command-center/tasks.md#41-的分步执行说明)

**按编号接续**　`node tools/task-41.mjs` 读取当前阶段。指定阶段或子项时追加编号，例如 `node tools/task-41.mjs 41.2.4`。只执行点名范围，按图中的节点和反例核对结果。

## 对话卡独立增量 · R37.6～9

从 42 T 交接 `3aaf732` 分出 `codex/draft-chat-card`。[对话草稿卡](docs/reports/p6/42-chat-card.md)产品提交 `29a2abe`。Codex 0.177.4 显式调用、同版读取与拒绝错误版本已有隔离证据。Chrome 核对勾选、撤销、收起及 Web 同版跳转，任务仍为草稿。当前桌面连接报 `invalid credential`。后续在已连接新版服务的 Codex 中分别确认自然语言触发、直接展示和聊天端回传。保留 41 断点与 42 T 原验证范围，不据此签收阶段。

**新增需求 · planned**　[适配顺序](docs/internals/specs/coordinator-command-center/tasks.md#对话卡适配顺序)和[分客户端记录](docs/reports/p6/42-chat-clients.md)已登记。下一步先补握手能力判定与文字回退，首批核对 Codex Desktop 和 Google Antigravity App，再接入进度、待办和其他客户端。尚未实施本次增量，未扩大真实模型、全局配置或发布授权。

## 任务 42 并行交接

**42 调度**　i7.3

[任务 42](docs/internals/specs/coordinator-command-center/tasks.md#task-42) · [并行手册](docs/internals/parallel-42.md) · [R36～R43](docs/internals/specs/coordinator-command-center/requirements.md#requirements-42) · [设计](docs/internals/specs/coordinator-command-center/design.md#design-42) · [v3 图册](docs/prototypes/v3/README.md)。[A0](docs/reports/p6/42/baseline.md) 方案提交 `6fe8ba99c0a1b606205f3f63dd1c439c5895f0b3`，改版前 `4ad19ce`。**42.8.1 未签收**。[V 首次回归](docs/reports/p6/42-verification/v-i7.2.md)保留原失败，[T 定向复测](docs/reports/p6/42-verification/t-i7.3.md)已完成。未重跑全量，未进入 L、F。

**第一轮**　[I1 接入与回验](docs/reports/p6/42/round-1.md#i1-接入--i12)已完成，产品提交 `96e0b2fe6737e251fbec73576b76a42df0698866`。42.1.1～3 还未签收。I1 回执提交 `3ca8cce9cc3d652d12eb5845f37c4d96511054fc`。

**第二轮**　[I2 接入](docs/reports/p6/42/round-2.md#i2-接入--i21)已完成，产品提交 `3a999ca75c893d0be0baebfa955f60b8cdfcf8f2`。42.2.1～3 与 42.3.1～3 尚未签收。[原生端记录](docs/reports/p7/42/round-2.md)保留实机欠项。I2 回执提交 `2a70db1bb71cdba7d34aa321f2c670df4f542631`。

**第三轮**　[I3 接入](docs/reports/p6/42/round-3.md#i3-接入--i31)已完成，产品提交 `d0df8201936e9a0cb8dabe945da200a76bfbe040`。首页、个人视图、通知与报告按原事项接入。[菜单端记录](docs/reports/p7/42/round-3.md)保留实机欠项。42.4.1～3 未签收。I3 回执提交 `31bbe3020ea3f817502f6f936418ef7832314ee9`。

**第四轮**　[I4 接入](docs/reports/p6/42/round-4.md#i4-接入--i41)已完成，产品提交 `41b8cbc746d98d1b70e1a8de0f625eb8a1eefb40`。原事项、复验接续、单次依赖决定与等待停写已接线。仅静态核对，0 组产品测试，42.5.1～2 未签收。I4 回执提交 `cb1e17323a0a55653c57fc289312f5abc1966e05`。

**第五轮**　[I5 接入与只读证明](docs/reports/p6/42/round-5.md#i5-接入--i51)已完成，产品提交 `627fdeffe1a458b6b8cd9e2ea5e17fcaf06976d8`。42.6.1 固定提交在隔离库首次 4/7，定向复测 1/4、4/4。七个场景均有通过证据，[前后对照](docs/reports/p6/42/i5-readonly.csv)逐项一致。正式服务仅安排离线检查，原生审查受限，X 缺口见报告。未迁移用户库，未签收。I5 回执提交 `d0bc86b49fd9e0e8372f0e979401f0d855387f3a`。

**第六轮**　[I6 接入与分项证据](docs/reports/p6/42/round-6.md#i6-接入--i61)已完成，产品提交 `6fc06157869420c281f1ead64eb70283775b0af9`。42.6.2～3 首次 16/18，修正无远端样例后仅复测两项，2/2 通过。[选区对照](docs/reports/p6/42/i6-readonly.csv)共 63 对摘要一致。选区只读，修复限能核实目标和作者的固定提交，另需显式授权。脚本执行者验证，浏览器与真实模型待验。未签收。I6 回执提交 `9c551d67752d2a3dffc081b4e02bab0599c823e5`。

**第七轮**　[I7 接入与版本回执](docs/reports/p6/42/round-7.md#i7-接入--i72)完成，产品与测试候选 `34aafd341f8517027ecde1f444661fea823212d0`。Orca 三线已停写，按 B7 → 修订的 C7 → D7 接入。X r7.2 绑定试跑提案、检查点和实际命令。v13 兼容旧四步，保存、启用、试跑、批准与启动分离。服务端 20 份、Web 14 份 TypeScript 静态诊断为 0。I7 接入时未跑产品测试，保留[原始矩阵](docs/reports/p6/42-verification/matrix.md)。V 已核 22 个子项、48 个画面与 193 个测试定义的对应关系，未逐屏签收。

**验证**　I1 队列首次 4/5，修正随机抽检干扰后失败项复测 1/1。I2 只做静态核对，服务端 29 份和 Web 27 份 TypeScript 诊断为 0。A3 另核对 11 份服务端 TypeScript，诊断为 0。I3 服务端 24 份和 Web 40 份 TypeScript 诊断为 0。A4 核对 11 份服务端 TypeScript，诊断为 0。I2、A3、I3 和 A4 未运行产品测试。其余开发轮次保留各版交接，V 首次结果单列。

**V · 42.8.1**　2026-12-15，启动 HEAD `2786ef5`，产品及测试 `34aafd3`。各执行一次，`npm run check` 通过，`npm test` 退出 1（Node 含 Chrome 740/817），只补未启动的 Web 段 551/567。[Swift](docs/reports/p7/42/v-i7.2.md) 34/34，独立报告浏览器 1/13。四套共 105 个失败、0 跳过。v10～v13 迁移及备份副本恢复有记录，辅助脚本首次断言错误与补查分列。只读 213 对摘要一致。[六组浏览器记录](docs/reports/p6/42-verification/v-browser.md)保留正反例及未运行范围，画面 34 在 375 px 宽时页面溢出至 667 px。

**T · 42.8.1 · i7.3**　2026-12-15，从 `5739d21` 的[失败清单](docs/reports/p6/42-verification/v-failures.csv)接续。[C7](docs/reports/p6/42/round-7.md#t-回交--r73) `2f62a9b` 接为 `f2fbec8`，[C3](docs/reports/p6/42/round-3.md#t--x-r32) `fa09a73` 接为 `64b46dc`。A `e95f749`、`d09fd24` 修正测试准备、派工时序和浏览器断言。最终源码及测试 `d09fd24bba3abe9f15ee250d53338ef7df8b04eb`。

**复测**　[105 个原失败项](docs/reports/p6/42-verification/t-results.csv)逐名有通过证据，服务端 56、默认 Chrome 21、Web 16、独立报告 Chrome 12。画面 34 在 375 px 下页面宽 375，四个关键控件均在屏内。E08 缺目标时禁用，服务端拒绝且入队记录为零，仍可返工。首次失败、后续超时及分批结果见 [T 报告](docs/reports/p6/42-verification/t-i7.3.md)。没有把结果合成一次全量通过。

**后续**　T 无剩余失败或中断段。真实 MCP、原生系统交互、真实模型和真人效果未验证。只在明确授权的范围执行 42 L，42 F 可先列缺口。41.4.6 与日常入组继续暂停，41.5 仍为 0/30。

## 下一次从这里开始

- **第三轮整合**　[版本与证据对照](docs/reports/p6/round-3-integration-20261213.md)。在主线 `40cab7e` 上依次接入 B 的 `080e8dc`、C 的 `b067bec` 和 `5bb53c3`。保留[原版浏览器记录](docs/reports/p6/decision-browser-20261212.md)和[改版专项](docs/reports/p6/decision-report-review-20261213.md)，两版按各自产品提交取证。
- **断点 41.4.6**　用户暂不计时。改版真人效果与 P6-11 未验证，41.4 未签收。原版[三次真人选择](docs/reports/p6/user-decisions-20261213.csv)分别用时 10、10、5 秒，正确 2/3，误判 1/3，超时 0/3。不得用原版或自动化结果代签。
- **恢复真人验收时**　用户同意后，运行 `node tools/task-41.mjs 41.4.6`。主持人按[改版操作说明](docs/reports/p6/decision-timing-20261213/facilitator.md)核对版本、隔离展示，另存[空表](docs/reports/p6/decision-timing-20261213/timing.csv)逐张记录。参与者只看[参与说明](docs/reports/p6/decision-timing-20261213/participant.md)与当次卡片。保留首次动作、秒数、正误、是否超过 10 秒和追问。
- **指定范围 41.5.1～6**　[逐项核对与未测项](docs/reports/p6/user-impact-20261213.md)。已确定 [daily_v1 采样方法](docs/reports/p6/sampling-v1/README.md)，复算 B 的合成输入，修复知识对照的重复计数。41.4 未签收，继续保留主线断点。41.5 缺真实证据，未转入 41.6。
- **日常记录尚未入组**　Baton **0/30**，单 Agent 对照 0，真实人工分钟与质量均未知。取得获准的脱敏来源后再登记起点和项目范围，按[筛选流水](docs/reports/p6/sampling-v1/screening.csv)连续记录，另存[主表](docs/reports/p6/sampling-template-20261212.csv)。[P5-02/03](docs/reports/p6/user-impact-20261213.md#p5)另核同版知识对照与四类日常问题。不得用演练、合成样例或计时题补样。
- **指定评估 41.6.1～5**　[14 个节点、风险、人工投入、四案比较与阶段验收](docs/reports/p6/delivery-assessment-20261213.md)。默认检查和回归通过（611/611、196/196）。[新增隔离反例](docs/reports/p6/queue-stall-20261213.json)显示入队后目标分支消失或 Git 身份缺失时，重启前后队首仍排队且无待办，显式推进才报 409。建议优先修复。获准后先明确 R10、R20、R25 与待办的阻塞及恢复语义，再把两种条件写成入口回归。真人与日常缺口不变，41.4～6 均未签收。未批准试点或改变 0026。

### 已有实现与验证

- **41.5 本轮验证**　`875759a` 加本轮工作树，[集成验证](docs/reports/p6/user-impact-20261213.md#集成验证)一次通过 `npm run check` 和 `npm test`，服务端及默认浏览器 611/611，Web 196/196。独立复算合成数据 5/5 组一致。P5-02 历史每组仅 2 件，95% 区间重叠。P5-03 四类问题均缺日常观测。
- **第三轮主线**　基线 `dbf37bd`，联调 `8f9d939`，集成 `f404c0e`。[用户决策记录](docs/reports/p6/user-decisions-20261213.md)分列版本、样本与验证。41.4.1 已核对五种任务与证据来源。41.4.2 按角色依赖识别失效、未测、受阻、失败与额度。41.4.3 通知携原请求返回，角色恢复后通过原任务重试。未确认停写时保留资源。
- **汇报改版**　41.4.4 的 `task_report_get` 分别返回入队和返工授权、原因与版本，点击后重新核对。修复续签时钟 `cd350a4`。服务端 `d5fea92`、联调 `ec51c41` 首屏逐道展示三道门禁与人工审查位置。独立性、验收、缺证、豁免与历史指标分开。41.4.5 保留原版 Chrome 记录。改版 4 项专项均有通过记录，含键盘开合、缺证与实际检查失败。原生菜单到真实阻塞的恢复已跑通，未手点通知中心横幅。
- **验证**　`f404c0e` 的 `npm run check` 通过。`npm test` 服务端和 Chrome 首次 606/610，4 个失败项定向通过。补跑 Web 194/196，2 个失败项定向通过。保留[原始结果和复测范围](docs/reports/p6/user-decisions-20261213.md#集成验证与复测)，整合未重复全量。

## 交接与遗留事项

- **已完成**　2026-12-12，[41.3 响应与恢复](docs/reports/p6/execution-20261212.md)本机验收通过。41.3.1 复现慢检查并补派工关联，41.3.2 盘点执行窗口，41.3.3 核对 v10 升级、恢复及领取，41.3.4 保持 Agent 执行权到停写，41.3.5 接入普通和重放检查，41.3.6 核对 Git 范围和外部结果，41.3.7 对照后拆分阶段推进，41.3.8 将慢检查与三类执行器的重启矩阵纳入默认回归。
- **验证范围**　`npm run check` 通过，`npm test` 服务端和 Chrome 初次 593/604。修复后 11 项失败与新增用例定向 12/12，修订相关 9/9，占用保护相关 8/8，Vitest 补跑 154/154。未重复全量。 [时间线与回执](docs/reports/p6/execution-20261212.json)记录释放前 6/6、恢复矩阵 27/27、Python 监管 37/37、跨进程 SIGKILL 以及真实 SSH 与本地裸库。未测 OpenPGP、外部模型和生产远端。
- **交接**　保留 [41.1 合并保证](docs/reports/p6/merge-delivery-20261212.md)、[41.2 阻塞矩阵与恢复](docs/reports/p6/routing-20261212.md#支线交接用阻塞矩阵)、[派工唯一性](docs/reports/p6/routing-20261212.json)及[第一轮慢检查原始观测](docs/reports/p6/slow-operations-prep-20261212.json)。已向 C 交接[展示字段和允许动作](docs/reports/p6/execution-20261212.md#服务端交接)，类型提交 `55e04e7`，执行提交 `08fd2f9`。保留[用户决策对照表](docs/reports/p6/user-decision-matrix-20261212.md)与[字段清单](docs/reports/p6/user-decision-fields-20261212.md)作为原始准备资料。
- **第二轮整合**　[交接与定向验证](docs/reports/p6/round-2-integration-20261212.md)。以 `4193663` 为主线，按提交接入 B 的 `88b5f15` 和 C 的 `b51b5bf`。`beca4f4` 对齐正式 `ExecutionView`，合并条目的 `canCancel`、`cancelDisabledReason` 与实际取消共用规则。受理后等待停写确认，推送结果重读同一条目。B 的[采样说明](docs/reports/p6/sampling-prep-20261212.md)、[字段](docs/reports/p6/sampling-fields-20261212.md)和[空表](docs/reports/p6/sampling-template-20261212.csv)仅作准备，未入组。

整阶段连续推进。分步交接时更新上半页，保留阶段号、已做和未做、有效验证记录、阻塞原因和下一条动作。长记录放入 [P6 报告](docs/reports/p6/)。按 [AGENTS.md](AGENTS.md#验证与交付) 在阶段末统一验收。切换阶段时把报告链接写在任务勾选行，标题指向首个未完成阶段。若只更新了交接信息，定向运行[交接检查](apps/server/tests/unit/delivery-handoff.test.ts)，无需再跑全量。

- [路线图](docs/internals/roadmap.md) 保留旧阶段依赖。[当前事实](PROJECT.md) 和任务明细保留真实验收欠项，包括 21.18 的 OpenPGP 未测路径、17.6、22.17、23.11、R6.15/17、33.8、34.3 与 P5-02/03。历史交接可用 `git show fbba994:TASK.md` 查看。
- 12 月 11 日的[远端授权](docs/reports/p6/remote-authority-20261211.md)、[风险与豁免](docs/reports/p6/risk-waiver-20261211.md)、[验收证据](docs/reports/p6/acceptance-quality-20261211.md)、[改动归属](docs/reports/p6/change-attribution-20261211.md)、[审查复评](docs/reports/p6/review-calibration-20261211.md)和[交付后演练](docs/reports/p6/delivery-closure-20261211.md)仍可追溯。生产信任根、第二位真人批准、生产角色资格与观测另验。盲测保持关闭。
