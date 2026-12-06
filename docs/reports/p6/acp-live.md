# Task 17.6：真实 ACP Agent 连接检查与认证证据

日期：2026-12-06（UTC `2026-12-06T14:08:30Z`）。结论：**在 `work/p0/acp-live-20261206T140830Z/` 隔离目录中串行运行 `packages/harness/runtime/acp_connect.py`：`agy acp` 在默认受限沙箱下连接检查 PASS；DSH `0.2.1-rc.5` 在默认 `envNames: []` 下因启动时写入 `~/.dsh/profiles/acp/cordis.yml` 被 Seatbelt 拒绝（`EPERM`）而返回 `handshake_timeout`，将 `DSH_HOME` 指向隔离 `cwd` 并经 `envNames: ["DSH_HOME"]` 透传后握手 PASS。DSH `0.2.1-rc.5` 角色认证因上游 `-32603` 保持 `blocked`；`agy acp` 经 6A `certifyAcp` 路径的新一轮角色认证本次 `未运行`（不将握手通过或 2026-12-03 `live:certify` 历史认证等同于 6A 认证通过）。因此 Task 17.6 整体状态为 `blocked`（未勾选）。**

## 环境与工具版本

| 项 | 值 |
| --- | --- |
| 操作系统 | macOS 15.8.1（Build `24H32`，darwin） |
| Git | `git version 2.39.5 (Apple Git-154)` |
| Node.js | `v24.15.0` |
| Python 监管环境 | `work/p0/venv/bin/python`（Python `3.12.0`） |
| DSH CLI | `work/p0/tools/node_modules/.bin/dsh --version` → `0.2.1-rc.5`（realpath：`work/p0/tools/node_modules/@deepseek-ai/dsh/lib/bin.js`） |
| Antigravity CLI | `/Users/river/.local/bin/agy --version` → `1.5.23` |
| 隔离目录 | `work/p0/acp-live-20261206T140830Z/`（未触碰仓库根 `.baton`） |
| 指纹边界 | `packages/harness/runtime/worker.py`、`supervisor.py`、`adapters.py` 未修改 |

## 串行握手实测（`packages/harness/runtime/acp_connect.py`）

`acp_connect.py` 使用 `/usr/bin/sandbox-exec -p <write_deny_profile([cwd])>` 限制子进程仅可写入隔离 `cwd` 与 `/dev/null`，发送 JSON-RPC 2.0 `initialize`（`{"protocolVersion": 1, "clientCapabilities": {}}`），校验 `reply.jsonrpc == "2.0"` 且 `reply.result.protocolVersion === 1`，并在 `finally` 中通过 `TreeGuard` 确认 `cleanup.quiescent === true` 后写入 `<cwd>.stopped`（模式 `0600`）。

### 1. DSH `0.2.1-rc.5`（默认 `envNames: []`）— FAIL（发现真实沙箱约束）

- **命令**：
  ```sh
  cd work/p0/acp-live-20261206T140830Z/dsh-handshake
  printf '{"command":["/Users/river/Documents/Baton/work/p0/tools/node_modules/.bin/dsh","--profile","acp"],"envNames":[]}\n' \
    | work/p0/venv/bin/python packages/harness/runtime/acp_connect.py
  ```
- **stdout**：`{"error": "handshake_timeout"}`
- **退出码**：`0`
- **停写与回收**：`dsh-handshake.stopped` 已生成（`0600`），确认 `cleanup.quiescent: true`，无残留进程。
- **根因诊断**（在 `work/p0/acp-live-20261206T140830Z/dsh-diag` 以相同 `write_deny_profile([cwd])` 复现）：DSH 启动阶段 `prepareProfile` 尝试 `writeFileSync` 写入 `~/.dsh/profiles/acp/cordis.yml`，被 `write_deny_profile([cwd])` 拦截返回 `Error: EPERM: operation not permitted`，进程以 `rc=1` 立即退出，`acp_connect.py` 捕获 `EOFError` 并按契约归类为 `handshake_timeout`。

### 2. DSH `0.2.1-rc.5`（隔离 `DSH_HOME=<cwd>`，`envNames: ["DSH_HOME"]`）— 握手 PASS

