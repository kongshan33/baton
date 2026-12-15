# 42 第六轮 · 选区和关联修复

## A6 发布 · r6.1

基线引用 `codex/42-r6.1-base`。R41、42.6.2～3，屏 28～33、07。沿用原 96 张图、原有读写门禁和 41 断点。上轮 [I5 记录](round-5.md) 对应产品 `627fdeffe1a458b6b8cd9e2ea5e17fcaf06976d8`，回执 `d0bc86b49fd9e0e8372f0e979401f0d855387f3a`。A 复核 [原始对照](i5-readonly.csv) 的 23 条记录和三个文件版本，保留通过的 17 项在六组前后共 102 对摘要一致。沿用首次 4/7、定向 1/4、4/4，不重跑。原生驱动仍缺独立凭据、输入清理和恢复绑定，正式服务只安排离线检查，脚本审查不能代签。

共享类型在 `apps/server/src/domain/types.ts` 与 `server/types.ts`。沿用 v13 JSON 记录和现有操作队列。固定提交正反例及两种建单输入在 `apps/server/tests/fixtures/inspection-repair.ts`，只示范形状。真实入口必须从登记仓库和服务记录重算。A 独占 RPC、共享类型、执行器接线、草稿授权、调度、门禁、跨模块接入与交接。下列函数均同步。每线写入和交付前在原目录运行 `node tools/task-42.mjs <操作码> --ready`，只提交本人范围。冲突交 X。提交正文附子项、范围、接口依赖、验证状态与下一步，交付后停写。支线不跑测试或构建，不调用真实 harness，不访问用户库，不推送。

### B6 · 42.6.2

只增 `apps/server/src/workspace/inspection-selection.ts` 及同前缀子模块、`tests/fixtures/inspection-selection.ts` 和 `tests/unit/inspection-selection.test.ts`。可用 workspace/inspection.ts 新导出的只读对象访问、清单、对象摘要、文件名和预算。其 Git 环境刻意使用不存在的索引，真实暂存只读取，绝不能写原索引或对象。向 A 导出四个函数。

- `selectionOptions(store: Store, projectId: string): InspectionSelectionOptions` 给出登记工作区当前具名 HEAD 和路径可选项，digest 绑定该路径该版本，未跟踪不默认选，忽略或敏感内容不能入选。
- `selectionSnapshot(store: Store, projectId: string, input: InspectionSelection)` 返回 `Pick<InspectionPlan, 'repositoryDigest' | 'base' | 'source' | 'files' | 'excluded'> & { selection: InspectionManifest }`。输入两分支同当前 HEAD 分支，workspace 必填，严格核对菜单摘要、HEAD 与路径唯一。base 为 HEAD，source 仅 tree 改为合成树。清单记录模式、内容摘要、删除空值和重命名两端。只带选中版本，排除按类别汇总。拒绝不安全内容、预算超限、路径穿越和变化。
- `selectionFreshness(store: Store, plan: InspectionPlan): InspectionFreshness` 与 `materializeSelection(store: Store, plan: InspectionPlan, destination: string): void`。A 传服务私有空目录，按 I5 目录 0700、文件 0400/0500 和 verifyInspectionTree 复算，前后重验。失败抛 Conflict，不泄露内容。测试覆盖手册反例、真实 Git 只读对照和经 App 确认的路径。A 接工作流、复算、离线执行及回执。

### C6 · 42.6.2～3

只改 `apps/web/src/` 和其中对应用例。沿用本地所有者 Web、项目切换与原检查回读。Web 只 import type 两份类型。保留旧提交入口及纯只读报告。菜单、报告或草稿缺字段时禁止推断新权利。

