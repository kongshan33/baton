# P6.1（Wave 1）地基验证报告

日期：2026-11-27（Asia/Shanghai）。结论：**Wave 1 任务（12～16、29.1）已实现并通过自动测试与 16.25 macOS 实测；阶段出口中 P6-14、P6-30、P6-34、P6-35 通过，P6-13、P6-28、P6-31 因含后续波次子项（28.1 CLI 子命令、28.4 Telegram、18 契约形成/修订、21 合并队列、29.7 设置页移除退出登录）按规则保持未勾选。**

## 环境

| 项 | 值 |
| --- | --- |
| 操作系统 | macOS 15.8.1（Build 24H32，darwin） |
| Node.js | v24.15.0（SQLite FTS5 trigram 可用） |
| Python 监管环境 | `work/p0/venv/bin/python`（Python 3.12.0） |
| 浏览器 | Google Chrome 158.0.8127.38 + `playwright-core` 1.65.1 |
| Git 基线 | `f4cd41ad4d4f2fd004c3e8557c45307c2cea414a`（`wave-0-base`），在此之上为 Wave 1 工作树修改 |
| 状态隔离 | 根目录 `.baton`（Libitu）全程未触碰；实机演练均使用 `work/p0/` 下的独立目录与 `--state` |
| 指纹边界 | `packages/harness/runtime/worker.py`、`supervisor.py`、`adapters.py` 未修改，Integration 指纹不变 |

## 自动化验证结果

| 套件 | 命令 | 结果 | 说明 |
| --- | --- | --- | --- |
| 构建 | `npm run build` | PASS | `@baton/server`（`dist/`）与 `@baton/web`（Vite 生产包）编译通过 |
| 静态检查 | `npm run check` | PASS | 双 workspace `tsc --noEmit` 与 Prettier 格式校验通过 |
| 服务端与集成测试 | `npm test`（`test:server`） | **288 / 288 PASS**（0 跳过） | 含 Properties 1、21、42、43、53～59、63～68、70、71（识别器与沙箱性质各 1000 次）、`p6-detect-golden`、`p6-checks`、`p6-check-trials`、`p6-same-source`、真实 Darwin `p6-sandbox` 3 项、真实 Chrome E2E `web-e2e` 12 项 |
| 前端组件测试 | `npm test`（`test:web`） | **56 / 56 PASS**（4 文件） | 含新增 `Shell.test.tsx`：五区域原位切换、SSE 410 全量重同步与琥珀横幅、`ActionButton` 30 秒超时保留输入并忽略迟到响应、跨项目通知面板与 `project_select` |
| Python 监管单测 | `npm run test:harness` | **17 / 17 PASS** | `test_errors.py`、`test_supervisor.py`、`test_worker_failure.py` |
| Today 视觉截图 | `node apps/server/build/tests/live/web-shots.js work/p0/web-shots-wave1` | **8 / 8 张生成** | `busy/empty/multi` 桌面与移动端、确认弹窗、登录页；零 CSP 违规 |

## Wave 1 合流与边界修复记录

1. **检查域 HTTP 错误映射**（`apps/server/src/server/check-handlers.ts`）：统一把 `CheckSetError`、`DependencyCacheError` 与 `CheckTrials.start` 的同步/异步异常映射为带状态码（400/403/404/409）、`code`（如 `check_set_empty`、`trial_not_eligible`、`preview_mismatch`、`branch_locked_by_merge_queue`、`target_revision_changed`）和 `details` 的 `ApiError`。
2. **事件 Schema 对齐**（`apps/server/src/checks/sets.ts`、`apps/server/src/server/schemas.ts`）：补齐 `dependency_cache.proposed` 的 `trigger: 'lockfile_changed'`、`check_set.proposed` 的 `trigger` 与 `check_set.changed` 的 `version`，全部写入事件均通过 `decodeFeedEvent`。
3. **受控停止、排空与迁移前兼容**（`apps/server/src/server/app.ts`、`server.ts`、`checks/trial.ts`、`checks/deps.ts`）：`activeExecutions()` 与 `cancelActiveExecutions()` 纳入活动中的 `CheckTrials` 与 `DependencyCaches` 构建作业；`serve().close()` 在关库前等待 `finishBackgroundWork()`（含 `watching`、`trials.drain()`、`caches.drain()`）；`user_version < 6` 的库（如 v5 在线准备回滚票据）自动跳过 v6 表查询。
4. **SSE / 事件游标 410 过期判定**（`apps/server/src/server/app.ts`、`server.ts`）：`GET /events` 开启 `strictCursor`，当 `after` 落在保留下界之前或高于恢复后的当前最大游标时返回 HTTP `410 cursor_expired` 并附当前 `cursor`。
5. **离线检查路径与外层 Git 隔离**（`apps/server/src/workspace/offline-check.ts`、`checks/deps.ts`）：监管 Python 与 `packages/harness/runtime/check.py` 改为基于模块路径解析 Baton 安装根，消除对 `process.cwd()` 的隐式依赖；检查环境注入 `GIT_CEILING_DIRECTORIES: dirname(temp)`，防止状态目录位于某个外层 Git 仓库内时测试通过 `$TMPDIR` 向上误认外层 `.git`。

