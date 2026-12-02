# 31.5 CLI 真实演练：浏览器登录与关闭终端

日期：2026-11-25（UTC 07:47–07:53）。只覆盖 31.5 中的两项真实演练；“真实 harness 停止”演练（活动执行拒停、取消停写）未运行。

## 环境

| 项 | 值 |
| --- | --- |
| macOS | 15.8.1（24H32） |
| Node | v24.15.0（`/Users/river/.nvm/versions/node/v24.15.0/bin`） |
| Chrome | Google Chrome 158.0.8127.38（系统默认浏览器 `com.google.chrome`） |
| playwright-core | 1.65.1（仓库 `node_modules`） |
| Git HEAD | `f4cd41ad4d4f2fd004c3e8557c45307c2cea414a`；工作树有未提交修改（`apps/server/src/` 多个文件与未跟踪目录），演练用的是当时工作树构建的产物，不等于 HEAD |
| 构建 | `npm run build` 一次成功（server tsc + web vite） |

## 隔离状态

状态目录 `work/p0/cli-live-20261125T074734Z/state`，全部命令都带 `--state`，未使用 `~/.baton` 或仓库内已有 `.baton`。初始化（只有 owner 身份，无项目，不注册 Integration，不调用模型；`ui init` 的输出丢弃）：

```sh
B=work/p0/cli-live-20261125T074734Z
printf '{"projects":[],"principals":[{"id":"owner","role":"owner","projects":["*"]}]}\n' > $B/config.json
npm run -s ui -- init $B/state $B/config.json >/dev/null
```

演练脚本：`$B/scripts/login_exchange.mjs`、`$B/scripts/terminal_close.py`。

## 演练 1：浏览器打开与一次性登录兑换 — 通过（附限制）

**1a 真实浏览器启动**：`node apps/server/dist/cli/baton.js open --state $B/state`（未设置 `BATON_BROWSER`，即用 macOS `open` 打开默认浏览器 Chrome）。

- 输出 `Opened Baton (service started at http://127.0.0.1:4870)`，退出码 0；服务 pid 18165，`baton status --json` 为 `running`、protocol 2。
- 我无法直接观察这个 Chrome 窗口：`screencapture` 拍到的只是桌面壁纸，没有 Baton 窗口（窗口在其他 Space 或被遮挡，截图已删除）。因此真实窗口里是否已登录**未亲眼确认**，只确认 `open` 启动器返回成功。

**1b 登录兑换（Playwright）**：`node $B/scripts/login_exchange.mjs apps/server/dist/cli/baton.js $B/state docs/reports/p6/cli-live-login.png`。脚本调用 `baton open --print-url` 取得链接（只在内存中使用，不打印），再用 playwright-core 驱动本机 Chrome（headless）访问。

| 检查 | 结果 |
| --- | --- |
| `--print-url` | 退出码 0，stderr `one-time login link, valid for 60 seconds`；链接为 `http://127.0.0.1:4870/open?code=…` |
| `GET /open` | 302 → `/`，最终地址不含查询参数 |
| 会话 Cookie | `baton_session` 已设置，HttpOnly，SameSite=Strict |
| 会话身份 | 浏览器内 `POST /api identity` 返回 200，id `owner`、role `owner` |
| 页面 | 显示已登录页头（“今天 / 设置”导航、“没有可访问的项目”、“本地模式”）；登录表单不存在 |
| 链接重用 | 新的浏览器上下文再次打开同一链接返回 401 |

截图：[cli-live-login.png](cli-live-login.png)。因为状态目录没有项目，已登录状态显示的是“没有可访问的项目”，不是项目的“今天”页。

之后 `baton stop --state $B/state` 输出 `Baton stopped`，退出码 0；pid 18165 已退出，`service.json` 被删除，`/health` 无法连接。

## 演练 2：关闭终端后后台服务存活 — 通过

**方法**：`terminal_close.py` 用 `pty.fork()` 新建伪终端，在上面运行交互式 `zsh -f -i`（新会话，控制终端为 `/dev/ttys006`），在 shell 里输入 `baton start --state …`，等待 `START_EXIT=0`，然后关闭 pty 主端并向 shell 发送 SIGHUP。这与关闭 Terminal.app 窗口一样：终端挂断，shell 收到 SIGHUP 并向它的作业转发。没有使用 Terminal.app 窗口本身。

