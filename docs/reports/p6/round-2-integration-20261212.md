# 第二轮整合与第三轮交接

2026-12-12，Node 24.15.0。两条支线各自相对 `a7d19a1` 只有一个新增提交。主线保留至 `4193663` 的 [41.3 验收与原始结果](execution-20261212.md)及 [41.2 派工与恢复证据](routing-20261212.md)。本轮按提交 cherry-pick，无文件冲突。定向验证对应集成代码 `beca4f4`，未重复全量检查和测试。

| 来源 | 接入提交 | 与当前主线的差异及处理 |
| --- | --- | --- |
| B · `88b5f15` | `f7595e0` | [采样说明](sampling-prep-20261212.md)、[字段字典](sampling-fields-20261212.md)、[空表](sampling-template-20261212.csv)保留原始基线，源码行号按 `a7d19a1` 读取。CSV 仅有一行表头，72 列唯一且与字典顺序一致，文档内相对路径均存在。 |
| C · `b51b5bf` | `422a2eb` | 接入舰队、待办、运行与交付页面及用例。原支线未包含 41.3 的公共类型，且没有无执行记录时的条目授权。 |
| 主线 | `0c2332c`、`beca4f4` | 先补 R10.17 和主设计，再让 Web 仅导入正式 `ExecutionView` 类型。队列查询与实际取消共用身份、渠道、项目、状态和在途操作判定。恢复仍由控制器及调度器处理。 |

## 交接给第三轮的判断依据

- `tasks_get.execution` 与 `merge_queue_list` 条目的 `execution` 共用操作号、尝试号、状态和允许动作。活动执行分别核对 `tasks_cancel`、`merge_cancel`。取消受理后等停写确认，归属未知时仍保留占用。单次操作停止无法证明任务已取消或成功。
- 条目另有 `canCancel` 和 `cancelDisabledReason`。允许时原因为 null。拒绝原因分别为 `command_center_required`、`protected_state`、`stop_requested`。无执行记录不授予权限。获得授权且没有活动执行时可直接移出，请求途中已开始执行则按实际回执等待。签名操作可能早于条目状态变化，写命令会重新检查。
- B 表中的 `cancel_stop` 需核对原任务与执行归属。推送请求返回后重读原条目，`pushStatus=pushed` 才显示成功。采样按持久化的 `push_status`、目标、修订与 `push_result` 核对时间。存储的 `not_pushed` 可能显示为 `unpushed` 或省略。首次合并时间取可核实的 `merged_at`，展示的 `mergedAt` 会随条目更新。
- [41.4.4](../../internals/specs/coordinator-command-center/tasks.md#task-41-4) 优先补齐完成卡。当前服务端没有独立的入队和返工授权，Web 缺少明确许可时不开放对应入口。下一轮同时核对 `ServerReportCardPayload`、`normalizeReportData`、按钮及命令执行时的校验。未启动真人计时和日常采样，B 的配对、窗口和分摊建议尚待确认。

## 定向验证

| 范围 | 预期与实际 |
| --- | --- |
| `npm run build:test` 后筛选 `p0-rpc-wiring`、`delivery-handoff` | 5/5。已授权未执行条目可移出，越权和跨项目请求被拒。未领取、运行中、外部已完成未入账三个重启窗口重复取消均保留条目至停写。签名、推送、同步期间拒绝过期授权，本机临时裸库与本地目标、合并记录的修订一致。 |
| Web 类型检查与 Vitest | `npm run typecheck -w @baton/web` 通过。DeliveryViews、P0RunningNeeds、P0DraftReport、RunningView、AgentFleet、App、Shell 这 7 个文件 113/113。含移出授权、请求途中开始执行、未知归属和推送响应已报成功但队列仍在推送的反例。 |
| Web 构建、边界、浏览器 | `npm run build:web` 完成，保留 PostCSS 的 `from` 提示与大于 500 kB 的分块提示。分层及 Web 边界 4/4。真实 Chrome 的 41.2 同任务待办、舰队、重试、满载和自动恢复 1/1。变动源码的 Prettier 检查通过。 |
| 交接与任务卡 | 首次 3/4。交接标题以 41.4.4 开头，任务卡工具将它重复计为子项。调整标题后仅复测失败的编号读取用例，1/1 通过。 |
| 范围外 | 未重跑真实模型、签名认证、生产远端交付或菜单栏交互。未签收 41.4、41.5。 |
