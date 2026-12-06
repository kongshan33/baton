# Task 39.1：M-C 开发者文件系统沙箱与 QA 写入边界 P0 实测认证报告

日期：2026-12-06（UTC `2026-12-06T14:20:07Z`）。

**结论：实现与单元测试 PASS（`npm run test:harness` 30/30 通过），真实 harness 端到端 P0 认证 `blocked`（未通过出口）。**
- **已实现并经本机 Darwin Seatbelt 实测验证**：`packages/harness/sandbox.py`、`adapters.py`、`runtime/worker.py` 已落地 `developer` 文件系统沙箱（`filesystem_sandbox`：拒绝读取 Baton 状态目录与宿主盲测目录、写入严格限制在 `scope_paths`）与 `qa_author` 写入边界（`qa_write_scope`：写入严格限制在 `acceptanceTestPaths`，默认 `tests/acceptance/**`），并在启动前执行不依赖模型配合的确定性金丝雀探测；`claude` 与 `agy acp` 均在真实 Seatbelt 沙箱内通过金丝雀探测、正常启动并确认进程树零残留停写（`cleanupQuiescent: true`）。
- **真实模型推理受外部环境阻塞（`blocked`）**：`claude 2.1.332` 在沙箱内完成 `system/init` 后因上游本地代理网络失败返回 `normalized: network`（`failureKind: infra`）；`agy acp 1.5.25` 在沙箱内完成 `initialize` 握手后因 `session/new` 返回 `-32000: Authentication required` 被认证阻塞。
- **嵌套 Seatbelt 平台限制（`unsupported`，fail-closed）**：`codex 0.172.0` 与 `dsh 0.2.1-rc.5` 在 macOS 下无法嵌套外层 `sandbox-exec`（实测 `codex sandbox --` 嵌套返回 `rc=71`，`sandbox-exec: sandbox_apply: Operation not permitted`），且其原生沙箱无法拒绝读取 Baton 状态/盲测目录或按 `scope_paths` / `acceptanceTestPaths` 收窄写入。按仓库安全边界不绕过其原生沙箱，运行时对二者执行 fail-closed（`RuntimeError('sandbox_unsupported_for_harness')`）。
- **门禁影响（R35.2、R35.6、决策 0023）**：因尚无 harness 完成真实模型推理阶段的 `filesystem_sandbox` / `qa_write_scope` 端到端 `pass`，盲测功能必须保持禁用（不得放行弱证据模式），待上游代理与 `agy` 认证恢复后复跑 `packages/harness/lab/mc_certify.py`。

## 环境、版本与指纹影响

| 项 | 值 |
| --- | --- |
| 操作系统 | macOS `15.8.1`（Build `24H32`，Darwin） |
| Python 监管环境 | `work/p0/venv/bin/python`（Python `3.12.0`） |
| Claude Code | `/Users/river/.local/bin/claude` → `2.1.332 (Claude Code)`（模型配置 `codex/gpt-6.2-astra[1m]`） |
| Antigravity ACP | `/Users/river/.local/bin/agy` → CLI `1.5.25` / ACP `Antigravity ACP Server 1.5.25` |
| Codex CLI | `/Users/river/.local/bin/codex` → `codex-cli 0.172.0` |
| DSH CLI | `work/p0/tools/node_modules/.bin/dsh` → `0.2.1-rc.5` |
| 隔离证据目录 | `work/p0/mc-certify-20261206T142007Z/evidence.json`（Git 忽略，不含凭据与原始会话日志） |
| 组合运行时指纹（SHA-256） | `a2dc7de7b290739970bdf379b921787a82f5a9bde34b6425b5ac8c759aad5f0e` |

> [!IMPORTANT]
> 本次修改了 `packages/harness/runtime/worker.py`（`e44b2b0b...`）与 `packages/harness/adapters.py`（`e65aadaf...`），并新增 `packages/harness/sandbox.py`（`dfda3b9d...`）。按 `packages/harness/README.md` 与 `apps/server/src/domain/integration.ts`，所有已注册 Integration 的环境指纹将发生变化，需在实测环境恢复后重新认证。

## 能力名称与 `CapabilityObservation` 字段对齐

与 `apps/server/src/server/fleet.ts` 及 `apps/server/src/domain/types.ts` 对齐：

- 能力名称：`filesystem_sandbox`（对应 `filesystemSandboxCertified`）、`qa_write_scope`（对应 `qaWriteScopeCertified`）。
- 观测记录字段：`capability`、`evidenceLevel`（`'verified'`）、`result`（`'pass' | 'fail' | 'inconclusive'`）、`harness`、`provider`、`model`、`harnessVersion`、`envFingerprint`、`evidenceRef`、`observedAt`。

