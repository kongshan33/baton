# P1 控制内核

本阶段实现 TypeScript + Node.js + SQLite 控制内核，使用独立持久化的 fake driver。它不调用 Codex、Claude Code 或 DSH，不启动真实代码写入进程，也不消费模型额度。[验收报告](report.md) 记录测试与边界。

## 安装与检查

在 `/Users/river/Documents/Tiko` 执行，要求 Node 24.15.x（本轮实测 24.15.0）：

```sh
node --version
npm ci --ignore-scripts
npm run check
npm test
```

本机已有 Node 的路径为 `/Users/river/.nvm/versions/node/v24.15.0/bin`，可在当前命令的 PATH 中选择，不必改全局版本。TypeScript、Node 类型和格式化工具均由根目录 `package-lock.json` 固定；运行时没有第三方 npm 依赖。P0 Python 探测器与 `tooling/p0` 仍独立保留。

## 模块边界

| 文件 | 责任 |
| --- | --- |
| `src/store/store.ts` | SQLite schema v1、事务、单控制实例锁、事实与事件存储 |
| `src/domain/types.ts` | Task、Attempt、Policy、Input、Delivery、Effect、Notice、Driver 契约 |
| `src/core/core.ts` | 状态机、阶段门禁、授权、预算、输入顺序、取消、恢复和通知 |
| `src/agents/fake-driver.ts` | 独立 SQLite 执行世界、操作记录、收件箱、可查询回执与故障注入 |
| `src/cli/fake.ts` | 有界单次操作 CLI；每条命令可在新进程中读取持久化事实（原 `src/cli.ts`，2026-11-21 起为 `npm run fake`） |
| `tests/` | 集成测试、真实 SIGKILL 崩溃 worker、跨进程 CLI 测试 |

控制数据保存于调用者指定目录的 `control.sqlite`；`control.sqlite.controller-lock` 持有 SQLite 排他事务，进程退出后由操作系统释放锁。fake 执行事实保存在 `fake.sqlite`，不会因控制器重新实例化而消失。工作区路径 canonicalize 后登记唯一写入权；`lease_until` 只供观测，不能单独触发接管。

状态转换、Event 和 Effect 在同一 `BEGIN IMMEDIATE` 事务里提交，外部操作在提交后执行。启动先记录 Attempt/run_id 和写入权，再派发 launch。操作被 claim 后为 sending；崩溃恢复查询同一 key/generation，确认未发生才重试，查不到可靠结果就保持 unknown。重试默认最多 2 次调用、1 秒起指数退避、60 秒 Effect 截止；错误和计数保留在库中。

Task 保留创建时授权快照，实际 launch、deliver 和 recover 检查当前项目 Policy。收紧授权会请求停止并进入等待处理；原来的授权快照不能重新授权。该策略 API 是本地可信管理入口，尚无 HTTP/MCP 身份鉴别层。

## CLI

```sh
npm run fake -- work/p1/local policy work/p1/policy.json
npm run fake -- work/p1/local create work/p1/task.json
npm run fake -- work/p1/local queue TASK_ID
npm run fake -- work/p1/local launch TASK_ID
npm run fake -- work/p1/local step
npm run fake -- work/p1/local input TASK_ID cli INPUT_ID '补充要求'
npm run fake -- work/p1/local step
npm run fake -- work/p1/local show TASK_ID
npm run fake -- work/p1/local cancel TASK_ID
npm run fake -- work/p1/local step
npm run fake -- work/p1/local recover
```

先运行 `npm run build`。`policy.json` 示例（workspace 必须是已存在的临时目录）：

```json
{
  "projectId": "demo",
  "source": "用户授权本地 fixture 实验",
  "workspaces": ["/absolute/path/to/disposable-fixture"],
  "actions": ["launch", "deliver"]
}
```

`task.json` 示例：

```json
{
  "projectId": "demo",
  "goal": "修复示例加法函数",
  "scope": "只处理临时 fixture",
  "acceptance": ["adds-positive", "handles-negative"],
  "workspace": "/absolute/path/to/disposable-fixture",
  "maxMs": 5400000,
  "phaseMs": 1800000,
  "maxAttempts": 12,
  "maxRepairs": 2
}
```

`step` 先恢复对账，再派发至多一个到期 Effect；返回 `dispatched: false` 不等于任务完成。当前没有常驻调度守护进程，调用方需要继续调用 step。`show` 返回权威事实，不读取派生摘要。`ask TASK_ID QUESTION`、`answer REQUEST_ID TEXT`、`pause TASK_ID` 和 `advance TASK_ID PHASE` 支持等待、暂停与显式阶段推进；`queue` 用于通过条件检查后恢复。

`fake-complete TASK_ID EVENT_ID` 只模拟当前 Attempt 的执行结束，不能把 Task 直接标 DONE。完整门禁由 Core.finish 接受版本绑定的模拟 Gate；真实 Candidate/CheckRun/Review 证据收集将在 P2/P3 接入，CLI 暂不提供绕过这些证据的完成命令。

## 恢复和对账规则

- input 以 project/source/source_input_id 去重。同一身份换内容或归属任务会报冲突；终态不接受隐式新工作。
- delivered 只是接收成功；只有 driver 的消费证据才置为 consumed。不支持消费确认时保留 unknown，并阻断不确定投递之后的输入。
- `Core.reconcileDelivery` 要求旧执行已停止，并提供明确证据引用。它记录 satisfied/superseded 处置，保留原来的 unknown/delivered 状态，不伪造 consumed。
- cancel 优先于普通输入；重复取消不会重置代次、重试计数或截止。确认停止前，FAILED 任务也保留工作区所有权。
- 仅观察到执行已停止而没有完成事件时，记录 recovered_stop，进入 RECOVERING。确认后可 queue 创建新的 Attempt，不能自动推进成功阶段。
- 时间、用量、Attempt 次数、修复轮数均持久化。用量计数是已报告的累计单位，不表示真实 token/费用；未接入模型计费。等待用户且没有活动执行时不累计执行时间。
- 任务完成通知以稳定 notice_id 去重；失败重试耗尽置 dropped，缺少可靠回执置 unknown。普通内部事件不生成通知。

该驱动契约要求 inspect(stopped) 能证明该 run 不再有写入者或待启动执行，query(not_applied) 能证明操作未发生。真实适配器不能把“连接断开”“PID 不存在”或“查询不到”直接映射为这些强结论。
