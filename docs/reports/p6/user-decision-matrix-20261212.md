# 41.4.1 用户决策页面与事实对照表

2026-12-12 · 提前准备支线 · 分离 HEAD `cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d`

## 第一轮整合核对 · 41.2 已验收

主线 `dba25c6` 已补齐场景 B 的正常入口证据。[41.2 定向记录](routing-20261212.json)中，任务 `cded2d29` 授权后失去独立审查者，作者因 `same_harness` 排除，审查者缺 `review_contract`。任务保留候选 `a85034fb` 和检查，进入 `WAITING_INPUT`。补证后从原请求 `ee5708cf` 重试，仅启动一次独立审查，最后为 `DONE`，开放请求和待办均为零。这里使用模拟执行者，保留下文 P5 样本的原始缺项。

另一次[本地 Chrome 验收](../../../apps/server/tests/unit/web-e2e.test.ts#L2007)从“需要你”打开“派工受阻”，携任务进入舰队。补证后审查槽仍满，返回任务重试会显示排队原因，刷新后仍可见。另一项目释放槽位后自动完成。两次运行分别取证。参见[更新后的字段与限制](user-decision-fields-20261212.md)。C 的真实停写窗口、D 和 E 的汇报与合并差异、菜单栏和真人计时仍未验收。

## 支线原始记录 · cb16fdf

> 下文的阶段状态和待核对项以支线观测时为准。41.2 改动过的文件已按原版本链接到对应行，离线可用 `git show cb16fdf:仓库相对路径` 查阅。

本表回答用户在五个时点能看到什么、能做什么。**“排队中”没有解释等待原因，“可合并”不能证明有入队权限，“已重试推送”也不能证明远端已收到提交。**主线仍在 41.2，41.2 和 41.3 的条件均待签收。字段来源、跨入口差异及主线问题见[待确认字段清单](user-decision-fields-20261212.md)。

依据[任务卡 41.4.1](../../internals/specs/coordinator-command-center/tasks.md#task-41-4)、[决策 0027](../../decisions/0027-delivery-first.md)和[总体架构](../../internals/architecture.md#总体架构)。按 `DB → V → UI → API → CMD` 追溯。调度、验收和合并各自裁决，点击时仍需服务端校验。本表未改规则，未验收阶段。

## 输入样本与证据边界

仅摘录标识和结论。任务、运行及提交用唯一前缀定位，链接内有完整标识。下列证据均未同时采集当前四个页面。缺少的字段保留未知，不将不同运行拼接成同一任务。

| 场景 | 选取的时点和可核实事实 | 缺少的同一时点证据 |
| --- | --- | --- |
| A 运行中 | [P2 真实 Claude 2.1.90](../p2/report.md#L37) 的延迟写入脚本已经启动，控制器重启后确认原运行仍受监管，尚未取消。[恢复摘要](../p2/evidence.json#L271)以 `runId=277d24a5` 关联[任务 `d539e077`](../p2/evidence.json#L413)，`resumedExisting=true`，仅 1 次尝试。 | 有在执行的证据。JSON 的运行记录为事后 `stopped`，未留当时 `projectId/status/phase`、占用及事项快照，不能回填成已观测的 `RUNNING`。 |
| B 缺资格 | [P5 真实隔离运行](../p5/report.md#L19) 的 `p5-claude` / [`16c4e723`](../p5/evidence.json#L46) 处于 `REVIEW / WAITING_INPUT`。唯一有审查资格的 Claude 同时是作者，独立审查缺人。 | 未存当时的候选、排除列表、请求与事项 ID，未见同任务补资格后恢复。不同于下文授权后撤销资格的反例。 |
| C 取消已受理、尚待停写 | **该窗口缺真实样本。** 最近的边界证据为 [P0 agy 1.5.28](../p0/mc-sandbox-certification.md#L5) 的 [QA 运行 `cab4e947`](../p0/mc-agy-pty-normal-entry-20261211.json#L3)。角色资格与基线检查为模拟前置，写入和取消为真实执行，经 `tasks_cancel → App.tick`，取消命令 1 次，最终 `quiescent=true`、`activeRun=null`、`CANCELLED`，之后观察 16,010 ms 未见迟写。 | 未留项目、任务与事项 ID，也没有命令返回后、停写回执前的任务与占用快照。16,010 ms 是停止后的观察时长，不能作为取消耗时。中间态仅在下文构造。 |
| D 完成未合并 | [P5 明确记录隔离工作树未合并](../p5/report.md#L3)，`p5-dsh` / [`e155cb41`](../p5/evidence.json#L37) 为 `DONE`，dsh 开发、Claude 审查，`independent=true`、`verdict=pass`。 | 没有该次 `candidateId`、当前格式的逐项证据、队列或用户决定。未合并不能证明从未入队。历史工具组合不代表当前资格。 |
| E 本地合并成功、首次推送失败 | [41.1 的 21.18 本机 SSH 与 Git 钩子实测](merge-delivery-20261212.md#2118-签名与推送)，[`ssh` 记录](merge-delivery-20261212.json#L41)与[入口断言](../../../apps/server/tests/live/sign-push.ts#L86)对应。已签名提交 `ef4cfa5c` 在本地，`merged / failed / hook_failed`，接收端未变。解除测试钩子拒绝后，重试到达同一 SHA。 | [测试项目](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/tests/acceptance/trusted-delivery.ts#L76)为 `p`，任务目标为 `Implement multiply`，远端为本机裸仓库 `receiver`。执行者为模拟，未覆盖真实用户任务全程。`21.18` 是用例号，SHA 是提交。未留 `taskId/candidateId/entryId/itemId` 或当时 `localSync` 快照，未验证生产远端。 |

## 四个页面当前会怎样显示

按基线源码的中文文案列示，含条件分支。表内的无事项均假设无其他开放请求、项目告警或抽检。运行页的动作见下一表。从[任务入口](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/web/src/Console.tsx#L141)打开 A、B、C 通常到运行页，D 到汇报，E 从合并待办进队列。汇报列对非终态只描述取报告时的返回，未假定它是默认入口。

| 用户此刻要确定的事 | [AgentFleet](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/web/src/components/AgentFleet.tsx#L421) 和[概览](../../../apps/web/src/components/AgentOverview.tsx#L41) | [NeedsItems](../../../apps/web/src/components/NeedsItems.tsx#L25) | [ReportView](../../../apps/web/src/components/ReportView.tsx#L785) | [MergeQueueView](../../../apps/web/src/components/MergeQueueView.tsx#L264) |
| --- | --- | --- | --- | --- |
| A 谁在执行、做到哪一步、要我处理吗 | 占有执行的 Agent 通常为“工作中”，也可能在认证。卡片不标明本任务。 | 只有运行事实时无事项。 | `RUNNING` 得“进行中”“无需操作”，执行者和阶段仍看运行详情。 | 运行事实不产生条目。 |
| B 要继续等，还是要补哪项资格 | 可见“空闲”“受阻”“额度受限”等，角色详情另有[“待认证”“旧认证已过期”“未通过”](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/web/src/components/AgentFleet.tsx#L275)等。空闲且审查认证通过仍可能是本任务作者。 | 有开放 blocker 时显示“待答复”和问题，只有 `WAITING_INPUT` 时可显示“待处理”。静默排队时可能完全缺席。 | `WAITING_INPUT` 得“待处理”“需要处理”。仍是 `QUEUED` 则为“排队中”“无需操作”。 | 没有由该阻塞产生的合并动作。 |
| C 请求是否收到、还能写吗、现在能否交接 | 占用仍在时可能仍为“工作中”，恢复中可能为“受阻”。无单独的取消回执。 | `stopRequested` 单独不生成事项。 | 可仍为“进行中”或“恢复中”，终态才为“已取消”。没有从取消请求生成的等待文案。 | 等待停写不产生可合并条目。 |
| D 哪个候选完成、证据够吗、能否入队或退回 | 当前角色状态不能还原当次独立审查。 | 单独 `DONE` 无待办。“待验收”不能当作入队邀请。 | “已完成”“AC 执行证据 n/m”。预览冲突给“解决冲突”，其他情况给“可合并”。普通服务端返回缺少入队和退回按钮所用的开关。 | 空队列提示“队列是空的。可从任务汇报加入已通过门禁的任务。”仅看空列表不能断定该任务未合并。 |
| E 本地保留了什么、远端收到没有、能否重试 | 不提供提交或远端回执。 | “推送失败”，摘要为“合并需要处理（push_failed）：〈目标〉”。具体原因要进条目看。 | 若任务仍 `DONE` 且无预览冲突，仍可写“可合并”。实际报告未带该条目的推送结果。 | “今天已合并”内可见“已合并 · 推送失败”、`hook_failed` 和“重试推送”。顶部只看排队项的四类等待，可同时显示队列为空。 |

## 对应动作、拒绝与恢复

下表的 `P/T/R/Q/K/M` 分别代指项目、任务、运行、请求、候选和合并条目的实际 ID。`task:T` 表示服务端用完整任务 ID 拼出的事项键。未留 ID 的历史样本只列当前映射方式。查看均受作用域限制，修改必须另过[身份与通道校验](../../../apps/server/src/server/permissions.ts#L220)及具体命令校验。

| 场景 | 服务端事实和定位 | 可执行的动作与可见反馈 | 拒绝原因、恢复条件及未定部分 |
| --- | --- | --- | --- |
| A | [`tasks_get`](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L2310) 的 `task.projectId/id/status/phase/activeRun`，用 `R` 对 `attempts[].runId/driver.name/status`。`routingDecisions[].chosen` 表示选择。无独立事项，按 `P + T` 回任务。 | 看[执行和路由](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/web/src/components/RunningView.tsx#L2034)。区分“无路由记录”和有记录但“无可用 Agent”。有管理权的 owner 或 coordinator 可按状态请求暂停或取消。 | 作用域或管理权不符会拒绝。[新暂停请求](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/core/core.ts#L692)要求 `RUNNING` 或 `QUEUED` 且无其他停止请求。重连复读原 `R` 与尝试，确认停写前保留占用。可派工性待 41.2，失联后的处置待 41.3。 |
| B | `task.phase/status/error`、`requests[].id/kind/status/question/specVersion`、`routingDecisions[].candidates[].integrationId/reason` 对照 [`agents_list`](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/fleet.ts#L126) 的 `certifications.reviewer` 与 `identity`。若成项，`task:T` 进入 `P + T` 再取开放的 `Q`。 | [运行页](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/web/src/components/RunningView.tsx#L338)识别问题文本后显示“缺少独立审查者”“前往 Agent 页认证（推荐）”。有权限者可对另一集成发起审查角色认证。页面另列“仅本任务允许同源审查（记为偏差）”，不构成一定获准的途径。 | 作者、策略、角色观测或额度都可能排除人选。认证可能因前置不足或已验证而拒绝。请求未关闭时直接恢复会失败。认证后需重读该任务、请求及选择，不能据返回页面宣称已恢复。**41.2 待定** 谁触发重评、如何只关闭旧请求和只派工一次。 |
| C | [`tasks_cancel`](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L2595) 回任务。重取 `task.stopRequested/stopRequestedAt/status/activeRun`。`P + T + R` 对应内部 `cancel:R` 和占用，后者不在待办中。 | [运行页](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/web/src/components/RunningView.tsx#L713)成功提示“已请求取消任务，等待执行者停写确认。”此时可查看、刷新。`stopRequested=cancel` 禁用再次取消和暂停。 | 传入的 `expectedStatus` 过期且尚未 `CANCELLED` 可返回 409。重复或已终态可原样返回。活动运行需停写证据，未知保留占用，无活动运行可立即结束。**41.3 待定** 长检查、Git、重启和迟到回执期间可安全执行的动作。 |
| D | `P + T + K + specVersion` 对照 [`task_report_get`](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L2269) 的 `assurance`、`deviations`、`v08`，看逐项 `basis/sourceRef`。单独完成无 `task:T`。用户明确入队后另有 `M`。 | 可看过程和证据。授权用户在指挥台可请求 [`merge_enqueue`](../../../apps/server/src/workflow/merge.ts#L351) 或带理由的 [`task_rework`](../../../apps/server/src/workflow/rework.ts#L46)。命令存在，当前普通汇报缺相应按钮。 | 新入队校验项目、`DONE`、当前候选、目标分支和提交说明。候选过期须重读，不能沿用旧选择。退回缺理由或已在合并、推送、已合并等会被拒绝。证据缺失按未知展示，动作许可待服务端确认。 |
| E | `task:T` 的 `kind=push_failed`，`link` 携 `P + M`。到 [`merge_queue_list`](../../../apps/server/src/workflow/merge.ts#L1632) 对 `merged[].id/taskId/commitHash/signingStatus/pushStatus/pushError`。 | 授权用户核对目标和错误后可对原 `M` 请求[重试推送](../../../apps/web/src/components/MergeQueueView.tsx#L936)。调用 [`merge_process_next`](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/server/app.ts#L1721) 并传 `autoPush=true`。不需要再做一次本地合并。 | 无权限 403，条目不存在 404。钩子拒绝、`local_unpushed_commits` 或 `remote_diverged` 可使推送仍失败。未配置远端可原样返回。解除对应原因后复读条目与远端回执。“已重试推送”只表示调用返回。`pushed` 且 `localSync=pending` 另为“本地待同步”，不能据此再次推送。 |

## 单列反例与构造验证

**已有验收反例。** [早期模拟执行者记录](delivery-baseline-20261212.json#L201)中 `afterAppTicks` 为 `QUEUED / REVIEW`、1 次尝试、2 次检查、0 个开放请求、0 条路由决定，任务不在待办。仅在随后直接调用 `Workflow.tick` 的诊断中才变成 `WAITING_INPUT`、1 个请求并出现在待办，不能据此判正常入口通过。[41.1 交接复跑](merge-delivery-20261212.md#412-交接反例)撤销审查报告契约资格后仍排队，[用例](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/tests/acceptance/trusted-delivery.ts#L664)先在状态断言失败。后续待办断言没有执行，不能把早期记录的计数填给复跑。B 的历史挂起记录无法证明这两个反例已经修复。

**构造示例。** 统一用 `p-demo/t-demo`。C 取 `RUNNING`、`activeRun=run-demo`、`stopRequested=cancel` 且无开放请求。该组合只测试展示判断。[模拟驱动用例](../../../apps/server/tests/unit/core.test.ts#L269)另有停写未确认时非取消终态、仍保留占用，确认后取消并拒绝迟到结果的断言，未证明真实窗口一定是 `RUNNING`。

本轮用 Node.js 24.15.0 读取五份归档 JSON，比对 A～E 的已有标识、结果与调度反例。另在内存中对下列 19 组构造输入做定向核对。通过模块解析钩子将本仓库相对 `.js` 引用指向对应 `.ts` 源码，未启服务或打开数据库。未向应用写入示例数据。

| 范围 | 输入与预期 | 实际 |
| --- | --- | --- |
| [`needsYou / inProgress`](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/apps/server/src/projects/projects.ts#L121) 两个布尔值，11 组 | 仅运行、仅审查排队、取消待停写的运行或恢复 → 否/是。等待输入、排队有开放问题、完成后推送失败、推送后本地待同步 → 是/否。已取消、仅完成、已推送且同步 → 否/否。 | 11 组相符。验证分类，未验证列表取数和整页渲染。 |
| [`actionText`](../../../apps/server/src/workflow/report.ts#L254) 单函数，5 组 | 运行、待输入、完成且无预览、预览出错、预览冲突分别核对动作。 | 依次为“无需操作”“需要处理”“可合并”“可合并”“解决冲突”。工作树缺 `saxes`，完整报告模块未加载，仅读取该函数源码去除类型后与实际 `tr` 联测。 |
| [`needHref`](../../../apps/web/src/model.ts#L201) 与 [`resolveNoticeTarget`](../../../apps/server/src/server/notify.ts#L159)，3 组 | 相同项目、任务分别传问题、完成后推送失败、等待人工验收。核对 Web 链接与通知函数的落点和标识。 | 问题均到运行页，通知键为 `req-demo`。推送失败分别到合并条目和汇报，人工验收分别到汇报和运行页。后两项通知键为 `t-demo`，均与 `task:t-demo` 不同。前端仅提取函数，通知用内存任务读取替身，未发送通知。 |

## 接入与未验证项

主线签收前只作对照材料。41.2 回填 B 的同任务阻塞与解除，41.3 回填 C 的受理、占用、停写和恢复时序，再以[字段清单](user-decision-fields-20261212.md)核对 A、D、E 的身份、版本和回执。在主线阶段报告按 41.4.1 引用两份文件，保留原始差异和新增证据各自的基线。

本轮未运行全量、浏览器、菜单栏、真实 harness、合并或推送。未验证跨入口同一事项闭环、刷新和重启后的可操作性、生产资格及远端结果。[P6-11](https://github.com/kongshan33/baton/blob/cb16fdf7cc1a5e1d3f824d84e26bba351b5da54d/docs/internals/product-spec.md#L573) 要求真人从看到完成卡到决定合并或拒绝不超过 10 秒。本轮未测个人用时、误判和追问。页面原型、函数输出和历史报告不计为真人验收。
