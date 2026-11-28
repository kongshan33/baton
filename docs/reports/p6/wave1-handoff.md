# Wave 1 交接 · 2026-11-27

> **后续收口状态（2026-11-27 更新）**：下文列出的 5 项交接任务已全部完成（`npm:test` 56 项基线失败根因拆解与 `GIT_CEILING_DIRECTORIES`/`batonRoot()` 修复、Properties 53～59/63/67 与 golden/sandbox/checks 补齐、HTTP 错误码/事件 Schema/停止排空/410 游标接线修复、Web 29.1 专项测试与 Today 视觉基准重拍；Node 288/288、Vitest 56/56、Python 17/17 全部通过）。最终结论与出口核对以 [P6.1 报告](report.md) 与 [证据索引](evidence.json) 为准。

**P6.1 出口仍开放。** 已验证本地服务从试跑、确认集合到授权绑定版本的路径。当前工作树的常规全测通过。16.25 已完成真实缓存构建与三个离线试跑，其中仓库 `npm:test` 返回 `baseline_fail`，失败标识提取为 `unavailable`。

## 当前工作树

在已有未提交改动上继续，Git 基线 `f4cd41a`，没有提交。仓库根为 `/Users/river/Documents/Baton`，Node 使用 `/Users/river/.nvm/versions/node/v24.15.0/bin`。先检查 `git status --short`，保留现有文件和修改。根目录 `.baton` 指向实际项目 Libitu。实机演练限定在 `work/p0/`，使用独立状态目录。

| 范围 | 已落地的入口和证据 |
| --- | --- |
| C · 同源审查、回滚、CLI | `workflow/review-settings.ts`、`core/gate.ts`、`store/rollback.ts`、`cli/baton.ts`。同源规则与票据已接入服务。31.5 已实测本机 Chrome 兑换登录链接、专用 PTY 挂断后相同 daemon PID 存活。默认打开器调用成功，可见窗口未直接观察；真实 harness 活动拒停与取消停写待验。见 [CLI 报告](cli-live.md)。 |
| A · 项目与隔离 | `projects/projects.ts`、`server/needs-you.ts`、`server/auth.ts`。项目选择、可用性、移除预览与范围校验已接入。Properties 68、70、71 在当前全测中通过。 |
| B · 试跑与集合 | `checks/trial.ts`、`checks/sets.ts`、`checks/deps.ts`、`server/check-handlers.ts` 和 `server/app.ts` 已落盘并可编译。本地 HTTP RPC 支持识别、试跑、查看、差异预览、确认或忽略、目标分支、缓存状态和构建。`checks_get` 带 `items` 与 `baseVersion` 返回预览；`checks_confirm` 使用 `previewDigest` 与 `idempotencyKey`。确认回执持久化。 |
| B · 授权与执行 | `tasks_start` 和本地 `tasks_submit{start:true}` 在写事务中检查集合、绑定版本，再配置工作流。保留提交预留与重试。两个 P4 用例通过实际试跑及确认夹具，验证门禁失败时不建工作树、成功时绑定 v1。Workflow 与 Gate 使用绑定版本。生产启动调用 `recoverChecks()`，监管器写作业专属停写回执；`p6-check-trials.test.ts` 的三个模拟执行用例验证试跑串行、缓存缺失、回执不匹配时保留工作区。 |
| D · 指挥台 | 五个区域、项目切换器、通知面板、动作状态和连接横幅已接入。顶栏添加项目入口会说明向导尚未开放。检查提议和缓存提议已进入项目通知；对应设置页目前只显示基础设置，尚不能在页面内完成试跑、确认或缓存构建。 |

## 验证记录

### 当前工作树，普通本机测试

使用 Node v24.15.0。`npm run build` 通过；最终 `npm run check` 和 `npm test` 通过，后者重新构建 Web。Node **265/265**，跳过 0，包括本机 Chrome E2E。Vitest **52/52**，Python `npm run test:harness` **17/17**。先前的 Agent 按钮定位与 P4 external MCP 用例均已在本次全测通过，原有 MCP 超时与停写判定保留。普通测试输出在 `work/p0/wave1-live-qw2MlgDF/full-test.log`。

### 16.25，真实 macOS 断网与依赖构建

macOS 15.8.1（24H32）、Node v24.15.0。已有独立网络与写入探针记录在 `work/p0/sandbox-u89d3ynz/evidence.json`。TCP 外连有沙箱外成功对照，沙箱内 EPERM；外部 DNS 被阻断，IPv4、IPv6 回环及 Node 测试子进程通过。

