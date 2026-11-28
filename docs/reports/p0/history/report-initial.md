> 历史快照：修复前报告，保留失败证据；当前状态见 [P0 报告](../report.md)。

# P0 接入验证记录

日期：2026-11-01。项目位置：`/Users/river/Documents/Tiko`。

## 结论

三种 harness 均已在独立测试仓库内完成真实代码修复、运行测试，并由探测程序重新运行测试确认通过。三者都完成跨进程会话恢复。当前是接入实验，不是可交付的任务编排产品；P0 完整门禁尚未关闭。

| 项目 | Codex | Claude Code | DeepSeek Harness |
|---|---|---|---|
| 实测版本 | CLI 0.160.0 | CLI 2.1.90 | npm 0.2.1-rc.5；ACP agentInfo 0.0.1 |
| 驱动方式 | app-server，JSON-RPC stdio | 非交互 CLI，stream-json | ACP v1，JSON-RPC stdio |
| 实际模型 | gpt-6-astra | deepseek-v4-pro | deepseek-official / deepseek-v4-flash |
| 认证来源 | 现有 ChatGPT 登录 | 用户 Claude settings 中现有 ANTHROPIC_* 配置 | 现有 DSH 原生配置/凭据服务 |
| 修改与独立测试 | 通过 | 通过 | 通过 |
| 跨进程恢复 | thread/resume 返回原 thread ID | --resume 返回原 session ID，正确回忆修改与测试 | session/resume 返回配置状态 |
| 已观察错误 | 未知方法 -32600 | 配置被隔离后未登录，exit 1、is_error true | 未知方法 -32601 |
| 取消 | turn/interrupt，终态 interrupted | 失败：终止主进程后仍延迟写入 | 原生取消通过本次延迟写入检查 |

DSH 恢复验证限于恢复请求成功，尚未验证重启后的历史语义回忆。Codex 恢复后成功启动下一轮并中断。CLI 输出中的用量/费用仅保存原始口径，不保证与账单一致。Claude Code 使用 DeepSeek 模型，不能据此宣称验证了 Anthropic 模型服务。

## 实验方法

每次运行在 `work/p0/runs/` 创建新的小型 Git 仓库，放入错误的 `add(a,b)`（返回减法）以及两个断言。要求 Agent 修改实现并运行测试；随后由宿主程序独立运行 `python3 test_add.py`，不依赖 Agent 的成功声明。未操作其他业务项目、未提交或合并代码。

原始实验数据在被 Git 忽略的 `work/p0/`，包括 result.json 与只保留方法名/请求 ID/错误的协议事件。这些不是可公开上传的数据；结果文本和第三方错误仍可能包含敏感上下文。对外报告只保留人工筛选后的摘要。

成功样本：

- Codex：`20261101-204201-codex-617fc6`。
- Claude Code：`20261101-204256-claude-3485a7`。
- DSH：`20261101-204525-dsh-ae19c6`。
- Claude Code 配置隔离失败样本：`20261101-204201-claude-8613e2`。

## 关键发现与实现约束

1. Harness 与模型必须分开建模。Registry 保存 driver、版本、可用能力、认证来源；Attempt 另存实际 provider/model。两个不同 harness 可能使用同一模型，不能默认构成模型多样性。
2. Claude 的 `subtype: success` 不足以判成功。失败样本同时出现 `is_error: true` 和进程退出码 1；需要退出码、完整终态、错误字段、独立检查共同判定。原生 auth status 也不等价于隔离环境下能调用模型。
3. 不应直接继承整个用户配置。Claude 实验禁用全局配置来源、插件和 MCP，只在子进程内保留原有 provider 环境设置，未写回配置。正式适配器需白名单与显式配置来源管理，不能照搬所有 ANTHROPIC_*。
4. Codex `-c mcp_servers={}` 并未清空继承的插件 MCP：观察到启动事件。提示“不使用 MCP”不是权限隔离。P2 前必须验证每个 server/plugin 的有效禁用机制。
5. DSH 使用项目内固定 npm 版本与 Node 24.15.0；系统默认 Node 22.15.0 低于部分依赖声明的 22.19.0。未升级全局 Node 或全局安装 DSH。DSH 原生运行会写入自己的会话/日志存储；探测不是完全无副作用。
6. ACP initialize/authenticate 的成功只是协议连接，不等于模型凭据有效。此次以实际修改和独立测试确认推理路径。
7. ACP 未知方法和 Codex 未知方法错误码不同，需要 driver 归一化。DSH 的 resume 为扩展能力；不能假设每个 ACP Agent 都支持。
8. 当前 Rpc 辅助类只适合 P0 串行实验：等待时会消费其他消息，不是生产级请求路由器。P1/P2 要按请求 ID 分发、独立通知队列、进程退出清理、输出限额和日志脱敏。
9. 工作目录与提示词不构成安全沙箱。Claude 工具允许列表、Codex sandbox 及 DSH 执行权限尚未通过同一套越界测试。独立 reviewer 的强制只读仍待验证。