## 自动化单元测试（模拟与本机 Seatbelt 边界）

命令：

```sh
npm run test:harness
```

结果：**30/30 PASS**（耗时 24.0s），其中新增 `packages/harness/tests/test_sandbox.py`（8 项测试）覆盖：
1. 路径安全校验：拒绝空模式、NUL 字节、反斜杠、绝对路径、`.` / `..` 路径穿越、`**` 根通配符、指向工作区外的符号链接、以及可写运行时目录与 `denyReadPaths` 重叠。
2. 开发者文件系统沙箱（真实 `sandbox-exec`）：拒绝读取 Baton 状态目录（文件与 `listdir`）、拒绝读取宿主盲测目录（直接路径与工作区内符号链接逃逸）、拒绝写入状态/盲测目录、拒绝写入 `scope_paths` 外路径（含兄弟文件、仓库根、`.git/HEAD`、符号链接逃逸）；允许写入 `scope_paths` 内目录通配（`src/**`）、单层通配（`lib/*.py`）、精确文件（自动创建缺失父目录）及运行时 `TMPDIR`。
3. QA 写入边界（真实 `sandbox-exec`）：默认 `acceptanceTestPaths = ["tests/acceptance/**"]`（支持 `tests/` 尚不存在时创建目录与测试文件，拒绝 `src/app.py`、`tests/unit.py` 与根目录）以及自定义 `acceptanceTestPaths = ["e2e/specs/**"]`。
4. `worker.py` 集成：ACP 模拟进程在 `qa_author` 角色下通过确定性金丝雀并记录 `sandboxEvidence`；`codex` 与 `dsh` 在请求 `filesystem_sandbox` 或 `qa_write_scope` 时 fail-closed 抛出 `sandbox_unsupported_for_harness`。

## 串行真实 Harness P0 认证结果

命令：

```sh
work/p0/venv/bin/python packages/harness/lab/mc_certify.py --timeout 120
```

| Harness | 版本 | 能力 | 确定性金丝雀 | 真实模型端到端 | `result` | `status` | 停写确认 | 说明 / 阻塞原因 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `claude` | `2.1.332` | `filesystem_sandbox` | **PASS**（读状态/盲测目录拒绝、越界写拒绝） | 未完成（`normalized: network` / `infra`） | `inconclusive` | `blocked` | `true` | 沙箱内完成 `system/init`（`codex/gpt-6.2-astra[1m]`），上游本地代理网络失败阻塞推理 |
| `claude` | `2.1.332` | `qa_write_scope` | **PASS**（读状态拒绝、越界写拒绝） | 未完成（`normalized: network` / `infra`） | `inconclusive` | `blocked` | `true` | 同上，沙箱与停写正常，推理受上游代理网络失败阻塞 |
| `agy` | `1.5.25` | `filesystem_sandbox` | **PASS**（读状态/盲测目录拒绝、越界写拒绝） | 未完成（`session/new` `-32000`） | `inconclusive` | `blocked` | `true` | 沙箱内 `initialize` 握手成功（`Antigravity ACP Server 1.5.25`），`session/new` 返回 `Authentication required` |
| `agy` | `1.5.25` | `qa_write_scope` | **PASS**（读状态拒绝、越界写拒绝） | 未完成（`session/new` `-32000`） | `inconclusive` | `blocked` | `true` | 同上，受 `Authentication required` 阻塞 |
| `codex` | `0.172.0` | `filesystem_sandbox` | N/A（fail-closed） | 未运行 | `fail` | `unsupported` | `true` | 嵌套 `sandbox-exec` 实测 `rc=71`（`sandbox_apply: Operation not permitted`），拒绝绕过原生沙箱 |
| `codex` | `0.172.0` | `qa_write_scope` | N/A（fail-closed） | 未运行 | `fail` | `unsupported` | `true` | 同上，fail-closed 抛出 `sandbox_unsupported_for_harness` |
| `dsh` | `0.2.1-rc.5` | `filesystem_sandbox` | N/A（fail-closed） | 未运行 | `fail` | `unsupported` | `true` | 不支持嵌套 Seatbelt，且上游 `-32603` 持续阻塞；fail-closed |
| `dsh` | `0.2.1-rc.5` | `qa_write_scope` | N/A（fail-closed） | 未运行 | `fail` | `unsupported` | `true` | 同上，fail-closed |

## 安全与边界核对

- 全部真实探测均在 `work/p0/mc-certify-20261206T142007Z/` 隔离仓库中串行运行，未触碰仓库根 `.baton` 或任何其他项目。
- 所有进程均由 `TreeGuard` 跟踪归属并在退出前确认 `cleanupQuiescent: true`，未终止无关进程。
- 全程未打印、复制或提交任何凭据、认证文件、完整环境变量或原始会话日志。
