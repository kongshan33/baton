# 0025：首批范围瘦身——移出讨论会话、Telegram、本机会话解析、旧工作台与内置 DSH

状态：accepted（2026-12-07）。实施：implemented（自动测试通过；`packages/harness/` 指纹变化后真实 Agent 需重新认证）。替代 [0018](0018-discussion-session.md)，并进一步收敛 [0024](0024-v08-scope-focus-and-deferrals.md) 中的延后项。

## 背景

Baton 的核心差异化定位是本地优先的“可信交付层”（决策 [0001](0001-trusted-delivery-layer.md)）。随着 v0.8 推进，部分外围入口与低收益兼容项带来了过高的维护与验证成本：

- **讨论会话（R30，决策 0018）**：用户在外部 Claude Code / Codex 中讨论后再通过 `baton_propose_task` 推送已能闭环，自建临时 worktree 讨论子系统与上游工具重叠且增加角色与停写门禁负担。
- **Telegram 通知与回调答复（R14.5～14.10）**：本地单用户场景下，Web 应用内通知与 macOS 系统通知已覆盖需求，维护外网长轮询、配对码与过期回调收益低。
- **本机会话文件解析（`draft_session_list` / `draft_session_read`）**：外部工具私有会话格式随版本频繁变化，长期维护与版本适配成本高；已有 MCP 推送（`baton_propose_task`）与粘贴导入两个稳定入口。
- **旧原生 JS 工作台（`/workspace`）**：React 指挥台（`apps/web/`，决策 0016）已覆盖主要业务视图，双前端残余已无保留必要。
- **内置 DSH 支持**：长期受上游 `-32603` 与嵌套沙箱限制阻塞；当前 **Claude Code + Codex + 通用 ACP（如 Antigravity）** 已能组成跨模型族审查池。

## 选择

正式从产品与代码中**移出**（不再保留为延后待办）以下 5 项：

1. **讨论会话（R30）**：移除 `discussion` 身份/作者角色、`discussion_*` 权限项、`discussion.*` 事件及 `baton_propose_task` 讨论身份分支（历史 SQLite 迁移保留向后兼容映射）。决策 [0018](0018-discussion-session.md) 标记为 `superseded`。
2. **Telegram 通知与回调答复**：移除 `NotificationChannel` / `ChannelClass` / `Via` 中的 `telegram`、`Notifier` 与服务端回执中的 Telegram 分支，以及设置页中的 Telegram 列（历史迁移表结构保留以兼容旧数据库）。
3. **本机会话文件解析**：删除 `apps/server/src/workflow/sessions.ts`、`draft_session_list` / `draft_session_read` RPC 及导入讨论弹窗的「选本机会话」页签；导入讨论收敛为 **MCP 推送（`baton_propose_task`）** 与 **粘贴** 两种方式。
4. **旧原生 JS 工作台残余**：移除服务端 `/workspace` 登录态特例与架构检查中的 `web` 豁免。
5. **内置 DSH 支持**：移除内置 `dsh` harness 类型、发现逻辑、`packages/harness/tools/`（`@deepseek-ai/dsh`）及 `adapters.py` / `worker.py` 中的 DSH 专属分支；将通用 ACP 协议分支直接归口到 `acp`（保留 Antigravity 等 ACP Agent 支持）。

## 影响

- 内置 harness 收敛为 **Claude Code** 与 **Codex**，加上通过指挥台注册的通用 **ACP Agent**。
- 修改 `packages/harness/adapters.py` 与 `packages/harness/runtime/worker.py` 会触发所有已注册 Integration 的指纹变更，本机真实 Agent 需重新运行 `npm run live:certify` 认证。
- 延后池仅保留 **方案拆任务组（R27）** 视后续日常使用情况评估。

## 验证

- 2026-12-07：`npm run check`（TypeScript 双 workspace + Prettier）、`npm test`（服务端全部单元测试、Chrome 端到端测试、Web Vitest 115/115）、`npm run test:harness`（30/30）全部通过。
- 真实 harness 重认证（`npm run live:certify`）待后续在新指纹下执行。

## 相关

[0001](0001-trusted-delivery-layer.md)、[0016](0016-react-frontend-stack.md)、[0018](0018-discussion-session.md)、[0024](0024-v08-scope-focus-and-deferrals.md)。
