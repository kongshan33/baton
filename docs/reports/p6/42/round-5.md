# 第五轮交接 · r5.1

2026-12-15 · A5 发布。接续 [I4 接入](round-4.md#i4-接入--i41)的产品提交 `41b8cbc746d98d1b70e1a8de0f625eb8a1eefb40` 和回执 `cb1e17323a0a55653c57fc289312f5abc1966e05`。本轮处理 42.6.1 与 [A0 路径 C](baseline.md)。已有改动从 28 选择两个本地分支，确认固定提交及范围后到 29，查看 30 或 33。31 保留原报告并提示重选。即使全部通过，检查始终只读。普通任务仍走草稿确认、候选与入队。选区、32 的修复、外部失败导入保持关闭，41 断点与原图保留。

## 领取

先看[并行手册](../../../internals/parallel-42.md)、[R41](../../../internals/specs/coordinator-command-center/requirements.md#requirements-42)、[42.6 设计](../../../internals/specs/coordinator-command-center/design.md#design-42)、[逐项出口](../../../internals/specs/coordinator-command-center/tasks.md#task-42-6)及 [v3 图册](../../../prototypes/v3/README.md)。在原目录检查 `git status --short`、`git log -3 --format=full` 和 `git rev-parse codex/42-r5.1-base`。开工、恢复与交付前用本线操作码核对。保留第四轮分支和原回执。

| 短指令 | 工作区 | 分支 | 任务卡 |
| --- | --- | --- | --- |
| 执行 42 B5 | `/Users/river/.codex/worktrees/42b1/Baton` | `codex/42-r5.1-b` | `node tools/task-42.mjs B5 --ready` |
| 执行 42 C5 | `/Users/river/.codex/worktrees/42c1/Baton` | `codex/42-r5.1-c` | `node tools/task-42.mjs C5 --ready` |
| 执行 42 D5 | `/Users/river/.codex/worktrees/42d1/Baton` | `codex/42-r5.1-d` | `node tools/task-42.mjs D5 --ready` |

## A5 共享接口

[领域类型](../../../../apps/server/src/domain/types.ts)与 [Web 类型](../../../../apps/server/src/server/types.ts)是共同声明。[服务端](../../../../apps/server/src/server/inspections.ts)按本地 Web Cookie、项目所有者及项目范围核权，拒绝仅获任务授权的凭据。生产默认未接执行器，来源返回不可用，准备和确认拒绝。下列调用只处理已登记项目，不接受路径、命令、工作区文件或交付授权。外部 MCP、CLI、消息和普通链接不能代为确认。

| Web RPC | 参数与返回 | 约束 |
| --- | --- | --- |
| `inspection_sources` | projectId → InspectionSources | available 仅表示选择器可用。短分支名取 branches，defaultBase 可为空。selectionEnabled 和 repairEnabled 固定为 false。 |
| `inspection_prepare` | PrepareInspection → InspectionReceipt | projectId、baseBranch、sourceBranch、idempotencyKey。生成独立 `inspection:` 编号。预览不执行检查。重选换键建新记录。 |
| `inspection_get` | projectId、inspectionId，可附 reportVersion → InspectionView | 仅打开和刷新。历史链接必须带原报告版本。核对 freshness、clearedAt、execution、stopRequested 与可操作项。过期保留历史，unknown 不判为当前。 |
| `inspection_start` | ConfirmInspection → InspectionReceipt | projectId、inspectionId、version、snapshotDigest、独立 idempotencyKey。仅 canStart 时由原发起人确认。复算原提交、范围和授权后才入队。 |
| `inspection_cancel` | 同 ConfirmInspection，另用操作键 → InspectionReceipt | 以最新版本请求。未领取可直接取消，已领取须等同一尝试停写。再次读取直到有终态，未知继续占用。 |
| `inspection_receipt_get` | projectId、原 idempotencyKey → InspectionReceipt | 网络超时先查原键，再按返回编号查询现状。命令回执中的版本只代表当时状态。重复提交原参数返回 duplicate，换动作或参数 409。查无回执 404 不自动换键。 |

[合成样例](../../../../apps/server/tests/fixtures/inspection.ts)的 `prepare` 选择 p 的 main → topic。按返回编号读取计划，再用原 version 与 snapshotDigest 确认。检查和独立审查材料齐备时，`allGreen` 得到只读 no_findings。失去作者证明、同族或覆盖不足时不能显示独立通过。换摘要、带 files、跨项目、重用键改参数或把检查 ID 交给 `refusedTargets` 中的写入口都应被拒绝。读写、旧回执和迟到停写见[共享用例](../../../../apps/server/tests/unit/inspection-contract.test.ts)。

[迁移](../../../../apps/server/src/store/migrations.ts)将 v12 逐级升级至 v13。旧库先备份，原 operations 保留归属、状态、资源、取消人和回执。新增 inspections、inspection_commands，旧任务没有检查关联。操作恰好引用任务或检查一种，沿用活动资源及所有者唯一索引。旧程序回退用升级前备份。见[迁移用例](../../../../apps/server/tests/unit/migrations.test.ts)。不在用户库演练。

## 三线分工

### B5 固定提交与隔离执行

- 仅写 `apps/server/src/{workspace,workflow}/inspection.ts` 及同目录 `inspection-*.ts`。专属用例和夹具为 `apps/server/tests/unit/inspection-workflow.test.ts`、`apps/server/tests/fixtures/inspection-workflow.ts`。在 workflow/inspection.ts 导出 `createInspectionProvider(store: Store, directory: string, drivers: DriverFactory): InspectionProvider`。DriverFactory 取 agents/types.ts。A 在 I5 接入 App，工作流不引用 server。
- sources 只列登记仓库本地分支。plan 与 freshness 只读且有界。按完整 refs/heads 名称解到两端提交和树，校验共同目录、对象类型、差异、排除项和预算。返回稳定排序的 InspectionPlan。repositoryDigest 绑定仓库身份，不泄漏绝对路径。作者与排除项须有来源。检查集合按已确认版本的全部 ID 绑定。首次交付前若未建立工作区策略，以 null 绑定缺省状态，不能由此获得工作区写权。无法安全隔离则拒绝。没有可用审查者时明确限制与未运行项。
- 只用 [Store 辅助函数](../../../../apps/server/src/store/inspections.ts)和既有 App.tick。advance(draining, admit) 从 inspectionWork 读取原 ticket。pending 交给 claimInspection(store, ticket, admit)，仅返回 running 且事务已提交才可启动。wait 保持排队，denied 不启动。running 或 unknown 只对账，禁止重启重复启动。停止服务时不接新活。drain 等待已启动的工作。不得伪造 Task、Candidate、MergeEntry、交付证据或新增轮询写者。
- 仅在服务私有副本执行离线检查与已授权的认证只读审查。核对树、身份、命令及边界。每项回传结果、未运行原因及证据引用。执行目录、索引与原仓库分离，不运行源钩子或使用用户密钥。按原操作、尝试、快照调用 settleInspection。不能确认停写时交 quiescent=false。确认停写并清理私有副本后再交最终回执。保留的报告只带脱敏证据和不透明引用，按 evidence 保留期或项目清除策略清理。禁止持久化原会话、源码副本或凭据到报告。

### C5 Web

仅写 `apps/web/` 的页面、导航、类型消费和专属测试，依赖与配置仍归 A。只用允许的两个类型入口。覆盖 28～31、33 的桌面和窄屏。确认前列出提交、差异、排除、检查、审查与可能的模型调用。等待、取消、停写未知、未运行、受限、已清理和重新选择分别显示。首页复用 TodayInspection，taskId 为 null，链接带 project、inspection、reportVersion。仅显式已阅或撤销已阅写 today_view_set。全绿不显示签收、入队、推送、修复或交付 DONE。

### D5 只读证明

只写 `apps/server/tests/unit/inspection-readonly.test.ts` 与 `apps/server/tests/fixtures/inspection-readonly.ts`。走 App、Web 原命令与控制器，使用隔离的临时源库、裸远端、已确认的离线检查及脚本化审查者。I5 才接入实际 provider。逐项记录源目录内容、索引、全部引用、远端和控制库前后快照，包含未选内容、来源漂移、作者未知、同族、全绿直调写接口、重启、取消、迟到回执和清理。单列真实检查与合成审查。交回可运行的用例名、断言与未接位置，禁止真实模型。

## I5 与验证边界

三线本地提交并按[回执格式](../../../internals/parallel-42.md#交接与恢复)停写后，由 A 执行 `执行 42 I5`，按 B5 → C5 → D5 接入。接口缺口走 X。I5 在集成版本按需 `npm run build:test`，仅跑 `node --test apps/server/build/tests/unit/inspection-readonly.test.js` 一组。核对逐项原始对照和写入拒绝，失败、缺证或零命中均不开放第六轮依赖。选区与修复另行验证。

A5 在 Node v24.15.0 下对 21 份服务端 TypeScript 文件做静态核对。首次检查发现准备样例与通用参数类型不兼容，修正类型后语法与语义诊断均为 0。未运行迁移、执行器、产品用例、浏览器或真实模型，未升级用户库。各支线默认 0 组产品测试，无推送、部署或签收。V 集中回归，L 单列真实调用、实机与人工演练。

## I5 接入 · i5.1

2026-12-15 · **本地固定提交的最小只读证明已取得，42.6.1 未签收。** r5.1 基线 `1abbec71ff5f44747c93994fd563f1546717864f`，集成与修复提交 `627fdeffe1a458b6b8cd9e2ea5e17fcaf06976d8`。沿用原三处工作区与 Orca 会话。A 派发 B5、C5，接续已启动的 D5，并同步审查回执格式。三线均已停写，原分支工作区干净。A 在接入前逐线核对 `--ready`、祖先、提交正文和实际范围。33 个文件无交叉。按表中顺序接入，每次暂存补丁与原提交一致。

| 来源 | 原提交 | 集成提交 |
| --- | --- | --- |
| B5 固定提交和隔离执行 | `866801051590d9a8fdee91b0838660548343f71f` | `2f42fe28520a146f45da076e8daddf27e41e81e0` |
| C5 Web 和版本化报告 | `cdcae0b61fbce4fb3b2bcba3cb9167fda77d2a0d` | `fa89d1411b05b784d7849a987996101d12f45616` |
| D5 只读证明 | `25654360537e99156ae0f7f67781f44967e2ad9f` | `96569f8a09edea7a270cda9aeabc6b7d2240db0e` |

### 接线与限制

- **42.6.1 · 屏 28、29、30、31、33**　[今天](../../../../apps/web/src/Console.tsx) → [分支选择和运行范围](../../../../apps/web/src/components/InspectionPlan.tsx) → [原操作和回执](../../../../apps/web/src/components/inspectionSession.ts) → [本地所有者 RPC](../../../../apps/server/src/server/inspections.ts) → [App.tick](../../../../apps/server/src/server/app.ts) → [执行与对账](../../../../apps/server/src/workflow/inspection.ts) → [只读报告](../../../../apps/web/src/components/InspectionReport.tsx)。按两个本地分支固定提交与树，仅从提交对象创建私有副本。打开链接、查看历史和按原键找回回执都不会启动工作。确认才排队。取消时遇到领取竞争，重读原检查并等待用户再次决定。报告地址保留项目、检查编号和版本。已阅与撤销已阅是独立操作。
- **X · 原生审查保持关闭**　B5 指出[原生驱动](../../../../apps/server/src/agents/native-driver.ts)在共享队列保留输入，缺少宿主凭据隔离、按检查清除输入、重启后按原检查票据恢复派工的证明。影响屏 28 的调用预告、29 的执行范围与 30、33 的结论。A 核对后在[服务入口](../../../../apps/server/src/cli/service-runner.ts)选用同一工作流的离线配置，准备时即返回 `review=null` 和原因，不预占审查槽位，不把差异交给模型。报告明确审查未运行，离线通过也受限。保留已派工作对账，原生启动继续拒绝。沿用 r5.1 已定义的缺能力分支及 RPC、存储和票据，无共享协议变更。后续如需改变驱动契约，先按 X 另发版本，补齐隔离、清理、重启及真实资格证据再开放。
- **42.8.1 · [A0 路径 C](baseline.md)**　只覆盖以下隔离自动化正反例。未测真人成本、外部使用效果和旧版耗时。选区、关联修复与交付写入保持关闭，41 的样本和断点未变。

### 原始结果与定向修复

macOS 15.8.1，Node v24.15.0，Git 2.39.5，TypeScript 5.9.3。测试入口为 [inspection-readonly.test.ts](../../../../apps/server/tests/unit/inspection-readonly.test.ts)，临时源库、裸远端和控制库由[夹具](../../../../apps/server/tests/fixtures/inspection-readonly.ts)在 `work/p0/inspection-readonly/` 创建。D5 六例，A 补 C2 一例。走 App 的本地 Web 命令、试跑和确认、控制器及重新打开的 Store。未启动用户服务或迁移用户库。

| 运行 | 选取范围 | 退出码 | 结果 |
| --- | --- | --- | --- |
| I5 | C1～C7 | 1 | 4/7。C1～C3 均报 `inspection_tree_changed`。C4～C7 通过 |
| T1 | C1～C3、C5 | 1 | 1/4。C5 通过，C1～C3 均报 `sandbox_unavailable` |
| T2 | C1～C3、C5 | 0 | 4/4。三个失败项和受影响的运行中取消均通过 |

```sh
npm run build:test
node --test apps/server/build/tests/unit/inspection-readonly.test.js
node --test --test-name-pattern='offline pass|service excludes|a failing fixed|Web cancellation' apps/server/build/tests/unit/inspection-readonly.test.js
```

编译一次通过。末行在 T1 和 T2 各运行一次。修复后按服务端 tsconfig 用 TypeScript API 仅重新编译改动文件。三次运行均无取消、跳过或零命中。保留 I5 的 C4、C6、C7，它们不执行改动的副本复制或沙箱启动路径。七个场景均有通过证据，未重跑整组。

1. 在隔离目录复现递归复制将根和子目录从 `0700` 建成 `0755`，文件模式保留。[执行器](../../../../apps/server/src/workspace/inspection-check.ts)改为每层显式创建 `0700` 目录，独占复制普通文件，保留树和模式校验。C2 加入嵌套可执行文件。
2. 复制修复后，沙箱启动系统命令收到 `SIGABRT`。用临时副本定位到根目录本身的数据读取与系统 shell 选择器。仅增加 `/` 的字面路径数据读取和 `/private/var/select/sh` 的字面路径读取。保留断网和写入限制，派工前还要确认副本可读、控制目录和源库及其 Git 共同目录不可读。未放宽树、停写或报告断言。

### 逐项证据

| 场景 | 采用运行 | 观察与范围 |
| --- | --- | --- |
| C1 正值提交 | T2 | 真实离线检查通过。脚本审查一次。外部作者未知，报告受限。排队重启和重复确认复用原票据，源改变后留存原版，按期清除证据和已阅状态 |
| C2 服务配置 | T2 | 正式服务所用的离线策略，试跑后重启并执行。真实离线检查通过，预览无审查者，报告写明未运行，脚本调用 0 次。未启动真实 harness |
| C3 负值提交 | T2 | 真实离线检查按预期失败。脚本审查一次，定位 `value.txt` 第 1 行，附复核方法。未产生交付 |
| C4 分支移动 | I5 | 夹具主动移动基线，使旧确认失效。重选后再移动来源，排队时授权失效，未启动审查。每次外部移动前先比对，移动后重取对照 |
| C5 用户取消 | T2 | 领取前不执行，领取后保留占用至停写，重复取消回原回执。旧成功结果不能覆盖取消 |
| C6 停写未知 | I5 | 合成领取后中断，重启保留占用。错误尝试和摘要被拒绝。匹配的迟到回执只释放一次，不出报告 |
| C7 全绿及受限 | I5 | 合成作者和审查证据。全绿仍拒绝[直接写入口](../../../../apps/server/tests/fixtures/inspection.ts)、工作流入队与推送。来源同族、缺审查证据、检查未运行均受限，交付计数不变 |

[逐次对照 CSV](i5-readonly.csv)保留 23 个实际输出的检查点，包括失败运行已有的对照。`retained=true` 的 17 个检查点覆盖 C1～C7，六类共 102 对，逐项一致。每格为 SHA-256 前 16 个十六进制字符的前值/后值，断言用完整快照。六类分别为工作目录清单与内容、索引字节和条目、HEAD 与所有引用、Git 元数据、裸远端的引用和文件、控制库的交付相关记录。独立检查及自身操作按预期变化。清理后未遗留临时用例目录。

最终 Git blob 分别为用例 `cd1ceb796f832a8a02452ecfc3edc963e7986a34`、夹具 `6b0180af366920e7e4444a77a633d5a0d027cd4a`、执行器 `29a3da07289897a371b02ca0e606a83979beaf07`。Web 变更中的 19 份 TypeScript 文件语法与语义诊断为 0，Prettier 3.6.2 和差异检查通过。B5 工作流用例、Web 组件与浏览器、旧库迁移及默认回归留到 V，真实审查、实机与人工演练留到 L。无推送或部署。下一步 `执行 42 A6` 先复核以上固定提交证据。选区与修复须单独验证，不能继承本轮结论。
