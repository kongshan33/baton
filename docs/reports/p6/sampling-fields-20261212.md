# 41.5.1 与 41.5.2 采样字段字典

与[采样说明](sampling-prep-20261212.md)和[空白 CSV](sampling-template-20261212.csv)配套。按表头顺序填写，一行一个已启动的独立目标。字段名只用于这份脱敏表。来源核对基于 `a7d19a1`，未拉取任何记录。

- **现有** 表示源码中有相应事实。仍需授权、核对时间与版本，并转成匿名值。内部存储字段不一定能从公开导出取得。
- **人工** 表示需要登记、核实或按事先约定归类。**缺口** 表示现有字段不足，只有独立证据才能补齐。单 Agent 侧采用同一语义的人工作业记录，无对应机制填 `na`。
- CSV 用 UTF-8、英文逗号、首行列名。时刻用 ISO 8601 UTC（带 `Z`，保留原精度）。时长为非负十进制分钟，次数为非负整数。别名仅用字母、数字、下划线和短横线，映射留在受控位置。多选码用 `+` 分隔。
- 成行后不留空格或空单元格。`unknown` 为证据不足，`pending` 为窗口未到且仍待发生，`not_reached` 为完整观察至截止仍未发生，`na` 为不适用。缺失原因写入 `missing_reasons`。明确的 0 需有完整观察支持，不能把未知从原样本中删掉。没有有效分母时结果未知。

## 入组、分层及配对

| 列名 | 取值及含义 | 可用来源与限制 |
| --- | --- | --- |
| `sample_id` | 唯一匿名目标键，`s_` 加 32 位随机小写十六进制。与 C 唯一共用的列。 | 人工由本地保管人生成。重试与关联修复沿用。 |
| `start_order` | 跨项目、两组共用的正整数登记顺序，排除或归并可留断号。 | 人工按启动筛选流水核对。 |
| `protocol_version` | 采样规则版本，绑定 T0、T1、窗口长度、分配和匹配规则。 | 人工预先登记，变更另版。 |
| `project_group` | 稳定匿名项目代号，每个获准项目独立一组。 | 现有 `Task.projectId`，人工映射。不得把不同外部项目都记作一组。 |
| `mode` | 首次方式 `baton` 或 `single_agent`。 | 人工按真实委派方式记录。单个 Attempt 不能证明是单 Agent 对照。 |
| `work_type` | 主要目标 `feature`、`fix`、`refactor`、`test`、`docs`、`operations` 或 `other`。 | 人工按启动目标归类，混合工作取主验收目的。 |
| `difficulty` | `routine`、`investigation` 或 `cross_boundary`。 | 人工按启动时已知的解决路径判定。 |
| `risk_start` | `docs`、`standard` 或 `high`。 | 现有 `Task.riskLevel` 只有 standard、high。人工结合启动范围与策略分档，文档档不能直接从任务等级读出。 |
| `ac_count` | 启动时独立验收项数。 | 现有 `Task.acceptance`，人工核对初版，禁止以末版代替。 |
| `size_band` | S 为 1 项，M 为 2～3 项，L 为 4 项及以上。 | 人工按 `ac_count` 分档，无可数项记未知。 |
| `version_group` | 预登记的可比版本组合代号。 | 人工冻结工具、规则、显示版本、权限及预算档对应表。版本不明不强配。 |
| `baton_version` | Baton 构建版本代号，对照填 `na`。 | 人工用实际运行版本核对。本文的 Git 基线不代表采样版本。 |
| `agent_config_ref` | 工具、供应方、模型、版本、监管指纹、角色与资源配置的匿名快照号。 | 现有 `Attempt.driver` 只能证明部分实际配置。人工核对初始配置及执行差异。 |
| `baseline_ref` | 项目基准快照与目标版本别名。 | 人工登记启动基准，现有候选 `base` 供复核，二者可能不同。 |
| `contract_ref` | 启动契约、策略、检查集及适用验收标准的版本别名。 | 现有 `authorizations.spec_version`、授权文档与 `task.queued.checkSetVersion`，人工记录等价对照条件。 |
| `changes` | `none` 或 `version`、`contract`、`mode`、`risk`、`rework`、`open_rework` 的组合。 | 现有候选、Attempt、修订、`parentTaskId` 与修复关系。人工在证据索引保留变化前后版本、时间及原目标，不能拆新样本。 |
| `pair_id` | 成对时共用的随机别名，待配填 `pending`，未配填 `na`。 | 人工按采样说明匹配，每个有效键恰有两行且方式不同。 |
| `match_status` | `pending`、`matched`、`no_peer`、`out_of_window`、`missing_key`、`unused_control`、`incomparable`。 | 人工记录匹配或缺口。配后失去可比性保留原键和原因。 |
| `evidence_ref` | 本行受控匿名索引，按列指向筛选、起止、版本、关联任务、人工时间及审核依据。 | 人工登记证据代号、取证时刻和版本，不放原文或真实标识。 |
| `missing_reasons` | `none` 或 `列名=原因码` 组合，原因如 `no_time`、`no_source`、`lost`、`unverified`、`conflict`。 | 人工逐项记录未知原因、失访或证据冲突。不用模型估计填空。 |