本轮单跑 `work/p0/venv/bin/python -I packages/harness/lab/sandbox_probe.py --postinstall-only`。本地 npm 包在允许安装脚本的构建命令中写隔离 fixture HOME 得到 `EPERM`，marker 未出现，退出 0，停写回执为真。证据 `work/p0/sandbox-postinstall-90esc3ha/evidence.json`。探针显式指定沙箱外的模拟 HOME；生产构建把 HOME 指向缓存下的 `_home`。

真实服务使用本轮构建产物、独立 SQLite 和 localhost HTTP。被检查仓库为隔离 worktree 的已提交 revision `f4cd41ad4d4f2fd004c3e8557c45307c2cea414a`。通过本地认证 RPC `deps_cache_build` 确认一次 `npm ci --ignore-scripts --no-audit --no-fund`，锁文件哈希 `e558ada08ab843937cd6d902fdf45ec840f53026520244c9a850bd8f257a7d5c`，8.7 秒后缓存 ready。随后三次独立调用 `checks_trial`，各 180 秒预算，使用缓存挂载与受监管断网子进程。

| 试跑 | 结果 | 耗时 | 停写确认 |
| --- | --- | ---: | --- |
| `npm:build` | pass | 7.97 秒 | 是 |
| `npm:check` | pass | 11.15 秒 | 是 |
| `npm:test` | baseline_fail，提取 unavailable | 78.38 秒 | 是 |

`npm:test` 的 Node 阶段共 238 项，182 通过、56 失败，后续 Vitest 被 `&&` 短路。样本含 P2 执行等待超时、工作流状态断言与 Chrome 启动失败。目标 revision 的 `apps/server/src/workspace/workspace.ts` 默认查找未受 Git 跟踪的 `work/p0/venv/bin/python`；尚未逐项证实 56 个失败的原因。完整命令、检查哈希、时长和每项日志路径见 `work/p0/wave1-live-qw2MlgDF/evidence.json`，演练脚本为同目录 `drill.mjs`。该脚本针对一次性新目录，重跑时另建空目录。此处 238 项属于提交版本，与当前工作树普通测试的 265 项分开统计。

## 下一位从这里开始

1. **先定位离线 `npm:test` 的第一个环境依赖。** 用证据中第三项的 `log_ref/stdout` 和目标版本的 `workspace.ts`、原生用例及 Chrome fixture，只抽取失败用例运行。验证所需工具如何在独立工作树内获得；保留网络、写入范围、输出上限和停写契约。失败标识不完整时，集合确认必须拒绝将其批准为已知失败。已通过的缓存构建和两项试跑都有作业 ID，可从现有状态查询。
2. **补服务契约专项测试。** `p6-check-trials.test.ts` 及 `tests/support/confirmed-check.ts` 可复用。剩余规格条目包括 Properties 53～59、63、67、当前 npm workspace detector golden、Property 1 的绑定版本覆盖与 `p6-sandbox.test.ts`。优先验无变化不增版、过期预览、开放提议与授权先后次序、版本 N 的任务在确认 N+1 后仍用 N、只恢复同项目同哈希的任务。64～66 和 68、70、71 已有文件。
3. **接线复查有三个具体入口。** `server/server.ts` 目前主要映射 `ApiError`，检查域自己的 400/403/404 和详情需要在 HTTP 边界核验；`checks/sets.ts` 发出的 `check_set.proposed`、`dependency_cache.proposed`、`check_set.changed` 要与 `server/schemas.ts` 的 `trigger`、`version` 字段契约对齐；服务停止计数当前以任务执行为主，需覆盖运行中试跑和构建与关库的时序。生产服务启动已调用恢复逻辑，仍需真实崩溃恢复演练。后续 Task 18 的 `tasks_draft_start` 尚未交付。
4. **核对 Web 29.1。** 新骨架的 410 全量重同步、30 秒动作超时保留输入、跨项目通知落点和像素基准仍需专项验证。项目添加向导属于后续阶段。31.5 已完成的浏览器与 PTY 演练有独立报告，可直接引用。
5. 修复后在 Node v24.15.0 下执行 `npm run build`、`npm run check`、`npm test`、`npm run test:harness`。分开记录普通测试和实机结果，仅在相应验收有证据时更新规格勾选与阶段出口。
