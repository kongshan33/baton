# Harness setup

P0 接入实验的依赖：Python venv（psutil）与 DSH。Baton 运行时默认也用这个 venv 的 Python 启动 `packages/harness/runtime/`（可用 `BATON_PYTHON` 改为其他已安装 psutil 的解释器）。Python 代码的结构见 [README.md](README.md)。`adapters.py` 按固定路径查找 `tools/` 下的 DSH，移动该目录需要同时修改该文件并重新认证。实测 macOS、Python 3.12.0、Node 24.15.0、Codex 0.160.0、Claude Code 2.1.90、DSH 0.2.1-rc.5。

在项目根目录执行：

```sh
python3 -m venv work/p0/venv
work/p0/venv/bin/pip install -r packages/harness/requirements.txt
npm ci --prefix packages/harness/tools
work/p0/venv/bin/python packages/harness/lab/final_run.py
work/p0/venv/bin/python packages/harness/lab/cancel.py claude
work/p0/venv/bin/python packages/harness/lab/cancel.py claude --mode forced
work/p0/venv/bin/python packages/harness/lab/cancel.py claude --mode crash
work/p0/venv/bin/python packages/harness/lab/cancel.py codex
work/p0/venv/bin/python packages/harness/lab/cancel.py dsh
npm run test:harness
```

按需使用 `BATON_CODEX`、`BATON_CLAUDE`、`BATON_DSH` 指定可执行文件，`BATON_NODE_BIN` 指定 Node bin 目录。DSH 优先使用 `packages/harness/tools` 安装，其次兼容最初的 work/p0/tools 安装。实际 npm/Python 版本由 `tools/package-lock.json` 与 `requirements.txt` 固定；Codex 和 Claude 使用现有版本，不自动升级。

权限验证：`packages/harness/adapters.py <harness> --mode reviewer` 或 `--mode developer`；`packages/harness/lab/boundaries.py write|dsh-native|codex-native|claude|codex|missing|mcp` 分别检查 Claude 外层文件写边界、DSH/Codex 原生文件写边界、审批拒绝、缺失会话和 MCP 隔离。用上述 venv Python 执行。

故障注入：`packages/harness/lab/faults.py <harness> 401|402|429|503|disconnect|timeout`。仅启动回环地址假服务，覆盖 provider 路由并使用假凭据，不向服务输出/保存真实凭据。部分 harness 会重试；18 秒外层截止会返回 timeout，不能将它当作指定 HTTP 错误分类通过。

真实用例会调用用户已配置模型并产生用量；保持串行执行。测试 fixture、原生会话和隔离配置均保存在被忽略的 work/p0。Claude 仅读取用户配置中的 provider 字段白名单到子进程，使用项目内 CLAUDE_CONFIG_DIR；DSH 使用项目内 DSH_HOME，通过符号链接交由原生凭据服务读取既有 .credentials.yaml，不复制密钥内容；符号链接本身不保证只读。

Claude 使用 macOS sandbox-exec 实现文件写保护：开发允许 fixture、专属临时区及实验状态目录；审查不允许 fixture 写入。Codex 使用原生 sandbox；DSH 显式设置 DSH_PERMISSION_MODE 为 workspace-write/read-only，使用原生文件策略，不再嵌套外层 sandbox-exec（嵌套会导致其 shell 无法启动）。这些验证不限制所有读取或网络，也不是跨平台/不可信插件安全方案。额外权限请求均拒绝，未使用 danger-full-access。

停止先尝试原生中断，再冻结并强杀已确认归属的后代进程；用 PID 与创建时间防止复用误杀。macOS 使用 libproc 按父 PID 查询，不高频扫描整机。轮询仍无法证明从未观测到的极速双重 fork，也不能跨宿主崩溃提供持续监管。P1 必须持久化执行身份和恢复对账，在无法确认停止时保留工作区隔离。

每次结果写 acceptance.json；非通过命令返回非零。日志不作为公开产物上传，报告只导出筛选后的证据摘要。