## 观察时点、状态和本人决定

| 列名 | 取值及含义 | 可用来源与限制 |
| --- | --- | --- |
| `started_at` | 原目标首次正式授权执行时刻。 | 现有首次带 `authorizationId` 的 `task.queued` 对应 `authorizations.created_at`。缺口由同期交付执行凭据补，不能取草稿时间或最后一次排队。 |
| `as_of_at` | 这一版证据的取数时刻。 | 人工按冻结批次登记，不能看取数后的事件。 |
| `cutoff_at` | 实际任务观察截止，最迟为启动后 30 天。 | 人工取方案上限、取数时间与可靠随访边界中的最早者。 |
| `followup` | `complete` 满窗、`open` 未满、`lost` 提前失访或 `unknown`。 | 人工核对任务随访是否完整。提前终态不等于满窗。 |
| `task_status` | 原任务截止状态 `QUEUED`、`RUNNING`、`WAITING_INPUT`、`PAUSED`、`RECOVERING`、`DONE`、`FAILED` 或 `CANCELLED`。单 Agent 正常执行结束记 `FINISHED`。 | 现有 `Task.status` 及当时状态记录。人工对应单 Agent 状态。前五项均为未完成，分别保留。 |
| `terminal_at` | 原任务真正进入终态的时刻，单 Agent 为执行结束时刻。 | 现有 DONE、FAILED 取 `task_metrics.finishedAt`，CANCELLED 核对终态 `statusChangedAt`。尚未终止按窗口填未到达或待定。 |
| `done_at` | Baton 实际 DONE 时刻，与该次 `terminal_at` 一致。 | 现有 `task.completed` 与 DONE 度量。单 Agent 填 `na`，失败和取消未达到 DONE。 |
| `failure_kind` | FAILED 时填 `quota`、`auth`、`invalid_model`、`timeout`、`contract_invalid`、`infra`、`conflict` 或 `unknown`，其他填 `na`。 | 现有 `task_metrics.failureKind` 来源于有失败类型的最后一次 Attempt，不能自动推断根因。 |
| `cancel_requested_at` | 取消请求首次被受理的时刻。 | 现有 `stop.requested` 的 `reason=cancel` 可证受理。缺口在于 `stopRequestedAt` 可沿用旧值或被清除，精确时间需同期凭据。 |
| `cancel_stop` | `requested` 仍待停写、`confirmed` 已确认停写、`no_writer` 已证无写入者，无取消填 `na`。 | 现有 `execution.stopped`、运行归属和 CANCELLED 状态。人工核实有无执行者。 |
| `ready_status` | `reached`、`not_reached`、`pending` 或 `unknown`，针对原目标各有效版本首次满足可合并条件。 | 缺口在于 DONE 和页面字样都不足以判定，需人工核对当时候选、检查、权限与目标状态。 |
| `first_mergeable_at` | 首次有完整依据的可合并时刻。已达到但首次不明时仍为 `unknown`。 | 缺口在于没有统一的首次达标时间，不能用首次打开页面、入队或实际合并时刻补。 |
| `ready_ref` | 首次满足时的版本与可合并依据别名。 | 人工关联候选、目标、契约、预演、门禁及权限快照。单 Agent 需等价证据。 |
| `user_decision` | `accepted`、`rejected`、`no_feedback`、`pending` 或 `unknown`。完整跟踪但未明确表态用 `no_feedback`，渠道缺失用 `unknown`。 | 缺口需由本人针对当版结果的明确反馈补齐。只有 `accepted` 计入接受。 |
| `decision_at` | 截止前对该结果最后一次有效明确决定的时刻。 | 人工核对本人反馈，时间缺失仍保留有证据的决定。无决定时按窗口填未到达、待定或未知。 |
| `decision_ref` | 决定所指结果版本和反馈凭据的匿名别名。 | 人工绑定具体版本，历史改判留在受控索引。无决定填 `na`。 |
| `decision_reason` | 未接受原因码，如 `quality`、`scope`、`evidence`、`no_result`、`no_feedback`、`other`。接受填 `na`。 | 人工据本人说明或可证的反馈状态分列，拒绝未说明原因填 `unknown`。不能揣测动机。 |
| `risk_final` | 最终门禁风险 `docs`、`standard` 或 `high`。 | 现有 `task.completed.gate.riskTier`。未到门禁按窗口标记，不能替换启动风险。 |

