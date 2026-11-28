# P2 原生执行、候选和上下文

P2 将真实 Agent 接入 P1 的持久化内核。当前入口是本地 CLI/TypeScript API；独立审查与自动修复调度属于 P3。验收结论见 [REPORT.md](report.md)。

## 环境与复现

在 `/Users/river/Documents/Tiko` 运行。要求本机 macOS、Git、Node 24.15.0，以及已安装 psutil 7.2.2 的 `work/p0/venv/bin/python`。安装与原生登录沿用 [P0 工具说明](../../../packages/harness/SETUP.md)，不会安装或升级全局 Agent。当前入口依赖项目根目录 cwd；`TIKO_PYTHON` 可指定监管器 Python。

```sh
export PATH=/Users/river/.nvm/versions/node/v24.15.0/bin:$PATH
npm ci --ignore-scripts
npm run check
npm test
```

`npm test` 使用 fake driver、可控 ACP 服务和临时仓库，不调用模型。真实验收另行运行，会使用已有原生登录并消耗模型额度：

```sh
npm run test:p2:live
node build/tests/live/native-cancel.js
```

真实脚本固定本机路径与版本；其他机器先修改脚本或注册对应集成，不应把本机结果推广到其他版本。运行原始数据保存在被 Git 忽略的 `work/p2/`；不要上传其中的原生会话、配置或控制数据库。

## 运行结构

```mermaid
flowchart LR
  CLI[本地 CLI / 可信 API] --> CORE[Core + control.sqlite]
  CORE --> EFFECT[持久化 Effect]
  EFFECT --> NATIVE[NativeDriver + native.sqlite]
  NATIVE --> WORKER[独立 Python supervisor]
  WORKER --> AGENT[Codex / Claude / DSH / ACP]
  AGENT --> WT[隔离 worktree]
  WORKER --> STOP[归属进程停止证据]
  STOP --> CANDIDATE[Git tree + 候选归档]
  CANDIDATE --> CHECK[独立 CheckRun]
  CORE --> CONTEXT[ContextSnapshot / 交接包]
  CHECK --> CONTEXT
```

| 模块 | 当前责任 |
| --- | --- |
| `src/agents/registry.ts` | 集成配置、启动指纹、能力观察、基于实测证据的角色门禁 |
| `src/domain/file-hash.ts`、`src/agents/warm.ts` | 指纹中文件内容摘要的缓存与启动预热。缓存键为设备号、inode、大小、修改时间与变更时间（纳秒），任一变化即重算；变更时间无法由用户态程序设置，所以大小相同且还原了修改时间的替换也会被识别。读取前后身份不一致时不缓存；缓存只在进程内，重启后重算。保护范围与决策 0007 一致：不防御具有 root 权限或能改系统时钟的进程 |
| `src/agents/native-driver.ts` | 独立持久化执行队列、幂等身份、回执查询与停止对账 |
| `harness/runtime/worker.py` | 有界原生 I/O、优先取消、独立进程监管、结果与实际模型记录 |
| `src/workspace/workspace.ts`、`harness/runtime/check.py` | worktree、停写后冻结、归档哈希、受限独立检查、完整日志 |
| `src/knowledge/context.ts` | 事实恢复、过期检测、项目知识、角色过滤、分页与交接 |
| `src/cli/native.ts` | 每次有界操作的本地入口 |

控制库从 schema v1 自动加表至 v2，原 P1 事实保留。单实例控制锁和工作区所有权仍由同一控制库管理。执行库属于同一状态目录，重启时必须保留它；查询不到原运行时返回 unknown，不能授权第二个写入者。

supervisor 与 CLI 分离，控制器退出或 SIGKILL 不会自动终止监管器。它独立运行任务并记录清理结果；`step` 在重新打开控制库后读取结果并推进事实。若 supervisor 自身死亡且不能证明子进程停写，保持 unknown，不因 PID 消失而释放所有权。每次原生执行最长 180 秒；原生中断最多等待 5 秒，再执行归属进程清理。这是当前有界验证配置。

## 注册用户工具

将配置放入本地文件，例如 `work/p2/custom-acp.json`：

```json
{
  "id": "my-agent",
  "kind": "acp",
  "command": ["/absolute/path/to/agent", "--acp"],
  "version": "1.0.0",
  "environment": "minimal",
  "envRefs": ["EXAMPLE_API_KEY"],
  "declared": ["execute", "stop", "workspace_write"]
}
```

```sh
npm run native -- work/p2/local register work/p2/custom-acp.json
```

配置只保存环境变量名称，不保存密钥值。通用 ACP 使用 stdio JSON-RPC、initialize/session/new/session/prompt/session/cancel；声明兼容不保证已验证。`minimal` 提供最小环境及 macOS 写保护；特殊 `dsh` 环境沿用 P0 已验证的 DSH 配置与原生写保护。内置 kind 为 codex/claude/dsh，command 只能包含一个绝对可执行路径，environment 为 builtin。

注册后 developer 默认关闭。显式 `probe-launch` 允许可信本地操作者在授权的隔离工作区进行验证；真实运行成功、确认停写、候选冻结且独立检查通过后，调用 `certify` 才启用 developer。文件路径、参数、版本、环境引用、可执行文件和监管器指纹变化会使原有观察失效；排队后配置变化也拒绝启动。readonly/review_contract 声明不能启用 reviewer，P3 契约通过前保持关闭。

## 执行一个任务

