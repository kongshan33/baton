# 跨客户端对话卡 · 验收记录

2026-12-15　**计划中**。[需求 R37.7～9](../../internals/specs/coordinator-command-center/requirements.md#requirements-42) · [适配顺序](../../internals/specs/coordinator-command-center/tasks.md#对话卡适配顺序) · [呈现与权限](../../internals/specs/coordinator-command-center/design.md#跨客户端对话卡--planned) · [原对话样例](../../prototypes/v3-01-chat.html)

本页记录目标入口与核验缺口。首批只看对话内的草稿、进度和待办。以 `29a2abe` 的[草稿卡及实测](42-chat-card.md)为起点，保持 `3aaf732` 的 [42 T](42-verification/t-i7.3.md) 记录不变。跨客户端适配仍在计划中。已有草稿卡的实机结果单独记录。

## 当前边界

- [服务端](../../../apps/server/src/server/app.ts)已有按版本读取草稿和查询原任务状态的入口。状态查询含 `needsYou` 布尔值，尚无对话中的项目待办清单。待办读取应复用[已有权限过滤及原事项解析](../../../apps/server/src/server/needs-you.ts)。
- [MCP 桥](../../../apps/server/src/cli/mcp.ts)当前按凭据列工具，声明资源并返回 JSON 回执。尚未按客户端握手选择卡片、表单或文字，也未处理表单响应。现有[探针](../../../tools/probe-draft-card.mjs)验证显式工具调用和资源读取。调整握手后须单独记录客户端实际声明，保留纯文本和聊天生成路径。
- 侧聊已观察到原演示卡的三项勾选回传。Chrome 已在模拟父页面测试资源交互，并用隔离回执测试聊天生成卡和同版 Web 跳转。以上证据只覆盖各自入口，不计入下表其他客户端的实测。

## 客户端与版本

版本只说明核对对象。桌面版本来自本机安装包。各客户端升级后保留旧行，按新版本另记结果。下表中未实测的入口，其渲染、交互、回传、过期及降级均未验证。

| 入口 | 官方资料与目标 | 本地证据及下一项 |
| --- | --- | --- |
| 首批 · Codex Desktop | [OpenAI 的 MCP 界面说明](https://developers.openai.com/plugins/build/chatgpt-ui)要求工具无组件时仍可用。单独记录聊天生成和 MCP 直接渲染 | 2026-12-15，26.1209.41427，新聊天一次。用户确认聊天中出现可展开、可勾选的卡片，最终回复另有文字清单和 Web 链接。见[项目实测](42-chat-card.md#42-控制台与桌面新聊天)。握手声明、状态回传和降级场景待核 |
| 首批 · Google Antigravity App | [Google 文档](https://antigravity.google/docs/mcp-apps/)说明自 2.34.0 起按握手支持内嵌 MCP Apps | 已安装 2.40.0。未实测，先查握手，再看会话内是否挂载、能否逐项勾选与回到 Web |
| Antigravity IDE | [Google 同页的入口区分](https://antigravity.google/docs/mcp-apps/)列为普通工具结果 | 已安装 2.10.0。未实测，检查纯文本读回与找回路径 |
| agy CLI | [Google 文档](https://antigravity.google/docs/mcp-apps/)列为普通工具结果 | 版本待录。未实测，不沿用 App 的结果 |
| Claude Desktop | [MCP Apps 宿主清单](https://modelcontextprotocol.io/extensions/apps/overview)列出此入口 | 已安装 19.9903.1。未实测 |
| Cursor | [Cursor 2.6 更新说明](https://cursor.com/changelog/2-6)列出 MCP Apps | 已安装 3.17.8。未实测 |
| VS Code Copilot | [MCP Apps 宿主清单](https://modelcontextprotocol.io/extensions/apps/overview)列出此入口 | 编辑器 1.142.0，Copilot 版本待录。未实测 |
| ChatGPT | [组件接入](https://developers.openai.com/plugins/build/chatgpt-ui)和[连接条件](https://developers.openai.com/plugins/deploy/connect-chatgpt)分别核对 | 客户端及版本待录。未实测，未开隧道或公开服务，远端可达性及授权待核 |
| Codex CLI | [App Server 的表单请求](https://developers.openai.com/codex/app-server)仅作为协议参考 | 0.177.4 的 app-server 已显式读回隔离草稿与资源。终端原生表单、键盘及文字回退未实测 |
| Claude Code CLI | [Claude Code 的表单能力声明](https://code.claude.com/docs/en/mcp#elicitation-modes-claude-code-declares)随连接和协议变化 | 安装路径指向 2.1.346，运行版本待录。未实测 |
| 通用 ACP | [ACP 初始化](https://agentclientprotocol.com/protocol/initialization)与前端展示能力分开检查 | 待按具体 Agent、前端、协议及版本建行。未实测，不从派工结果推断卡片能力 |

## 对同一隔离项目逐端核对

1. **触发**　准备已有草稿及同项目的待办。分别询问“展开这份 Baton 草稿，不要启动”“这件事到哪一步了”“这个项目有什么需要我处理”。单独记录自然语言选择的工具和程序显式调用的工具。不得用重提草稿替代读取。
2. **呈现**　记录 [MCP Apps 协商](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)、资源读取、宿主挂载和实际可见内容。逐个注明直接内嵌、聊天生成、[原生表单](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)或文字。只读到资源时，渲染仍为未验证。
3. **交互与回传**　卡片从 0/3 勾到 3/3，撤销中间一项，收起再展开应保留 2/3。表单用键盘改选、提交或取消。分别记录本地显示、宿主恢复、聊天端收到的条目和服务端前后差异。未观察到回传就保留未知。不可新增授权、执行、验收、入队记录或消费待办。
4. **过期**　更换任务、修改草稿、撤回权限、替换待办后重读。原链接不得代跳，新版不得继承原勾选。只对同一授权目标核对 Web 的项目、完整任务号、版本或事项标识及证据。
5. **降级**　分别检查无界面声明、界面加载失败、仅支持 URL 模式、表单被取消或超时、短号碰撞、无有效本机链接和服务不可用。可读时仍给摘要与找回方式，失权时不泄露内容，断线时不显示“没有待办”。

逐次追加日期、产品提交、客户端和版本、连接范围、握手、触发、可见结果、交互、状态回传、过期处置、降级、Web 落点及脱敏证据。明确区分官方声明、模拟、实机、受阻与未运行。后续默认使用隔离数据。已授权的一轮 Codex 展示验证不延伸到其他模型调用、全局配置或对外发布。