- **命令**：
  ```sh
  cd work/p0/acp-live-20261206T140830Z/dsh-handshake-dshhome
  printf '{"command":["/Users/river/Documents/Baton/work/p0/tools/node_modules/.bin/dsh","--profile","acp"],"envNames":["DSH_HOME"]}\n' \
    | DSH_HOME="$PWD" work/p0/venv/bin/python packages/harness/runtime/acp_connect.py
  ```
- **stdout**：
  ```json
  {
    "binary": "/Users/river/Documents/Baton/work/p0/tools/node_modules/@deepseek-ai/dsh/lib/bin.js",
    "name": "deepseek-harness-acp",
    "version": "0.0.1"
  }
  ```
- **协议与身份**：`protocolVersion: 1`（经 `acp_connect.py` 校验通过）；`agentInfo.name = "deepseek-harness-acp"`，`agentInfo.version = "0.0.1"`（注意与 CLI `--version` 输出的 `0.2.1-rc.5` 不同）。
- **退出码**：`0`
- **停写与回收**：`dsh-handshake-dshhome.stopped` 已生成（`0600`），确认 `cleanup.quiescent: true`。

### 3. Antigravity `agy acp`（默认 `envNames: []`）— 握手 PASS

- **命令**：
  ```sh
  cd work/p0/acp-live-20261206T140830Z/agy-handshake
  printf '{"command":["/Users/river/.local/bin/agy","acp"],"envNames":[]}\n' \
    | work/p0/venv/bin/python packages/harness/runtime/acp_connect.py
  ```
- **stdout**：
  ```json
  {
    "binary": "/Users/river/.local/bin/agy",
    "name": "Antigravity ACP Server",
    "version": "1.5.25"
  }
  ```
- **协议与身份**：`protocolVersion: 1`（经 `acp_connect.py` 校验通过）；`agentInfo.name = "Antigravity ACP Server"`，`agentInfo.version = "1.5.25"`（CLI `--version` 输出 `1.5.23`，ACP 服务内部报告 `1.5.25`）。
- **退出码**：`0`
- **停写与回收**：`agy-handshake.stopped` 已生成（`0600`），确认 `cleanup.quiescent: true`。

## 角色认证状态（不与握手混淆）

| ACP Agent | 连接检查（`acp_connect.py`） | 6A 角色认证（`certifyAcp`） | 说明与阻塞原因 |
| --- | --- | --- | --- |
| DSH `0.2.1-rc.5` | 默认 `envNames: []` **FAIL**（`EPERM` 写 `~/.dsh/profiles/acp/cordis.yml`）；`DSH_HOME=<cwd>` **PASS** | **blocked** | 1) 上游 DeepSeek ACP 服务端持续返回 `-32603`（`infra`，参见 `PROJECT.md` 及历史隔离认证 `work/p0/certify-2026-12-02T10-53-08-685Z/acceptance.json` 中 `dsh` 开发与审查探针均失败）；2) `acp_connect.py` 默认只允许写 `cwd`，DSH 启动期写 `$DSH_HOME/profiles/acp/cordis.yml` 需在隔离 `DSH_HOME` 下才能通过握手 |
| Antigravity `agy`（CLI `1.5.23` / ACP `1.5.25`） | 默认 `envNames: []` **PASS** | **未运行**（6A 路径） | 握手通过仅证明 `initialize`（`protocolVersion: 1`）与写受限进程回收正常，不等同于角色认证。历史上 `work/p0/certify-2026-12-03T15-09-24-042Z/acceptance.json` 已在 CLI `1.5.23`（模型 `gemini-4-neon-high`）通过 `live:certify` 的 `developer` 与 `reviewer`（3/3 首轮有效），但本次未通过 6A `Integrations.add` + `certifyAcp` 对 `version: "1.5.25"` 重新跑真实模型推理 |

## 安全与边界核对

- 全程未打印、复制或提交任何凭据、认证文件、完整环境变量或原始会话日志。
- 全部探测在 `work/p0/acp-live-20261206T140830Z/` 内串行执行，每次均有 32 秒硬超时及 `TreeGuard` 进程树回收确认（`.stopped` 文件存在）。
