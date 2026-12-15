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