## 人工投入与额度

六项直接分钟与公共份额互斥。主动阅读用于验收时可计验收分钟，界面浏览不会因此新增 R11 操作。中途介入从正式交付执行之后至首次可合并、原任务终止和任务观察截止三者中最早者，排除启动本身、纯浏览及对最终结果的选择。主动答复、解除阻塞、修改约束、执行必需的门禁确认、主动诊断或纠偏均需核对。没有完整的人工作业记录时不能从零事件推断全程无人介入。

| 列名 | 取值及含义 | 可用来源与限制 |
| --- | --- | --- |
| `interventions` | 原 Baton 任务在截止前累计的去重操作次数，关联任务的操作另在索引留痕。 | 现有 `interventions` 按原任务计行，`task_metrics.interventions` 仅为 DONE 或 FAILED 时的快照，单 Agent 填 `na`。 |
| `midcourse_intervention` | `yes`、`no` 或 `unknown`，按上述中途区间判定。 | 人工时间记录结合 `kind`、`phase`、`cause_ref`、`at`。有确证可记 yes，完整无介入才记 no。 |
| `prep_min` | 整理需求、准备资料、配置本任务、确认启动的专用分钟。 | 人工分段计时，含启动前投入。 |
| `cert_min` | 登录、认证、确认权限、复验本任务所需资格的专用分钟。 | 人工计时，资格状态无时长。公共复验另列。 |
| `reply_min` | 回答问题、澄清约束、确认范围的专用分钟。 | 人工计时，操作事件只能定位动作。 |
| `investigate_min` | 主动定位卡点、检查额度、处理运行与交付异常的专用分钟。 | 人工计时，排除纯等待。 |
| `acceptance_min` | 审阅结果与证据、人工验证、作出结果决定的专用分钟。 | 人工计时。不能套用 C 的计时或审批事件数。 |
| `rework_min` | 纠正交付、重做、修复、重新指导的专用分钟。 | 人工计时，按原目标归并。修复轮数、改派次数均不能换算分钟。 |
| `shared_cost_refs` | 各公共活动的匿名代号，可多选。无公共项填 `na`。 | 人工在受控账逐项登记类别、总额、受益范围和各份额，同一活动只建一笔。 |
| `shared_min` | 公共活动分给本目标的分钟合计。 | 人工按账核对，已证无分摊填 0，分摊不全填 `unknown`，保留已知部分。 |
| `quota_wait_min` | 因额度阻塞累计的经过分钟，同一时间段只计一次。 | 缺口需以成对的开始和解除或截止记录补齐。仅有 `quota` 失败码不能定时。此项不加进人工分钟。 |
| `usage_ref` | 经核实的用量、额度限制及计量单位的匿名凭据号。 | 现有 Attempt、任务用量仅作线索。人工按工具核实可比单位与缺测，无凭据填 `unknown`。 |

## 原任务的保证度与人工复核

使用截止前的证据。误拦、漏检按不同裁定对象计数，重复查看不增加计数。确认无人裁定时分母可为 0，但不能把相应比例写成零。缺少审核清单时计数未知。

| 列名 | 取值及含义 | 可用来源与限制 |
| --- | --- | --- |
| `assurance_ref` | 最终候选验收依据、独立性、接受的失败基线、执行平台和缺失回执的匿名索引。 | 现有 `assurance.acceptance[].basis`（execution、review、manual、unknown）、`baselineInventoryKnown`、`acceptedBaselines`、`executionPlatforms`、`unknownPlatforms`、`checkLimits`。人工核对独立审查凭据。 |
| `waiver_used` | DONE 时 `yes` 使用、`no` 确认未用、`unknown` 无法判定。未 DONE 填 `na`。 | 现有 `task.completed.gate.waiverDecisionIds` 非空、空数组、缺失分别处理。`waiverHistoryIncomplete` 另在保证度索引注明。 |
| `false_blocks` | 人工判为误拦的门禁数。 | 现有 `delivery_audits` 中 `false_block`。不能用阻塞次数代替。 |
| `benign_gates` | 已复核无缺陷的门禁数，即误拦的可评估分母。 | 现有 `false_block` 与 `confirmed_pass`，不含 `confirmed_block`。 |
| `review_misses` | 人工确认漏掉缺陷的审查回执数。 | 现有 `delivery_audits` 中 `missed`。 |
| `defective_reviews` | 经复核确有缺陷的审查对象数，即漏检的可评估分母。 | 现有 `missed` 与 `caught`。单有交付信号不能推算。 |
| `green_sample` | `ineligible`、`not_selected`、`pending`（抽中待审）、`clean` 或 `defect`。 | 现有 `green_samples` 的入池、抽签与 `sample` 人工裁定。未见记录且资格不明填 `unknown`。 |