## 复现

在项目目录使用现有 CLI 登录/配置；不需要在代码中填写任何密钥。

```sh
npm install --prefix work/p0/tools --save-exact @deepseek-ai/dsh@0.2.1-rc.5
python3 scripts/p0_probe.py codex
python3 scripts/p0_probe.py claude
python3 scripts/p0_probe.py dsh
python3 scripts/p0_cancel.py
```

脚本当前假定本机 Node 24.15.0 路径存在；后续改为 Registry 的可配置 executable/env。npm 完整依赖锁保存在 `work/p0/tools/package-lock.json`，当前尚未建立正式项目依赖锁。运行会实际调用模型并产生用量。不要将 work 目录加入 Git。

## P0 剩余门禁

- 统一验证取消后的整个子进程树、迟到输出和写入停止；覆盖进程崩溃、无响应与恢复。
- 权限测试：审查者写入、workspace 外写入、拒绝审批、外部 MCP 隔离。使用临时金丝雀文件，不能触碰真实项目。
- 错误归一化：认证失败、限流、网络失败、超时、畸形事件、会话不存在。当前只覆盖部分真实错误。
- DSH 重启恢复后历史语义回忆；凭据缺失与权限请求的协议响应。
- 将环境依赖移为显式配置，并实现可重现安装锁、探测器测试及版本兼容矩阵。

## 后续阶段

P0 收敛以上门禁之后推进 P1：以 fake driver 建立持久化 Task/Attempt/Event、输入与消费回执、Effects/Outbox、状态转换、预算和崩溃恢复测试。P2 接入真实适配器、worktree/candidate/checker、统一交接包与项目知识过滤；P3 加入独立审查、有限修复与经验验证；P4 接 Web、MCP 和记忆管理；P5 进行真实恢复与记忆效果评估。完整架构及 P0-01～P5-04 的阶段验收见 [设计文档 v0.2](../../../history/design-v0.6.md)。

以上为后续计划更新，不代表新增实测。本文样本尚未导入结构化 CapabilityObservation；P0 仍为 PARTIAL，Claude 取消问题与 DSH 历史语义恢复仍待验证。

## 参考接口

- Codex：[App Server](https://learn.chatgpt.com/docs/app-server)，并以本机 generate-json-schema 的协议为准。
- Claude Code：[Headless](https://code.claude.com/docs/en/headless)，以本机 2.1.90 --help 支持的参数为准。
- DSH：[ACP 契约](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)，本次同时阅读已安装版本的包内 README。

## 取消补充实验结果

使用 Python 子进程先写 started.txt，等待 45 秒后写 cancelled.txt；发起取消后再等待至少 47 秒检查文件。

| Harness | 观察 | 判定 |
|---|---|---|
| Codex | turn/interrupt 后 interrupted；超过原始等待时长仍无 cancelled.txt | 原生中断样本通过；未遍历所有后代 PID |
| Claude Code | 已写 started.txt；18 秒超时后向进程组发 SIGTERM，主进程 exit 143；随后 cancelled.txt 仍出现 | **取消不通过：存在逃逸/残留子进程写入** |
| DSH | 已写 started.txt；session/cancel 后 prompt 返回 stopReason=cancelled；47 秒后无 cancelled.txt | 原生取消样本通过；未覆盖所有工具类型 |

Claude 样本：`20261101-204559-claude-cancel-283e00`；DSH 样本：`20261101-204617-dsh-cancel-6bee42`。机器结果：`work/p0/cancellation.json`。

决策：P0 状态保持 **PARTIAL**。当前 stop() 只处理所启动进程组，不能承诺杀死另建进程组的后代。进入生产适配器前，应验证 Claude 的可用控制协议/SDK 中断能力，或设计可靠的执行容器及进程监管，并重复同一金丝雀实验。任务引擎在写入停止无法确认时保留 stopping/异常状态，禁止发布候选或启动下一写入者。不能把强杀主进程当作取消成功。
