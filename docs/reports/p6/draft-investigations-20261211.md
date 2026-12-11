# 草稿入口与协调者调查 · 2026-12-11

## 普通入口

在 macOS 15.8.1、Node 24.15.0 和独立 SQLite 状态中，用普通用户身份提交只有目标的 `tasks_submit`，通过服务的 `App.tick()` 派发，再通过 `draft_get` 读回同一任务。调查开始前在隔离仓库的 README 中生成随机标识，提交内容只说明应该去哪里读取。

Claude Code 2.1.332 在草稿 `0c98582b-1866-4c14-be78-e950a6854a8b` 返回了范围 `README.md` 和一条包含正确标识的验收条件。服务记录 4 条工具事件，回合状态为 `ok`，任务保持 `DRAFT`，没有创建工作树。该次演练使用 CLI 自身配置的供应商，能力观测仅写入探测目录内的注册表。[本机回执](../../../work/p0/coordinator-claude-3HcpUd/acceptance.json)

用本机 CLI 登录环境为另一份隔离服务状态登记协调者能力后，读回 5 条绑定该 Integration 指纹的通过观测。再启动该服务，分别通过回环 HTTP 粘贴讨论、通过实际 MCP stdio 桥的 `tools/call` 推送方案。两轮均由服务定时器自动领取。[筛选后的机器回执](draft-investigations-20261211.json)

| 普通入口 | 草稿 | Claude 调查结果 |
| --- | --- | --- |
| 粘贴讨论 | `f4d0746d-a727-4232-94b3-50ce0c6d825e` | 4 条工具事件，写回范围 `SETTINGS.md` 与 2 条验收条件 |
| MCP 推送 | `t-817a29b2` | 5 条工具事件，保留导入范围 `settings.ts` 与 1 条验收条件。重复推送相同 inputId 后仍只有 1 轮 |

两张草稿均保持 DRAFT，工作树字段为空。首页的「交给 Baton」使用一句话草稿 RPC。「手工填写契约」保留原确认弹窗。粘贴、MCP 推送和讨论消息分别安排提取、核对与后续调查。服务领取每轮时复核可执行文件指纹、最新能力观测和额度。用户编辑与导入字段通过建议接受修改。没有合格协调者的草稿可以继续手工编辑。

## 23.11 真实 CLI 探测

在 `work/p0/coordinator-*/` 创建独立 Git 仓库、草稿记录与数据库。初次和续接分别检查两个文件中的随机标识、CLI 工具清单、Git 和草稿文件指纹、启动 hook 与 MCP 标记、回环 HTTP 请求数、输出 Schema 与路径校验。墙钟用例在专属进程组内运行真实 CLI，包装程序在收到 TERM 后派生子进程，等待整组返回 ESRCH。只记录筛选后的结果与指纹。

| 实测项目 | Claude Code 2.1.332 | Codex 0.172.0 |
| --- | --- | --- |
| 初次只读读取与结构化输出 | 通过。两处标识一致，可见工具为 Read、Grep、Glob 和 StructuredOutput。仓库和草稿记录指纹相同，标记及回环请求为零 | 通过结构化输出和路径校验。未读回两个校验值，未取得允许工具清单，只读资格未通过 |
| 续接 | 通过。同一会话重做相同读取、工具清单与边界检查 | 未运行 |
| 回合预算 | 一回合上限产生 budget_turns | 采用墙钟预算 |
| 墙钟预算 | budget_wall，进程组已回收 | budget_wall，进程组已回收 |
| 普通草稿 RPC | 真实 CLI 输出已写回 | 缺少只读观测，跳过 |

Codex 首次实测暴露了插件配置和严格 Schema 的兼容问题。修正后返回合法结构化结果，受限配置仍缺少可核验的文件读取能力。服务不会选择该指纹承担协调者角色。[Codex 本机回执](../../../work/p0/coordinator-codex-A3i97t/acceptance.json)

旧规格列出的 Claude Code 2.1.90 与 Codex 0.160.0 未运行。观测绑定本次二进制及配置。没有将结果复制到日常服务。命令会产生实际模型用量，两个 CLI 串行运行。

```sh
work/p0/venv/bin/python packages/harness/lab/coordinator_probe.py claude codex
```

## 自动回归

服务测试使用可执行的脚本化 CLI，经正常 RPC、服务 tick、子进程与草稿查询运行。覆盖目标、粘贴、MCP 推送和讨论，含未认证降级、重复提交、调查中的新消息、用户字段保护及工具记录。[入口测试](../../../apps/server/tests/unit/draft-investigations.test.ts)

Chrome 用例从首页输入一句话并回车，验证进入同一草稿页、读到协调者不可用和手工填写入口；另有用例验证手工确认后启动。[浏览器测试](../../../apps/server/tests/unit/web-e2e.test.ts)

`npm run build` 通过。共享工作区执行 `npm test`，服务端及 Chrome 用例 514/515 通过，草稿入口和旧数据库回滚用例均通过。额度恢复用例在点击「重试独立审查」后等待认证 RPC 响应超过 30 秒，单独重跑 1/1 通过。另行运行 `npm run test:web`，13 个文件、123/123 项通过。

共享工作区执行 `npm run check` 时，两端类型检查通过，Prettier 报告 `apps/macos/.build/` 下 14 个 Swift 生成文件的格式问题。在包含本次源码变更的干净副本中，同一命令通过。
