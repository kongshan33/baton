# 0024：v0.8 聚焦可信门禁主线，延后讨论会话、方案拆任务组与 Telegram，扩展多 Agent 认证

状态：accepted（2026-12-02）。实施：planned。调整 [0018](0018-discussion-session.md) 与 [0019](0019-phase-adjustments.md) 的阶段排期。

## 背景

引入 v0.8 可信交付门禁（M-A～M-D）后，若同时推进 v0.7 规划中的全部外围特性（讨论会话 R30、按方案拆成任务组 R27、Telegram 通知与答复 R14.5～14.10），主交付闭环周期会被显著拉长，且分散对确定性门禁、证据链与多审查者独立性（默认 L2）的验证精力。

## 选择

- **延后（deferred，移出 v0.8 / P6 当前波次）**：
  1. 讨论会话（R30，原 P6.5 任务 32，决策 0018 保留设计但延后实施）；
  2. 按方案文件拆成任务组（R27 及对应 Mission UI 09 页，原任务 24、29.10；单任务顺序依赖底座按需保留或随任务组延后）；
  3. Telegram 通知与回调答复适配器（R14.5～14.10，原任务 28.4、28.5；保留应用内通知与 P7b macOS 系统通知）。
- **保留主线入口与能力**：一句话起草、外部 Agent 推送/拉取草稿（MCP 只产生 DRAFT）、起草页开发模型选择（0021）、多项目、并行调度、合并队列、签名提交推送与 macOS 菜单栏常驻（P7a/P7b）。
- **优先扩展异构审查池**：由于审查独立性默认要求 `L2`（异 harness），优先补齐 **Codex 只读审查角色认证**，并纳入 **Antigravity**（通过 ACP 协议接入）的开发与只读审查能力实测认证，缓解单一审查者阻塞并提供跨模型族（L3）候选。
- **开发顺序重排**：P5 收尾与 Codex/Antigravity 认证 → P7a（菜单栏常驻）→ P6.2（契约形成 + v0.8 契约与策略 schema）→ P6.3 + M-A/M-B（并行交付 + 三道门禁 + 策略信任根 + 汇报与 `baton verify`）→ P7b（系统通知）→ P6.4 精简版（导入向导、ACP Agent 舰队、策略与盲测设置）→ M-C（文件系统沙箱认证后启用先红测试与盲测）→ M-D（技术栈插件与延后项评估）。

## 影响

- roadmap、TASK、PROJECT、tasks.md 同步调整里程碑与 `[deferred]` 标记；P6 出口不再以 Telegram、方案拆任务组、讨论会话为前置。

## 验证

各调整后里程碑的出口证据及 `work/p0` 下 Codex / Antigravity 的只读审查认证记录。

## 相关

[0018](0018-discussion-session.md)、[0019](0019-phase-adjustments.md)、[0022](0022-cli-ops-and-verify-only.md)、[0023](0023-v08-trusted-gates-and-policy.md)；roadmap「P6 与 v0.8 里程碑」。
