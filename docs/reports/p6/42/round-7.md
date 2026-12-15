# 42 第七轮 · 首次使用与验收准备

## A7 发布 · r7.1

2026-12-15。只读基线 `codex/42-r7.1-base`，从 [I6](round-6.md#i6-接入--i61) 产品 `6fc06157869420c281f1ead64eb70283775b0af9`、回执 `9c551d67752d2a3dffc081b4e02bab0599c823e5` 接续。R42、R43，42.7.1～2、42.8.1。沿用 [I2 预检](round-2.md#r38--一次明确开工)、[I5 固定提交](round-5.md#i5-接入--i51)、I6 选区和关联修复。I5、I6 最小证明分别留在原版本。正式检查提供离线命令，原生模型审查仍受限。保留 [A0 六组对照](baseline.md)、[主规格](../../../internals/specs/coordinator-command-center/tasks.md#task-42)、[原图及流程](../../../prototypes/v3/README.md)与 41 的独立断点。

目标是首次选仓库即可写目标，离开后回到同一目标。只在已明确同意的范围执行。A7 交付共享类型、兼容读取、可用性判断、样例、待验清单和分工。以下新 RPC 是 I7 接线约定，尚未注册。当前产品保留四步向导。

| 工作区 | 本地分支 | 领取和交付前核对 | 操作指令 |
| --- | --- | --- | --- |
| `/Users/river/.codex/worktrees/42b1/Baton` | `codex/42-r7.1-b` | `node tools/task-42.mjs B7 --ready` | 执行 42 B7 |
| `/Users/river/.codex/worktrees/42c1/Baton` | `codex/42-r7.1-c` | `node tools/task-42.mjs C7 --ready` | 执行 42 C7 |
| `/Users/river/.codex/worktrees/42d1/Baton` | `codex/42-r7.1-d` | `node tools/task-42.mjs D7 --ready` | 执行 42 D7 |

先看 `git status --short`、`git log -3 --format=full` 与 `git rev-parse codex/42-r7.1-base`，再读本卡和对应原文。恢复、提交前重读。三线独立提交功能和用例，按[交接要求](../../../internals/parallel-42.md#交接与恢复)写明依赖、文件、版本、验证状态、未测项与停写，越界或接口冲突交 X。开发、交接均不跑产品测试或构建。保留原型，不推送，不动其他项目、用户库和真实模型。

## 同一检查点及三个判断

[领域类型](../../../../apps/server/src/domain/types.ts) · [Web 类型](../../../../apps/server/src/server/types.ts) · [检查点读取](../../../../apps/server/src/store/wizard-first.ts) · [能力判断](../../../../apps/server/src/server/wizard-first.ts) · [正反样例](../../../../apps/server/tests/fixtures/wizard-first.ts) · [待跑共享用例](../../../../apps/server/tests/unit/wizard-first.test.ts)。

- 复用 schema v13 的 `service_meta`。保留 `import_wizards.step`、`completed` 字符串数组、原四步的决定、项目作业与各项确认。新目标另用 `wizardCheckpointKey(projectId, ownerId)`，仅保存 WizardCheckpoint v1。服务端首次分配稳定 inputId。revision 从 1 递增。目标可暂留空白，意图必须明确为 complete、inspect、repair 之一。目标最多 8192 字符，保留原输入，含敏感内容须先修正。不得把原文写进日志、URL、列表、偏好或验收样本。
- 无记录读为 empty，预期修订 0。旧版无新字段继续原四步。无效、错项目或未知格式为 unsupported，保留原值并关闭新写入口。查看或恢复不建单、不启动作业。恢复从同一项目重读检测、已批准版本、当前指纹及作业结果。重启中断或部分失败只说明状态与可选操作，不自动重试。回退时停发新请求，核对在途作业及回执，原四步继续读原字段，不删除新目标、不降级库或重放审批。
- 仅经本地所有者 Web 会话验证项目权限后使用 `wizardFirstView`。可填写 canFill 表示可保存尚未交接的目标。无仓库权限时只在当前表单保留输入，不能声称已持久化。可选改动 canChooseChanges 仅开放 28。可检查 canInspect 要求同一检查 ID、当前预览、已确认离线检查集且无新提案，沿用 inspection_get.canStart。无需开发、签名或推送。可开工 canStart 只读同项目同一 DRAFT 的实时完整 confirm 预检，核对目标、检查版本与必要条件。修复还须匹配 linkedRepair 和明确为空的 repairReason。可选项不挡路，按钮只导航到原确认。
- `WizardPreparation` 按当前意图返回要求、状态、原因及 requiredFor。branch 和 revision 是校验用分支和其提交。digest 是当次检测及批准依据的稳定 SHA-256，至少绑定项目、仓库、意图、分支与提交、提案及清单、检查版本、依赖、适用策略和角色指纹与资格。变化仅让受影响项重新确认。旧证据、发现、跳过、准备中和成功要分开。无所需证据不能填 ready。

### I7 的 Web 调用约定

统一走本地 Web 的 `POST /api`。A 负责接线、当前会话与项目核权、服务停止保护、写事务、回读和任务绑定。按实际方法检查权限，禁止客户端指定身份、检查结果、能力或授权。保留已有 RPC 的权限、核对和幂等语义。

| 调用 | 输入与回执 | 边界 |
| --- | --- | --- |
| `wizard_first_get` | `{ projectId }` → WizardFirstView | 选定仓库后或从 wizard_pending 恢复时查询。另保留 wizard_get。未知方法才退回旧客户端路径。无权限不得降级取数。项目切换丢弃旧响应。 |
| `wizard_first_set` | WizardFirstCommand → WizardFirstReceipt | 每次传 projectId、expectedRevision、idempotencyKey。save、skip 仅再传 input，含 intent 和 goal。禁止顶层意图或混入执行参数。两者只保存目标，skip 标明缺口，绝不执行。 |
| 同一写入口的 activate、continue | 在公共字段外只传 preparationDigest，必须有已保存目标 | activate 明示启用项目，不连带设置、试跑、认证、发凭据或启动任务。continue 复读已保存意图和目标，只做下列交接。过期或缺字段不能降为无版本提交。 |
| `inspection_prepare`、`inspection_repair_draft` | 由向导进入时分别使用 WizardFirstInspection、WizardFirstRepair，原输入外附 wizard，含 expectedRevision 和 preparationDigest | A 在 I7 同事务核对并只绑定实际返回的预览或草稿。原入口继续兼容。拒绝错目标、错意图、错来源和已改版本。检查 ID 不得传给任务写入口。 |

1. 仅从已验证身份计算 `wizardReceiptKey`。同一决定超时先重读，重试必须同键同参数，原回执 duplicate 为 true，不可重复分配。变参同键返回 409 idempotency_conflict，版本或检测变化返回 409 wizard_first_changed。保留输入供用户核对，不能换键自动提交。旧回执不能恢复旧权限。
2. complete 交接用同一 inputId 和 owner，手工模式只创建一次 DRAFT 并回到 07。缺目标仍可保存。缺角色、检查或策略时展示 10 和设置返回。交接后编辑只经原草稿版本写入。inspect 与 repair 先到 28，保留目标，不能伪造任务。修复限 32 核实的固定提交，显式另存关联草稿后回 07。选区和来源不明时只读。原检查和新任务各自可回看。
3. 交接后仅回读原 destination。目标已启动、过期、撤权或不再可查时解释状态，不另建。实际启动仍在原页面用 `inspection_start` 或 `tasks_draft_start` 重新核权、复验与显式确认。向导没有直接启动、交付或入队命令。

## 分工与接入顺序

### B7 · 42.7.1～2

只改 `apps/server/src/projects/{wizard,wizard-*,repo,discover,picker,recent,recent-sessions,recent-worker}.ts` 中向导相关代码、`tests/fixtures/wizard-onboarding.ts`、`tests/unit/{wizard-onboarding,p6-import}.test.ts`，测试路径相对 apps/server。用现有 Git 公共目录识别重复项目。沿用选择器、取消、拒绝、扫描范围和仓库校验。只读发现不发凭据、不运行仓库命令。复用原检测、试跑、认证、设置与恢复记录。提供以下 ImportWizard 方法，均由 A 核权后调用。

- `firstPreparation(projectId: string, intent: DraftIntent): WizardPreparation` 同步投影现有状态，不触发工作。分支歧义交用户，未完成或失败要有可读原因。旧向导 setup、agents、knowledge、done 任一步均可恢复。未申请的知识和偏好始终可选。
- `activateFirst(projectId: string, actor: WizardActor): void` 只在明确请求下启用当前登记项目，保留旧步骤、已确认项与待办。已激活重复调用无副作用。不可复用捆绑多项操作的 confirmSetup。检查路径不要求写入资质。A 持有 revision 和幂等事务，B 只处理项目生命周期与原向导兼容。取消导入时一并移除该项目的新增检查点和写回执，禁止跨项目匹配。正式项目清理由 A 在 I7 接入。
- B 写无提交、bare、路径失效、重复和并发添加、TCC、分支歧义、只读探测、无合格角色、批准失效、跳过与中断恢复反例。A 负责新 RPC、确认分流、I2/I5/I6 调用、权限与共用门禁用例。B 不自行接 App 或更改旧 RPC。

### C7 · 42.7.1～2、42.8.1

只改 `apps/web/src/`，含导航、API、OnboardingWizard、旧路由降级、样式与组件用例。Web 仅 import type 共享的 domain/types.ts 与 server/types.ts。保留旧四步进度和关闭返回。按 [v2](../../../prototypes/v2/README.md)、[交互](../../../internals/design-system.md)、[视觉](../../../internals/visual-spec.md) 和 [v3](../../../prototypes/v3/README.md) 核对桌面、窄屏与展开态。

- 34 选仓库即可填目标，36 拒绝访问或取消后保持输入，可回原选择器或手填。新项目从 18 继续。按现有 projects_add 和 already_added 结果回到同一项目。显式保存与跳过都要等回执。后台结果不得覆盖正在编辑的目标。
- 35 显示已检测、必要确认、可选、等待与失败。分支歧义需用户选择。沿用 wizard_detect 读提案，设置检查基线须明确说明并经 target_branch_set 单独确认。检查所用基线不授予交付权。仅在用户确认具体命令后发 checks_trial，使用 checks_get 读试跑结果与预览。35-trial 核对后另发 checks_confirm，带 baseVersion、items、previewDigest、idempotencyKey。不得通过旧 import_setup_confirm 隐式纳入试跑结果。联网缓存、模型认证、信任和导入知识各走原独立许可，不默认勾选或自动重发。
- 35 → 07 或 28，缺口 10 原地返回，修复沿 28 → 32 → 07。旧响应、授权收窄、并发双击、刷新和原草稿已启动不得创建第二份。补键盘、焦点返回、窄屏、减少动态效果及部分失败用例。

### D7 · 42.8.1～3

只新增 `apps/server/tests/fixtures/journeys-42*.ts`、`apps/server/tests/unit/journeys-42*.test.ts`（后缀为空或短横线加小写字母和数字）以及 `docs/reports/p6/42-verification/{matrix.md,observations.csv,calculation.md}` 的必要内容。复用 [D4](round-4.md)、[D5](round-5.md)、I6 的隔离夹具及 [A0 空表](observations-template.csv)。逐项列真实测试名、文件、默认套件是否收录、来源、未跑原因、实机或真人条件。仅补缺少的跨入口自动化、隔离样例、脱敏空表和复算说明。不得复制演示为观测、改变旧样本或声称当前运行通过。

### 42.8.1 待验样例

以下是当前版本清单。每条均查正常和反向、重返和重启、键盘、窄屏与减少动态效果。版本切换不得沿用过期授权。I7 再绑定最终候选及各用例，当前没有统一验收结论。

| A0 组别与子项 | 正向样例 | 反例和拒绝结果 | 既有起点与缺口 |
| --- | --- | --- | --- |
| H 交接，42.2.1～3 | MCP、菜单、显式附件和手填回同一草稿，关闭后通知返回 | 短号碰撞、跨项目、失效、重复提交、协议不符、快捷键冲突、离线、取消和旧通知。不得误开、重发、读取前台或启动 | [I2](round-2.md)、[原生](../../p7/42/round-2.md)，真实客户端和 macOS 待 L |
| H 确认，42.3.1～3 | 预检、核对来源、手工编辑、显式启动，容量满只排队 | 无独立角色、认证或额度失效、缺身份、检查或策略变化、冲突、双击。不得按默认扩权或再启动 | draft-readiness、draft-routing、draft-start-rpc、DraftEditor，待 V |
| H 交付，42.4.1～3 | 各入口返回原报告，确认接受及是否入队，核对交付 | 断线、SSE 缺口、跨页重复、撤权、候选换版、缺证或独立性不足、豁免、基线失败。未知不能报零 | [I3](round-3.md)、[菜单](../../p7/42/round-3.md)，自动化待 V，实机待 L |
| O 首用，42.7.1～2 | 全新项目分别先检查、直接委托，恢复旧四步及同一草稿到有用结果 | 权限拒绝、取消、空库、重复、歧义、无认证、刷新、跳过、部分失败、检查版本或指纹变化。不得偷偷试跑、消费模型或重复授权 | p6-import、wizard-first、OnboardingWizard 和 B7/C7，待 V，全新本机待 L |
| Q 队首，42.1.1～3 | 显式入队、目标丢失再缺邮箱，恢复一次写入，同项目 FIFO、跨项目推进 | 旧动作、重启、撤回、推送未知、中间祖先、分叉、同名未跟踪或忽略文件、检出中断。不得重推或覆盖 | [I1](round-1.md) 首跑 4/5 与复测 1/1，通知、迁移和完整回归待 V |
| A 认证，42.5.1～2 | 原事项复验单角色，按本人选择仅续接一次或手动恢复 | 指纹、请求或权限变化，拒绝联网、额度不足、迟到回执、未确认停写。不得替补或重派 | [I4](round-4.md) recovery-entry、recovery-workflow，待 V，真实认证待授权 |
| C 只读，42.6.1～2 | 分开固定提交与选区，确认后查看覆盖和定位，核对源、索引、引用、远端 | 全绿请求入队、漂移、归属不明、未选版本泄漏、取消或重启。禁止交付和误报独立审查 | [I5 对照](i5-readonly.csv)、[I6 对照](i6-readonly.csv) 仅原版本，真实原生审查受限 |
| R 修复，42.6.3 | 固定预览附失败或封存报告另建草稿，完整差异重验 | 重复建单、切换基线、选区、缺作者证据、原作者或同族、旧审查、未确认。拒绝越权写入 | [I6](round-6.md) 脚本执行者，浏览器待 V，真实模型待授权 |

画面逐项核对 01～36 加 02-hotkey、03-attach、07-contract、07-files、11-import、12-cancel、13-retry、19-code、19-evidence、22-withdraw、28-selection、35-trial。共 48 个画面，桌面、窄屏 96 张。原型保留并用于对照，不计产品通过。核对 v10～v13 升级、重启、旧链接、回退、写权限和默认测试入口。

42.8.2～3 另记首次判断、误放行、追问、额外授权、重复输入、应用切换、巡检原因与恢复步骤。保留首次有用结果未达到、失败、取消和等待。主动人工按全部启动任务的分钟合计除以明确接受数，缺数或零分母为未知。仅同项目、风险、规模和权限预算配对旧版、新版、单 Agent。七日随访及覆盖按 [daily_v1](../sampling-v1/README.md) 分列。保持 41.4.6 暂停和 41.5 的 0/30。无用户同意不开真人计时或入组。越权、错误归属、误放行、重复写、无声停滞和错用旧证据均阻止扩大范围。

## X · r7.2 试跑授权修订

2026-12-15。C7 在 `r7.1` 的回执指出，35 → 35-trial 在发出 `checks_trial` 后，`trialPlan` 可能检测到新清单并让同一键解析出另一条命令。回执比执行晚，必须在调度前拒绝。另一个接入差异是合法试跑本身会改变准备摘要。影响 42.7.2、42.8.1 的 O 路径。保持 R42 的明确授权要求、数据格式和旧四步。暂停原 C7 的接入，只迁移受影响的消费方。

- 原基线 `2316ca59c77ef91f132ed2270f09728f4da5ef56` 和 B7 `2f8a480895f6a7fe507a491d9c7f4a3fdaa8b063`、C7 `c5fe8c4055dd504b46833b960a5b9a44d4064466`、D7 `a4c8345b7500bef085c7c49ca7a1090884741932` 均保留。三个原工作区已停写，交付前均已核对 `--ready`。B7、D7 不调用新试跑入口，审阅后可原样接入。原 C7 的键名请求与模拟断言失效，三线没有产品测试结果可继承。
- 新基线 `git rev-parse codex/42-r7.2-base`。仅原 C 目录 `/Users/river/.codex/worktrees/42c1/Baton` 切到 `codex/42-r7.2-c`。使用 `node tools/task-42.mjs C7 --ready`。在新基线上移入原 C7 差异，补下列绑定和组件用例。只交修订后的整笔 C7。I7 仍按 B7 → C7 → D7 接入。
- [WizardFirstTrial](../../../../apps/server/src/server/types.ts) 用于本向导的 `checks_trial`。传 `{ projectId, wizard: { expectedRevision, preparationDigest, proposalId }, items: [{ key, command: resolvedCommand }] }`，由当前检查点和展示的提案提供。不得回退到只发键。旧设置页和旧四步的无 wizard 调用保持原有语义。新请求由[检查入口](../../../../apps/server/src/server/check-handlers.ts)在计划前后核对本人、项目、检查点、提案、目标、清单及命令，禁止替换或复用其他作业。依赖 I7 注册 `wizard_first_get`。
- 试跑结束后读回本次作业对应的结果。只在检查点、分支、提交、集合版本、提案、命令和试跑 ID 均相符时，用最新准备摘要打开核对。确认前再次比对，变化则拒绝并保留输入。最终 `checks_confirm` 仍以已有版本和 previewDigest 核权，不能用提案摘要代替。仓库失效或无法保证离线时不加载新试跑控件。
- A 补[所有者与试跑反例](../../../../apps/server/tests/unit/wizard-first-rpc.test.ts)。X 对 3 份 TypeScript 做静态诊断，0 条。未构建或运行产品用例。由 I7 复核两端请求和权限，V 再执行。

## I7 交接前的安排

A7 对 6 份受影响服务端 TypeScript 文件静态诊断为 0，0 组产品测试。三线停写、提交与回执齐备后执行 `执行 42 I7`，按 B7 → C7 → D7 接入。A 负责上述接线、权限与兼容回读，核对 22 个子项、48 个画面和所有来源后固定候选。V 才集中回归，T 只处理失败与中断，L 按获准范围，F 保留未验证项。

## I7 接入 · i7.2

2026-12-15。本地 `codex/42-integration` 的产品和测试候选为 `34aafd341f8517027ecde1f444661fea823212d0`。统一验证以此提交为准。之后的交接提交只改文档。服务端、Web、macOS 和测试所在的 `apps` 树为 `0dee4ace8361343f0d7fae78471485c223056bb8`，`packages` 树为 `fc1f26769ab446be7bbe7cd1775fb33ff752bcdc`。没有运行 V、T、L 或 F，未更新 main 或推送。

### Orca 交付与接入

Orca 在原三个工作区并行分配。三份原回执与 C 的定向修订均为 `done / success`，工作区已停写。核过基线、范围、提交正文、差异与工作区状态。原 C7 在 X 暂停，新 C7 基线为 `03beebb257cc16bc7b54e239426fad6832dc73db`。原 C7 只作为迁移来源，未重复接入。新旧 C7 的差异限于试跑消费方及其用例。B7 和 D7 未消费修订接口，沿用原版。逐笔核对暂存区与原提交差异完全一致后提交。

| 顺序 | 交付提交 | 接入提交 | 内容 |
| --- | --- | --- | --- |
| B7 · r7.1 | `2f8a480895f6a7fe507a491d9c7f4a3fdaa8b063` | `6b096f297e198ab2c98311c4d98ec8614880917a` | 9 个文件。目录拒绝与去重、只读发现、三类准备条件、单独激活、旧步骤及恢复，13 个用例 |
| C7 · r7.2 | `ac1296bcdcf56dba86ef7eae12c7185dc7d54267` | `9609dbe8e806c63a31780186d2d6ba3b0198707a` | 16 个文件。34/36 选库、18 填写目标、35 与 35-trial、10 设置返回、07/28/32，以及 26 个 Web 用例定义 |
| D7 · r7.1 | `a4c8345b7500bef085c7c49ca7a1090884741932` | `490fec94a67fc4866c6b8b90f86fb726ddf9c0c6` | 5 个文件。4 个隔离跨入口用例、验证矩阵、空表与复算口径 |

### 接线核对

- **42.7.1**　[选择仓库](../../../../apps/web/src/components/OnboardingWizard.tsx)沿用系统选择、手动路径和已登记项目返回。只有本机所有者 Web 会话能调用[首次目标入口](../../../../apps/server/src/server/wizard-first-handlers.ts)。保存和跳过按项目、所有者及检查点版本写入。幂等记录另绑定凭据代次、操作和参数。拒绝未知版本、旧版本、越权和变参复用。取消导入与正式删除只清理本项目的新增记录。沿用 v13 与旧四步进度。
- **42.7.2**　[试跑](../../../../apps/web/src/components/FirstChecks.tsx)单独核对基线、命令、结果和预览。启用不代办试跑、联网、模型认证、签发凭据或策略信任。委托用服务器分配的 inputId 只建手工草稿。检查、修复先交给改动选择器，预览与关联修复各在原处理器事务中绑定实际回执。禁止把另一检查、另一输入或不同目标换入原交接。同一预览不能被第二次准备覆盖。来源或作者失效时不得开工。重开时按当前权限读回目的地。实际执行仍经原检查或草稿的显式确认与实时门禁。
- **42.8.1**　[验证矩阵](../42-verification/matrix.md)覆盖 H 交接、O 首用、Q 队首、A 认证、C 只读、R 修复六组正反例。新增[跨入口用例](../../../../apps/server/tests/unit/journeys-42.test.ts)包含模拟 MCP 适配器到本地交付、跳过后重返、检查报告重启恢复和错误来源拒绝。A 增补 3 个[入口用例](../../../../apps/server/tests/unit/wizard-first-rpc.test.ts)，含撤权、幂等、未知格式、提交前中断、提交后丢回执和同键换命令。尚未执行。
- **42.8.2～3**　[观察表](../42-verification/observations.csv)与 A0 逐字一致，33 列、0 行数据。[复算口径](../42-verification/calculation.md)保留失败、取消、未达到、零分母和未知。41.4.6 继续暂停，41.5 仍为 0/30，无 T0。未计时、未招募、无真实节省结论。

### 22 项与画面来源

| 子项 | 接入来源 | 待执行 |
| --- | --- | --- |
| 42.1.1～3 | [I1](round-1.md#i1-接入--i12) 队首故障、恢复、同步 | V 重看拒推、未知结果、祖先和工作区保护 |
| 42.2.1～3 | [I2](round-2.md#i2-接入--i21)、[I3](round-3.md#i3-接入--i31) 和[原生回执](../../p7/42/round-3.md) | V 核短号、预填和兼容。L 分开记真实 MCP、快捷键及通知 |
| 42.3.1～3 | I2 的预检、契约和单次授权 | V 核角色门禁、额度、版本失效与二次提交 |
| 42.4.1～3 | I3 的今天、提醒、验收和入队 | V 核计数、撤权、重启、错版与退回 |
| 42.5.1～2 | [I4](round-4.md#i4-接入--i41) 的认证、依赖与停写 | V 核中断重启、迟到回执及不重复派发。真实复验另列 |
| 42.6.1～3 | [I5](round-5.md#i5-接入--i51) 和 [I6](round-6.md#i6-接入--i61) 的固定提交、选区和修复 | V 核只读、作者与独立性、完整重验。历史定向结果只归原提交，原生模型审查仍受限 |
| 42.7.1～2 | I7 选库、恢复、分开授权与交接 | V 核旧四步、失败与返回。L 分开核全新本机的先检查、直接委托、旧向导恢复 |
| 42.8.1～3 | 本轮矩阵、表头与复算口径 | V 留自动化结果。L 仅在相应授权内补实机、真人与日常观察。F 再逐项判定 |

[逐屏矩阵](../42-verification/matrix.md#48-个画面逐项核对)列出 01～36 与 02-hotkey、03-attach、07-contract、07-files、11-import、12-cancel、13-retry、19-code、19-evidence、22-withdraw、28-selection、35-trial。核对每屏桌面、窄屏各一张，共 96 张。与 A0 相比整个原型目录无差异，v3 树 `40144ec2adfcbd2c1327afb0761ce6fc2e69a165`。核过文件、编号和用例定位，尚未在浏览器逐屏验收。

### 静态核对和下一步

Node.js v24.15.0、TypeScript 5.9.3，按 r7.1 到产品候选的改动范围，服务端 20 份、Web 14 份 TypeScript 静态诊断均为 0。Prettier 3.6.2 核对 36 份变更源码和样式，Git 差异检查通过。矩阵按文件和定义行去重引用 193 个测试定义。第七轮 0 组产品测试，未构建、未访问用户库、未调用真实模型。自动化结果、实机表现和真人效果仍待验证。

下一操作为 `执行 42 V`。先核产品和测试版本，再按[统一预算](../../../internals/parallel-42.md#验证预算)各执行一次 `npm run check`、`npm test` 和 `swift test --package-path apps/macos --scratch-path work/p7/macos`。另核默认入口未收录的必要专项、键盘、窄屏、减少动态效果、旧链接、v10～v13 备份升级、重启与回退。Chrome 跳过和中断单列。初次失败保留原记录，T 只补失败、受影响与未运行部分。真实客户端、模型、实机、真人计时与日常入组各守授权边界，未验收项保持打开。

## T 回交 · r7.3

2026-12-15 · V 在 `5739d21` 登记[首次失败](../42-verification/v-i7.2.md)，产品及测试 `34aafd3`。[原清单](../42-verification/v-failures.csv)与原型不动。本轮 X 只重发 C7 工作区，基线 `codex/42-r7.3-base` 包含已集成的三线版本，不重放旧提交。未改变产品要求或 RPC。原有授权、版本绑定、默认拒绝和停写保护继续生效。

- C7 在原 C 目录按 `node tools/task-42.mjs C7 --ready` 核对。限定 `apps/web/src/`，只处理 W01～16 与画面 34 首屏 375 px 溢出。核对 07、11、18、19、22～28、34～36 和对应原入口。保留用户可执行动作及负向断言，修实现或过期样例。不得改动服务端、共享入口、依赖或文档，交回差异与未验证项。
- A 处理服务端共享接线和 N01～77、E01～12，核 E08 禁止入队、原请求和版本绑定，核对 C7 后只复测失败、影响和此前阻断项。B7 首次使用后端与 D7 跨入口用例不重发。未涉及的原有通过结果继续有效。

**T 接回 · r7.3**　2026-12-15，基线 `9072b938504884ce79ac05a5299d2048053d17ac`，`codex/42-r7.3-c` 的 `2f62a9bb10829611aa63f79fec1f2b3939e9829e` 接为 `f2fbec8ca2c1fb60d25a89a6350e73951dcd5a95`。变更限于 `apps/web/src/` 的 `InspectionView.test.tsx`、`OnboardingWizard.test.tsx`、`WizardFirst.test.tsx`、`components/OnboardingWizard.module.css`。42.7.1～2 的画面 34 收紧网格列，修正检查报告和新旧向导测试准备。W01～16 分批定向通过。N68 在 375 px 下页面宽 375，四个关键控件在视口内，兼容断点从同一会话恢复。共享接口不变，C 已停写。命令、失败批次和未验范围见 [T 复测](../42-verification/t-i7.3.md)，回到 A 的 i7.3 交接。