## 真实环境验证

### 1. 16.25 macOS 断网沙箱与依赖构建探针（PASS）

- **网络与文件边界探针**（`work/p0/sandbox-u89d3ynz/evidence.json`）：macOS 15.8.1（24H32）、Node v24.15.0。
  - 沙箱外对照连接 TCP 成功（`CONNECTED`），`checkProfile` 内连接 `192.0.2.1:9` 返回 `EPERM`；
  - 沙箱外 DNS 解析成功，`checkProfile` 内 DNS 返回 `ENOTFOUND`，连接 `/private/var/run/mDNSResponder` 返回 `EPERM`；
  - `127.0.0.1` 与 `::1` 回环监听/连接成功，`node --test` 父子进程运行通过；
  - `checkProfile` 写依赖缓存目录返回 `EPERM`、写专属 `TMPDIR` 成功；`buildProfile` 写模拟 `$HOME` 与外部 `/tmp` 返回 `EPERM`、写缓存根成功；全部 13 个子探针 `quiescent: true`。
- **安装脚本开启时的 `$HOME` 保护探针**（`work/p0/sandbox-postinstall-90esc3ha/evidence.json`）：在开启脚本的 `npm ci --no-audit --no-fund` 中安装含 `postinstall` 写外部模拟 `$HOME` 的本地包，写入得 `EPERM`，外部 marker 未生成，进程树 `quiescent: true`。

### 2. 16.25 隔离仓库依赖缓存构建与离线试跑（已运行，根因已核清）

在独立状态目录 `work/p0/wave1-live-qw2MlgDF/state` 上启动本地服务，针对隔离 worktree 的已提交快照 `f4cd41ad4d4f2fd004c3e8557c45307c2cea414a`：

- **识别候选**：准确识别 `npm:build`、`npm:build:test`、`npm:check`、`npm:test`、`npm:test:harness`，排除 `live:*` 脚本。
- **依赖缓存构建**（唯一联网步骤）：本地确认 `deps_cache_build`（作业 `a0fe641e-7dec-4a60-a2f5-a21a6d2e12c1`），默认 `scriptsAllowed: false`，运行 `npm ci --ignore-scripts --no-audit --no-fund`，锁文件哈希 `e558ada08ab843937cd6d902fdf45ec840f53026520244c9a850bd8f257a7d5c`，8.69 秒后 `state: ready` 并完成只读封存。
- **断网试跑结果**：
  - `npm:build`（`27d3eb65-5c47-4b6f-aaa2-4d1ce9d2dba2`）：`pass`，7.97 秒，`cleanup_quiescent: 1`。
  - `npm:check`（`f1b9fb29-5afa-4d81-a8de-74a0f0035821`）：`pass`，11.15 秒，`cleanup_quiescent: 1`。
  - `npm:test`（`1ae267a3-bb2b-41a8-9778-992f57b33480`）：`baseline_fail`，`extraction: unavailable`，78.38 秒，`cleanup_quiescent: 1`（`checks_get` 仅提供 `['fix', 'not_required']`）。