- 28、31 按 inspection_sources 的 selectionEnabled 开菜单，`inspection_selection_options({ projectId })` 返回 InspectionSelectionOptions。按路径显式选择一个完整 choice。inspection_prepare 加 `workspace: { head, entries }`，两分支均传菜单 branch。其余确认、重选、过期、回执与五轮一致。展示合成来源和未覆盖项，不暗示审查通过。
- 30 → 32 和直接失败入口共用快照。repairEnabled 表示入口，inspection_get 的 canRepair 和 repairReason 决定当前是否能建单。仅 reported 且有实际失败或发现时引用原报告，或 awaiting_confirmation 的固定预览附上用户的 failure，reportVersion 为 null。未知作者和选区均保留受限说明。展示原始失败、两端、作者与全带入范围，另填 goal、additionalPaths（逐个仓库相对文件，可空）、acceptance（至少一条）。`inspection_repair_draft(LinkedRepairInput): LinkedRepairReceipt`，重试沿用同一 inputId 和参数。原检查仍可查。
- 07 通过 draft_get 读取 task.linkedRepair、repairReason（仅明确 null 且既有门禁满足才可启动）、startFacts.intent 为 repair。保留关联信息和回看，不可默认启动或改写带入契约。沿用 tasks_draft_start 的 taskId、expectedRevision、idempotencyKey、mode=confirm，另传 `intent: 'repair'` 与 `repairDigest`。普通草稿不变。

### D6 · 42.6.3

只增 `apps/server/src/workflow/linked-repair.ts` 及同前缀子模块、`tests/fixtures/linked-repair.ts` 和 `tests/unit/linked-repair.test.ts`。仅消费固定提交。导出以下函数，拒绝用 domain Conflict。不得 import server。正常入口、拒绝及幂等用例可经 App 并配合工作流测试。

- `repairReason(store: Store, record: InspectionRecord): string | null`。复验未清理的本版摘要与报告、固定仓库两端、项目目标分支与基线、服务端 inspectionAuthors 全部作者和排除集、失败证据资格。只允许上文两种来源。未知、过期、选区、无来源、无失败的报告均拒绝。
- `createLinkedRepair(store: Store, record: InspectionRecord, input: LinkedRepairInput, create: (scopePaths: string[]) => Task): LinkedRepairReceipt`。A 已核权限、发起人和项目，提供外层事务、回调创建手工 DRAFT 并持久化 scopePaths。D 核输入与绑定、过滤敏感证据、计算全路径并集（含旧路径），用 submissions 独立命名空间按三元组幂等，同键异参拒绝。把 linkedRepair 写回 task 并保存，repairDigest 固定来源、失败和契约，不给候选、授权、检查、审查或合并资格。
- `assertLinkedRepair(store: Store, task: Task, record: InspectionRecord): void`。复核来源、目标和契约未变化，可用于草稿和排队态。A 在投影、确认和首次调度分别核对，负责唯一显式新授权、隔离工作树带入、完整候选门禁和原作者及同族排除。D 写授权防绕过及来源漂移等专属反例。无需写共享文件。

### I6 接入约束

三线停写后 A 审阅，按 B6 → D6 → C6 逐笔接入。选区始终只读，缺独立归属不得转修复。I6 仅按手册编译后执行 inspection-selection 与 linked-repair 两份用例一组。分别记录提交版、选区版和修复版结论，旧检查永远不能签收交付。A6 和支线 0 组产品测试。全量、浏览器、实机、模型和真人验收均未安排。

## I6 接入 · i6.1

2026-12-15，A6 基线 `cad7e16114b1e2e7ae63ee413142c3f7b31ffe41`，产品提交 `6fc06157869420c281f1ead64eb70283775b0af9`。R41，屏 28～33、07。Orca 三线均已交回并停写。按下表顺序逐笔接入原分支，已核对来源与接入补丁相同。支线均未运行产品测试。

| 支线 | r6.1 原提交 | 本地接入 | 交付范围 |
| --- | --- | --- | --- |
| B6 | `524ded1008221abb6f274d189a4e56444460818d` | `21cbeb0305fe6236c6910802e658aa1963ae7275` | 选区清单、私有物化、隔离样例和 8 例 |
| D6 | `9aa2bdd1be150b75e9afacd006607916b2c4fede` | `b5817759540d40af35e7567e6a906f9be6ba6417` | 关联草稿、作者及契约校验、9 例 |
| C6 | `299fb4240f1a15c973f7bc183cc2c00b9499fa08` | `4433ee92ca342e9ebd760db9ac0efccd14e79b6a` | Web 选区、重选、关联报告、草稿确认与用例，未运行 |

