# P4 统一工作台

P4 将 Web、CLI、MCP 接到同一个本地服务，复用 P1–P3 的状态机和最终门禁。数据库升级到 schema v4；历史任务与验收事实保留。运行环境为 Node 24.15.x、现有 P0 Python supervisor 环境。

## 启动

在项目根目录执行 `npm run build`。先使用 P2 注册并验证集成，P3 验证 reviewer；P4 不把配置声明当作能力认证。已有状态目录可以迁移，但应先停止旧 controller 并自行备份。一个目录只能运行一个 controller。

本地配置示例（所有路径改为实际绝对路径）：

```json
{
  "projects": [{
    "id": "demo", "name": "我的项目", "repo": "/absolute/repository",
    "workflow": {
      "developer": "codex", "reviewers": ["claude"],
      "humanRequired": false,
      "checks": [{"id": "tests", "argv": ["/absolute/python3", "-m", "unittest"], "timeoutMs": 30000}]
    }
  }],
  "principals": [{"id": "owner", "role": "owner", "projects": ["demo"]}],
  "externalTools": []
}
```

```sh
npm run ui -- init /absolute/state /absolute/config.json
npm run serve -- /absolute/state 0
```

日常入口（2026-11-21）：初始化后用 `npm run tiko -- open --state /absolute/state` 启动后台服务并在浏览器中打开已登录的「今天」；`tiko start`、`status`、`stop`、`logs`、`doctor` 见根目录 README「日常使用」。一次性登录链接 60 秒有效、只能用一次，加 `--print-url` 只打印链接。不指定端口时默认 127.0.0.1:4870，被占用时改用随机端口，实际地址写入状态目录的 `service.json`。下方 `npm run serve` 与 `npm run ui -- open` 保留为开发入口。

`init` 只输出身份和令牌文件路径。令牌正文位于 `state/tokens/<id>.token`，权限 0600；`auth.json` 保存哈希与作用域。打开服务输出的 `http://127.0.0.1:<port>`，在本机输入令牌登录。不要把令牌粘贴到聊天、日志或提交到仓库。Web Cookie 为 HttpOnly / SameSite=Strict；退出立即撤销 Cookie 会话。服务仅监听回环地址，校验 Host 和 Origin，不用于公网部署。

服务进程独立于页面。关闭页面不会停止任务；浏览器使用持久事件游标重连。停止服务可用该进程的 SIGTERM；未停止的原生任务仍由 supervisor 管理，重启同一目录后对账。尚未安装开机启动项，退出整个服务并不会继续推进后续阶段。

## CLI 与 MCP

```sh
npm run ui -- call http://127.0.0.1:PORT /absolute/state/tokens/owner.token projects_list
npm run ui -- call http://127.0.0.1:PORT /absolute/state/tokens/owner.token tasks_submit /absolute/request.json
npm run mcp -- http://127.0.0.1:PORT /absolute/state/tokens/coordinator.token
```

请求文件例：

```json
{"projectId":"demo","inputId":"my-request-001","goal":"修复指定模块","scope":"src/module.ts","acceptance":["保留公开接口","指定检查通过"],"start":true}
```

`inputId` 在身份与项目内去重；同 ID 不同内容会拒绝。MCP 客户端配置请直接启动 `node /absolute/Tiko/dist/cli/mcp.js URL TOKEN_FILE`，工作目录为 Tiko 根目录，避免 npm 的额外 stdout 干扰 JSON-RPC。

实现固定版本 **2025-11-25 stdio MCP**，支持 initialize、ping、tools/list、tools/call。依据官方 [transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 与 [tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。内部 HTTP `/api` 不是公开的 Streamable HTTP MCP，也未实现远程 OAuth。

协调者工具包含 tasks_submit/list/get/events/cancel/answer、messages_send/list/route、context_bind/get、memory_search/get/propose 和 external_tools_list/call。工具清单与输入 JSON Schema 来自实际身份。owner 管理操作 memory_change、tasks_approve、tasks_define 等只在本地 Web/API/CLI 暴露。执行者令牌必须绑定项目和 taskIds；不能通过参数伪装角色、扩大项目范围或直接改写 DONE、授权、记忆激活状态。

## 消息与记忆

消息显式任务、已绑定当前上下文、已绑定消息引用必须一致；没有依据或发生冲突则保存到待归属列表，由用户明确选择。不会按语义相似度猜测。终态任务的新消息创建关联 DRAFT；需要重新定义范围与验收后启动，不重新打开旧 DONE。

知识管理提供来源、角色范围、状态、正文及查询。检索先过滤项目、角色、状态、来源哈希，再做 FTS/逐词精确匹配。无命中返回空数组。Agent 只能提交 proposed 条目，不能自我激活。已验证经验保留 P3 证据门禁；人工修改经验重新回到 proposed。

纠正、弃用、删除进入持久 `memory_jobs`：停止项目内受影响执行，等待停写证据，清理项目上下文快照、launch context 和原生执行账本中的 prompt/answer，更新正文与索引。停止证据未知时保持 pending，阻止该项目继续调度。新执行使用新会话。删除原仓库导入条目不删除原代码；删除 Tiko 管理的笔记会移除其源文件。

删除不承诺清除原生工具或供应商历史、生成代码、备份、独立历史证据中的引用以及磁盘物理残留；界面持续显示此边界。业务证据不会伪造或自动抹除。当前为保守的项目级失效，可能暂停没有使用该条目的同项目任务。

## 用户添加外部工具

在本地 `init` 配置 `externalTools`：

```json
[{"id":"docs","projectId":"demo","roles":["coordinator"],"command":["/absolute/tool-server"],"tools":["search_docs"],"timeoutMs":10000}]
```

只有匹配项目、角色、工具名的调用才启动进程；工具需通过 MCP tools/list 声明。每次调用使用独立进程、总超时、输出限制和进程树清理。凭据仅使用本地环境变量引用 `envRefs`，不从知识文本推导权限。不支持远程 MCP 服务，也不会自动把这些工具注入所有原生 harness；需要协调者或明确配置的 MCP 客户端通过 Tiko gateway 调用。角色白名单控制的是调用许可，不是任意第三方命令的操作系统沙箱。

## 验证与限制

`npm test` 执行历史回归和 P4 测试；`npm run check` 检查类型与格式。真实验收与界面截图见 [REPORT.md](report.md)。后台检查命令及外部工具当前采用有界同步执行，期间 API 响应可能短暂延迟；并发吞吐、自动开机驻留、动态图形化集成配置及公网认证不属于本阶段。