- **`npm:test` 56 项基线失败的完整根因拆解**：
  1. **Baton 试跑环境泄漏（已在工作树修复，1 项）**：`baton-cli.test.ts` 在 `tmpdir()` 下建临时目录测试“非 Git 目录”行为；当状态目录位于 `work/p0/...` 时未设 `GIT_CEILING_DIRECTORIES` 会向上发现外层 `/Users/river/Documents/Baton/.git`。已在 `offline-check.ts` 注入 `GIT_CEILING_DIRECTORIES: dirname(temp)` 并经 `p6-sandbox.test.ts` 验证。
  2. **被检快照 `f4cd41a` 的宿主与嵌套沙箱前提（55 项，属 `checkProfile` 预期安全边界，非试跑缺陷）**：
     - `web-e2e.test.ts`（11 项）：Headless Chrome 启动需创建 `ProcessSingleton` 本地 `AF_UNIX` 套接字，被 `checkProfile` 的 `(deny network*)`（用于阻断 `mDNSResponder` 等本机 IPC/DNS 旁路）拦截；
     - `Workspaces.check` / `native-driver.test.ts` / `server.test.ts`（41 项）：提交快照 `f4cd41a` 按相对路径查找未纳入 Git 的 `work/p0/venv/bin/python`（分离试跑工作树中不存在 `work/`），且 macOS Seatbelt 禁止在已沙箱化的检查进程内嵌套调用 `/usr/bin/sandbox-exec`（`EPERM`）；
     - `service.test.ts` / `baton-cli.test.ts`（3 项）：跨进程 `ps -o lstart=/pgid=` 查询受 Seatbelt 进程可见性限制。
  3. **已知失败门禁保护**：因 `npm:test` 末尾串联 `vitest run`，识别器标记 `reportFormat: 'none'`，试跑记录 `extraction: 'unavailable'`；向 `checks_confirm` 提交 `knownFailure: true` 时服务端拒绝并返回 HTTP `409 trial_not_eligible`（已在 `p6-checks.test.ts` 固化回归）。

### 3. 31.5 CLI 浏览器打开与终端挂断演练（部分完成）

详见 [31.5 实测报告](cli-live.md) 与 [登录截图](cli-live-login.png)：
- Playwright 驱动本机 Chrome 验证 `baton open --print-url` 的 60 秒一次性兑换码：`302 -> /`、`HttpOnly; SameSite=Strict` 会话 Cookie、顶栏显示“本地模式”、二次重放同一链接返回 `401`；`baton open` 默认浏览器启动器退出码 0（桌面窗口未直接目视确认）。
- `pty.fork()` 交互式 `zsh` 启动 `baton start` 后关闭伪终端主端并发送 `SIGHUP`，验证后台 daemon（`PPID=1`、无控制终端）继续存活并通过 `/health`、`baton status` 与受控 `baton stop`；日志与终端记录凭据零泄漏。
- **未运行项**：真实 harness 执行中的 `baton stop` 默认拒停与 `baton stop --cancel-running` 停写确认演练尚未运行，因此 `tasks.md` 的 `31.5` 保持未勾选。

## P6.1 出口条目逐项核对