A 接入本地所有者 Web RPC、计划重算、队列、离线检查及报告。关联草稿另经确认、调度、私有工作树、冻结、审查与交付门禁，并补一例从原交付到新候选的正向验证。旧候选、旧审查和原作者不能替代新证据。目标变化需重选，禁止自动重放。

### 最小验证与失败回执

macOS x86_64，Node v24.15.0，Git 2.39.5，隔离临时库。以下为本次实际顺序。编译一次，首跑一组。服务端用例中的 Web 表示经 App 的 Web 会话调用，未驱动浏览器。

```sh
npm run build:test
node --test apps/server/build/tests/unit/inspection-selection.test.js apps/server/build/tests/unit/linked-repair.test.js
```

- 编译通过。首跑 16/18，0 跳过。42.6.2 通过 8/8，42.6.3 通过 8/10。首跑相对产品提交仅使用修正前的 `tests/acceptance/trusted-delivery.ts`（blob `e680106f00f6cd56f94b9131bbb320ecdfbc253f`）。
- 失败项为 `42.6.3 Web binds a recorded squash to one new authorization and rechecks the queued source` 和 `42.6.3 I6 imports the approved tree and freezes both paths for new checks and review`。都在准备原交付时遇到 `409 draft_preflight_unavailable`。仅选 Web binds 诊断，复现 0/1，预检返回 `push_remote_missing`。该次诊断不重复计入样本。
- 隔离项目没有远端却继承了自动推送。仅调整样例，通过设置入口显式关闭无远端项目的推送，保留指定 receiver 的推送场景和产品预检。只对该文件做 TypeScript 诊断及重新生成，诊断为 0。以下两项复测 2/2，0 跳过。未重跑其余 16 项。Web 本轮 18 份 TS/TSX 静态诊断为 0。

```sh
node --test --test-name-pattern='42.6.3 (Web binds|I6 imports)' apps/server/build/tests/unit/linked-repair.test.js
```

### 三项结论

- **42.6.1 固定提交**　沿用 [I5 独立证据](round-5.md#i5-接入--i51) 和 [原始对照](i5-readonly.csv)，保留 17 组共 102 对相同摘要。I6 同步旧样例两项入口可用性断言，未重跑旧场景。I5 结果只对应原版本。正式服务仍只做离线检查，原生模型审查继续受限。
- **42.6.2 选区**　逐路径版本和 HEAD 绑定预览与确认。私有副本只包含基线和显式选入的版本。已核对同路径暂存与工作树互斥、显式未跟踪、删除、重命名两端、二进制、模式、忽略、敏感、超限、越界、复制中变化、临时目录归属和确认或领取时漂移。真实离线命令通过后仍显示受限，拒绝合并和修复。外部改动后原报告可读且标过期。[9 次前后对照](i6-readonly.csv)覆盖工作树、索引、引用、Git 目录、远端、远端引用和交付记录，63 对均相同。断言比较完整值，表中只保留 SHA-256 前 16 位。预览和清理后分别对照同一初态。
- **42.6.3 关联修复**　只允许能核实目标和全部原作者的固定提交。失败报告按封存版本引用，也可在固定预览描述失败。重复建单、缺来源、换基线、授权绕过、同族或未知审查者和旧证据均有拒绝路径。排队后来源变化时未启动。正例重新授权后基于原基线带入 `calc.py`、另改 `limits.py`，两者同属新候选。新检查和独立脚本审查绑定该候选，流程到 DONE，原检查记录、源目录状态与引用保持一致。开发和审查使用脚本，未证明真实模型能力。选区缺独立归属，选区转修复保持关闭。

以上为开发接入证据。未跑全量、浏览器、Swift、真实模型或 MCP，未访问用户库，未做真人或日常样本验收。保留 I5 的原生审查缺口和 41.4.6 断点。下一步执行 42 A7。
