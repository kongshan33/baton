# 屏 01 · 对话草稿卡的接入与核验

2026-12-15 · R37.6 · [屏 01 交互样例](../../prototypes/v3-01-chat.html) · [v3 原图](../../prototypes/v3/README.md) · [设计](../../internals/specs/coordinator-command-center/design.md#422-入口与返回--r37)

本地分支 `codex/draft-chat-card`，产品、样例和用例提交 `29a2abe306e9c275c7e94a4c3eb707dddeffdc63`。从 `3aaf732` 分出。[42 T 首次结果与复测](42-verification/t-i7.3.md)保持原版本，验证目录树 `3ea72472c827ce88648b597656faa99de77089c8` 和 v3 的 96 张原图目录树 `274b1253c98904e601826cb1d8f6cce86c69c6da` 均未变化。本次不签收 42.2 或 42.8，不进入 L、F。

**结论**　已用本机 Codex 的真实 MCP 客户端从隔离 Baton 服务取得同版草稿，已在 Chrome 核对卡片和 Web 跳转。桌面对话通过自然语言选择工具、直接展示 MCP 界面和新版卡片的宿主状态回传仍待实测。

## 按入口区分证据

| 入口 | 观察到的结果 | 证据范围 |
| --- | --- | --- |
| 原对话中的交互样例 | 据侧聊交接，用户展开并勾选 3 项，聊天收到 `replay`、`switch`、`repeat` | 聊天生成的演示卡，使用固定数据。样例原文保存在独立页面内。未连服务，未据此判定 MCP 直接显示 |
| Codex CLI 0.177.4 的 `app-server` | 临时只读会话发现提案、状态及只读卡片工具。读取 `ui://baton/draft-card-v1.html`，类型 `text/html;profile=mcp-app`。显式调用创建草稿，按原输入查回，再按回执读取卡片，版本不符时拒绝 | 真实客户端、stdio 桥、回环服务和 SQLite，使用临时凭据与样例项目。程序指定工具，未启动模型回合 |
| 聊天端生成 | Chrome 158.0.8127.108 在 375 px 下用同一份 Codex 返回的 `structuredContent` 生成卡片，逐项勾选、收起再展开仍为 3/3。点击「在 Web 核对」，已登录的隔离 Web 打开相同完整地址，显示相同三条条件 | 实际网页和真实本机回执。页面打开前后任务记录逐字段一致，仍为一条 DRAFT。授权、执行尝试、入队记录均为 0 |
| MCP Apps 直接展示 | Chrome 中用受控父页面向沙箱发送初始化、工具输入和结果，深色模式下可勾选，收到另一项目的结果后隐藏原卡并清除条目 | 验证静态资源与模拟宿主通信。Codex 读到了资源，未观察到桌面自动挂载 |
| 当前 Codex 桌面连接 | 原有 Baton 工具清单缺少 `baton_task_status` 和 `baton_draft_card`，只读 `projects_list` 返回 `invalid credential` | 当前连接受阻。未替换用户凭据、更新全局配置或启动用户库，未对真实项目写草稿 |

## 正常操作与失败处理

1. 用户可在「导入讨论 → 在 Agent 里推送」复制中英文提示。已有草稿只需要求“展示这份 Baton 草稿的核对清单，不要启动”。结果不明时先用原项目、`source=proposal` 和原 `inputId` 查询。保留链接、项目和短号，不按短号猜任务。
2. 只有当前 DRAFT 回执可提供 `projectId`、`taskId` 和 `revision` 给 [baton_draft_card](../../../apps/server/src/cli/mcp.ts)。项目级用户、任务权限、可用项目、状态和版本均由服务重新检查。修复草稿不在本次范围内。工具不接受勾选或启动参数。服务不附带原始讨论、路径清单和授权信息。
3. 支持 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) 的宿主可按工具元数据读取无任务内容的[模板](../../../apps/server/resources/draft-card.html)。聊天端自行生成时，只把获准返回的 `structuredContent` 通过标准输入交给 [本地渲染器](../../../apps/server/src/cli/draft-card.ts) `node apps/server/dist/cli/draft-card.js`，标准输出为可内嵌片段。渲染器只做格式与地址校验，权限判断在读取时完成。不要用猜测的正文重建草稿。
4. 收起保留勾选，复用宿主保存的状态时须匹配项目、完整任务号和修订。新版用此版本的 `AC-1` 等序号，重复文本可独立核对。跨会话恢复取决于宿主。已显示卡片为当时快照，变更后须重新读取，Web 打开时再次核对。勾选不回写任务、验收或启动决定。