## 合并条目与独立观察窗

本节每列按 `delivery_ref` 对齐。单条目填一个值，多条目按首次登记次序用 `^` 隔开，所有列保持相同位置和个数，缺失也占位。含未合并的入队条目以保留推送先行等事实。无条目时 `delivery_ref` 填 `na`，合并状态及时间按是否已到截止填写，其余不适用项填 `na`。对照侧用等价的实际交付凭据。只按独立原交付展开核对质量，不能复制任务投入、配对或用户决定。

合并、推送和本地同步取任务截止 `cutoff_at` 前的事实。从 `quality_cutoff_at` 一列起按独立交付窗填写。若任务截止后、交付窗内才撤销，保留任务截止时的合并状态，另记窗内撤销。归因或覆盖有缺口时，保留已确认信号和无法定窗的记录，不能混为同一时段。

| 列名 | 取值及含义 | 可用来源与限制 |
| --- | --- | --- |
| `delivery_ref` | 原交付条目匿名键，重投沿用。 | 现有 `merge_entries.id`，人工绑定原任务、候选、目标和实际版本。修复指向原件。 |
| `merge_status` | `merged`、`reverted`、`not_reached`、`pending` 或 `unknown`，保留截止时状态。 | 现有 `merge_entries.state` 与目标更新凭据。已入队或本地产生候选提交不足以证明合并。 |
| `merged_at` | 首次实际合并入账时刻，撤销后保留。 | 现有 `merge_entries.merged_at`。旧记录回填值、展示层 `mergedAt` 需另核，无法证实时填 `unknown`。 |
| `push_status` | `pushing`、`pushed`、`failed` 或 `not_pushed`。 | 现有 `push_status` 与 `push_result`。空值不自动视为成功或失败，重试历史留索引。 |
| `pushed_at` | 首次确认成功的推送回执时间。 | 现有 `push_result.at` 需与成功状态、目标及版本一起核对。缺口为首次回执可能被覆盖，不代表远端实际写入时刻。 |
| `local_sync` | `synced` 或 `pending`（本地同步待处理）。 | 现有 `local_sync`。无此步骤填 `na`，不得从推送状态推断。 |
| `quality_cutoff_at` | 交付观察实际截止，取合并后 7 天与本次取数时刻的较早者。 | 人工按各自 `merged_at` 推定边界。合并时刻不明填 `unknown`，未合并填 `na`。 |
| `quality_window` | `complete` 满 7 天、`open` 尚未满窗、`unknown` 无法定窗。 | 人工按合并和取数时刻核对。满窗也可能断流。 |
| `coverage` | `full` 整窗可核、`partial` 部分可核、`none` 明确无覆盖或 `unknown`。 | 缺口需人工核对来源范围、连续水位、心跳历史、缺号、补投与未归因项。未满窗不得填 full。 |
| `stream_status` | 交付观察截止时的项目快照 `healthy`、`gap`、`stale` 或 `unmonitored`。 | 现有 `deliveryStream.status`。无对应时点快照填 `unknown`，不得把后来的健康状态回填。 |
| `attribution` | `matched`、`pending`、`ambiguous`、`no_signal` 或 `unknown`。 | 现有 `delivery_pending`、`delivery_signals`。人工核对项目、目标分支和完整交付版本。全项目待归因数不能摊到个别任务。 |
| `signal_kinds` | 窗内已归因的 `ci_failure`、`revert`、`hotfix` 可多选。满窗完整且确认无信号才填 `none`。 | 现有信号类别、来源与 `observed_at`，人工核对发生时刻。只知接收时刻、无法定窗时保留待核证据。 |
| `reverted_at` | 窗内实际撤销时刻。 | 缺口在于 `reverted` 状态或信号无法单独证明撤销时刻，需人工核对撤销回执。 |
| `confirmed_defects` | 窗内经独立复核归因的不同缺陷数。 | 人工逐案去重，CI 失败不能直接算缺陷。覆盖不全时只保留已确认的下限并注明，未发现填 `unknown`。 |
| `quality_ref` | 匿名证据索引，含观察边界、信号来源、接收与发生时刻、归因、重投、缺口、修复和裁定。 | 人工用交付、信号和审核凭据核对。缺乏证据不能写成无问题。 |