| 出口条目 | 状态 | 已验证范围与未勾原因 |
| --- | --- | --- |
| **P6-13** 无需登录 | 未勾选（部分完成） | 一次性链接免输令牌登录、顶栏“本地模式”已通过实测（[cli-live.md](cli-live.md)）；旧设置面板 `PanelDialog.tsx` 仍保留“退出登录”按钮（待 P6.4 任务 29.7 设置页替换），按规则不勾选整项 |
| **P6-14** 本机访问边界 | **PASS** | 回环监听、Host/Origin 校验、跨站拒绝、0600/钥匙串凭据权限与日志零凭据均已通过（`prop-42.test.ts`、`prop-43.test.ts`、`server.test.ts`、[cli-live.md](cli-live.md)） |
| **P6-28** 权限渠道 | 未勾选（部分完成） | 服务层 `requireHighRisk` 单点拦截、`permission.denied`/`answer.denied` 审计与 MCP/Agent 拒绝已验证（`prop-21.test.ts`、`p6-same-source.test.ts`、`p6-checks.test.ts`）；本机 CLI 的检查/分支/修订/合并子命令（28.1）、阻断问题答复（18.1）与 Telegram 渠道（28.4）属 P6.2～P6.4 |
| **P6-30** 必需检查识别 | **PASS**（服务与 RPC 范围） | Baton 仓库识别与 `live:*` 排除、未配置不补默认、未确认不生效、试跑三种结果（pass / baseline_fail / timeout）与已知失败子集判定均已通过（`p6-detect-golden.test.ts`、`prop-53～58.test.ts`、`p6-checks.test.ts`、`gate-conditions.test.ts`、`work/p0/wave1-live-qw2MlgDF/evidence.json`）；Web 设置页交互随 P6.4 任务 29.7 交付 |
| **P6-31** 检查清单版本 | 未勾选（部分完成） | 授权事务绑定版本、`Core.revise` 保持原绑定版本、放宽检查限本地高风险渠道并记 `check_set.changed`、活动 `merge_entries` 阻止改目标分支已在服务层验证（`prop-56.test.ts`、`prop-59.test.ts`、`p6-checks.test.ts`）；P6 新版契约修订流（18.6）、合并队列运行时（21）与 CLI 子命令（28.1）属 P6.2/P6.3 |
| **P6-34** 离线检查 | **PASS**（服务与 RPC 范围） | Seatbelt 断网拒绝、缓存缺失立即 infra 失败且不联网、构建沙箱仅写缓存目录、默认 `--ignore-scripts` 与开启脚本本地确认及审计、检查集合未确认时阻止启动并停在草稿均已通过（`prop-63～67.test.ts`、`p6-sandbox.test.ts`、`p6-check-trials.test.ts`、`work/p0/sandbox-u89d3ynz/evidence.json`、`work/p0/sandbox-postinstall-90esc3ha/evidence.json`、`work/p0/wave1-live-qw2MlgDF/evidence.json`） |
| **P6-35** 多项目 | **PASS**（服务与顶栏骨架范围） | 项目切换不影响其他项目任务、“需要你”跨项目汇总并标出项目且点击自动切换、查询严格按 `project_id` 隔离、移除项目不改动原 Git 仓库均已通过（`prop-68/70/71.test.ts`、`Shell.test.tsx`、`web-e2e.test.ts`）；导入向导（29.9）与设置页移除入口（29.7）随 P6.4 交付 |

## P6.4 真实环境探测补充（2026-12-06）

以下为 P6.4 真实环境探测（Task 17.6 与 Task 22.17）的独立记录，与自动化模拟测试分开统计，均在 macOS 15.8.1（Build `24H32`）、Git `2.39.5`、Node `v24.15.0`、Python `3.12.0` 下于 `work/p0/` 隔离目录运行，未触碰仓库根 `.baton`，且未修改 `worker.py` / `supervisor.py` / `adapters.py`。

| 任务 | 范围 | 状态 | 摘要与证据 |
| --- | --- | --- | --- |
| **17.6** | 真实 ACP 连接检查与角色认证 | **blocked**（未勾选） | 详见 [acp-live.md](acp-live.md)（隔离目录 `work/p0/acp-live-20261206T140830Z/`）：`agy acp`（CLI `1.5.23`）在默认受限沙箱下握手 **PASS**（`protocolVersion: 1`，`agentInfo: {"name": "Antigravity ACP Server", "version": "1.5.25"}`，`cleanup.quiescent: true`），6A `certifyAcp` 角色认证本次 **未运行**；DSH `0.2.1-rc.5` 默认 `envNames: []` 下因启动写入 `~/.dsh/profiles/acp/cordis.yml` 被 Seatbelt 拒绝（`EPERM`）而返回 `handshake_timeout`（`cleanup.quiescent: true`），将 `DSH_HOME` 隔离到 `cwd` 后握手 **PASS**（`agentInfo: {"name": "deepseek-harness-acp", "version": "0.0.1"}`），但 DSH 角色认证仍受上游 `-32603` **blocked** |
| **22.17** | macOS 选择框置前与 TCC 实测 | **未运行**（未勾选） | 详见 [picker-tcc-live.md](picker-tcc-live.md) 与探针 [picker_probe.py](../../../packages/harness/lab/picker_probe.py)（证据 `work/p0/picker-h13d8gi8/evidence.json`）：`--tcc-check` 已运行，当前终端会话对 `~/Documents` 与 `~/Desktop` 均已获授权（`status: "ok"`, `errno: null`）；交互式选择框置前演练（`terminal` 与 `launchd` 模式）及首次 TCC 弹窗/拒绝后 `EPERM`/`EACCES` 实测需交互式桌面会话人工操作，均诚实记录为 **未运行** |
