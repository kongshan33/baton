# P0 接入验收报告

日期：2026-11-01。范围：本机固定版本、临时仓库、受管理 CLI/ACP 进程。此报告替代 [修复前记录](history/report-initial.md)，历史失败样本保留。

## 验收结论

**P0 PASS（限定本机固定版本与下述启动配置）**。P0-01～P0-04 已完成；Claude Code 的取消后残留写入问题已在新的原生中断与进程监管路径下复验通过。可以进入 P1 的持久化控制内核实现。

P0 验收表示接入路径及其限制已由实验确认，不表示 Tiko 的持久化任务引擎、生产隔离、独立审查契约或自动开发闭环已经实现。

| 验收项 | 本轮证据 | 结论 |
| --- | --- | --- |
| P0-01 固定版本、真实修改与能力记录 | 三工具各修复加法实现；宿主执行保留的原始断言，且测试定义未被改动；记录实际模型、版本和原生用量；导出能力与证据索引 | PASS |
| P0-02 取消、残留写入、崩溃与无响应 | 原生取消 + 已归属进程树清理；Claude 强制停止/主进程崩溃；超时和分离子进程回归 | PASS |
| P0-03 恢复与输入回执 | 三工具重启后准确回忆仅存在于对话中的随机验证码，回忆阶段未调用工具；单条输入消费能力边界记录 | PASS |
| P0-04 错误、权限与 MCP 边界 | 本地故障服务注入、非法消息单测、缺失会话；直接写边界与真实 Agent 负例；原生审批拒绝；MCP 金丝雀 | PASS |

## 固定版本与能力矩阵

| 项目 | Codex | Claude Code | DeepSeek Harness |
| --- | --- | --- | --- |
| 实测 harness | 0.160.0 | 2.1.90 | npm 0.2.1-rc.5；ACP agentInfo 0.0.1 |
| 控制接口 | app-server JSON-RPC stdio | 双向 stream-json 控制协议 | ACP v1 stdio |
| 实际模型 | gpt-6-astra | deepseek-v4-pro | deepseek-official / deepseek-v4-flash |
| 真实修改及宿主测试 | 通过 | 通过 | 通过 |
| 重启后历史语义回忆 | 通过，零工具调用 | 通过，零工具调用 | 通过，零工具调用 |
| 原生取消 | turn/interrupt | interrupt 控制请求 | session/cancel |
| 取消判定 | interrupted + 停止确认 | interrupt 回执 + 停止确认；原生终态可为 is_error=true | cancelled + 停止确认 |
| 工作区写保护 | 原生 workspace-write / read-only | 原生工具约束 + macOS 文件写保护 | 原生 workspace-write / read-only；拒绝升级权限 |
| 审查权限实验 | 原生只读负例通过 | 仅 Read 工具，写负例通过 | 原生只读负例通过；审查输出契约待 P3 |
| MCP 隔离 | 禁用插件/apps，逐项禁用服务器；运行态 disabled 且零工具 | strict-mcp-config；项目金丝雀未启动 | 显式配置金丝雀能启动；空配置新 Session 不继承 |
| 单条输入消费回执 | 原生轮次接收及后续完成；独立持久化 consumed 回执未知 | user replay 是接收回显，不能冒充模型消费确认 | prompt 完成有语义证据；独立持久化 consumed 回执未知 |
| 用量 | 原生 tokenUsage | 原生 usage 和费用估计 | ACP usage_update |

用量仅保留原生口径，未知字段不填零；费用估计不作为实际账单。Claude Code 的成功样本使用用户现有 DeepSeek provider 配置，不代表验证了 Anthropic 模型服务。

## Claude 取消问题：修复及回归

旧探测器只在主进程仍活着时向其进程组发送 SIGTERM；主进程退出后即结束清理，没有确认后代执行停止。旧样本已实际出现取消后的延迟写入，保留在历史报告。

新路径：

1. 使用双向 stream-json 发送原生 interrupt，等待相关控制回执与轮次终态。
2. 从进程启动开始记录后代进程及创建时间，保留进程归属证据；主进程崩溃后仍清理已追踪后代。
3. 清理时先冻结已归属进程，补充发现其子进程，再强制终止，避免在 TERM 处理器或恢复执行期间继续写入。PID 与创建时间共同校验，避免误杀复用的 PID。
4. 确认已追踪进程停止，检查延迟文件，才报告该次取消通过。协议回执不是单独的成功依据；无法确认时返回 stop_unconfirmed。

最终回归沿用 45 秒延迟写入，取消后观察至少 47 秒；另有单测覆盖脱离原进程组、忽略 SIGTERM、主进程先退出和无响应。独立的无关兄弟进程必须保持运行。

期间发现并修复了两类监控缺陷：进程退出后才读取创建时间，以及全量高频进程枚举在高负载下拖慢停止确认。最终 macOS 实现使用 libproc 按父 PID 查询，仅核验归属进程，并清理已结束的活动索引。清理即使遇到发现失败，也会尝试终止已知进程并报告不确定性。受影响的失败样本不作为通过证据。

## 权限与配置隔离

所有负例只操作新建 fixture 和相邻金丝雀。Claude 的外层写保护通过 6 个直接 Python 对照检查；DSH 和 Codex 的原生沙箱分别通过真实工具运行 Python 对照程序，覆盖开发/审查角色及工作区内、工作区外、符号链接三种路径。开发角色的工作区内写入成功，其余预期禁止项失败，检查实际工具输出与文件状态。三套边界合计 18 个路径/角色对照，另有实际 Agent 文件编辑负例。