先在独立 Git worktree 中准备任务，避免直接让 Agent 修改原项目 checkout。可以通过 `Workspaces.create(repo, destination)` 创建，也可用标准 `git worktree add --detach <destination> HEAD`。

`policy.json` 与 `task.json` 格式沿用 [P1](../p1/README.md)。工作区必须存在、位于当前授权内。原生任务示例：

```json
{
  "projectId": "demo",
  "goal": "修复 calc.py 的 add 函数",
  "scope": "只修改 calc.py，不提交 Git",
  "acceptance": ["add(2,3) == 5", "add(-2,1) == -1"],
  "workspace": "/absolute/path/to/disposable-worktree"
}
```

```sh
npm run native -- work/p2/local my-agent policy work/p2/policy.json
npm run native -- work/p2/local my-agent create work/p2/task.json
npm run native -- work/p2/local my-agent queue TASK_ID
npm run native -- work/p2/local my-agent probe-launch TASK_ID
npm run native -- work/p2/local my-agent step
npm run native -- work/p2/local my-agent show TASK_ID
```

后续调用 `step` 对账；它每次最多派发一个 Effect，无常驻调度循环。返回 `dispatched:false` 只表示本次没有派发。排队时的上下文与集成配置已经持久化，不依赖上一条 CLI 的内存。正式任务用 `launch` 替换 `probe-launch`，要求该集成已有当前指纹下的通过证据。

执行结束后冻结并独立检查，`check.json` 是可信操作者提供的 argv 数组，例如 `["/usr/local/bin/python3","-B","-c","from calc import add; assert add(2,3)==5"]`：

```sh
npm run native -- work/p2/local my-agent freeze TASK_ID
npm run native -- work/p2/local my-agent check CANDIDATE_ID work/p2/check.json
npm run native -- work/p2/local my-agent certify RUN_ID CANDIDATE_ID CHECK_ID
npm run native -- work/p2/local my-agent log TASK_ID CHECK_ID stdout 0
```

freeze 使用独立临时 Git index 生成 tree 与只读 tar，不提交开发者代码，也不改原 index。check 在候选解包副本运行，工作区后续变化不会改变该次检查的代码。检查命令以 argv 启动，候选目录禁止写入，临时目录可写。每次默认 20 秒，输出超过 1 MiB 触发终止，轮询存在少量超量窗口。日志保存完整捕获内容、哈希和短尾部；`log` 返回 next 游标。

检查通过不代表 Task DONE。P3 尚未提供独立 Review/Finding 证据，因此本阶段不会自动批准交付、合并或发布。

## 输入、取消与交接

```sh
npm run native -- work/p2/local my-agent input TASK_ID cli UNIQUE_INPUT_ID '补充要求'
npm run native -- work/p2/local my-agent step
npm run native -- work/p2/local my-agent cancel TASK_ID
npm run native -- work/p2/local my-agent step
```

取消请求持久化后需 step 派发；停止确认以前保持写入权。输入队列的 received 不是模型 consumed。若原生消费证据不足，保留 unknown；通过可信 Core.reconcileDelivery API 在旧执行停止后附证据对账，不能随意重发或伪造消费确认。

计划交接用 `pause TASK_ID`，调用 step 并等待旧执行停写，然后 `handoff TASK_ID` 输出新快照与交接包；`revise TASK_ID '新目标'` 增加需求版本。换集成后 `queue TASK_ID`、`launch TASK_ID` 创建新 Attempt 和原生 Session，当前 launch 自动从同一任务事实重建上下文。新工具必须在同一控制库和执行库中工作，才能核验全部旧 run。原生历史会话恢复尚未接入 P2，当前统一使用新 Session。

## 项目知识与上下文

```sh
npm run native -- work/p2/local my-agent memory-import TASK_ID rules.md work/p2/memory-options.json
npm run native -- work/p2/local my-agent memory-search TASK_ID 'architecture'
npm run native -- work/p2/local my-agent memory-deprecate TASK_ID MEMORY_ID
npm run native -- work/p2/local my-agent memory-reindex
npm run native -- work/p2/local my-agent context TASK_ID
npm run native -- work/p2/local my-agent page TASK_ID SNAPSHOT_ID 0
```

`memory-options.json` 示例为 `{"roles":["coordinator","developer"],"kind":"architecture","dependency":"src/module.ts"}`。导入文件及依赖限定在任务的 canonical workspace 内；导入根必须匹配该工作区。文件或依赖哈希变化、废弃状态、项目/角色不符会从默认查询剔除。P2 使用字面文本/路径检索；FTS5 仅为可重建的派生索引，还未作为排序查询引擎，没有向量服务。

可选结构化 `rule:{"key":"goal","value":"..."}` 支持 goal/scope/acceptance 与当前契约的明确冲突检测：记录冲突并省略该知识。普通自然语言的语义冲突不自动判定；所有知识都标为低优先级数据，不授予权限。当前 active/deprecated/proposed 是最小状态集，经验验证与替代链留给 P3。

上下文首先保存完整契约、当前授权、输入、阻断问题、检查和来源，再使用独立预算选择知识。默认事实每页 12,000 字符、知识预算 8,000 字符，单位是字符而非模型 token。分页需按顺序拼接，任一事实/授权/候选/输入游标或有效知识变化后旧页拒绝继续使用，需重新 context。当前本地启动器完整拼接所有页；大规模模型上下文分步读取与 token 预算尚待后续接入。

这些 API 面向可信本地操作者；外部身份认证、MCP 服务与 UI 属于 P4，不能把传入 projectId/role 本身当作远程授权凭证。