## 从现有记录能核对到哪里

1. **入组与时间**　[首次授权](../../../apps/server/src/workflow/contract.ts#L1745)在同一事务保存 `authorizations`、任务排队状态和带授权号的事件。[事件表](../../../apps/server/src/store/migrations.ts#L40)有顺序游标，缺少通用发生时间。不能将当前 `statusChangedAt` 当作首次排队时间。对照[状态转换](../../../apps/server/src/core/core.ts#L239)、[停止流程](../../../apps/server/src/core/core.ts#L778)、[关联重做](../../../apps/server/src/workflow/rework.ts#L46)和[门禁完成快照](../../../apps/server/src/core/core.ts#L1558)。
2. **操作与决定**　[R11](../../internals/specs/coordinator-command-center/requirements.md#requirement-11-人工介入度量-核心差异)列七类操作。[实际写入](../../../apps/server/src/store/interventions.ts#L6)按 `idempotency_key` 去重，含 `id/task_id/project_id/kind/phase/cause_ref/at`。[现有约束](../../../apps/server/src/store/migrations.ts#L88)仅含 `answer`、`acceptance`、`start_defaults`、`unblock`、`contract_revision` 五类。[检查点回滚](../../../apps/server/src/workspace/checkpoints.ts#L320)复用 unblock，不能另加一条，不能假设存在任务组确认专类。[候选审批](../../../apps/server/src/workflow/workflow.ts#L1951)发生在完成之前。[汇报文案](../../../apps/server/src/workflow/report.ts#L254)在 DONE 且无明确预演冲突时就可能显示“可合并”，未证明首次满足条件。
3. **统计范围**　[stats_export](../../../apps/server/src/server/app.ts#L2205)仅限有权限的项目。[statsExport](../../../apps/server/src/workflow/metrics.ts#L175)按 `finishedAt` 选 DONE、FAILED，ISO 范围两端包含，跨度不超过 366 天。与本表半开窗对账时，毫秒级结束边界需减 1 毫秒。`terminalTasks`、`done`、`failed`、`failedByKind`、`successRate` 均不覆盖取消或未完成。`interventions.total` 含两类终态，`perDoneTask` 只用 DONE。`totalSeconds` 从创建到终态，已知值用于 sum 与 median，缺失另列 unknown。导出不提供连续启动名单、人工时长或接受率。[memoryAB](../../../apps/server/src/workflow/metrics.ts#L275)另按自身分组核验。
4. **保证度与裁定**　[保证度声明](../../../apps/server/src/workflow/assurance.ts#L226)中的 `escapedDefects` 是项目累计值。[delivery_quality_get](../../../apps/server/src/server/app.ts#L2161)中的 targets、repairs 关联任务，统计部分为项目汇总。`waiverUsage` 按 DONE 区分 used、assessedDone、unknownDone。[人工复核](../../../apps/server/src/store/delivery-audits.ts#L211)按裁定时间统计 `falseBlockRate`、`reviewMissRate` 的 hits、total 与 rate。`greenSampling` 按抽签时间统计 eligible、selected、completed、pending 和 findings，当前抽取比例为 10%。项目汇总不能反填单行。
5. **交付与观察**　[首次合并记录](../../../apps/server/src/store/migrations.ts#L374)与[队列展示](../../../apps/server/src/workflow/merge.ts#L1644)要分开。后者取 `updated_at`，后续操作可能改变展示时间。[推送回执和同步](../../../apps/server/src/workflow/merge.ts#L1130)另有状态。[escapedDefectRate](../../../apps/server/src/store/delivery-signals.ts#L10)按 `merged_at` 取 merged、reverted 条目，已撤销或有任一归因信号即算一个 affected。它未对信号本身限制相同的跟踪天数。分母为零时 rate 为 null。
6. **重投与缺口**　[信号入账](../../../apps/server/src/store/delivery-signals.ts#L63)按项目和序号核对重投，按项目、目标分支、完整修订匹配。信号以 `entry_id/kind/source_ref` 去重，`observed_at` 来自待归因记录的 `received_at`。同一原合并条目只建一个修复草稿。[项目流](../../../apps/server/src/store/delivery-signals.ts#L33)提供 `contiguous`、`highest`、`heartbeatAt`、`stale` 与 `pendingAttribution`，心跳达到 180 秒未更新即过期。只有项目当前快照时无法恢复整段历史。[已有交付观测报告](delivery-closure-20261211.md)可核对演练边界，不提供本轮真实样本。