Claude Code 和 Codex 的真实审批请求均由测试客户端拒绝，目标文件未创建。DSH 的 ACP 拒绝响应格式通过模拟服务验证；本轮 DSH 只读文件编辑被拒绝，但未观察到真实 ACP 权限升级请求，因此该项仍标 unknown，不把模拟格式测试冒充真实请求。

Claude 的配置、会话和临时目录迁到 work/p0 内，通过字段白名单沿用用户已配置的 provider。DSH 使用项目内 DSH_HOME，通过符号链接交由原生凭据服务读取既有凭据，不复制密钥字节，也不再让启动器写用户默认 profile。符号链接本身不提供只读保证；Agent 工具写入由原生文件策略约束。允许写的运行时目录是例外；这些实验不声称限制了全部读取、网络、运行时状态修改或恶意插件行为。

DSH 曾尝试外层写保护与原生沙箱叠加，导致其 shell 无法启动。这类样本已判失败，不作为取消或原生权限通过证据。最终设置 DSH_PERMISSION_MODE=workspace-write/read-only，使用原生沙箱；不关闭沙箱，也不批准 danger-full-access 升级。

Codex 不再使用无效的空表覆盖来清除 MCP。实际查询确认继承的服务器虽仍在配置列表中，但 runtimeStatus=disabled 且工具为空；插件/apps 功能在该探测进程内关闭，不改全局配置。

## 故障注入及失败分类

| 场景 | 实验方式 | 验证结果 |
| --- | --- | --- |
| 认证失败 401 | Codex 连接回环假 provider | authentication |
| 配额不足 402 | DSH 连接回环假 provider | quota_exceeded |
| 限流 429 | Claude 连接回环假 provider | rate_limited |
| 服务错误 503 | Codex 连接回环假 provider | provider_unavailable |
| 连接断开 | Claude 请求被本地服务关闭 | network |
| 服务无响应 | DSH 本地服务超出 18 秒截止 | timeout，执行清理 |
| 会话不存在 | 三工具各自的真实会话恢复接口/CLI | 明确失败；Claude 匹配原生 missing-session 错误，不把任意退出都判为验证通过 |
| 畸形 JSON、非法消息结构、超时、乱序响应 | 假 JSONL 服务和单测 | protocol_error/timeout，未匹配响应不被丢弃 |
| 主动取消的 is_error=true | 实测 Claude 终态 + 分类单测 | 仅有停止确认才归一化 cancelled |

本地 HTTP 注入使用假凭据，检查未发送非预期认证内容；没有消耗真实额度来制造配额错误，也未故意损坏登录。分类器曾把端口或会话 ID 内的数字误认成 HTTP 状态码，已修正并增加回归测试。以上覆盖分类与各原生路径的代表性样本，不表示每个 provider 的全部错误格式均已穷尽。

## 自动检查、证据和复现

- 13 项自动测试通过，涵盖进程清理、无关进程保护、超时、乱序、非法消息、ACP 拒绝格式及错误分类；结果摘要见 [自动测试记录](unit-tests.txt)。
- [capabilities.json](capabilities.json) 保存版本化能力及支持边界；[evidence.json](evidence.json) 保存验收项、26 份所选样本、结果摘要和原始结果文件 SHA-256。最终核对未发现这些样本遗留的已归属活动进程。
- 原始 acceptance.json、会话数据和失败样本在被 Git 忽略的 work/p0；不公开上传原始原生会话。导出的摘要不包含凭据。
- 安装锁、执行命令与环境覆盖见 [P0 工具说明](../../../packages/harness/SETUP.md)。Python 依赖固定 psutil 7.2.2，DSH 包及传递依赖有 npm lock；不自动升级全局工具。
- 旧入口 scripts/p0_probe.py 和 scripts/p0_cancel.py 已转向新实现，SIGTERM-only 逻辑已移除。探测失败返回非零退出码，不能被正常进程退出掩盖。

## 带入 P1/P2 的限制

本次验证的是固定版本、受控 fixture 和选定启动配置。轮询归属跟踪不能证明捕获了从未观测到的极速双重 fork；宿主本身崩溃后的持续监管及恢复对账仍属于 P1。未知停止状态不能用于释放工作区或冻结候选。

Claude 的外层 macOS 写保护及 Codex/DSH 的原生沙箱均仅验证本机配置，不能据此承诺跨平台等效。运行时状态目录可写、网络和读取未完全隔离。需要更强隔离时另做容器/系统级约束验证；不能将本次只读实验泛化为任意第三方工具安全。

持久化输入消费仍要允许 unknown 并进行对账。DSH 审查角色在结构化 Review 契约通过前保持关闭。故障结果与能力必须匹配工具版本及启动配置；升级后重跑相关用例。

## 上游依据

- [Claude Agent SDK Python 控制实现](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/query.py)：initialize/interrupt 请求形状；实际以本机 2.1.90 实测为准。
- [Claude 环境变量](https://code.claude.com/docs/en/env-vars)：CLAUDE_CONFIG_DIR 与 CLAUDE_CODE_TMPDIR。
- [Codex app-server](https://learn.chatgpt.com/docs/app-server)：原生线程、轮次、中断和 MCP 状态接口；本地生成的 schema 辅助校验。
- DSH 使用已安装 0.2.1-rc.5 包内 ACP、sandbox-policy、permission-presets README 与 dsh-base 配置，并以实际协议与工具输出验证。
