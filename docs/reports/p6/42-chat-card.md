# 屏 01 · 对话草稿卡的接入与核验

2026-12-15 · R37.6 · [屏 01 交互样例](../../prototypes/v3-01-chat.html) · [v3 原图](../../prototypes/v3/README.md) · [设计](../../internals/specs/coordinator-command-center/design.md#422-入口与返回--r37)

本地分支 `codex/draft-chat-card`，产品、样例和用例提交 `29a2abe306e9c275c7e94a4c3eb707dddeffdc63`。从 `3aaf732` 分出。[42 T 首次结果与复测](42-verification/t-i7.3.md)保持原版本，验证目录树 `3ea72472c827ce88648b597656faa99de77089c8` 和 v3 的 96 张原图目录树 `274b1253c98904e601826cb1d8f6cce86c69c6da` 均未变化。本次不签收 42.2 或 42.8，不进入 L、F。

**结论**　接通 42 控制台后，一条新的 Codex 桌面聊天按自然语言请求选用了两个只读工具。用户确认聊天中已出现可直接展开、勾选的卡片。Web 打开了同一版草稿。聊天端能否收到本次勾选状态仍待核实。

## 按入口区分证据

| 入口 | 观察到的结果 | 证据范围 |
| --- | --- | --- |
| 原对话中的交互样例 | 据侧聊交接，用户展开并勾选 3 项，聊天收到 `replay`、`switch`、`repeat` | 聊天生成的演示卡，使用固定数据。样例原文保存在独立页面内。未连服务，未据此判定 MCP 直接显示 |
| Codex CLI 0.177.4 的 `app-server` | 临时只读会话发现提案、状态及只读卡片工具。读取 `ui://baton/draft-card-v1.html`，类型 `text/html;profile=mcp-app`。显式调用创建草稿，按原输入查回，再按回执读取卡片，版本不符时拒绝 | 真实客户端、stdio 桥、回环服务和 SQLite，使用临时凭据与样例项目。程序指定工具，未启动模型回合 |
| 聊天端生成 | Chrome 158.0.8127.108 在 375 px 下用同一份 Codex 返回的 `structuredContent` 生成卡片，逐项勾选、收起再展开仍为 3/3。点击「在 Web 核对」，已登录的隔离 Web 打开相同完整地址，显示相同三条条件 | 实际网页和真实本机回执。页面打开前后任务记录逐字段一致，仍为一条 DRAFT。授权、执行尝试、入队记录均为 0 |
| MCP Apps 模拟宿主 | Chrome 中用受控父页面向沙箱发送初始化、工具输入和结果，深色模式下可勾选，收到另一项目的结果后隐藏原卡并清除条目 | 覆盖静态资源与模拟宿主通信 |
| Codex 原聊天 | 原有 Baton 工具清单缺少 `baton_task_status` 和 `baton_draft_card`，只读 `projects_list` 返回 `invalid credential` | 修复项目配置后，原聊天在本轮复查时仍持有旧连接 |
| Codex 新聊天 | 自动调用状态与卡片工具，用户确认可原地展开和勾选 | 见下方实测。保留文字清单、短号和 Web 入口 |

## 42 控制台与桌面新聊天

2026-12-15，macOS，Codex 桌面 `com.openai.codex` 26.1209.41427（40556），产品提交 `29a2abe`。本次获准启用一个项目、重启当前空闲实例和新建一条测试聊天，限一轮模型请求。

1. **连接**　原配置指向旧库的凭据，4870 端口实际由 `work/42/console` 提供服务。经 Web 只启用 Baton，使用内置签发函数为该项目签发单项目 MCP 用户凭据，重启同一实例，更新项目级配置中的文件引用。未启动旧库、改全局配置、认证角色或信任策略。
2. **准备**　Codex CLI 0.177.4 的临时会话按仓库配置发现工具和资源。确认原输入无记录后，仅提案一次，保存验证草稿 `#9A35`，共三项。按原输入查回，再读取卡片，项目、任务、修订与回执一致。此步没有模型回合。
3. **触发与展示**　新聊天只给出项目、完整任务号、短号和只读展示要求，未指定工具名或修订。会话记录显示依次完成 `baton_task_status` 和 `baton_draft_card`，第二次调用使用服务返回的修订（前九位 `d18415701`）。最终文字另含三项清单与完整链接，没有生成 Visualize 片段。用户在该聊天亲自确认卡片可就地展开和勾选。未采集客户端握手或界面内部事件。
4. **Web 与写入边界**　在已连接的内置浏览器打开聊天返回的完整链接，核对地址、标题和三项条件全部一致。打开前后任务记录摘要相同（SHA-256 前 16 位 `1502d95c1da51fbe`）。独立查回 `handoff.state` 仍为 `DRAFT`，该实例共一份草稿，授权、执行尝试和入队均为 0。未重新运行全量测试。

复查脚本首次误读状态查询的顶层 `status`，断言失败。按接口改读 `handoff.state` 后复查通过。未改产品代码。

本轮只核对这一版草稿和一次明确要求展示卡片的请求。未验证普通提案后是否自行弹卡、实际宿主的撤销与折叠恢复、勾选回传、旧版处置或其他客户端。

## 正常操作与失败处理

1. 用户可在「导入讨论 → 在 Agent 里推送」复制中英文提示。已有草稿只需要求“展示这份 Baton 草稿的核对清单，不要启动”。结果不明时先用原项目、`source=proposal` 和原 `inputId` 查询。保留链接、项目和短号，不按短号猜任务。
2. 只有当前 DRAFT 回执可提供 `projectId`、`taskId` 和 `revision` 给 [baton_draft_card](../../../apps/server/src/cli/mcp.ts)。项目级用户、任务权限、可用项目、状态和版本均由服务重新检查。修复草稿不在本次范围内。工具不接受勾选或启动参数。服务不附带原始讨论、路径清单和授权信息。
3. 支持 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) 的宿主可按工具元数据读取无任务内容的[模板](../../../apps/server/resources/draft-card.html)。聊天端自行生成时，只把获准返回的 `structuredContent` 通过标准输入交给 [本地渲染器](../../../apps/server/src/cli/draft-card.ts) `node apps/server/dist/cli/draft-card.js`，标准输出为可内嵌片段。渲染器只做格式与地址校验，权限判断在读取时完成。不要用猜测的正文重建草稿。
4. 收起保留勾选，复用宿主保存的状态时须匹配项目、完整任务号和修订。新版用此版本的 `AC-1` 等序号，重复文本可独立核对。跨会话恢复取决于宿主。已显示卡片为当时快照，变更后须重新读取，Web 打开时再次核对。勾选不回写任务、验收或启动决定。

## 原隔离批次的定向检查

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

后续验证按[分客户端记录](42-chat-clients.md)区分宿主、聊天生成和文字回退。
