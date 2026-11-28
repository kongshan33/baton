# P1 持久化控制内核验收报告

日期：2026-11-02。项目：`/Users/river/Documents/Tiko`。范围：本机 Node 24.15.0、SQLite、持久化 fake driver 与本地 CLI。

## 结论

**P1 PASS（fake driver 范围）**。P1-01～P1-06 已实现并通过测试，可以进入 P2 的真实适配器与执行上下文接入。P0 的真实 CLI 接入结论保持原有版本范围；本报告不把模拟驱动的恢复成功当作真实 Agent 进程恢复成功。

| 条目 | 已实现行为 | 验证 |
| --- | --- | --- |
| P1-01 事务与崩溃恢复 | Task/Event/Effect 原子提交；单实例锁与工作区写入权；外部结果先查询后重试；停止无完成证据进入 RECOVERING | 提交前、提交后、claim 后、外部执行后 SIGKILL；额外覆盖投递与通知后 SIGKILL；无重复启动/投递/通知 |
| P1-02 输入投递 | 持久化归属、稳定顺序、去重冲突检测；delivered/consumed/unknown 分离；不确定消费阻断；显式对账保留原状态 | 重复输入、回执丢失、跨进程重启、不支持 consumed、后续消费证据与完成门禁 |
| P1-03 旧事件与版本门禁 | event_id/run_id/generation/spec_version/task version/input cursor 检查；Attempt 结束不等于 Task 完成 | 重复与旧 run 完成、旧代次回调、需求修订、迟到输入、旧问题失效、检查/审查证据缺失 |
| P1-04 取消与预算 | 取消优先；未确认停写不释放所有权；重试/退避/截止与任务时间、阶段时间、用量、修复轮数持久化 | 重启取消、拒绝停止、FAILED 保留写入权、重复取消不重置预算、等待时间排除与跨 Attempt 累计 |
| P1-05 事实恢复与授权 | facts 读取当前任务、执行、输入、问题、事件、授权与预算；实际执行检查当前 Policy | 删除摘要后重启恢复；旧授权不能覆盖撤销；CLI 每条命令独立进程仍保留任务和输入 |
| P1-06 Outbox | 稳定 notice_id；仅完成、失败、待决定触发通知；本地 inbox 去重；有限重试与 unknown | 完成去重、发送后失联/崩溃、重试耗尽、缺少送达回执和普通进展静默 |

最终构建、类型检查和格式检查通过，**37 项自动测试全部通过，0 跳过**。见 [测试记录](test-results.txt)、[静态检查](checks.txt) 与 [证据索引](evidence.json)。索引按 P1 条目关联测试名称，并保存源文件、锁文件和测试记录的 SHA-256。

## 实现与验证方法

根目录新增 Node/TypeScript 工程及依赖锁。`src/store.ts` 管 SQLite 与单实例锁，`src/core.ts` 实现确定性控制逻辑，`src/fake-driver.ts` 保存独立的执行事实，`src/cli.ts` 提供任务操作和查询。详细使用方式见 [P1 使用说明](README.md)。

每个测试使用 `work/p1/test-*` 临时目录，控制数据库和 fake 执行数据库分离。真正崩溃用例启动子进程，并在指定窗口向自身发送 SIGKILL；父进程随后重新打开持久化数据，核对运行状态、Attempt、Event、Effect、所有权及外部操作次数。其他故障用可控时钟和故障注入验证，不用长时间 sleep，也不调用模型。

fake driver 的操作记录与模拟收件箱独立于控制器内存。因此测试核对的是恢复前后实际记录的副作用次数，而非仅检查协调器返回“成功”。CLI 测试连续启动独立进程完成授权、建任务、排队、派工、投递、查询和取消。

本轮自查补充了三项修正：重复取消不生成相同意图的新代次或重置重试预算；确认运行已停止时关闭多余待取消意图；缺少完成事件的停止不能自动视为阶段成功。相关回归均包含在最终测试中。

## 当前支持边界

- 本阶段仅 fake driver，采用同步、有界调用。P2 必须接入异步 I/O、超时和原生执行监管，验证 P0 的进程清理在控制器崩溃后的真实恢复行为。尚未宣称捕获所有逃逸子进程。
- 单实例和工作区唯一写入权限于同一控制数据库及受该内核管理的执行。其他数据库、外部编辑器或不受管理的进程不受此锁约束；没有分布式租约接管能力。
- CLI 每次执行一个有界动作；尚无常驻 daemon、HTTP/SSE、Web 或 MCP 服务。事实 API 和 Policy API 当前是可信本地接口。
- DONE 已有版本、输入和证据完整性门禁，但 Candidate/CheckRun/Review 的真实性由测试提供的 Gate 模拟；真实生成、审查及自动修复仍属于 P2/P3。
- fake 的查询与幂等回执不能推广为原生接口 exactly-once 保证。原生 consumed 回执未知、送达未知和副作用未知必须保留并对账。
- schema v1 使用关系键/唯一约束和 JSON 文档保存事实；初版以语义正确性为目标，尚未做大规模负载、备份恢复、断电/磁盘故障、跨平台和时钟篡改测试。

## 下一阶段接口

P2 接入时保留 Core 的业务状态与事务边界，把 Driver.execute/query/inspect 映射到各原生协议及受管理执行身份。先验证 query(not_applied) 和 inspect(stopped) 的证据强度，再允许重派工；不能仅用会话恢复请求成功替代真实对账。随后接入 Registry、worktree、Candidate、CheckRun 和 ContextSnapshot。

## 实现依据

使用固定版本的 [Node 24.15.0 SQLite API](https://github.com/nodejs/node/blob/v24.15.0/doc/api/sqlite.md)；该版本仍将模块标为 release candidate，升级时需重跑兼容测试。事务与锁行为依据 [SQLite 事务文档](https://www.sqlite.org/lang_transaction.html)，并以本次实际崩溃测试验证组合行为。没有引入网络数据库或消息中间件。
