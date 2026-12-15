# packages/harness

Python 写的 harness 监管代码：启动 Claude Code、Codex 和通用 ACP Agent，负责原生中断、后代进程清理与停止确认。
环境准备（venv、psutil）见 [SETUP.md](SETUP.md)。

| 位置 | 内容 | 谁使用 |
| --- | --- | --- |
| `supervisor.py`、`adapters.py`、`errors.py`、`probe.py`、`sandbox.py` | 共享模块：进程树监管与 JSON-RPC、各 harness 适配、错误分类、P0 实验夹具、M-C Seatbelt 沙箱与边界金丝雀 | `runtime/` 与 `lab/` |
| `runtime/` | `worker.py`（执行监管进程）、`check.py`（受限检查运行）、`git_child.py`（Git 签名与传输的超时和进程树回收）、`mcp_client.py`（MCP 工具调用） | Baton 运行时（`apps/server/src/` 按路径启动） |
| `lab/` | P0 能力探测与真实实验入口：边界、取消、故障注入、整轮验收 | 开发者手动运行，只在 `work/p0/` 隔离仓库中 |
| `tests/` | 共享模块与 worker 的单元测试 | `npm run test:harness` |
| `requirements.txt` | venv 依赖（psutil） | 见 [SETUP.md](SETUP.md) |

## 修改约束

2026-12-15 的 Baton 自测在 macOS 上由 `runtime/check.py` 和 `runtime/seatbelt_peer.py` 监管同级沙箱。只有安装源仓库的普通试跑和非盲测检查可启动该通道。外层授权限制、依赖缓存只读和取消后的进程回收仍生效。在上述自测中，Codex QA 的 app-server、原生权限探针和工具共享一层同级沙箱。只有本机回环测试服务和独立临时状态可使用这条路径。常规认证仍使用 Codex 原生权限。两种执行环境的证据分开校验。详见[断网检查与依赖缓存](../../docs/internals/specs/coordinator-command-center/design.md#156-断网检查与依赖缓存r20232034o-16-已决定)。

- Integration 指纹包含 `runtime/worker.py`、`supervisor.py`、`adapters.py`、`sandbox.py` 的内容哈希（`apps/server/src/domain/integration.ts`）。
  2026-11-21 修改了 `worker.py`：审查会话每轮后等待纠正或关闭命令（最多 120 秒），`answer` 只含最后一轮；失败写 `failureKind`；DSH 审查者在 macOS 写拒绝配置下运行并做金丝雀写入探测。
  2026-12-02 修改了 `worker.py`：为内置 Codex 审查者补齐基于 `codex sandbox --` 的 `codex-native-read-only` 金丝雀探测；为通用 ACP 审查者补齐 `acp-macos-write-deny` 金丝雀探测、从 `models.currentModelId` 采集模型标识，并在开发角色支持 `accept-edits` 模式时自动切换。
  2026-12-06 修改了 `worker.py` 与 `adapters.py`（新增 `sandbox.py`）：支持 `developer` 文件系统沙箱（`filesystem_sandbox`：拒绝读取 Baton 状态目录与宿主盲测目录、写入限制在 `scope_paths`）与 `qa_author` 写入边界（`qa_write_scope`：写入严格限制在 `acceptanceTestPaths`，默认 `tests/acceptance/**`），并在启动前执行确定性金丝雀校验；对不支持嵌套 Seatbelt 的 Codex/DSH 快速失败（`sandbox_unsupported_for_harness`）。
  2026-12-07 修改了 `worker.py` 与 `adapters.py`（决策 0025）：正式移除内置 DSH 支持（删除 `packages/harness/tools/` 及 `DSH_HOME`/`DSH_PERMISSION_MODE` 逻辑），将通用 ACP 协议分支直接归口到 `acp`（保留 Antigravity 等 ACP Agent 支持）。
  修改以上任一指纹文件会让已注册 Integration 失去角色资格，需要按 P2、P3 的流程重新实测认证。
- 共享模块的文件名和相对位置是导入约定：`runtime/`、`lab/`、`tests/` 下的文件把上一级目录加入 `sys.path`，
  `probe.py` 以上两级目录作为仓库根。重命名或移动它们同样需要重新认证。
- 2026-11-22 目录重组（决策 0017）：`harness/` 移到 `packages/harness/`，去掉 `p0_` 前缀（`p0_runtime.py` → `supervisor.py`、
  `p0_acceptance.py` → `adapters.py`、`p0_errors.py` → `errors.py`、`p0_probe.py` → `probe.py`），内容只改了导入名与路径。
  指纹按新路径与新内容计算，已注册的 Integration 全部变为 pending，需要运行 `npm run live:certify` 重新认证。
- `lab/` 中的真实模型脚本会产生用量，不属于普通测试，真实用例保持串行。`sign_push_probe.py` 与 `readtree_probe.py` 仅使用隔离的本地 Git 夹具，命令见 [SETUP.md](SETUP.md)。
