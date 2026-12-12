# Harness setup

P0 接入实验的依赖：Python venv（psutil）。Baton 运行时默认也用这个 venv 的 Python 启动 `packages/harness/runtime/`（可用 `BATON_PYTHON` 改为其他已安装 psutil 的解释器）。Python 代码的结构见 [README.md](README.md)。内置 harness 仅保留 Claude Code 与 Codex，其余工具通过通用 ACP 接入（决策 0025）。

在项目根目录执行：

```sh
python3 -m venv work/p0/venv
work/p0/venv/bin/pip install -r packages/harness/requirements.txt
work/p0/venv/bin/python packages/harness/lab/final_run.py
work/p0/venv/bin/python packages/harness/lab/cancel.py claude
work/p0/venv/bin/python packages/harness/lab/cancel.py claude --mode forced
work/p0/venv/bin/python packages/harness/lab/cancel.py claude --mode crash
work/p0/venv/bin/python packages/harness/lab/cancel.py codex
npm run test:harness
```

按需使用 `BATON_CODEX`、`BATON_CLAUDE`、`BATON_AGY` 指定可执行文件。实际 Python 依赖由 `requirements.txt` 固定；Codex 和 Claude 使用现有版本，不自动升级。

权限验证：`packages/harness/adapters.py <harness> --mode reviewer` 或 `--mode developer`；`packages/harness/lab/boundaries.py write|codex-native|claude|codex|missing|mcp` 分别检查 Claude 外层文件写边界、Codex 原生文件写边界、审批拒绝、缺失会话和 MCP 隔离。用上述 venv Python 执行。

故障注入：`packages/harness/lab/faults.py <harness> 401|402|429|503|disconnect|timeout`。仅启动回环地址假服务，覆盖 provider 路由并使用假凭据，不向服务输出/保存真实凭据。部分 harness 会重试；18 秒外层截止会返回 timeout，不能将它当作指定 HTTP 错误分类通过。

真实用例会调用用户已配置模型并产生用量；保持串行执行。测试 fixture、原生会话和隔离配置均保存在被忽略的 work/p0。Claude 仅读取用户配置中的 provider 字段白名单到子进程，使用项目内 CLAUDE_CONFIG_DIR。

Claude 使用 macOS sandbox-exec 实现文件写保护：开发允许 fixture、专属临时区及实验状态目录；审查不允许 fixture 写入。Codex 使用原生 sandbox。这些验证不限制所有读取或网络，也不是跨平台/不可信插件安全方案。额外权限请求均拒绝，未使用 danger-full-access。

停止先尝试原生中断，再冻结并强杀已确认归属的后代进程；用 PID 与创建时间防止复用误杀。macOS 使用 libproc 按父 PID 查询，不高频扫描整机。轮询仍无法证明从未观测到的极速双重 fork，也不能跨宿主崩溃提供持续监管。P1 必须持久化执行身份和恢复对账，在无法确认停止时保留工作区隔离。

每次结果写 acceptance.json；非通过命令返回非零。日志不作为公开产物上传，报告只导出筛选后的证据摘要。

## 合并与推送实测

在 macOS 上按顺序运行。两项探测使用 `work/p0/` 下的临时 HOME 和 Git 仓库，不调用真实模型。签名探测只使用临时 SSH agent、临时密钥、临时 GNUPGHOME 与本地裸仓库。它验证 SSH，未运行 OpenPGP。检查点探测分别记录原生 Git 的覆盖行为、指挥台回滚保护与开发者写入权限。每次的 `acceptance.json` 位于脚本打印的目录内。

```sh
npm run build:test
work/p0/venv/bin/python packages/harness/lab/sign_push_probe.py
work/p0/venv/bin/python packages/harness/lab/readtree_probe.py
```

## agy 正常执行入口的角色 HOME

在 macOS 上，直接注册的 `agy acp` 使用 `<状态目录>/native/role-homes/qa_author` 或 `developer` 作为独立 HOME。Fixer 复用 Developer 的 HOME。分别在对应 HOME 中完成 agy 原生授权；已有独立角色 HOME 若位于当前用户目录下、状态目录及工作树之外，可由服务所有者将对应槽位链接到该目录。每个槽位专属一个角色，两者不得重叠。P0 使用隔离状态目录，生产能力需按当前 Integration 指纹重新认证。

舰队显示「开发角色需要登录授权」时，在终端运行卡片给出的命令，例如 `HOME='/绝对路径/状态目录/native/role-homes/developer' agy login`。授权完成后回到同一张卡片点击「重试开发」。后续开发调用复用该 HOME 中仍有效的授权。

从舰队点「认证 QA 撰写者」。如果 agy 要求登录，运行 QA 区域给出的命令，在同一卡片点「重试 QA 撰写者」。正式 QA 调用复用这个 HOME。其他 ACP 和 Claude 的 QA HOME 为 `<状态目录>/native/role-homes/by-integration/<集成 ID>/qa_author`。Claude 的 QA 回合与普通回合使用同一组供应商连接设置。已配置 Magpie 时可直接认证；角色 HOME 用于隔离本地状态。若提示「Claude 供应商认证受阻」，检查已有代理配置后重试 QA。Codex 当前缺少可用于此探测的写入范围沙箱。

工作流将 QA 的 base 策略验收路径、Developer/Fixer 的契约写入范围及已锁定验收路径随启动请求持久化。取消回执位于原生任务记录：`cancelStopReason` 是 agy 的协议回执，`liveBeforeCleanup` 是监管回收前仍活动的归属 PID，`cleanup.quiescent` 是回收后的停写确认。[正常入口实测](../../docs/reports/p0/mc-sandbox-certification.md)

## 草稿协调者认证

在仓库根目录运行以下命令。默认模式使用独立注册表，并在 `work/p0/coordinator-*/acceptance.json` 写入结果。真实调查会产生模型用量。

```sh
work/p0/venv/bin/python packages/harness/lab/coordinator_probe.py claude codex
```

要为已有服务登记能力，先停止该服务，在与服务相同的登录环境下运行 `coordinator_probe.py --state-dir <服务状态目录> claude`。服务中须已有同名内置 Integration。探测在隔离仓库执行，工具版本、可执行路径和指纹匹配后写入该服务的协调者观测；失败观测同样记录。重新启动服务后，普通草稿入口会按最新资格选择工具。[版本与实测结果](../../docs/reports/p6/draft-investigations-20261211.md)