## 定向检查

环境为 Node 24.15.0、TypeScript 5.9.3、Playwright Core 1.65.1、Vitest 5.1.1。临时数据在 `work/p0/`。未调用真实模型，未重跑全量 `npm run check` 或 `npm test`。本机批次目录 `work/p0/card-L7sCFh7H`，下表保留日志的 SHA-256 前 16 位，不提交原始日志和凭据。

| 批次 | 退出码 | 结果 | 摘要 |
| --- | ---: | --- | --- |
| cardBuild | 0 | `npm run build` 完成。PostCSS 的 from 选项和大包体积警告仍在 | `d0176e8f6a652adb` |
| cardCompile | 0 | 服务端与测试编译到独立目录，保留 T 产物 | `ce12cdcbcfc753a2` |
| cardTest1 | 1 | Node 3/5。分层检查、原回执两项通过。新增两项失败，取消用例缺开发者配置，Chrome 在空白父页嵌入沙箱时触发 has_site_ 断言 | `ef4ad54b3890cf7f` |
| cardTest2 | 2 | 补工作流后，模拟驱动缺 job，TS2741，未进入测试 | `49d04725c80383b3` |
| cardTest3 | 0 | 使用无作业的模拟驱动和浏览器拦截的本地父页，重新编译后仅复测新增两项，2/2、0 跳过 | `37bc7aba6c364ba5` |
| live1 | 0 | 首次 Codex 显式调用，隔离草稿 A8C4，取回三项并拒绝错误版本 | `9e7ba043ce916e6d` |
| probe1 | 0 | 独立隔离草稿 1CD7，增加实际点击、Web 同版核对及前后任务比较 | `628c39c9cdf9b6c0` |
| testPrompt | 0 | 更新复制提示后，导入对话 2/2，随后 `npm run build:web` 成功 | `32bf811122afea1f` |

[服务端与 Chrome 用例](../../../apps/server/tests/unit/mcp-draft-card.test.ts)还覆盖无权读取、短号冒充定位、修改后旧版本、取消后读取、伪造地址、文本注入、重复条件、键盘撤销、320 px 布局、项目及版本隔离。改动代码的 Prettier 检查及 `git diff --check` 通过。

### 复现命令

在仓库根、已安装依赖的环境中运行。最后一行是[独立探针](../../../tools/probe-draft-card.mjs)，需本机 Codex CLI 和 Chrome，可通过 `BATON_CHROME` 指定浏览器。仅启动本次隔离服务与临时 Codex 会话，退出时清理该次临时目录。

```sh
npm run build
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir apps/server/build/card
node --test --test-concurrency=1 apps/server/build/card/tests/unit/{mcp-draft-card,mcp-draft-handoff,layers}.test.js
npm run test -w @baton/web -- src/ImportDiscussionDialog.test.tsx
node tools/probe-draft-card.mjs
```

**待验证**　桌面连接具备当前项目的有效凭据并展示新版工具后，对已有隔离草稿发出只读请求。分开记下模型实际选择的工具、是否由宿主加载 MCP 界面、是否另行由聊天端生成、同版勾选回传及点击 Web 后的实际任务。只出现链接时按文字回退记录。