```sh
/usr/bin/python3 -I $B/scripts/terminal_close.py "$(which node)" \
  /Users/river/Documents/Baton/apps/server/dist/cli/baton.js $B/state $B/drill2-transcript.txt
```

第一次运行无效：等待标记误匹配了 shell 回显的命令行，`baton start` 还没执行终端就被关闭，没有启动服务（日志无新的 listening 记录）。修正为匹配 `START_EXIT=[0-9]` 后重新运行，下面是这一次的结果。

| 步骤 | 观察 |
| --- | --- |
| 终端内 | `SHELL_PID=22639 TTY=/dev/ttys006`；`Baton started at http://127.0.0.1:4870`；`START_EXIT=0` |
| 关闭终端 | shell 22639 退出（exit code 1），之后不存在 |
| 关闭后 5 秒 | `service.json` pid 22657，与日志 `listening at http://127.0.0.1:4870 (pid 22657)` 一致 |
| 进程 | `ps`：PID 22657，PPID 1，PGID 22657，TTY `??`，STAT `Ss`（会话首进程，无控制终端），启动于 15:52:24 |
| `/health` | HTTP 200，`{"ok":true,"pid":22657,"protocolVersion":2,"lifecycle":"running"}` |
| `baton status` | `Baton running at http://127.0.0.1:4870 (pid 22657)`，`tasks 0 open · 0 waiting for you · 0 executing`，退出码 0 |
| `baton stop` | `Baton stopped`，退出码 0；日志 `stop requested; draining` → `all executions stopped; closing` → `stopped` |
| 停止后 | pid 22657 不存在；`/health` 连接失败（curl exit 7）；`baton status` 为 `not running`；没有进程引用该演练目录 |

## 脱敏与清理

- 没有打印或保存 token、一次性码、Cookie 值或环境变量。服务日志和终端记录中均未找到 owner token 和 `code=`（`grep -c` 均为 0）。
- 两次启动的服务都通过 `baton stop` 停止；没有终止其他进程。演练目录保留在 `work/p0/cli-live-20261125T074734Z/`（含 token 文件，未提交）。

## 演练 3：真实 harness 活动执行拒停与 `stop --cancel-running` 停写确认（2026-12-02） — 通过

- 隔离目录：`work/p0/cli-stop-live-2026-12-02T15-20-47-886Z/`（基于 `work/p0/p5-live/state` 克隆并经 `ui init` 注册 `stop-drill` 项目，使用稳定 v6 产物 `apps/server/dist/cli/baton.js`，Node `v24.15.0`）。
- 活动执行：`baton start` 启动真实 daemon（PID `52052`），经 `POST /api`（`tasks_submit`，`start: true`）触发真实 **Codex `0.172.0`** 执行 `delayed.py`（后代进程 PID `53341`，等待 45 秒写 `late.txt`）。`baton status --json` 观测到 `lifecycle: "running"`、`activeExecutions: 1`。
- **活动执行拒停**：无参数执行 `baton stop --state …`，退出码 `1`，stderr 输出 `baton: not stopped: 1 execution(s) are active` 与 `fix: baton stop --cancel-running`；随后 `/health` 仍为 `running`，后代进程 PID `53341` 仍存活。
- **显式取消与停写确认**：执行 `baton stop --cancel-running --state …`，退出码 `0`，stdout 输出 `Baton stopped`。停止后核验：daemon PID `52052` 与后代进程 PID `53341` 均不存在，`service.json` 已删除，`/health` 不可达，`late.txt` 未生成；`native.sqlite` 中对应 job 记录 `state: "stopped"`、`cancelled: true`、`cleanup.quiescent: true`、`remaining: []`；服务日志中 owner token 泄露数为 `0`。

## 结论

| 演练 | 结果 |
| --- | --- |
| 1 浏览器打开与登录兑换 | 通过：兑换与已登录页由 Playwright 驱动本机 Chrome 验证。限制：`baton open` 启动的真实 Chrome 窗口未被直接观察 |
| 2 关闭终端后存活与停止 | 通过 |
| 3 真实 harness 活动执行拒停与 `stop --cancel-running` 停写确认 | 通过（2026-12-02，Codex `0.172.0`） |

31.5 全部真实演练项已完成并通过。
