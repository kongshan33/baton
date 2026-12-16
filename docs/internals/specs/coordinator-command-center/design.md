# Design Document：协调器驱动的任务指挥台

**新提案**　[任务 42 · 入口、待办与快照](#design-42) · [需求](requirements.md#requirements-42) · [执行清单](tasks.md#task-42)

## Overview

本设计在 P0～P4 已验证的代码上增量实现 requirements.md 的 25 条需求，不重写控制内核。依据：`docs/internals/` 下 architecture.md、product-spec.md、design-system.md、competitive.md（含 D-01=A、D-02=A、权限渠道、审查指标与保留期限）、reports/p5/report.md，以及 `apps/server/src/` 与 `apps/server/tests/` 的当前实现（schema v4；P4 报告记录 74 项自动测试通过）。

### 标注约定

| 标注 | 含义 |
| --- | --- |
| **[已验证]** | 当前代码已实现，且有 P0～P4 测试或真实运行证据 |
| **[部分]** | 当前代码有基础，但与需求不一致或 P5 未通过 |
| **[新增]** | 本设计新增，尚未实现，也未验证 |
| **[待实测]** | 依赖 harness 协议声明，必须在 `work/p0` 隔离仓库实测后才能启用 |

### 主要设计决策

| 编号 | 决策 | 理由 |
| --- | --- | --- |
| DD-1 | 调用身份拆成两个独立属性：**identity**（user、coordinator、developer、reviewer、qa_author）与 **channel**（command_center、cli、mcp、telegram、agent）。两者都在签发凭据时固定，服务端只从凭据解析 | 现状 CLI 与 MCP bridge 走同一个 `/api` 与同一种 Bearer，服务端无法区分渠道（见“身份与权限渠道”） |
| DD-2 | 业务与高风险操作只在 `App.dispatch` 入口经过一次 `Permissions.requireHighRisk()` 检查，操作清单是一张静态表，且自 v0.8 起**只接受 `identity = user` 且 `channel = command_center`**（决策 0022）；本机 CLI 仅保留服务运维（`open/start/stop/status/logs/doctor/serve`）与不依赖守护进程的只读验签 `baton verify <commit>` | 单点检查，收窄终端误操作与双端重复维护面；服务生命周期（`/stop`、`/exchange`）仍允许本机服务凭据 |
| DD-3 | 审查格式纠正改为同一 Session 内追加一轮（最多 2 次），只有原 Session 不可用时才发给同一 Integration 的新 Session（new_session_fallback），两种路径合计不超过 2 次；与基础设施重试预算分开计数 | 现状只允许 1 次纠正，且每次纠正都新启一个审查 run（见“审查编排”）；O-1 已决定 |
| DD-4 | 验收条件使用服务端分配的短 ID（`AC-1`…），审查报告只回填短 ID | 现状把整句验收文本当 ID，要求审查者逐字回填，这是 invalid 的主要诱因之一 |
| DD-5 | Clopper-Pearson 用自写的正则化不完全 Beta（Lentz 连分式）加二分求分位数，不引入统计库 | 只需 ~60 行，便于做性质测试 |
| DD-6 | 门禁、路由、范围重叠、交接包、汇报卡、CP 区间写成纯函数，事务外壳负责读写 | 纯函数可做性质测试；事务外壳沿用 `Store.tx` |
| DD-7 | 迁移按 `PRAGMA user_version` 逐级执行：v5 属于 P5，v6 属于 P6.1，v7 属于 v0.8（M-A/M-B）；迁移前先 `VACUUM INTO` 备份 | 现状 `Store` 遇到高版本直接拒绝，逐级迁移可安全演进 |
| DD-8 | 目标分支只由 Merge_Queue 用 `git update-ref <ref> <new> <expected-old>` 写入 | 比较并交换语义直接满足 R10.8、R10.11、R18.13 |
| DD-9 | 审查独立性默认要求 `L2`（异 harness 且未写过该候选），在已认证 Claude Code 与 DSH 基础上，**优先补齐内置 Codex 与经 ACP 接入的 Antigravity 的开发及只读审查认证**（决策 0023、0024），以同时提供 `L3`（异模型族）候选 | 仅靠 Claude Code 与 DSH（均路由至 DeepSeek）无法构成异模型族 L3，且单点故障易阻塞 |
| DD-10 | 同源审查默认关闭，没有合格独立审查者时任务阻塞；只有本地最高权限渠道显式开启项目级或任务级设置后才安排同源审查。Review 用 `reviewKind ∈ {independent, same_source}` 区分，并在审查开始时快照设置值，Gate 只认快照 | O-2 已决定；不放宽独立审查定义，同源样本与独立审查度量完全分开 |
| DD-11 | 即将写入的分支（原目标分支或“合并到单独分支”选定的分支）被任一工作目录检出时，只在每个这样的工作目录都不满足工作目录阻塞条件（未提交改动、路径冲突文件、进行中的 merge/rebase/cherry-pick/revert）时写入：先 `update-ref` 比较并交换，再用 `git read-tree -m -u <old> <new>` 两树合并更新该工作目录；工作目录更新失败时用比较并交换把 ref 改回旧值。任一阻塞条件成立时进入 waiting_clean_worktree，从不 stash、reset、checkout 或 clean 用户的工作目录 | O-5、O-10 已决定；`read-tree -m -u` 在会覆盖本地修改或未跟踪文件（含已忽略文件）时整体拒绝且不改动工作目录，比 `reset --keep` 更窄；阻塞条件与需求术语表的定义一致（R10.12、R10.16） |
| DD-12 | 启动后修改契约使用持久化的待定修订（表 `contract_revisions`），顺序为“先停写、后应用”：用户确认后不立即修改契约；任务存在未取得停写确认的执行时，等取得停写确认，再在同一事务内应用修订。修改后的契约只经新 Attempt 的交接包交给 Agent | 现状 `Core.revise`（apps/server/src/core/core.ts）先把 spec_version 加 1、改写目标，再以 `stopRequested='revision'` 停止运行，顺序与 R19.6～19.7 相反；运行中输入是否被消费无法核验（R5.5），不能作为交付新契约的方式（R19.9） |
| DD-13 | 契约修订的创建、编辑、取消、重试停止与确认都只接受本地最高权限渠道；高风险检查点在“确认”（`contract_revision_confirm`） | R19.13 明确要求拒绝来自其他渠道的发起、编辑与确认；取消与重试会改变待定修订或停止流程，同样限于本地渠道，避免 MCP 调用方撤销用户的修改 |
| DD-14 | 必需检查集合按版本整体不可变存储（每次变更复制全部检查项），任务在授权时绑定版本；门禁执行记录的解析后命令（`/bin/sh -c <resolved_command>`），不执行 `npm run <脚本>` | 候选修改 package.json 中的脚本时，`npm run` 会运行未经确认与试跑的新内容，等于悄悄放宽检查（R20 用户故事）；不可变版本让“已授权任务不受之后变更影响”（R20.14）可以由数据库约束保证 |
| DD-15 | 添加、重试、移除 ACP Agent 与试跑检查都只接受本地最高权限渠道（列入 HIGH_RISK 表）；Agent 只保存环境变量名，不保存值 | 两者都会以用户权限执行命令；MCP 调用方（含 Coordinator）若能添加 Agent 或触发试跑，就能借 Baton 运行任意命令。只存变量名满足 R21.2 |
| DD-16 | 检查分两个阶段：试跑、任务 CheckRun 与 Merge_Queue 重跑都在断网的 `sandbox-exec` 配置中运行，依赖只来自按 lockfile 哈希区分、只读链接的依赖缓存；缓存缺失时立即记为 infra 失败，不联网安装。单独的 `deps_cache_build` 作业是唯一联网的步骤，经本地渠道确认后才启动，沙箱只允许写依赖缓存目录；依赖安装脚本默认关闭（`projects.allow_dependency_scripts`） | O-16 已决定。仓库命令以用户权限运行，断网把“检查期间外传数据或下载未锁定内容”从约定变为 OS 强制；与 Codex 的做法一致：本地沙箱默认关网（[Codex 沙箱](https://developers.openai.com/codex/sandbox)），云端 setup 脚本联网、agent 阶段默认离线（[Codex cloud environments](https://developers.openai.com/codex/cloud/environments)） |
| DD-17 | 项目没有已确认的检查集合，或有未处理的检查集合更新提议时，授权返回 409 `check_set_unconfirmed`，任务保持 DRAFT；Command_Center 禁用两个启动按钮，显示原因与检查设置链接。判定是一个服务端谓词 `checkSetGate`，授权事务与 `startAvailability` 共用 | O-17 已决定（R20.35、R20.36、R6.10）。授权时绑定的 check_set_version 在这两种情况下都未确定 |
| DD-18 | 多项目共用一个 Baton_Service 与一个数据库，数据按 project_id 划分。Scheduler 跨项目统一按 `(queue_key, id)` 排序，Integration 槽位按全部项目计算，`max_parallel` 与范围重叠按项目判定；MCP 凭据与执行凭据各绑定一个项目 | R23.4、R23.5、R23.9。单写入者与事务不需要拆库，跨项目汇总只是一条查询 |
| DD-19 | 导入向导是按项目持久化的状态机（`import_wizards`）。仓库路径通过校验时创建 lifecycle=importing 的项目行；第 2 步的一次“确认”同时覆盖目标分支、依赖缓存构建与试跑通过后的检查启用；慢步骤都是 `project_jobs` 中的后台作业 | R24.10、R24.17、R24.19。重启后从库恢复，不依赖前端状态 |
| DD-20 | Baton 创建的全部提交都用 `git commit-tree`，作者与提交者从仓库配置读出后以环境变量显式传入。钩子由 Baton 用 `git hook run` 在断网沙箱中调用，钩子目录按主工作目录解析为绝对路径 | 本机 git 2.39.5 上已核对：`commit-tree` 不运行钩子，也不读取 `commit.gpgSign`。由 Baton 显式调用钩子并传 `-S`，才能保证“钩子不被跳过”和“要求签名时必签”；不经过 `git commit`，也就不受 Agent 写入的 index 与提交影响 |
| DD-21 | 自动推送时先推送、后写本地目标分支；推送只快进（已确认，见 O-18） | 非快进拒绝时本地无需回退；推送成功后的本地写入总是快进；只有认证、网络等失败才按 R25.26 保留本地合并，此时本地只领先远程一串线性后代（见 20.4） |
| DD-22 | 签名经用户已有的 gpg-agent 或 ssh-agent，在无终端、`--pinentry-mode error`、`SSH_ASKPASS_REQUIRE=never` 的条件下运行；预检失败或签名失败都进入 signing_wait，按周期重试 | R25.16～25.18。Baton 不接触密钥与口令 |
| DD-23 | commit-msg 钩子失败与 pre-commit 失败分流（O-18 已决定）：pre-commit 失败或超时按修复回派交给 Agent；commit-msg 失败不交给 Agent、不记为必需检查失败、不创建该提交，等待用户“编辑提交说明”。候选冻结时任务进入 WAITING_INPUT；Merge_Queue 重放或创建压缩提交时 MergeEntry 进入 message_wait | R25.3、R25.5、R25.34～25.36。commit-msg 校验的是 Baton 生成的提交消息，Agent 修改文件无法让它通过 |
| DD-24 | 系统文件夹选择框由 Baton_Service 在本机用 `osascript` 的 `choose folder` 打开，只接受 Command_Center 的 Cookie 会话（via = command_center），本机 CLI 也不能调用；浏览器不接触文件系统 | R24.20、R24.21。Cookie 会话来自用户在本机浏览器中的操作；CLI 已有 `baton add <path>`，没有打开对话框的理由 |
| DD-25 | 最近的 Git 仓库由一次有界 BFS（3 秒、2000 个目录、不跟随符号链接）在 worker 线程中得到；只用 `readdir`、`lstat`、`stat`、`realpath` 与对 `.git/HEAD` 的一次有长度上限的读取，不启动子进程；结果只存于该导入向导会话的内存 | R24.25～24.35。扫描在用户的主目录中运行，必须有界、只读元数据且不留下痕迹；不调用 git 是为了不运行仓库配置（例如 `core.fsmonitor`）指定的程序 |

### 范围

范围外（与需求一致）：终端多路复用、内置编辑器、交互式终端与浏览器（讨论会话只提供只读预览，决策 0018）、手机 App、远程与多机、插件市场、自动合并、一键 PR、团队账号、竞品对接、紧急撤销通道。

非目标（MVP 边界，O-3 已决定）：**Baton 不防御以用户权限运行的恶意代码。** 以同一操作系统用户运行的进程可以直接读写本机文件、钥匙串与数据库，这不在防护范围内，也不作为验收项（R15.12）。渠道分离只阻止 Agent 与 MCP 客户端经 Baton 的接口（HTTP、MCP_Gateway、Telegram 回调）越权。

推送、签名与 pre-push 钩子同样属于 MVP 边界（R25.16、R25.23、R25.31）：

| 项 | 边界 |
| --- | --- |
| Git 凭据 | 自动推送使用用户已有的凭据助手、ssh-agent 或钥匙串。Baton 不读取、不存储、不显示凭据，但推送以用户的身份与权限访问远程 |
| pre-push 钩子 | 随推送在断网沙箱之外、有网络、以用户权限运行；运行目录检出的是即将推送的压缩提交（20.6）。因此经过门禁与重放验证的候选代码可能在有网络和凭据的环境中被钩子执行。这与 DD-16 的“检查期间断网”不同；用户显式入队即同意合并与推送（R25.23），Baton 不防御仓库钩子借此访问网络或凭据。这一边界已确认（O-18） |
| 签名 | 经用户的 gpg-agent 或 ssh-agent 完成。Baton 不读取私钥、不接收口令；第三方签名程序自带的确认界面不在 Baton 控制范围内 |
| Agent 改写仓库配置 | Agent 与 Baton 共用仓库的 `.git/config` 与 `.git/hooks/`。Agent 沙箱拒绝写这两处（[待实测]，与第 11 节的 refs 拒绝相同），只提高门槛 |

## Architecture

### 任务 41 的控制边界

[目标架构图](../../architecture.md#总体架构)中节点名对应下方各阶段的责任边界。[交付流程图](../../baton-delivery.svg)标出 01～09 九个环节。下图展示现有模块的协作与回执方向，依赖许可见[代码布局](../../architecture.md#代码布局)。[分步任务](tasks.md#41-可信交付收口)定义验收顺序。0022、0025 已收窄早期渠道设计，0027 确定收口目标。下文标明“目标”的部分须按阶段验证，不能由图推定已实现。

```mermaid
flowchart TB
  W["Web 用户"] -->|命令| A["HTTP / App.dispatch / 权限"]
  M["MCP 有限身份"] --> A
  OS["菜单栏与运维 CLI"] -->|服务发现与状态| S["本机服务生命周期"]
  S --> T["App.tick / 恢复对账"]
  A --> C["契约、授权快照与用户决定"]
  C --> DB[("SQLite · 业务事实")]
  DB -->|待推进任务| T
  T --> Q["调度与路由"]
  R["注册表、策略、额度与占用"] --> Q
  Q -->|有资格且有容量| F["Workflow / Core"]
  Q -.->|需人工处理的目标路径| N["待处理与原因"]
  F --> E["持久化副作用与回执"]
  E --> DB
  E --> H["适配器 / Python 进程监管"]
  H -->|执行与停写回执| F
  H -->|被授权的修改| P["工作区、候选与证据文件"]
  F --> G["绑定检查、独立审查、完成门禁"]
  P --> G
  G -->|有界修复| F
  G -->|完成事实| DB
  A -->|用户显式入队| J["合并队列与重放验证"]
  T --> J
  J -->|重新核验最终候选| P
  J -->|通过后写入| X["本地 Git 与可选远端"]
  X -->|写入结果与同步状态| DB
  O["交付后信号"] -->|归因与去重| DB
  DB --> V["查询投影 / SSE"]
  N --> V
  V --> W
```

#### 目标架构的执行契约

- **UI → API → CMD → CORE**　入口携带调用身份和作用域。API 校验权限，CMD 校验任务版本、幂等键和命令前置条件，CORE 接受或拒绝迁移。协调者只建议，用户在指挥台确认高风险动作。桌面运维与只读验签不经过任务派工。
- **CORE → S / G / M → DB**　S 产出选择和排除理由，G 以绑定证据裁决完成或本次候选能否写入，M 管理独立的合并条目。任务状态和合并状态分别落账。CORE 还直接写入授权、修订、取消等业务事实。图中的箭头表示责任流向，源码依赖仍遵循分层测试。
- **DB → Q → A / C / W**　Q 是可恢复的执行意图集合，可复用 Effects 和合并条目，不要求新建队列服务。与业务迁移在同一事务登记操作标识、任务或合并条目、目标版本和预期输入。提交事务后才能执行。A 负责受监管的 Agent 会话，C 负责隔离检查，W 负责 Git 变更。执行器不自行选择任务、签收候选或改写业务状态。
- **A / C / W → R → CORE**　回执包含操作标识、执行尝试、绑定版本、结果与证据引用。R 比对运行归属、检查产物或实际 Git 引用，交给 CORE 在事务中去重并核验当前版本。重复回执不得重复推进，过期回执只留痕，证据不足保留资源待对账。观察到外部成功而业务尚未提交时补记结果，禁止盲目重做。
- **DB → V → UI**　从持久化事实生成待办、交付与失败原因，SSE 通知客户端重新读取。V 不能发起隐式操作。用户新动作必须回到 API 重新授权。统计不改变任务及交付结论。

#### 41.1 最终候选的写入权

目标节点 **CORE / G / M → DB → Q → W → R → CORE**。对应交付流程 05～09，详见第 11、15、20、23、26 节。任务完成事实保留原候选和原证据。另由合并条目记录原候选、处理时的目标引用、重放候选、检查集合版本、压缩提交及远端与本地结果。重放不得借用旧候选的放行依据。处理过程中目标再变，废弃本轮写入资格并重算。冲突进入关联任务，须独立验收和显式入队。重启先核对实际引用、工作树和已记录的提交，再决定继续同步、重新验证或等待人工处理。远端已成功且本地待同步时不得重推。离线验签只证明其检查覆盖的事项。

#### 41.2 调度与资格判定

目标节点 **CORE → S → DB → Q → A → R → CORE**。对应交付流程 02～04，详见第 3～5、10、26 节。接单预览、调度和恢复读取同一组角色证据、指纹、作者历史、策略、有效额度和全局占用。预览不写入。先保留前序依赖与 R9 范围阻塞，再判资格，最后核对容量。只处理当前需要启动 Agent 的阶段，活动执行和已有回执继续对账。

| 条件 | 状态与证据 | 恢复 |
| --- | --- | --- |
| 同项目范围相交 | QUEUED，blocked_by 保存全部任务和相交路径 | 释放或授权调整范围后自动复评 |
| 无合格角色，含指纹失效或独立性不足 | WAITING_INPUT，空选择、逐个排除原因、缺失能力和唯一待办，保留候选与检查 | 在舰队补齐认证后从待办重试 |
| 具备所需资格者均被额度限制 | WAITING_INPUT，空选择、额度原因和已知重置时间 | 恢复额度或增加合格角色后重试 |
| 有合格者，仅项目、全局槽或工作区忙 | QUEUED，显示占用原因，无人工待办，不因忙碌降低独立性 | 确认释放后按原队序自动推进 |

重试绑定请求、契约和候选，关闭旧请求与重新排队原子提交。调度结果只作计划，实际派工事务复读任务版本、流水线、策略和容量，再把选择、RoutingDecision、Attempt、ownership 与 launch Effect 一起提交。无选择不派工，提交失败整体回滚。槽位从未释放的执行权读取，覆盖所有项目和未确认停写的执行。只读视图使用服务端记录，不自行选人。

#### 41.3 慢操作与状态提交

目标节点 **DB → Q → A / C / W → R → CORE**。对应交付流程 02～08，详见第 5～6、11、15 节。现有 `runOfflineCheckAsync` 可供评估，普通任务和重放仍须逐一追踪真实调用。目标是控制线程只登记意图、处理回执并提交业务状态。执行端运行长操作，不直接写业务表。任务、阶段、候选树、契约与检查版本、操作标识共同限定回执归属，合并另核目标引用。取消先记录意图，确认停写后才释放占用。重启区分未启动、仍运行、已结束未提交、归属不明，在未知状态保留资源。将过期或重复结果留作审计，拒绝其推动新一轮。先验证普通检查，再迁移重放，最后拆分阶段处理函数。

**执行与回执契约**

- A 复用 launch Effect、Attempt、RoutingDecision 和 ownership。操作键与 generation、runId、阶段、候选树、契约、策略、检查版本共同标识一次派工。领取后只按同一 Effect 查询原监管者。
- C 和 W 在 v10 新增 operation 记录，关联原 Pipeline 或 merge_entries。单写者在同一事务登记决策、输入摘要、资源、操作号、尝试号与上述版本。合并还绑定目标分支、基线、本地和远端起点、重放候选及 squash。一个工作区或仓库目标同时只允许一个未确认停止的操作。数据库不保存执行环境。旧库逐级备份升级，无对应操作的旧合并条目仍按本地引用、远端范围与候选证据恢复。回退前停服、核对外部事实并使用升级前备份，禁止旧程序直接打开新库。
- 事务提交后复核版本并领取，独立进程用排他标记证明启动权。未领取由原入口重建相同输入。已领取只读原标记和原回执，不以超时或 PID 消失推定停写。监管端只写专属目录中的证据。回执原子发布，携带操作号、尝试号、绑定摘要、结果及停写事实。控制器按绑定接收一次，检查仍由原门禁裁决，推送和同步还要读回目标。重复与过期结果不得用于当前门禁。
- 取消先持久化请求。未启动可撤销，运行中等待监管清理确认，未知保持占用。已进入推送或更新引用的动作保持原不可撤销边界，完成后先对账。客户端只展示服务端给出的状态和动作。

#### 41.4 用户决策与只读投影

目标节点 **DB → V → UI → API → CMD**。对应交付流程 02、05、08，详见第 4、9、14、16、25 节。由服务端从当前能力观测、阻塞请求、候选门禁和合并条目生成展示事实。指挥台、菜单栏和通知通过同一事项标识回到原任务。前端只展示原因及有效操作，点击时由服务端重读版本、身份和权限。共用监管指纹变化会影响所有依赖角色，单角色的失败按依赖项传播。不能为减少复验而删掉依赖。人作决定所需时间与决定正确性另行实测。

- `merge_queue_list` 在 `queue` 和 `merged` 的每个条目返回 `canCancel` 和 `cancelDisabledReason`。允许时原因为 null，拒绝时区分身份或渠道不符、受保护状态、已请求停写。与 `merge_cancel` 共用指挥台用户判定、项目访问校验和条目状态规则，执行时重新读取。条目仍排队时也要核对在途签名、推送与同步操作。`execution=null` 仅表示没有执行记录。可移出且无活动执行时直接取消，有活动执行时还须由 `ExecutionView.allowedActions` 明示 `merge_cancel`。重复受理不重复发出停止请求。
- 任务和队列共用 `ExecutionView`。活动任务取消须有 `tasks_cancel`。受理后展示等待停写，归属未知时保留占用。`stopConfirmed` 只证明对应执行已停，任务取消和队列移出分别按任务终态和条目结果确认。推送请求返回后重读队列，仅凭同一条目已对账的 `pushStatus=pushed` 显示成功，分别展示失败、待确认和本地同步状态。

- `needs_you_list` 为 Web 与桌面通知提供同一事项来源。任务事项保留 `task:<id>` 和触发请求号，派工重试另带决定号。浏览器核对项目、任务、事项、类别、时点和请求。菜单栏“需要你”经 `/exchange` 打开有权项目的今天页待办。通知点击按当前可见事项重新生成站内地址，不将传入的路径当作授权。已处理或不同版本的通知只能提示刷新。重复受理仍遵循 41.2 的同请求幂等规则。用户从全绿抽检待办提交复核并收到成功回执后，替换为同一任务的汇报地址，刷新仍可核对结论。原待办链接继续按过期事项处理。
- `task_report_get` 返回 `canEnqueue`、`enqueueDisabledReason`、`canRework`、`reworkDisabledReason` 及 `reportVersion`。按当前调用者、项目、任务及契约版本、已验收候选、检查版本、目标与关联队列状态形成只读快照。入队复用合并的证据核对，返工复用待撤回条目检查。原候选证据失效可阻止入队，不自动禁止针对同一候选返工。新写入须携项目、任务、候选、契约版本及快照标识，命令重读并比对，版本不符返回 409。相同入队请求只读回原条目。执行端仍复核目标、重放与写前门禁。

#### 41.5 用户效果与证据归属

目标节点 **DB → V**。对应交付流程 01、05、09，详见第 9、12、17、26 节 和 R11。任务事件、合并条目与交付后信号各有独立分母。已有介入事件只能证明发生了操作，无法单独推算主动耗时。日常对照需要另记人工投入、明确接受和未接受原因，保留任务、版本、项目、风险档与交付的对应关系。重试按原任务归组，重投按交付去重。观测缺失和负面结果分别保留。优先在脱敏报告中对照，若要新增产品采集，先明确权限、保存期与删除边界。

P5-02 的知识对照与日常单 Agent 对照分开。准备知识对照时先按基准快照、版本与题目核对两组运行及知识注入证据。`memoryAB` 的输入只有两组任务 ID，无法从这些 ID 推断基准一致。计算前各组按 ID 去重，若有交集则拒绝整次比较。仅用已结束任务的去重度量计算各项统计和双侧 95% 区间，沿用 R7.12 的样本与区间限制。

#### 41.6 证据与范围决策

目标节点 **全部节点的取舍**。对应交付流程 09 和演进目标，依据 0019、0025、0026、0027。输入是前五阶段的报告、未覆盖路径和对照分布。输出是带适用范围、可撤销条件和反证的决策建议。代码缺陷回到责任环节，样本缺口回到采样计划。决策记录不产生运行时授权，也不会改变保存在项目中的策略。若批准实施新能力，再分别更新需求、唯一技术设计、任务及对应产品与架构说明。

### 模块与现有代码的对应

下表保留最初设计时的差距和迁移意图。实际入口与阶段事实请对照[当前架构](../../architecture.md#总体架构)、[项目状态](../../../../PROJECT.md)及阶段报告。

| 需求模块 | 现有代码 | 状态 | 本设计的改动 |
| --- | --- | --- | --- |
| Baton_Service | `Core`（apps/server/src/core/core.ts）、`App`（apps/server/src/server/app.ts）、`serve`（apps/server/src/server/server.ts） | [已验证] | 增加 Permissions 入口检查、unknown 事件去重、迁移器 |
| Gate | `Core.finish`、`validatePipelineGate`、`evaluateGate`（apps/server/src/core/gate.ts） | [部分] | `evaluateGate` 已覆盖现有 5 类条件（模拟测试）；改为抛 `GateRejected` 并纳入待答、输入、写入者等条件；加 revert 例外、过期证据、失去门禁资格的证据与“修订应用中”条件 |
| Review_Orchestrator | `Reviews`、`parseReview`（apps/server/src/workflow/reviews.ts）、`Workflow.chooseReviewer` | [部分] | 同 Session 纠正、短 ID、结构化错误、首轮有效率统计、同 harness 兜底 |
| Capability_Registry | `Registry.observe/eligible`（apps/server/src/agents/registry.ts） | [部分] | 观测改为追加表；证据级别与测试结果分列；版本/指纹变化置待验证；在指挥台与 CLI 中添加 ACP Agent（连接检查后复用现有认证，见 16） |
| 必需检查（识别器、检查集合） | `Workflow.configure` 的 `checks`（apps/server/src/workflow/workflow.ts）、`Project.workflow.checks`（apps/server/src/server/types.ts）、`Workspaces.check`（apps/server/src/workspace/workspace.ts） | [部分] | 识别器与技术栈默认、试跑、失败标识提取、不可变的版本化集合与任务绑定、授权前置条件 `checkSetGate`、合并目标分支；`Workspaces.check` 改用断网配置，允许写本次 stage 目录，依赖缓存只读（见 15） |
| 依赖缓存 | 无。现有检查配置 `(allow default)(deny file-write*)…`（apps/server/src/workspace/workspace.ts）不限制网络，非 macOS 时不加沙箱 | [新增] | 断网与只写缓存目录两种沙箱配置、依赖缓存查找、`deps_cache_build` 作业、构建提议、`allow_dependency_scripts` 开关（见 15.6） |
| 任务列表 | `tasks_list`（apps/server/src/server/app.ts，返回项目全部任务文档） | [部分] | 分页、FTS 搜索、状态筛选、按本地日期分组、证据清除标记（见 17） |
| Router | `Workflow.chooseReviewer`（仅审查者选择） | [新增] | 纯函数 `route()`，RoutingDecision 与派工 Effect 同事务 |
| Handoff_Builder | `Contexts.handoff`（apps/server/src/knowledge/context.ts） | [已验证]（P2-03） | 增加结构化必需项与校验 `validateHandoff()` |
| Contract_Builder | `App.submit`、`tasks_define`、`Relation`、`Core.revise` | [部分] | OpenQuestion、Assumption、Decision、授权快照与 DRAFT→QUEUED；启动后修改契约（待定修订、停写后应用，见 7.1），`Core.revise` 不再从服务接口可达 |
| Memory_Store | `MemoryAdmin`（apps/server/src/server/memory.ts）、`knowledge_index` | [已验证]（P4-04） | 状态集扩充、有效期、凭据扫描、项目级清除 |
| Retention | `retention` 常量（仅说明文字） | [新增] | 分类保留期限、定期清理、清理记录 |
| Report_Builder / Notifier | `Core.notice`、`notices` 表 | [部分] | 派生汇报卡；Notice×渠道投递、Telegram |
| Merge_Queue | 无 | [新增] | 预演、队列、重放、revert |
| MCP_Gateway | `apps/server/src/cli/mcp.ts`、`mcpMethods`、`allowedMethods` | [已验证]（P4-03） | 凭据绑定 channel=mcp；MCP 提交强制 DRAFT；每个 MCP 凭据只绑定一个项目（18） |
| 项目注册表与切换（R23） | `projects` 文档表、`Project{ id, name, repo, workflow }`（apps/server/src/server/types.ts）、`ui init` 一次写入（apps/server/src/cli/ui.ts） | [部分] | 列提升、lifecycle 与 repo_status、切换器与上次项目、跨项目调度与“需要你”汇总、移除项目（见 18） |
| 导入向导（R24） | 无 | [新增] | 向导状态机、仓库校验、默认值与一次确认、后台作业、Agent 发现、提交规则识别、`baton add`；系统文件夹选择框 `repo_pick_folder` 与最近的 Git 仓库 `repo_scan_recent`（见 19） |
| 提交、签名与推送（R25） | `Workspaces.freeze`（apps/server/src/workspace/workspace.ts）：临时 index + `write-tree`，不创建提交，base 取 worktree 的 HEAD | [新增] | 候选提交与“提交钩子”检查、commit-msg 失败的“编辑提交说明”与 message_wait、提交消息、压缩提交、签名与 signing_wait、获取与推送（见 20）；取代第 11 节的写入步骤 |

### 代码布局

`apps/server/src/` 按职责分目录，不按阶段分（2026-11-21 起；原 `src/p2`～`src/p4` 已拆入下列目录）。依赖只能指向下层：`domain` → `store` → `core` → `agents`、`workspace` → `checks`、`git`、`knowledge` → `workflow` → `coordinator`、`projects` → `server` → `cli`，由 `apps/server/tests/unit/layers.test.ts` 检查；目录职责见 [ARCHITECTURE「代码布局」](../../architecture.md#代码布局)。Python 监管代码在 `packages/harness/`：运行时启动的脚本放 `packages/harness/runtime/`，真实探测放 `packages/harness/lab/`。纯函数单独成文件，便于测试。下表“阶段”列表示交付阶段，不再对应目录。

| 文件 | 阶段 | 内容 |
| --- | --- | --- |
| `apps/server/src/store/migrations.ts` | P5 | v4→v5→v6 迁移与备份 |
| `apps/server/src/domain/stats.ts` | P5 | `clopperPearson`、`ibeta`、`lnGamma` |
| `apps/server/src/workflow/review-contract.ts` | P5 | 短 ID 映射、JSON 抽取、`validateReport()` 结构化错误 |
| `apps/server/src/workflow/metrics.ts` | P5 | 首轮有效率、采纳率、介入计数 |
| `apps/server/src/store/retention.ts` | P5 | 保留期限、清理、项目清除、恢复时墓碑重放 |
| `apps/server/src/domain/secrets.ts` | P5 | 凭据模式扫描 |
| `apps/server/src/server/permissions.ts` | P6 | 渠道解析与高风险检查 |
| `apps/server/src/workflow/router.ts`、`apps/server/src/workflow/scope.ts` | P6 | 路由、范围重叠 |
| `apps/server/src/workflow/contract.ts` | P6 | Contract_Builder |
| `apps/server/src/workflow/revision.ts` | P6 | 启动后修改契约：纯函数 `revisionPlan()`、`revisionPreview()`、`applyDiff()`，事务外壳 `Revisions`（创建、确认、取消、重试停止、`applyRevision()`、超时检查） |
| `apps/server/src/workflow/merge.ts`、`apps/server/src/workflow/mission.ts` | P6 | Merge_Queue、Mission、revert |
| `apps/server/src/workflow/report.ts`、`apps/server/src/server/notify.ts`、`apps/server/src/server/telegram.ts` | P6 | 汇报卡与通知 |
| `apps/server/src/server/access.ts` | P6 | 本机凭据、重置与脱敏（兑换码已在 `apps/server/src/server/server.ts` 实现） |
| `apps/server/src/server/discovery.ts` | 已实现 | 发现文件、存活与协议版本判定（R29） |
| `apps/server/src/checks/detect.ts`、`apps/server/src/checks/defaults.ts` | P6 | `detectNode`、`detectPython`、`stackDefaults`、覆盖判定（纯函数） |
| `apps/server/src/checks/failures.ts` | P6 | `extractFailures`、`checkVerdict`（纯函数） |
| `apps/server/src/checks/sets.ts`、`apps/server/src/checks/trial.ts` | P6 | `checkSetDiff`、`isRelaxation`、`checkSetGate`、确认外壳、试跑作业、清单哈希监视、`target_branch_set` |
| `apps/server/src/checks/sandbox.ts` | P6 | `checkProfile`、`buildProfile`、`sbplString`（纯函数）与测试用的配置解析器 `parseProfile` |
| `apps/server/src/checks/deps.ts` | P6 | `lockfileOf`、`resolveDependencyCache`、`buildCommand`（纯函数）；构建提议、`deps_cache_build` 作业外壳、`deps_scripts_set` |
| `apps/server/src/agents/integrations.ts`、`packages/harness/runtime/acp_connect.py` | P6 | 添加、重试、移除 ACP Agent；连接检查；认证作业 |
| `apps/server/src/server/task-list.ts` | P6 | `tasks_list` 查询、筛选谓词、游标与分组 |
| `apps/server/src/projects/projects.ts` | P6 | 项目注册表、`initialProject`、`needs_you_list`、仓库可用性检查、移除项目；`Scheduler.plan` 的跨项目输入 |
| `apps/server/src/projects/wizard.ts`、`repo.ts`、`discover.ts`、`rules.ts` | P6 | `wizardNext`、`classifyRepo`、`discoverHarnesses`、`detectCommitRules`（纯函数）与向导外壳、`project_jobs` |
| `apps/server/src/projects/picker.ts` | P6 | `pickerArgv`、`classifyPickerResult`（纯函数）；`repo_pick_folder` 外壳（单实例、5 分钟超时、进程组回收、`--show-toplevel` 解析） |
| `apps/server/src/projects/recent.ts`、`recent-worker.ts` | P6 | `scanRecent(fs, clock, roots, limits)`、`parseHeadRef`、`formatHeadRef`、`rankRecent`、`markImported`（纯函数，fs 与时钟注入）；worker 线程外壳与按向导会话的内存缓存 |
| `apps/server/src/git/commit.ts`、`hooks.ts`、`message.ts`、`sign.ts`、`push.ts` | P6 | `commitEnv`、`buildCommitMessage`、`parseCommitMessage`、`printCommitMessage`、`classifySignFailure`、`pushPlan`、`pushArgv`、`classifyPush`（纯函数）；钩子、签名与推送外壳 |
| `packages/harness/runtime/gpg-nopin.sh` | P6 | 执行用户配置的 gpg 程序并追加 `--batch --no-tty --pinentry-mode error` |

### 阶段划分

与 PRODUCT_SPEC 阶段表一致（决策 0019）：P5 出口为 P5-01、P5-04、P5-05 与候选冻结修复，P5-02、P5-03 移到 P6 出口；P6 出口为 P6-01～12 与 P6-26～29（P6-13～25 同属 P6 草案）。

| 阶段 | 需求 | 工作包 | 出口证据 |
| --- | --- | --- | --- |
| P5-a | R2.1～2.11、R2.20～2.21、R3.1～3.3 | 审查契约稳定性（DD-3、DD-4）；Review.reviewKind 与 correction_path；首轮有效率、纠正成功率与 CP 区间；观测追加表 | 单元/性质测试；真实独立审查样本 ≥17 个且区间下限 ≥80% |
| P5-a′ | R2.4（M3） | 结构化输出探测任务：在 `work/p0` 隔离仓库对固定版本（Claude Code 2.1.90、Codex 0.160.0、DSH 0.2.1-rc.5）分别探测原生结构化通道；通过后才写 verified 的 `structured_output` 观测并启用 | 探测报告与 CapabilityObservation |
| P5-b | R2.12～2.14 | 第二审查者（DSH 优先）只读边界与契约实测；同 Session 多轮纠正实测；Claude 开发 → 非 Claude 审查闭环 | `work/p0` 隔离仓库探测报告；P5-05 真实样本（只计独立审查） |
| P5-c | R5.6 | unknown 事件去重 | 对账注入测试：事件数 ≤ 状态变化数 + 1 |
| P5-d | R7.1～7.4、7.6～7.18、R16.1～16.7、16.9、16.10 | 保留与清理、项目级清除、知识状态集与 v5 迁移（deprecated→retired，含备份与回滚优先的离线 CLI 回滚、确认前列表与审计事件；R7.18 在 P5 依赖 MVP 边界，见 v5 迁移）、知识有效期、凭据扫描、恢复墓碑；CLI 删除、清除与清理命令输出开头的固定备份说明（R16.10） | P5-04 演练；迁移回滚演练 |
| P5-e | R4（改派）、R11 | 额度/认证失败改派，介入度量 | P5-01 跨 harness 恢复样本 |
| P6-a | R15、R12、权限渠道、R2.15～2.19 | 本机凭据与兑换码、channel 绑定、Permissions；同源审查设置（高风险）、同源路由与 Gate 快照校验；迁移回滚改为经 `migration_rollback_prepare` 签发票据 | P6-13、P6-14、P6-28 |
| P6-b | R6、R19、R11.1（确认契约修改类型） | 任务契约形成；启动后修改契约（`contract_revisions`、停写后应用、超时后的重试与取消修改、终态拒绝、CLI 等效命令） | P6-20～25（P6-24 对应 R19） |
| P6-c | R3.4～3.8、R9 | RoutingDecision、并行调度、范围重叠、越界检测 | P6-01～03 |
| P6-d | R10、R17、R18 | 合并预演、合并队列（含 waiting_clean_worktree 与“合并到单独分支”）、Mission 顺序分组、撤销合并 | P6-05～07、P6-26、P6-27 |
| P6-e | R8、R13、R14 | 汇报卡、指挥台五区域、通知与 Telegram | P6-08～12、P6-15～18 |
| P6-f | R7.5、R16.8 | Command_Center 删除边界与备份提醒；CLI 按实际 N 天与预计清除日期动态生成的确认提示（取代 R16.10 的固定说明）；设置页逐类展示（R16.1 的展示部分） | P6-29 |
| P6-g | R20、R1.1（按绑定版本判定）、R6.10（检查集合部分） | 识别器与技术栈默认；断网沙箱配置与 `Workspaces.check` 改造；依赖缓存查找、`deps_cache_build` 作业、构建提议与 `allow_dependency_scripts` 开关；试跑；失败标识提取与已知失败判定（含 infra）；版本化检查集合、授权前置条件 `checkSetGate` 与授权时绑定；Gate 与 Merge_Queue 的版本选择；清单哈希监视与更新提议；合并目标分支；CLI 等效命令 | Baton 仓库识别的黄金测试；临时仓库试跑与清理测试；在 macOS 15.8.1（24H32）上实测断网配置与构建沙箱（外部连接与 DNS 被拒绝、回环可用、构建只能写缓存目录），记录到 `docs/reports/p6/`（[待实测]）；在 Baton 仓库上构建依赖缓存一次，再断网试跑 build、check、test 各一次并记录（[待实测]） |
| P6-h | R21 | 添加、重试、移除 ACP Agent；连接检查；复用现有认证 | `apps/server/tests/fixtures/acp-fixture.py` 的添加与认证测试；`work/p0` 中一个真实 ACP Agent 的连接检查样本 |
| P6-i | R22 | 任务列表查询、FTS、状态筛选、分组与入口链接 | 示例与性质测试；界面人工检查 |
| P6-j | R23 | 项目注册表与切换器、按项目与全局的数据划分、每项目 MCP 凭据、跨项目共享槽位调度、“需要你”汇总、上次项目、仓库可用性、移除项目 | Property 68～71；两个临时仓库项目的示例测试；切换器人工检查 |
| P6-k | R24 | 导入向导状态机与 `baton add`、仓库校验、默认值与一次确认、后台作业与进度事件、Agent 发现与认证沿用、提交规则识别、知识导入；系统文件夹选择框（R24.20～24.24）与最近的 Git 仓库（R24.25～24.35） | Property 72、73、84～90；临时仓库的校验用例；在 `work/p0` 的隔离仓库上运行一次 `baton add` 并记录到 `docs/reports/p6/`；在 macOS 15.8.1 上实测选择框置前与 TCC 提示（[待实测]），记录到 `docs/reports/p6/` |
| P6-l | R25 | 候选提交与“提交钩子”检查、commit-msg 失败的“编辑提交说明”与 message_wait、提交消息生成与编辑、压缩提交、签名与 signing_wait、获取与推送、push_failed 与重试推送、本地同步 | Property 74～83；本地 bare 远程的推送示例测试；临时 GNUPGHOME 与临时 ssh-agent 的签名示例；在 macOS 15.8.1 上实测签名不弹提示与 pre-push 钩子行为（[SSH 与钩子实测](../../../reports/p6/merge-delivery-20261212.md)，OpenPGP 未运行） |
| P6-m | R26、R6.1（起草）、R6.11（讨论中推断答复的确认） | 协调者调查的 Claude Code 与 Codex 调用、预算与进程组回收、进度事件与思考摘要显示、每轮上下文重建、输出 Schema 与服务端校验、字段更新规则与“建议改为…”、推断答复确认、Coordinator 角色认证与不可用回退、`coordinator_runs`（见 21） | Property 91～94；fake harness 的预算与回退示例测试；在 `work/p0` 隔离仓库上对 Claude Code 2.1.90 与 Codex 0.160.0 运行 `packages/harness/lab/coordinator_probe.py`，记录到 `docs/reports/p6/`（[待实测]，未通过的 harness 不启用 Coordinator 角色） |
| P6-n（deferred） | R27、R11.1（确认任务组类型） | 方案文件只读导入与条目提取、`coordinator-mission.v1` 提议与 `checkMission`（覆盖、环、拓扑顺序映射到 R17 线性链、重叠建议、20 任务上限）、`mission_confirm` 原子创建、方案哈希复核与更新提议、方案级进度视图（见 22）；依赖 P6-d 与 P6-m | Property 95～98；本仓库 `docs/internals/specs/*/tasks.md` 与 `requirements.md` 的提取黄金测试；fake harness 的提议与确认示例测试 |
| P7a | R31.1～31.15 | 菜单栏外壳、LaunchAgent 托管与自愈、单实例、版本协商、菜单与停止确认、开机自启、`/menubar/status`（见 25）；依赖 P6.1（R15 凭据、R23 汇总） | Property 109～112；本机 macOS 15 上的强制结束自愈、重新登录自启、关闭浏览器后继续推进演练，记录到 `docs/reports/p7/` |
| P7b | R31.16～31.18 | 系统通知与回执；依赖 P6.3 的 Notifier（R14） | 本机系统通知的投递、点击打开与权限拒绝演练 |
| P6-p | R30、R6.3（修订）、R26.29（修订） | 讨论会话：临时工作区、discussion 凭据与 MCP 工具、复用执行驱动的流式运行与停写、续接与重建、启动前停止门禁、主工作目录变化提示、对话视图、只读文件与差异预览、命令输出、记忆来源、编辑器与终端打开（见 24）；依赖 P6-a、P6-m | Property 105～108；`work/p0` 中 Claude Code 与 Codex 的讨论会话能力实测，记录到 `docs/reports/p6/` |
| P6-o | R28、R11.1（回滚到检查点类型） | 回合检查点的创建与 `checkpoints` 表、逐回合与任选两点差异、`checkpoint_rollback`（停写确认、先存档、`read-tree -u --reset`、新 Attempt）、fetch 与推送的 refspec 限制、按 R16 与 R23.12 删除 ref（见 23）；依赖 P6-b 的停写确认与 P6-l 的推送 | Property 99～101；临时仓库与本地 bare 远程的示例测试；在本机 git 2.39.5 上核对临时 index 的 `read-tree -u --reset` 忽略文件保护（[实测](../../../reports/p6/merge-delivery-20261212.md)发现同名覆盖，须先检查路径冲突） |

P5-e 的改派依赖 Router 的最小形态（只选执行者、不并行），放在 P5 是为满足 P5-01 的跨 harness 恢复；完整 RoutingDecision 字段在 P6-c 补齐。R1 已验证，P5 只补拒绝原因明细（R1.2）与重评估（R1.5）。

R19 放在 P6-b，依赖 P6-a 的 channel 绑定与 Permissions（R19.13），以及 P5-e 的停写确认超时与恢复流程（R19.10、R19.16）。P6-c 的越界扩大范围（R9.4）不单独实现，直接调用 P6-b 的修订流程，因此 P6-c 排在 P6-b 之后。

P6-g 排在 P6-a 之后、P6-b 与 P6-d 之前：授权时的 `checkSetGate` 与 check_set_version 绑定（P6-b 的 `tasks_draft_start`）、Merge_Queue 的重放验证（P6-d）都依赖检查集合与依赖缓存，`checks_confirm`、`target_branch_set`、`deps_cache_build` 与 `deps_scripts_set` 依赖 P6-a 的 Permissions。断网配置在固定 macOS 版本上实测通过之前，P6-g 不算完成。P6-h 只依赖 P6-a 与 P5 的观测追加表。P6-i 依赖 P6-d 的 MergeEntry 状态与 P6-e 的偏差谓词，放在最后。R20～R25 的出口编号尚未写入 PRODUCT_SPEC 的阶段表。

P6-j 排在 P6-a 之后、P6-c 之前：每项目 MCP 凭据依赖 P6-a 的 channel 绑定，P6-c 的 Scheduler 直接按第 18 节的跨项目形式实现，不先做单项目版本。P6-k 依赖 P6-g（识别、试跑、依赖缓存）、P6-h（认证）与 P6-j（项目行），它只把这些步骤组织成向导。P6-l 依赖 P6-g 的断网沙箱（钩子在其中运行）与 P6-d 的队列：P6-d 先实现 20.4 中不推送的路径，P6-l 再加入获取、签名、推送与候选冻结时的钩子。P6-l 改变候选冻结（R25.1），所以它完成前 Gate 不要求 `check:commit_hooks`。

同源审查放在 P6-a：开启设置是高风险操作，必须经过 P6-a 的 channel 绑定与 Permissions 才能可靠拒绝 MCP 等渠道。P5 中同源审查设置恒为关闭，`reviewKind` 恒为 independent，没有合格独立审查者时按 R2.2 阻塞（见 O-9）。

### 借鉴 t3code 的工程做法

来源：t3code 架构说明（[github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code)，MIT）。t3code 一列是该说明的描述，未在本机实测。

| 做法 | t3code | Baton 现状 | 结论 |
| --- | --- | --- | --- |
| 纯编排器 | 编排决策不做 I/O，只产出事件与命令 | `Core`（apps/server/src/core/core.ts）在 `Store.tx` 内同时做判定与写库；驱动调用只在 `step()` | 采纳：新增判定写成纯函数（`evaluateGate`、`route`、`revisionPlan`、`buildReport`，见“代码布局”），`Core` 不重写 |
| EventSink 单事务 | 事件、投影、命令回执、outbox 在一个事务提交 | `Store.tx`（`BEGIN IMMEDIATE`）同时写状态文档、事件与 Effect；`inputId` 与 `idempotency_key UNIQUE` 充当命令回执 [已验证，P1] | 已一致 |
| 提交后执行 outbox | EffectWorker 只处理已提交的 outbox | `Core.step()` 执行已提交的 pending Effect，`generation` 拦截旧回调，`recover()` 对账 [已验证，P1] | 已一致 |
| contracts 包与事件可解码 | 共享类型包，保证历史事件始终可解码 | 只有输入校验 `inputSchema`（apps/server/src/server/schemas.ts）；事件 payload 无集中类型与解码器 | 采纳：事件类型与解码器集中到 apps/server/src/server/schemas.ts；迁移测试对 v4～v6 全部事件种类解码（该测试尚未写入 Testing Strategy） |
| ProviderAdapter | 统一接口归一化各家原生协议 | `Driver`（apps/server/src/domain/types.ts：`execute`、`query`、`inspect`）由原生驱动与 ACP worker 实现 [已验证，P2] | 已一致 |
| 快照加序号订阅 | 先取快照，再按序号订阅增量 | SSE 按 `cursor` 与 `Last-Event-ID` 续传（apps/server/src/server/server.ts）；超出保留范围返回 410 后拉完整快照（见 14） | 已一致 |
| 事件短保留，投影为准 | 事件只短期保留，投影是事实来源 | 状态文档表是事实来源，事件按 R16 分类期限清理，Gate 不读事件流 | 已一致 |
| 测试排空 worker | 测试驱动 worker 排空队列，不 sleep、不轮询 | 内核测试直接调用 `step()`；apps/server/tests/unit/server.test.ts 与 apps/server/tests/unit/native-driver.test.ts 仍有 `setTimeout` 等待 | 采纳：新增测试循环调用 `step()` 直到空闲并注入时钟；固定等待只留在真实 harness 测试 |
| 隐藏 Git 引用检查点 | 每回合把 worktree 存为隐藏 ref | 无 | 采纳：R28，`refs/baton/checkpoints/<task_id>/<n>`，只在本地，不作门禁证据 |
| MCP bridge 注入编排工具 | 向 agent 会话注入编排工具 | MCP_Gateway（apps/server/src/cli/mcp.ts）向 Agent 与协调者提供 `tasks_*` 工具，身份由凭据决定 [已验证，P4-03] | 已一致（见 13） |
| 调查模式的文本生成子进程 | 独立子进程做只读调查并生成文本 | 无 | 采纳：R26，协调者有界只读调查后起草契约 |
| Codex app-server 长会话 | 长会话走 Codex app-server | Codex 0.160.0 经原生驱动按 run 启动 | 不采纳（后续选项）：需先在 `work/p0` 隔离仓库实测协议、取消与恢复 [待实测] |
| Effect 4、Electron、手机、云中继 | 服务基于 Effect 4；Electron 桌面端；手机端；云中继远程访问 | 原生 TS + SQLite；本机 Web 与 CLI；Telegram 通知 | 不采纳：引入 Effect 需改写已验证内核；本机 Web 已够用，无需 Electron；手机与远程属范围外，云中继扩大暴露面，违背只监听本机的访问模型（R15） |

## Components and Interfaces

### 1. 身份与权限渠道（R6.11～6.13、R12.3～12.4、R15.10～15.11）

#### 1.1 现状 [已验证，P4]

| 项 | 当前实现 | 位置 |
| --- | --- | --- |
| 身份记录 | `Principal { id, role: owner/coordinator/developer/reviewer, projects, taskIds?, tokenHash }`，保存在 `state/auth.json`；每个身份一个 `state/tokens/<id>.token`（0600，32 字节随机） | apps/server/src/server/types.ts、apps/server/src/server/auth.ts `provision` |
| 解析 | `Auth.principal(token)` 用 `timingSafeEqual` 比对哈希；Cookie 会话在内存 Map 中保存 principal，8 小时 | apps/server/src/server/auth.ts、apps/server/src/server/server.ts |
| Web | `POST /login` 提交令牌换 Cookie（HttpOnly、SameSite=Strict）；Cookie 写操作要求 Origin 等于服务来源 | apps/server/src/server/server.ts |
| CLI | `ui call <url> <token-file> <method>` 读取令牌文件，Bearer 调 `/api` | apps/server/src/cli/ui.ts、apps/server/src/server/client.ts |
| MCP bridge | `mcp.js <url> <token-file>`，同样经 `client.call` 用 Bearer 调 `/api`；`tools/call` 只放行 `mcpMethods` | apps/server/src/cli/mcp.ts |
| 授权检查 | `projectAccess`、`manage`（owner 或 coordinator）、`owner`；`allowedMethods` 对 developer/reviewer 隐藏写工具；`dispatch` 拒绝参数中的 `role`、`principalId` | apps/server/src/server/auth.ts、apps/server/src/server/app.ts |

**结论：** 现状的权限依据只有 role，与渠道无关。CLI 与 MCP bridge 的唯一区别是启动时传入哪个令牌文件。服务端看到的是同一种 Bearer 请求，无法判断请求来自 CLI 还是 MCP。`mcp.ts` 的 `mcpMethods` 白名单只在 bridge 进程内生效，持有同一令牌的进程可以绕过 bridge 直接调用 `/api`。

与需求冲突的具体点：

| 冲突 | 当前行为 | 需求 |
| --- | --- | --- |
| C-1 | coordinator 经 MCP 调 `tasks_submit` 且 `start: true` 时，`App.submit` 直接调用 `Workflow.configure` 启动任务 | R12.5：MCP 提交必须停在 DRAFT |
| C-2 | coordinator 可调 `tasks_start`（等同“确认并启动”） | R6.6：Coordinator 不能授权 |
| C-3 | `App.submit` 首次提交时以提交者身份调用 `core.policy(...)` 扩大 `workspaceRoots` | 授权快照属于高风险操作 |
| C-4 | owner 令牌若被配置给 MCP bridge，就拥有全部 owner 权限 | R15.11：MCP_Gateway 不具备高风险权限，与身份无关 |
| C-5 | coordinator 可经 `tasks_answer` 答复任意待答事项 | R6.13：非用户身份不能答复阻断性问题 |

#### 1.2 设计 [新增，P6-a]

**凭据同时绑定 identity 与 channel。** `Principal` 增加两个字段，签发时写入 `auth.json`，之后不可修改：

```ts
// apps/server/src/server/types.ts（扩展）
type Identity = 'user' | 'coordinator' | 'developer' | 'reviewer' | 'discussion';
type ChannelClass = 'local' | 'mcp' | 'agent' | 'telegram';
interface Principal {
  id: string; role: Role; projects: string[]; taskIds?: string[]; tokenHash: string;
  identity: Identity;            // 迁移：owner→user，其余同名
  channelClass: ChannelClass;    // 迁移：owner→local；coordinator→mcp；developer/reviewer→agent
  generation: number;            // 凭据重置时递增（R15.5）
}
```

| 凭据 | identity | channelClass | 用途 |
| --- | --- | --- | --- |
| `user.local` | user | local | 本机 CLI 的 Bearer；`baton --web` 用它换兑换码，Cookie 会话继承 local |
| `user.mcp` | user | mcp | 用户自己的 MCP 客户端，可答复问题（R6.11 中“以用户身份的 MCP 调用”），不能做高风险操作 |
| `coordinator.mcp` | coordinator | mcp | 协调 Agent 的 MCP bridge；可提交草稿、查询、提议知识；不能答复阻断性问题 |
| 执行身份 | developer / reviewer | agent | 执行 Agent，绑定 project 与 task |
| 讨论身份 | discussion | agent | 讨论会话（R30），绑定 project 与一张 DRAFT 任务；只能查询与带本草稿编号调用 `baton_propose_task`（见第 24 节） |
| Telegram 适配器 | user | telegram | 服务内部伪身份，不签发令牌；只接受配对聊天的回调 |

**每次请求的 `via`** 由服务端从凭据与传输方式推出，不读请求参数：

| 传输方式 | 凭据 channelClass | via |
| --- | --- | --- |
| Cookie 会话 | local | command_center |
| Bearer | local | cli |
| Bearer | mcp | mcp |
| Bearer | agent | agent |
| 内部调用 | telegram | telegram |

bridge 额外发送 `X-Baton-Channel: mcp`，服务端取凭据渠道与该请求头中权限更低的一方，因此一个 local 凭据经 bridge 发出的请求也按 mcp 处理。bridge 启动时调用 `identity`，凭据为 local 时拒绝启动并提示改用 MCP 凭据。

**单点高风险检查。** `apps/server/src/server/permissions.ts` 导出一张静态表与一个函数，`App.dispatch` 在 `switch` 之前调用一次：

```ts
export const HIGH_RISK = {
  merge_enqueue: 'merge_enqueue', merge_revert: 'merge_revert',
  contract_revision_confirm: 'contract_revision',        // R19.4～19.11、R9.4：确认即授权新 spec_version
  contract_revision_create: 'contract_revision_edit',    // R19.1、19.13：发起（含越界事项的扩大范围）
  contract_revision_update: 'contract_revision_edit',    // R19.13：编辑待定修订
  contract_revision_cancel: 'contract_revision_edit',    // R19.5、19.10“取消修改”
  contract_revision_retry_stop: 'contract_revision_edit', // R19.10、19.17“重试”
  tasks_draft_start: 'confirm_start',          // 含 mode=defaults
  tasks_start: 'confirm_start',
  policy_set: 'authorization',
  project_purge: 'project_purge',
  memory_change: 'memory_delete_or_verify',   // operation ∈ {delete, activate, verify}
  memory_verify: 'memory_delete_or_verify',
  credential_reset: 'credential_reset',
  tasks_approve: 'human_acceptance',          // 现状 owner()，保持只允许本地用户
  review_settings_set: 'same_source_setting', // R2.15：项目级开关或单任务允许
  merge_redirect_branch: 'merge_redirect',    // R10.13：合并到单独分支，不动 main
  migration_rollback_prepare: 'migration_rollback', // R7.15～7.18：P6 起的回滚入口；P5 为离线 CLI，见 v5 迁移
  checks_trial: 'check_trial',                // R20.8：以用户权限执行仓库命令，只接受本地渠道（DD-15）
  checks_confirm: 'check_set_confirm',        // R20.7；差异含删除或放宽时 classify 返回 'check_set_relax'（R20.18～20.19，见 15.10）
  target_branch_set: 'target_branch',         // R20.21
  deps_cache_build: 'deps_cache_build',       // R20.27～20.28：唯一联网的步骤，只在本地确认后启动（DD-16）
  deps_scripts_set: 'dependency_scripts_enable', // R20.31：只有 allowed=true 时 classify 返回该操作名；关闭返回 null，不经本检查
  integrations_add: 'integration_change',     // R21，DD-15
  integrations_retry: 'integration_change',
  integrations_remove: 'integration_change',
  project_remove_preview: 'project_remove',   // R23.12～23.15
  project_remove: 'project_remove',
  import_setup_confirm: 'import_setup',       // R24.10：一次确认 = target_branch + deps_cache_build + check_set_confirm
  wizard_agents_confirm: 'integration_change', // R24.13
  mission_confirm: 'mission_confirm',         // R27.12～27.13：一次创建全部任务并授权（见 22.3）
  mission_update_apply: 'mission_confirm',    // R27.15：应用方案更新提议
  checkpoint_rollback: 'checkpoint_rollback', // R28.6、R28.9：停写确认后恢复 worktree 并新建 Attempt（见 23.2）
  // 以下只限定本地渠道（R25.15、R25.28 未列为高风险操作），CLI 不要求确认词；理由同 DD-15：会运行仓库代码或使用网络
  projects_add: 'channel_only',               // R24.3～24.4（含 baton add）
  git_settings_set: 'channel_only',           // R25.15、R25.28：要求签名、合并后自动推送、推送远程
  commit_message_set: 'channel_only',         // R25.12：运行 commit-msg 钩子
  commit_message_resolve: 'channel_only',     // R25.5、R25.35：“编辑提交说明”，运行 commit-msg 钩子
  merge_push_retry: 'channel_only',           // R25.27、R25.29：以网络运行 pre-push 钩子
  prefs_set: 'channel_only',                  // 全局界面偏好（如 editor_scheme）
  // 以下只接受 Command_Center 的 Cookie 会话（via = command_center），本机 CLI 也被拒绝（DD-24、DD-25）
  repo_pick_folder: 'command_center_only',    // R24.20、R24.21：在本机打开系统文件夹选择框
  repo_scan_recent: 'command_center_only',    // R24.26、R24.32：扫描结果只交给导入向导页面
  draft_session_list: 'command_center_only',  // R6.7b：列出本机 Claude Code、Codex 会话
  draft_session_read: 'command_center_only',  // R6.7b：用户确认后只读读取所选会话
  discussion_open_terminal: 'command_center_only', // R30.20：在本机系统终端打开临时工作区
  discussion_start: 'channel_only',           // R30.1：启动讨论会话（会以用户权限运行命令）
  discussion_settings_set: 'channel_only',    // R30.4：按项目关闭网络或用户 MCP
  draft_developer_preference_set: 'channel_only', // R6.16：草稿内设置或清除开发工具与模型（决策 0021）
  developer_model_recover: 'channel_only',    // R6.18：invalid_model 阻塞时改回默认或更换开发模型并重试
} as const;
export function requireHighRisk(ctx: CallContext, method: string, args: object): void;
```

**契约修订的渠道选择（DD-13）：** 确认（`contract_revision_confirm`）是需求定义的高风险操作。创建、编辑、取消与重试停止本身不改变契约、授权或证据，但 R19.13 要求拒绝非本地渠道的发起与编辑，取消与重试会改变待定修订或停止流程，因此四者也列入本表（操作名 `contract_revision_edit`），由同一个检查拒绝。原 `task_update_scope` 取消，越界扩大范围改走 `contract_revision_create{ origin: 'scope_violation' }`。读取修订与预览的 `contract_revision_get` 是只读方法，不在表中，沿用 `projectAccess`。

`requireHighRisk` 规则：`classify(method, args)` 得到操作名；操作名非空时要求 `identity === 'user'` 且 `via ∈ {command_center, cli}`，操作名为 `command_center_only` 时要求 `via === 'command_center'`，否则抛 `ApiError(403)`（`command_center_only` 的错误码为 `channel_not_allowed`，说明该操作只能在本机浏览器的指挥台中发起），并在同一事务写入 `permission.denied` 事件（字段：via、identity、principal_id、operation、method；不含参数正文）。表外方法沿用现有 `projectAccess/manage/owner`。

提交草稿单独处理（`baton_propose_task`，R6.7a，2026-11-22 决定）：不在 HIGH_RISK 表中，任何 via 都可以调用，包括 mcp；但它只能新建一张 DRAFT，代码路径不经过 `tasks_draft_start`、授权快照或 `draft_answer`。调用身份可以是 user 或执行 Agent 以外的经认证 MCP 客户端；执行 Agent 与 Coordinator 的凭据调用时返回 403 并写 `permission.denied`，防止任务运行中的 Agent 给自己派新任务。discussion 身份只允许带本凭据所绑草稿的 `draftRef`，其他调用返回 403（R30.7）；`resolveDraftRef` 对 discussion 身份不回退为新建。会话选取（`draft_session_list`、`draft_session_read`）为 `command_center_only`，与 `repo_scan_recent` 同理：读取的是用户主目录下的其他工具数据。

答复问题单独处理（`tasks_answer`、`draft_answer`、Telegram 回调）：阻断性问题要求 `identity === 'user'`，任何 via 都可以；非 user 身份写 `answer.denied` 事件（R6.13）。答复只写 answer 与 Decision，不经过授权快照代码路径。

**修复 C-1～C-5：**

| 冲突 | 改动 |
| --- | --- |
| C-1 | `App.submit` 在 via≠command_center/cli 时忽略 `start` 并保持 DRAFT；`start: true` 来自非本地渠道时返回字段级警告 |
| C-2 | `tasks_start` 进入 HIGH_RISK |
| C-3 | 项目工作区根目录授权移到 `ui init`（本地注册），任务级授权快照只在 `confirm_start` 中生成 |
| C-4 | channelClass 由凭据固定，MCP 凭据永远不具备高风险权限 |
| C-5 | `tasks_answer` 检查 identity=user |

**威胁边界（MVP 边界，O-3 已决定）。** **Baton 不防御以用户权限运行的恶意代码。** 所有凭据都在同一 OS 用户下，任何以该用户运行、可读文件的进程都能读取 `user.local`，也能直接读写钥匙串与数据库。channel 分离只防止协调 Agent 或 MCP 客户端经 Baton 的接口（HTTP、MCP_Gateway、Telegram 回调）越权（R15.12）。以下缓解措施只提高误用门槛，不构成对同用户代码的安全边界，也不作为验收项：

| 措施 | 状态 |
| --- | --- |
| `user.local` 优先存 macOS 钥匙串（`security add-generic-password`），无钥匙串时回退到 0600 文件（R15.2） | [新增] |
| 执行 Agent 的 `sandbox-exec` 配置增加 `(deny file-read* (subpath <state>/tokens))` 与钥匙串文件读拒绝；Claude 审查者虽然只开放 `Read` 工具，Read 仍可读任意路径，需要同样的读拒绝 | [新增][待实测] |
| 本机 CLI 执行高风险操作前打印与确认框相同的信息，要求在 TTY 中输入确认词；无 TTY 时需要 `--confirm <操作摘要哈希>` | [新增]；只增加摩擦，不构成安全边界 |

### 2. Gate（R1）

[已验证，P3] `Core.finish` 在 `Store.tx`（`BEGIN IMMEDIATE`）中检查 FINALIZE 阶段、无活动 run、状态版本、未答请求、活动写入者、`validatePipelineGate`（当前候选、授权、输入序号、检查、独立审查、Finding 复验、人工验收）、输入消费与未决 Effect。

改动 [新增，P5]：

| 项 | 设计 |
| --- | --- |
| 全部不满足条件 | 新增纯函数 `evaluateGate(facts: GateFacts): { ok: boolean; failures: { condition: GateCondition; evidenceIds: string[]; missing?: string }[] }`。`validatePipelineGate` 改为调用它，`ok=false` 时抛出带 `failures` 的 `GateRejected`；`Core.finish` 捕获后回滚主事务，再用单独事务写入 `gate.rejected` 事件（R1.2、R1.7） |
| 条件名 | `candidate_current`、`check:<id>`、`review_pass`、`finding:<id>`、`human_acceptance`、`open_requests`、`unconsumed_inputs`、`active_writer`、`stop_confirmation`、`evidence_purged:<id>`、`evidence_ineligible:<id>`、`contract_revision_applying` |
| 必需检查（R1.1、R20.9、R20.14）[新增，P6-g] | `GateFacts.requiredChecks` 取任务绑定的 check_set_version 中 `required = 1` 的项（见 15.7）。每项需要一条绑定当前 candidate_id、spec_version、该版本与该检查项的 CheckRun，并按 `checkVerdict`（15.4）重算是否通过，不信任 CheckRun 上保存的结论；记为已知失败的项只在失败标识是基线标识子集时通过。`check:<itemId>` 不满足时 `missing` 为 `check_run`、`new_failures`（附新增标识）、`failure_ids_unavailable` 或 `infra:<原因>`。最近一次 CheckRun 为 infra 时记 `infra:dependency_cache_missing`（或 15.6 的其他 infra 原因）并附 lockfile 哈希，`gate.rejected` 事件注明“依赖缓存缺失”（R20.26）；之后取得 pass 的 CheckRun 时按 R1.1 重新判定。`check_set_version` 为 NULL 的 v6 之前任务沿用 `Pipeline.checkIds` |
| 提交钩子（R25.3）[新增，P6-l] | 每个绑定了 check_set_version 的任务另有一项必需检查 `check:commit_hooks`（“提交钩子”），由候选冻结时 20.2 产生的 CheckRun 满足；它不在 `check_set_items` 中，不随检查集合版本变化。仓库没有钩子时该 CheckRun 为 pass。只有 pre-commit 的失败或超时写不通过的 CheckRun；commit-msg 失败不写 CheckRun、不计为必需检查失败（R25.34），此时候选提交尚未创建，任务没有新的当前候选，Gate 按 `candidate_current` 不满足拒绝 DONE |
| 失去门禁资格的证据（R6.8、R19.7） | 带 `ineligibleAt` 的 CheckRun、Review 与人工验收视为缺失，failures 记 `evidence_ineligible:<id>`；即使缺少该标记，绑定的 spec_version 不等于当前值的证据同样不计入（双重约束） |
| 修订应用中（R19.6、R19.16） | 任务存在状态为 applying 的 `contract_revisions` 行时不满足 `contract_revision_applying`，DONE 被拒绝，避免已确认的修订因任务先进入终态而丢失；状态为 pending（未确认）的修订不影响门禁（R19.3），`finish` 置 DONE 的同一事务内把它置 voided（R19.19，见 7.1） |
| 审查条件（R1.1、R2.19） | `review_pass` 满足当且仅当存在一条绑定当前 candidate_id 与 spec_version、verdict 为通过、由非作者 Session 产出的 Review，且满足以下之一：`reviewKind === 'independent'`；或 `reviewKind === 'same_source' && sameSourceSettingAtStart === true`。同源 Review 的快照值为 false 或缺失时，该条 Review 不计入，failures 中记录 `review_pass` 及该 Review ID，`missing` 写 `same_source_setting_off`。Gate 只读 Review 上的快照，不读当前设置，审查开始后修改设置不影响已有 Review |
| 重新评估 | `Workflow.finalize` 记录读取时的 `events.cursor` 与 `inputSeq`；事务内发现变化则放弃并重评，最多 3 次，之后写 `gate.reevaluation_exhausted`（R1.5）。由于 Store 持有控制器锁并使用 `BEGIN IMMEDIATE`，事务内不会并发写入，竞争窗口只在事务外的预读阶段 |
| 绕过拒绝 | 任何把状态写成 DONE 的路径只有 `Core.change(..., 'DONE')`，且只由 `finish` 调用；MCP 与 Agent 没有 set_done 方法。新增 `task.done_denied` 事件，记录 via（R1.8） |
| revert 例外 | `GateFacts.candidate.kind === 'revert' && mechanical === true` 时，`review_pass` 改为 `behavior_restored`（R18.5）；这是唯一例外 |
| 过期证据 | CheckRun、Review 带 `purgedAt` 时视为缺失（R16.9） |
| DONE 不写分支 | `finish` 不调用 git；合并只由 Merge_Queue 发起（R1.6，现状已满足） |

### 3. Review_Orchestrator（R2）

#### 3.1 格式纠正次数：代码现状

`apps/server/src/workflow/workflow.ts` `Workflow.failure()`：审查报告 invalid 时 `format=true`，`formatRetries[candidateId]` 加 1；当 `formatRetries[candidateId] > 1` 或 `infraFailures['review:'+candidateId] > maxInfraRetries`（默认 1）时调用 `core.abort()`，任务进入 FAILED。

| 项 | 代码实际值 |
| --- | --- |
| 每个候选允许的格式纠正 | **1 次**（共 2 份报告：首轮 + 1 次纠正） |
| 纠正方式 | 新启一个审查 run（新 Session），packet 中 `formatError` 只带 `Conflict` 的第一条错误文字，例如 `invalid review binding or structure`，不列字段名与期望值 |
| 预算 | 与基础设施重试共用 `infraFailures` 计数 |
| 用尽后 | FAILED（不是 WAITING_INPUT） |

现有代码只允许 1 次格式纠正；P5 报告写“两次格式纠正机会用尽”，指的是两份报告。PRODUCT_SPEC、ARCHITECTURE 与 R2.4 都规定同一审查者 Session 内最多 2 次纠正（ARCHITECTURE 中 P3 基线的“一次”已标为历史）。**O-1 已决定：** 本设计按最多 2 次实现。

#### 3.2 P5 invalid 的可能原因（来自代码审读，未逐例复核）

| 原因 | 代码位置 |
| --- | --- |
| 整句验收文本作为 ID，要求逐字回填，`exactIds` 严格相等 | `parseReview` 中 `acceptance_results` 与 `task.acceptance` 比较 |
| 只接受“整段为 JSON”或“整段为 ```json 围栏”，前后有说明文字就失败 | `parseReview` 首行的正则 |
| `spec_version` 必须是数字，字符串 `"1"` 失败 | `value.spec_version !== candidate.specVersion` |
| `rechecks` 即使为空也必须出现 | `!Array.isArray(value.rechecks)` |
| 纠正提示只有一条笼统错误 | `Workflow.failure` 传入 `reason` |
| 绑定字段只在 `responseContract` 深处出现一次，前面是大段 diff 与日志 | `Reviews.packet` |

#### 3.3 稳定性机制 [新增，P5-a]

以下措施都不放宽 Gate：绑定校验、只读校验、独立性校验与 Finding 位置校验保持不变；只调整提示词、输出通道与纠正流程。

| 机制 | 设计 | 是否影响门禁 |
| --- | --- | --- |
| M1 短 ID | `Task.acceptanceIds` 由服务端在 spec_version 递增时分配 `AC-1..AC-n`（迁移时为旧任务补齐）；packet 给出 `{id, text}`；校验按短 ID | 否，映射由服务端持有 |
| M2 绑定字段回显 | packet 第一段与最后一段都写 `candidate_id`、`spec_version` 的期望值；`responseContract` 提供已填好绑定字段的骨架 | 否 |
| M3 结构化输出 | 给出 JSON Schema（`const` 固定 candidate_id 与 spec_version，`enum` 固定短 ID）。harness 支持时走原生结构化通道：Claude Code `-p --json-schema`（结果在 `structured_output` 字段）、Codex `--output-schema` 或 app-server 对应参数、ACP 无标准通道时只放在提示中。**O-7 已决定：** 原生通道只在 `work/p0` 隔离仓库对固定版本探测通过、Capability_Registry 中该 harness 版本的 `structured_output` 观测为 verified 且 pass 后才启用（P5-a′ 探测任务）；版本或指纹变化后回到只用提示词，直到重新探测通过 | 否；原生通道的结果仍然经过 `validateReport` 全量校验 |
| M4 提取规则 | `extractJsonObject(raw)`：去掉围栏，扫描平衡括号，要求恰好一个顶层对象；多于一个或没有时 invalid | 否；不做任何字段修补或类型转换 |
| M5 结构化错误 | `validateReport(raw, expected): { ok, report?, errors: { field, kind: 'missing'\|'mismatch'\|'type'\|'invalid', expected?, actual? }[] }`，替代抛出第一条错误 | 否 |
| M6 同 Session 纠正 | 审查 run 首轮回答后不立即关闭输入队列；控制器校验，invalid 时用现有 `deliver` 通道向同一 Session 追加纠正消息，内容列出 M5 的全部字段与期望值；最多 2 次，每次有 120 秒上限（可配置），超时按 invalid 处理。worker 的 `answer` 改为只取最后一轮文本 | 否；每轮仍做 `treeDigest` 只读校验 |
| M7 预算分离 | `Pipeline.formatRetries` 只计格式纠正，上限 2；`infraFailures` 不再被格式失败消耗 | 否 |
| M8 用尽处理 | 2 次纠正后仍 invalid：Review 记为 invalid，任务置 WAITING_INPUT，待答事项列出失败字段与已用次数（R2.5），不再 FAILED | 否；invalid Review 不能满足门禁 |

M6 依赖 harness 在同一会话内接受第二轮输入：Claude Code 与 DSH 在 worker 的 `pending` 循环中已支持多轮 [已验证，P1～P2 投递路径]；作为审查角色的多轮行为 [待实测，P5-b]。

**纠正路径（R2.4、R2.20，O-1、O-6 已决定）：** 纠正请求默认发给同一审查者 Session（same_session）。只有原 Session 不可用时，才向同一 Integration 新启动的 Session 发送（new_session_fallback），新 Session 使用与原审查相同的上下文快照与结构化错误。“不可用”指：Session 进程已退出或崩溃；`deliver` 返回 failed 或在 120 秒内无回执；或该 harness 版本的 `review_multiturn` 观测不是 verified+pass。两种路径的纠正请求合计不超过 2 次。每个审查样本记录一个 `correctionPath`：未发送纠正为 none；只走同 Session 为 same_session；只要发生过一次回退即为 new_session_fallback。

#### 3.4 审查者选择与独立性

现状 [已验证] `Workflow.chooseReviewer` 与 `Reviews.record` 都要求 `kind` 不同且可执行文件不同，即只允许跨 harness。R2.1 保持这一独立审查定义不变；同源审查是单独的、默认关闭的审查类型（O-2 已决定，DD-10）。

**Review.reviewKind [新增]：** `'independent' | 'same_source'`。v5 迁移把已有 Review 全部记为 independent（P4 代码只产生跨 harness 审查）。同源 Review 另带 `sameSourceSettingAtStart: boolean` 与 `sameSourceSettingRef`（生效设置行与审计事件 ID）。`Reviews.record` 的独立性校验分两支：independent 要求 harness 不同、非作者 Session、作者已停止、审查角色 verified、不复用会话历史（现状规则）；same_source 要求 harness 相同，其余条件相同，且 `sameSourceSettingAtStart === true`。

**同源审查设置的存储 [新增，P6-a]：** 表 `review_settings`（见 v6）每个作用域一行：`scope ∈ {project, task}`、`scope_id`、`same_source_allowed`、`updated_by`、`via`、`updated_at`。没有行时值为关闭。任务的生效值为 `project.allowed || task.allowed`；任务级只能“允许”或撤销自己的允许，不能覆盖项目级开启。写入只经 `review_settings_set`，它在 HIGH_RISK 表中，因此只接受 identity=user 且 via ∈ {command_center, cli}；同一事务写入 `review_setting.changed` 事件（操作者、渠道、作用域、旧值、新值、时间），其他渠道按 R15.11 拒绝并写 `permission.denied`（R2.15）。

**审查者选择：** `Router.selectReviewer(snapshot)` 是纯函数，输入包含任务的生效同源设置：

| 步骤 | 规则 |
| --- | --- |
| 1 | 过滤合格独立审查者：审查角色 verified、harness 与作者不同、非作者 Session。R2.14：作者为 Claude 且存在合格的非 Claude 审查者时只从非 Claude 中选 |
| 2 | 有合格独立审查者：选中，`reviewKind = independent` |
| 3 | 没有，且生效同源设置为关闭（默认）：`chosen = null`，任务 WAITING_INPUT；待答事项列出每个被排除 Integration 缺少的认证项，以及“对指定 harness 运行审查角色实测”和“在指挥台或本机 CLI 开启同源审查设置”两个动作（R2.2） |
| 4 | 没有，且生效设置为开启：从与作者 harness 相同、审查角色 verified 的 Integration 中选一个，拒绝作者 Session；为其启动新 Session，不传入作者会话历史（R2.16） |

步骤 4 在启动审查的同一事务内创建 Review 占位记录，写入 `reviewKind = same_source`、`sameSourceSettingAtStart = true` 与设置引用（R2.17、R2.19）。审查进行中设置被关闭不会中止该审查；Gate 只看快照。Report_Builder 把同源审查记为偏差，在 L1 显示“同源审查”标签。

#### 3.5 第二审查者认证（R2.12～2.13）[新增，P5-b]

`Reviews.certifyReviewer` 已要求 `readonlyEvidence.denied`、`cleanup.quiescent` 与有效审查。扩展：

| 实测项 | DSH（ACP） | Codex |
| --- | --- | --- |
| 只读边界 | worker 已在 `environment !== 'dsh'` 时用 `sandbox-exec` 拒绝写入；`environment === 'dsh'` 分支需补同样的写拒绝与金丝雀写入探测 | app-server 只读沙箱策略 [待实测] |
| 前后不变 | `treeDigest` 与分支 revision 前后一致（新增 revision 对比） | 同 |
| 契约 | 连续 3 次探测报告首轮 `validateReport.ok` | 同 |

探测在 `work/p0` 的隔离仓库运行，每个探测有总超时与进程树清理；不使用 Baton 主仓库。R2.13：审查结束时 `treeDigest` 或 revision 变化，Review 记为 invalid，改动文件写入事件，并给该 Integration 追加 `readonly: fail` 观测。

#### 3.6 指标（R2.6～2.11）

| 字段 | 位置 |
| --- | --- |
| `firstRoundValid`、`corrections`（0～2）、`correctionPath`（none / same_session / new_session_fallback）、`finalValid`、`real`（fake driver 为 false）、`reviewKind`、`harness`、`provider`、`model` | Review 文档 |
| 每轮报告：`round`、`path`（initial / same_session / new_session_fallback）、`session_id`、`ok`、`errors` | 新表 `review_rounds` |
| 采纳：`overturned`、`by`（approval 或复审 id） | 新表 `review_outcomes` |

| 指标 | 样本 | 分组 | 用途 |
| --- | --- | --- | --- |
| 首轮契约有效率 `metrics.reviewContract` | `real=true` 且 `reviewKind=independent` 的已结束审查，**不论 correctionPath 为何都计入**；k 为 `firstRoundValid=true` 的条数 | harness、provider、model、总体 | P5-05 退出条件（只看总体） |
| 纠正成功率 `metrics.correctionSuccess` | 某路径下发送过 ≥1 次纠正的已结束审查；k 为 `finalValid=true` 的条数 | 按 correctionPath（same_session、new_session_fallback）分别计算，不合并；new_session_fallback 单独列出 | 只记录与展示 |
| 审查结论采纳率 `metrics.reviewAdoption` | 已有后续人工验收或复审结果的审查 | harness、provider、model | 只记录与展示 |
| 同源审查统计 `metrics.sameSource` | `reviewKind=same_source` 的样本：次数、首轮契约有效率、采纳率 | 总体与 harness | 只记录与展示（R2.18） |

每个比率都返回 `{ n, k, rate, ci: [lo, hi] }`，界面与报告必须同时显示 n 与区间上下限（R2.9）。只有 `reviewContract` 带 `status: 'pass' | 'insufficient_samples' | 'below_target'`：`n<17 → insufficient_samples`；否则 `lo ≥ 0.80 → pass`，其余 `below_target`。`real=false` 不计入任何指标。同源样本不进入首轮契约有效率、P5-05 样本、R2.14 跨工具闭环证据与任何“独立审查”计数。纠正成功率、采纳率与同源统计都不进入 `evaluateGate` 与阶段出口。

#### 3.7 Clopper-Pearson 计算（DD-5）

`apps/server/src/domain/stats.ts`，无外部依赖：

```ts
lnGamma(z)             // Lanczos 近似（g=7，9 个系数）
ibeta(x, a, b)         // 正则化不完全 Beta I_x(a,b)，Lentz 连分式；x>(a+1)/(a+b+2) 时用 1-I_{1-x}(b,a)
betaQuantile(p, a, b)  // 在 [0,1] 二分 200 次，求 I_x(a,b)=p
clopperPearson(k, n, alpha = 0.05): [lo, hi]
  lo = k === 0 ? 0 : betaQuantile(alpha/2, k, n-k+1)
  hi = k === n ? 1 : betaQuantile(1-alpha/2, k+1, n-k)
```

输入校验：`n`、`k` 为整数且 `0 ≤ k ≤ n`、`n ≥ 1`，否则抛错。设计时已用同一算法的原型脚本核对以下向量（容差 1e-4）：

| k/n | 下限 | 上限 | 说明 |
| --- | --- | --- | --- |
| 8/10 | 44.39% | 97.48% | 需求示例 |
| 17/17 | 80.49% | 100% | 下限首次 ≥80% |
| 16/16 | 79.41% | 100% | 全有效也不达标 |
| 1/6 | 0.42% | 64.12% | P5 首轮有效 1/6 |
| 0/10 | 0% | 30.85% | |
| 50/100 | 39.83% | 60.17% | 对称性 |
| 1/1 | 2.50% | 100% | |

边界核对：`k=n` 时 `lo = (alpha/2)^(1/n)`，`k=0` 时 `hi = 1-(alpha/2)^(1/n)`，可作为解析参照。

### 4. Capability_Registry 与 Router（R3）

现状 [部分]：`Integration.observations` 嵌在 integrations 文档中；`observe()` 先删除同能力的旧观测再写新观测（覆盖，违反 R3.1）；`result` 只有 pass/fail/unknown，没有证据级别；`eligible()` 在 `Registry.signature(r) !== r.fingerprint` 时返回 false，这已覆盖二进制或运行脚本变化（R3.3 的一部分）。

| 改动 | 设计 |
| --- | --- |
| 追加观测 | 新表 `capability_observations`（v5），`observe()` 只插入；`latest(integration, capability)` 按 `observed_at, id` 取最新 |
| 证据级别 | `evidence_level ∈ {declared, verified, unknown}` 与 `result ∈ {pass, fail, inconclusive}` 分列；`register()` 为 `declared` 列表写 declared 观测 |
| 判定 | `roleVerified(int, role)`：所需能力的最新观测都为 verified+pass，且 `harness_version`、`env_fingerprint` 等于当前值 |
| 待验证 | `register()` 检测到版本或指纹变化时，写 `capability.pending` 事件；判定自然失败，不删旧观测 |
| 迁移 | 旧 `observations[]` 转成 verified 行，`result` 原值（unknown→inconclusive），`observed_at` 取迁移时间并标注 `migrated: true` |

**Router [新增，P6-c；最小形态 P5-e]：**

```ts
// apps/server/src/workflow/router.ts，纯函数
route(input: {
  task: {
    id, phase, authorIntegrationId?, authorSessionId?, preference?: string[],
    developerPreference?: { integrationId: string; model?: string | null } | null, // R6.14～18（决策 0021）
  },
  integrations: IntegrationSnapshot[],   // id, kind, roleVerified, quota, runtimeStatus, maxConcurrency, activeRuns, recentVerifiedSuccesses
  ruleVersion: string,
}): RoutingDecision
```

| 步骤 | 规则 |
| --- | --- |
| 过滤 | 角色已验证；`quota.state !== 'limited'`；在线且有空闲槽位；审查阶段排除作者 Session；改派时排除本次失败的 Integration |
| 拒绝原因 | `role_unverified`、`quota_limited`、`no_slot`、`author_session`、`failed_this_attempt`、`same_harness`（同源设置关闭或存在独立候选时），每个被排除者至少一条 |
| 审查阶段 | 按历次写入者与生效下限判定独立性。存在合格独立审查者时只在其中排序，即使满载也不降级。同 harness 候选记 `same_harness`。只有明确允许同源且下限允许 L1、没有合格独立审查者时，其他同源集成才可进入排序，选中结果标 `reviewKind = same_source`。**完全忽略 `developerPreference`**（R3.9、R6.15） |
| 开发/修复模型解析 | 仅在开发与修复阶段生效：`developerPreference.integrationId` 置于偏好排序最前；若最终 `chosen === developerPreference.integrationId`，则 `effectiveModel = developerPreference.model ?? null`（`null` 表示沿用工具默认）；若指定工具因 `quota_limited`、`role_unverified` 或 `failed_this_attempt` 被排除而选中其他合格工具，则 **`effectiveModel = null`**（绝不跨工具透传模型名），并标记 `deviatedFromUserChoice = true` 与 `deviationReason`（R3.9） |
| 排序键 | `[审查独立性降序(仅审查), 任务指定开发工具优先(仅开发/修复), 用户/项目偏好序号, Claude 作者时非 Claude 优先, runtimeStatus idle 优先, activeRuns 升序, recentVerifiedSuccesses 降序, integration_id 字典序]` |
| 输出 | `{ chosen: id \| null, effectiveModel: string \| null, requestedPreference?: { integrationId, model }, deviatedFromUserChoice: boolean, deviationReason?: string, candidates: [{ id, eligible, scoreParts, rejected: reason[] }], ruleVersion, inputDigest }` |

`inputDigest` 是输入快照的哈希，RoutingDecision 同时保存完整输入快照，用于 R3.8 的重算比对。正常入口由 `App.tick` 调用 `Scheduler.evaluate()`。`Workflow.tick` 在准备执行上下文前取得计划，`launchPlanned` 在同一 `Store.tx` 内复读版本和全局容量，用 `routeFull` 复算并比对计划，调用 `Core.launch()`，写入 `routing_decisions`、尝试、执行权、启动意图与流水线。事务失败则整组回滚（R3.4）。`chosen === null` 时按 41.2 的矩阵区分资格缺口与暂时满载。只有资格缺口才调用 `Core.ask()`（R3.6）。

### 5. 改派与交接（R4）

现状 [已验证，P2-03]：`Contexts.handoff(access)` 要求无 activeRun、无 ownership、所有 Attempt 已停止，生成交接内容与 ContextSnapshot。[部分] P4 Workflow 中开发者固定在 pipeline，`failure()` 只做同一开发者的重试；P5 Codex 额度失败直接 FAILED。

| 步骤 | 设计 |
| --- | --- |
| 失败分类 | worker 的 `classify()` 结果映射为 `Attempt.failureKind ∈ {quota, auth, invalid_model, timeout, contract_invalid, infra, conflict, unknown}`；`errors.classify`（`packages/harness/errors.py`） 已识别 `usage_limit_exceeded` 一类错误 [已验证，P0-04]，P6 补充模型不存在/不支持/无权限归类为 `invalid_model`（不触发自动重试或静默降级，直接进入 WAITING_INPUT，由本地渠道选择“改回工具默认模型并重试”或“更换开发模型”，见 R6.18） |
| 进入恢复 | quota/auth：同一事务内结束 Attempt、写 failureKind、任务置 RECOVERING、为该 run 写 cancel Effect（停写确认请求） |
| 停写确认 | 复用 `Core.ack` 的 `stopped === true` 回执与 `driver.inspect(runId) === 'stopped'`；`stopRequestedAt + 120s`（`Task.stopConfirmTimeoutMs`）未确认则 WAITING_INPUT，并列出 Attempt、Integration、pid 与原因 |
| 改派 | 确认后：`budget > 0`、`reassignments < maxReassignments(2)`、`Router.route()` 有合格者 → `Pipeline.developer` 改为新 Integration，`Contexts.handoff()` 生成交接包，`validateHandoff()` 通过后 launch |
| 交接包字段 | 在现有内容上增加结构化头部 `HandoffHeader`：task_id、spec_version、acceptanceIds、candidate_revision、base_revision、evidence_ids、open_finding_ids、failed_attempts[{runId, failureKind, ref}]、unconsumed_inputs、budget{remainingMs, remainingRepairs}、event_cursor |
| 校验 | `validateHandoff(header, facts)`：缺任一必需项或集合不等于事实时拒绝，任务 WAITING_INPUT 并列缺失项（R4.9） |
| 预算为 0 | FAILED，保留候选与证据（R4.10） |
| 偏差与介入 | 改派完成写 `task.reassigned` 事件；Report_Builder 记为偏差；失败到新启动之间的用户操作计入介入 |

### 6. 可靠投递与事件去重（R5）

R5.1～5.5、5.7～5.9 [已验证，P1、P4]：事务内写状态、事件与 Effect；`generation` 与 `run_id` 拦截旧回调；`ownership` 表保证单写入者；delivered 不当 consumed；重启后 `Core.recover()` 先对账。R5.4 的拒绝只作用于发出请求的任务：`ownership` 冲突时请求方保持 RECOVERING 或 WAITING_INPUT 并写拒绝事件，未确认执行所属的任务状态不变（例如按 R19.6 保持 RUNNING 并带 `stopRequested='contract_revision'`）。

R5.6 [新增，P5-c]。P5 中约 1100 条重复事件的来源：`Core.unknown()` 每次调用 `change(t, 'RECOVERING', 'effect.unknown')`，即使状态已经是 RECOVERING，也会让 `version` 加 1 并插入一条事件；`recover()` 中的 `execution.unknown` 同理。

| 改动 | 设计 |
| --- | --- |
| 列 | `events` 增加 `dedupe_key TEXT`、`repeat_count INTEGER NOT NULL DEFAULT 0`、`last_seen_at INTEGER`，并建 `(task_id, dedupe_key, cursor)` 索引 |
| 判定 | `Core.unknown(e, error)`：若 `e.status === 'unknown' && e.error === error && t.status === 'RECOVERING'`，只执行 `UPDATE events SET repeat_count = repeat_count + 1, last_seen_at = ? WHERE cursor = (SELECT MAX(cursor) FROM events WHERE task_id = ? AND dedupe_key = ?)`，不调用 `change()`、不加 version |
| 键 | `effect.unknown:<effectKey>:<errorHash>`、`execution.unknown:<runId>` |
| 状态变化 | 状态或错误变化时照常写新事件 |
| Feed | `App.syncEvents` 只同步新 cursor；重复计数通过 `tasks_get` 读取 |

### 7. Contract_Builder（R6）[新增，P6-b]

扩展现有 `App.submit`（已有 inputId 幂等与 DRAFT）与 `tasks_define`。

| 接口 | 渠道 | 行为 |
| --- | --- | --- |
| `tasks_submit` | 全部 | 创建 DRAFT |
| `draft_import` | user（任意渠道） | 保存 `ImportedDiscussion{content_ref, sha256}`；提取结论为来源 imported 的字段；识别出的指令列入 `ignored_instructions` |
| `baton_propose_task` | 任意 via；执行 Agent 与 Coordinator 凭据被拒；discussion 只能更新自己的草稿（见 1.2） | 入参 `ProposedTask{ title, goal, scope[], acceptance[], rejected_alternatives[{option, reason}], open_questions[], source{ harness, session_hint }, draftRef?, inputId }`；带 `draftRef` 时按 21.5a 合并进已有草稿，经 `proposed-task.v1` Schema 校验；`ImportedDiscussion` 记 `kind = 'pushed'`、提交者身份与哈希；字段来源 imported；`open_questions` 只作候选，经 `isBlocking(q)` 判定后才成为 OpenQuestion；`rejected_alternatives` 写为 `kind = 'rejected_alternative'` 的 Decision（decided_by 记提交者身份，via = mcp，不计人工介入）；路径引用经 `checkPaths` 校验。限制：正文 ≤ 64 KiB，同一项目每 10 分钟 ≤ 10 次，超限 429 并写 `draft.propose_denied`。相同 inputId 返回首次草稿 ID。成功写 `draft.proposed`（feed，“今天”页据此显示新草稿） |
| `draft_session_list` | command_center_only | 只读扫描 `~/.claude/projects/<编码后的仓库路径>/` 与 `~/.codex/sessions/`（按会话记录的 cwd 等于项目仓库 realpath 过滤），每类最多 20 条，返回标题、开始时间、消息数与 `formatSupported`；只读元数据和首行，有界（2 秒、200 个文件）；结果只存于本次弹窗会话的内存 |
| `draft_session_read` | command_center_only | 入参 sessionRef 必须来自本次 `draft_session_list`；按已实测的格式解析出用户与助手的文本消息，丢弃工具调用原文；经 `redact()` 剔除凭据片段；之后按 `draft_import` 处理（`kind = 'session'`），会话原文不进入交接包与其他 Agent 的上下文。格式未实测的版本返回 422 `session_format_unsupported` |
| `draft_answer` | identity=user，任意 via | 问题置 answered；写 Decision（via、decided_by=user 或经校验的 user 身份）；字段来源改为 user；返回下一个阻断性问题 |
| `tasks_submit` 的手工模式 | 沿用提交权限 | `manual: true` 和 `start: false` 创建可为空的草稿，保留输入 ID 去重，跳过调查入队。草稿内通过 `draft_edit` 保存字段。 |
| `tasks_pause` | 沿用任务管理权限 | 排队时进入 PAUSED，已有执行时通过 Core 请求停写，收到确认后进入 PAUSED。恢复尚未派发的草稿任务保留既有授权和排队顺序。 |
| `tasks_draft_start` | 高风险 | `mode: 'confirm' | 'defaults'`；一个事务内：先按 `checkSetGate`（15.7）检查项目，不满足时 409 `check_set_unconfirmed` 且不写任何行；再校验完整性、defaults 时把 open 阻断问题按推荐项置 defaulted、写 Decision、绑定 check_set_version、写 `authorizations`（绑定 spec_version 及当前 `developerPreference` 快照）、写介入事件、DRAFT→QUEUED |
| `draft_developer_preference_set` | `channel_only` | 任务必须为 DRAFT（非 DRAFT 返回 409 `task_not_draft`）；入参 `{ taskId, integrationId: string \| null, model?: string \| null }`。`integrationId === null` 恢复“自动分配”；非空时要求该 Integration 的 `developer` 角色已 `verified + pass`（否则 409 `developer_integration_unverified`）。`model` 非空时经 `validateModelId` 校验（1～128 字符，`/^[A-Za-z0-9._:@/-]+$/` 且不以 `-` 开头，否则 422 `invalid_model_id`）。不计人工介入、不触发能力认证重测、外部推送与协调者不可调用（R6.14～17） |
| `integration_models_list` | 只读（`projectAccess`） | 返回各已注册 Integration 的开发角色认证状态、额度状态及可选模型列表（含“跟随工具默认”）；ACP 工具取探测/会话初始化缓存的 `integrations.model_options_json`，Claude Code / Codex 取本机配置文件解析与内置常用预设；**不发起额外模型推理或网络请求**（R6.15） |
| `developer_model_recover` | `channel_only` | 仅当任务因 `invalid_model` 处于 WAITING_INPUT 时可用；支持 `action: 'use_default'`（清空 `developer_model`）或 `'change_model'`（更新校验后的 `developer_integration_id`/`developer_model`），写 Decision 并重新置回 QUEUED（R6.18） |
| `contract_revision_*` | 本地渠道（见 1.2、DD-13） | 任务离开 DRAFT 后修改目标、范围或验收条件，包括越界扩大范围（R6.8、R9.4），见 7.1 |

**开发模型参数传递（R6.15、R6.17，决策 0021）：** 仅当 `RoutingDecision.effectiveModel` 非空时向开发/修复执行器传参，且一律通过 argv 数组或协议字段（不经 shell 拼接）；为 `null` 时不传覆盖参数，沿用工具本机默认。Claude Code 传 `['--model', model]`；Codex 传 `['-m', model]`；ACP（含 DSH）在 `session/new` 后调用 `session/set_config_option({ configId: 'model', value: model })`，不支持或被拒时归类 `invalid_model`。各工具具体参数须在 P6.2 的 `work/p0` 隔离仓库实测并核对返回 `actual_model`（[待实测]）。

Coordinator 不经 MCP 写草稿：来源为 coordinator 的字段、OpenQuestion 与 Assumption 只由第 21 节的协调者调查产生，服务端校验其结构化输出后写入。

**启动按钮可用性（R6.10、R20.36）：** 纯函数 `startAvailability(draft, gate: CheckSetGate)` 返回 `{ confirm, defaults }`，每项为 `{ available, reasons[] }`。草稿部分不变：“确认并启动”在缺少必需字段或有 open 阻断问题时不可用，原因列出这些字段与问题。`gate.ok === false` 时两个按钮都不可用，原因追加 `check_set_missing`（“项目尚无已确认的必需检查集合”）或 `check_set_proposal_open`（“存在待处理的检查集合更新提议”），并带 `settingsLink = /settings/projects/<projectId>/checks`。`tasks_get` 在服务端用与授权事务相同的 `checkSetGate` 计算该值，Command_Center 只渲染返回结果；检查集合或提议变化时经 SSE 推送新值。

阻断问题展示规则：`blocking=1 AND state='open'` 按 `created_at` 取第一个；选项 2～4 个且恰好一个 `recommended`，外加固定选项 `coordinator_decides`。`DRAFT` 期间 `Router` 不处理该任务，也不创建 worktree：现状 `App.submit` 在提交时就创建 worktree，改为在 `tasks_draft_start` 成功后由 Router 派工时创建（R6.3）。

#### 7.1 启动后修改契约（R19、R6.8、R9.4）[新增，P6-b]

**现状 [已验证，P1～P2，但与 R19 不一致]：** `Core.revise(id, goal)` 在一个事务内改写目标、`specVersion++`、把未答事项置 superseded，然后在有活动 run 时调用 `stop(t, 'revision')`；停止回执到达后 `stopped()` 把任务置 QUEUED。也就是先应用、后停止：运行中的 Agent 在停止前一直以旧契约写入，而任务已经是新 spec_version，违反 R19.6～19.7。P6 起 `Core.revise` 只保留给 P1～P2 的测试与 `apps/server/src/cli/native.ts`，不从 `App.dispatch` 可达；服务接口上的启动后修改只经本节流程。`stopRequested` 增加取值 `contract_revision`，原值 `revision` 保留给 `Core.revise`。

**待定修订（DD-12）：** 每份修订是 `contract_revisions` 的一行（见 v6）。需求中的“待定修订”对应 state ∈ {pending, applying}：

| state | 含义 | 任务事实 |
| --- | --- | --- |
| pending | 用户编辑中，尚未确认 | 全部不变，Agent 继续运行（R19.3） |
| applying | 已确认，等待停写确认后应用 | 全部不变；任务按下表处于 RUNNING（带 stop_requested）、RECOVERING 或 WAITING_INPUT |
| applied | 已在一个事务内应用 | spec_version = base_spec_version + 1 |
| cancelled | 用户取消（pending 时，或停写确认超时后选择“取消修改”） | 不变（R19.5） |
| voided | 任务进入 DONE、FAILED 或 CANCELLED 的同一事务内作废（`voided_terminal_status` 记录终态） | 不变（R19.19） |

```mermaid
stateDiagram-v2
  [*] --> pending: contract_revision_create
  pending --> pending: contract_revision_update
  pending --> cancelled: contract_revision_cancel
  pending --> voided: 任务进入终态（同一事务）
  pending --> applied: confirm（无未确认执行，直接应用）
  pending --> applying: confirm（RUNNING / RECOVERING / WAITING_INPUT 且有未确认执行）
  applying --> applied: 取得停写确认（同一事务内应用）
  applying --> applying: 超时（stop_status=timed_out）/ 重试停止 / 停止窗口内的取消被拒（409）
  applying --> cancelled: 超时后“取消修改”
  applying --> voided: 任务被取消或失败（同一事务）
  applied --> [*]
  cancelled --> [*]
  voided --> [*]
```

每个任务同时至多一份 pending 或 applying 修订（部分唯一索引）；再次创建返回 409 与已有修订 ID。applied、cancelled 与 voided 为终态，触发器禁止再修改。

**服务操作：**

| 方法 | 参数 | 行为 |
| --- | --- | --- |
| `contract_revision_create` | `taskId`、`diff`、`origin: 'manual' \| 'scope_violation'`、`originRef?`、`idempotencyKey` | 校验任务状态（DRAFT 返回 409 并提示用草稿编辑；终态按 R19.12 拒绝）；写 pending 行（`base_spec_version` = 当前值、`created_by`、`channel`）与 `contract_revision.created` 事件。`origin=scope_violation` 时 `diff.scope_paths.add` 预填当前 Candidate 的 `scopeViolations`，用户可改 |
| `contract_revision_update` | `revisionId`、`diff` | 只对 pending 生效，替换 diff，写 `contract_revision.updated` |
| `contract_revision_get` | `revisionId` | 只读；返回 diff 与 `revisionPreview()` 的结果及其 `previewDigest` |
| `contract_revision_confirm` | `revisionId`、`previewDigest`、`idempotencyKey` | 见下文“确认” |
| `contract_revision_cancel` | `revisionId` | pending 时直接取消；applying 时只在停写确认已超时（`stop_status ∈ {timed_out, confirmed}`，后者是超时后迟到的回执）时接受（R19.10、R19.17“取消修改”）；`stop_status = requested`（停止窗口，含“重试”后重新发出的请求）时返回 409，见下文“停止窗口内的取消”（R19.18，O-13 已决定）；applied、cancelled、voided 返回 409 |
| `contract_revision_retry_stop` | `revisionId` | 只在 applying 且 `stop_status ∈ {timed_out, confirmed}` 时接受，见“超时” |

`diff` 只含被修改的字段：`goal?`、`scope_paths?{ add[], remove[] }`、`acceptance?{ add[], remove[AC-n], edit[{id, text}] }`。`applyDiff(spec, diff)` 是纯函数，结果必须满足 R6 的必需字段非空，路径经 `scope.normalize`，否则 create/update 返回 400 并列出字段。

`revisionPreview(task, revision, facts)` 是纯函数，返回 R19.4 要求的内容：逐字段差异、`specVersion: { from: N, to: N+1 }`、将失去门禁资格的 CheckRun、Review 与人工验收 ID、`requiresStop`（是否存在活动写入者或未确认执行）与 `plan`（下表的分流结果）。`previewDigest` 是该结果的哈希。确认请求的 `previewDigest` 与服务端当前重算值不同时返回 409“预览已变化”，Command_Center 与 CLI 重新显示后再确认，从而保证用户确认的就是最后看到的后果。

**确认：** `contract_revision_confirm` 在一个 `Store.tx` 中：先检查修订状态，voided 时返回 409“任务已结束，这份修改已作废”，响应带 `suggestedAction: { kind: 'create_related_task', fromTaskId, diff }`（与下表 `reject_terminal` 相同），写 `contract_revision.rejected`，修订、任务状态、契约字段、spec_version 与证据不变（R19.19、R19.12）；cancelled 或 applied 返回 409。之后校验 `previewDigest`、`base_spec_version` 等于当前 spec_version；写 `confirmed_by`、`confirmed_via`、`confirmed_at`；调用 `Interventions.record(kind='contract_revision', idempotencyKey)`（R19.14，相同 key 只计 1 次）；写 `contract_revision.confirmed`；然后按纯函数 `revisionPlan(task, unconfirmedRuns)` 分流：

| 任务状态 | 条件 | plan | 处理 | 需求 |
| --- | --- | --- | --- | --- |
| DONE、FAILED、CANCELLED | — | `reject_terminal` | 409，事实不变；响应带 `suggestedAction: { kind: 'create_related_task', fromTaskId, diff }`，复用 P4-02 的 `Relation` 创建关联新任务并预填 diff | R19.12 |
| DRAFT | — | `reject_draft` | 409，提示用草稿编辑（R6） | R6.8 |
| RUNNING | 存在活动 run | `request_stop` | 修订置 applying（`stop_path = own_request`、`stop_status = requested`、`stop_requested_at`、`stop_run_ids`）；调用 `Core.stop(t, 'contract_revision')`：任务保持 RUNNING，写 `stop.requested{reason: contract_revision}` 与 cancel Effect；`Workflow` 在 `stopRequested` 非空时不再创建新的 run 或派工 | R19.6 |
| RUNNING | `stopRequested ∈ {cancel, budget}` | `reject_stopping` | 409，任务正在取消或已耗尽预算，修订保持 pending | R19.6 |
| RECOVERING | — | `reuse_recovery_stop` | 修订置 applying（`stop_path = recovery`），不新写 cancel Effect，计时起点取恢复流程停写请求的发出时间 | R19.16 |
| WAITING_INPUT | 存在未确认执行 | `wait_retry` | 修订置 applying（`stop_path = unconfirmed`、`stop_status = timed_out`），任务保持 WAITING_INPUT，“需要你”给出“重试”与“取消修改” | R19.17 |
| QUEUED、PAUSED | 有活动 run 或未确认执行（含异步基线检查） | `request_stop` | 与 RUNNING 共用停止请求、复用和取消或预算耗尽时的拒绝规则。收到停写证明后才应用，保持原状态 | R19.6、R19.11 |
| QUEUED、PAUSED、WAITING_INPUT | 不存在未确认执行 | `apply_now` | 同一事务内调用 `applyRevision()` | R19.11 |

`unconfirmedRuns(task)` 包括该任务名下持有 `ownership` 的运行、尚未 stopped 的 Attempt 和待领取、运行中或停写不明的任务操作。RUNNING 状态下 `stopRequested ∈ {pause, wait, policy}` 已有停止进行中时，复用该停止请求，把原因改为 `contract_revision`（与 RECOVERING 的复用相同），不新写 cancel Effect。RUNNING 时被停止的可以是开发者、审查者或检查进程：它们都绑定旧 spec_version，统一走停写确认。

**应用步骤 `applyRevision(tx, revision, actor)`（R19.7，DD-6 的事务外壳）：** 在调用方的事务内按顺序执行，任一步抛错则整个事务回滚：

1. 断言修订为 pending（`apply_now`）或 applying，`base_spec_version` 等于任务当前 spec_version，且 `unconfirmedRuns(task)` 为空。读取任务的 `queue_key`，第 9 步结束时断言其未变。
2. `spec = applyDiff(spec, diff)`；`specVersion += 1`；按 M1 为新 spec_version 分配验收短 ID（`acceptanceIds`），`scopePaths` 随 spec_version 版本化。
3. 写 Decision：`kind = 'contract_revision'`（`origin = scope_violation` 时为 `scope_expand`），`decided_by`、`via` 取确认者，`spec_version` 为新值，`doc.revisionId`。
4. 写 `authorizations`（`task_id`、新 spec_version、`decision_id`、`via`）。`authorizations.via` 的 CHECK 只允许本地渠道。
5. 对绑定旧 spec_version 的全部 CheckRun、Review 与人工验收写 `ineligibleAt`、`ineligibleReason = 'spec_version_superseded'`、`supersededBySpecVersion`，写一条 `evidence.ineligible` 事件列出 ID；证据正文与旧 Candidate 保留，Gate 按第 2 节不再计入。当前 Candidate 不变，但其 spec_version 已过期，不满足 `candidate_current`，新 Attempt 冻结的候选才可能进入 REVIEW。
6. 把旧 spec_version 下仍未答复的事项置 superseded（沿用 `Core.revise` 的处理）；越界修订另把对应的 scope_violation 事项置 resolved。
7. 修订置 applied（`applied_spec_version`、`decision_id`、`authorization_id`、`applied_at`），清除 `stopRequested`，写 `contract_revision.applied`（新旧 spec_version、证据 ID 数、等待时长）。
8. 设置 `task.nextLaunch = { reason: 'contract_revision', revisionId, specVersion }`，并按调用路径转移状态：

| 路径 | 状态转移（全部在同一事务内） |
| --- | --- |
| RUNNING 停写确认后 | `Core.stopped()` 见到 `contract_revision`：RUNNING→PAUSED（`execution.stopped`）、执行 1～7、PAUSED→QUEUED |
| RECOVERING 停写确认后 | 执行 1～7、RECOVERING→QUEUED；恢复由 quota/auth 失败触发时保留 `task.pendingReassign{ failedIntegrationId, failureKind }`，Router 派工时按 R4.2 排除失败的 Integration、检查预算与改派上限并计入改派次数 |
| WAITING_INPUT 重试后取得停写确认 | 执行 1～7、WAITING_INPUT→QUEUED |
| `apply_now` | QUEUED、PAUSED 保持原状态；WAITING_INPUT 只在修订解决全部待处理事项时置 QUEUED（例如新 scope_paths 覆盖当前 Candidate 的全部 scope_violations，且没有其他未答事项），否则保持 WAITING_INPUT |

9. 任务进入或保持 QUEUED 时，在同一事务内调用 `Scheduler.evaluate()`：RUNNING 路径释放了执行权，按 R9.7 重新评估；新 scope_paths 与持有执行权的任务重叠时写 `blocked_by(reason = 'scope_overlap')`，任务保持 QUEUED（R9.8）。上表全部路径（RUNNING、RECOVERING、WAITING_INPUT 重试后与 `apply_now`，含任务保持 QUEUED 或 PAUSED 的情形）都不写 `queue_key`：任务沿用首次进入 QUEUED 时记录的排队顺序键，不排到之后才进入 QUEUED 的任务后面（R19.20、R9.7，O-14 已决定）。`queue_key` 只决定等待任务之间的先后，`Scheduler.evaluate()` 照常先做范围重叠检查，重叠的任务即使 `queue_key` 更早也只写 blocked_by、不派工（R9.5）。

应用事务不创建 Attempt。R19.8 要求在“下一次获得执行权”时创建，而第 9 步可能让任务因范围重叠继续排队，所以 Attempt 由 `Router.dispatch` 在派工事务中创建：读取 `task.nextLaunch`，在原 worktree 中新建 Attempt，用 `Contexts.handoff()` 生成交接包。`validateHandoff` 额外要求 `header.spec_version` 等于任务当前 spec_version、`acceptanceIds` 等于当前集合，否则按 R4.9 进入 WAITING_INPUT。Attempt 记录 `launchReason = 'contract_revision'` 与 `revisionId`，派工成功后清除 `nextLaunch`。

**不经运行中输入交付（R19.9）：** 修订内容不写入 `inputs`，也不生成 deliver Effect。`Core.deliveries()` 已在 `stopRequested` 非空时停止投递；另外 deliver Effect 的 payload 带 `specVersion`，与 run 启动时的 spec_version 不同时标为 superseded，不发送。

**超时、重试与取消修改（R19.10、R19.17）：** `App.tick` 每 10 秒检查 applying 且 `stop_status = requested` 的修订；当 `now - stop_requested_at > task.stopConfirmTimeoutMs`（默认 120 秒，与 R4.3 共用）时，在一个事务内：`stop_status = timed_out`；任务从 RUNNING 或 RECOVERING 置为 WAITING_INPUT；工作区 `ownership` 保持，不释放给新写入者；`Core.ask` 创建一项 `revision_stop_unconfirmed` 待办，列出 Attempt ID、Integration、进程标识与未确认原因，选项为“重试”与“取消修改”；写 `contract_revision.stop_timeout`。RECOVERING 路径的超时与 R4.3 是同一个停写请求，只建一项待办。

| 用户动作 | 处理 |
| --- | --- |
| 重试（`contract_revision_retry_stop`） | 记 1 次 `unblock` 人工介入；若停写确认已在超时后到达（`stop_status = confirmed`），直接在本事务内执行 `applyRevision` 并 WAITING_INPUT→QUEUED；否则为每个未确认 run 写新的 cancel Effect（key 带重试序号），`stop_status = requested`、重置 `stop_requested_at`，任务保持 WAITING_INPUT。此后重新进入停止窗口：按同一个 `stopConfirmTimeoutMs`（默认 120 秒）从新的 `stop_requested_at` 计时，窗口内的取消请求按下文返回 409。之后取得停写确认的事务内执行应用步骤并置 QUEUED；再次超时回到本表 |
| 取消修改（`contract_revision_cancel`） | 记 1 次 `unblock` 人工介入；修订置 cancelled（`cancel_reason = stop_timeout`），写 `contract_revision.cancelled`；任务保持 WAITING_INPUT，`stopRequested` 改为 `wait`，待办改为 R4.3 的未确认停止事项，之后的停写确认按现有 `wait` 语义让任务留在 WAITING_INPUT |

超时后、用户选择前到达的停写确认只记录 `stop_status = confirmed` 并释放 `ownership`，不自动应用修订，等待用户选择（R19.10 要求由“重试”触发应用）。

**停止窗口内的取消（R19.18，O-13 已决定）：** 修订为 applying 且 `stop_status = requested` 时，停止请求已经发出（第 6 条的自有请求、第 16 条沿用的恢复请求，或“重试”后重新发出的请求），且距 `stop_requested_at` 未超过 `stopConfirmTimeoutMs`。此时 `contract_revision_cancel` 返回 409，`code = 'revision_stop_in_progress'`，消息为“停止请求已发出、无法撤回；修订应用后，可以再发起一次新的契约修改来改回”，并带 `retryAfterMs`（距超时的剩余时间）。该请求不写任何行或事件，修订、`stopRequested`、契约字段、spec_version、authorizations 与任务状态全部不变，也不计人工介入。Command_Center 在停写等待期间把“取消修改”显示为不可用并附同一说明；`baton revision cancel` 打印同一说明并以非零码退出。超时后（`stop_status` 变为 timed_out，或之后迟到的回执使其为 confirmed）“取消修改”照常可用。理由：停止请求无法撤回，此时取消会让任务停在既不应用新契约、也不继续旧执行的状态。

**取消（R19.5）：** pending 的修订被取消时只写修订行与 `contract_revision.cancelled` 事件，任务事实全部不变。确认前取消不计人工介入：这是用户放弃自己发起的编辑，系统没有要求用户作出决定。

**任务进入终态时作废（R19.19，O-15 已决定）：** pending 修订不阻止 DONE（R19.3）。`Core.change()` 把任务置为 DONE、FAILED 或 CANCELLED 的同一事务内，把该任务 pending 的修订置 voided（`voided_at`、`voided_terminal_status`），写一条 `contract_revision.voided{ revisionId, terminalStatus, baseSpecVersion }` 事件，契约字段、spec_version、authorizations 与证据门禁资格不变；该事务回滚时修订也保持 pending。之后对该修订的确认按上文“确认”返回 409 并给出“创建关联的新任务”建议，编辑与取消同样返回 409。applying 的修订由 Gate 拒绝 DONE（第 2 节），任务仍可能被取消或失败：此时同样在终态事务内置 voided 并写同一事件。voided 不计人工介入。

**重启（R5.9）：** applying 的修订持久化在库中。重启时任务有未确认执行，`Core.recover()` 把它置为 RECOVERING 并请求停写确认；修订改为 `stop_path = recovery`，计时从新的停写请求开始，之后按 R19.16 处理。

**入口：** Command_Center 的任务进行中视图提供“修改契约”，“需要你”中的越界事项提供“扩大范围”，两者打开同一个编辑与确认对话框（R19.1）；确认框显示 `revisionPreview()`，停写等待期间任务视图显示 stop_requested 与“正在停止以应用契约修改”（R19.6）。修订为 pending 时，编辑与确认对话框在确认按钮之前固定显示常量 `REVISION_VOID_NOTICE`（“如果你确认前任务就完成了，这份修改会作废”）；`baton revision create`、`edit`、`show` 的输出与 `confirm` 的预览在请求确认词之前打印同一常量（R19.19）。本机 CLI 提供等效命令（R19.2）：

| 命令 | 对应方法 |
| --- | --- |
| `baton revision create <taskId> [--goal …] [--scope-add <p>] [--scope-remove <p>] [--acceptance-add …] [--acceptance-remove AC-n] [--acceptance-edit AC-n=…]` | `contract_revision_create{ origin: 'manual' }` |
| `baton revision create <taskId> --from-violation` | `contract_revision_create{ origin: 'scope_violation' }`，预填越界文件 |
| `baton revision edit <revisionId> …` | `contract_revision_update` |
| `baton revision show <revisionId>` | `contract_revision_get`，打印差异与后果 |
| `baton revision confirm <revisionId>` | 先打印预览，再按 1.2 的规则在 TTY 输入确认词，或在无 TTY 时要求 `--confirm <previewDigest>` |
| `baton revision cancel <revisionId>`、`baton revision retry-stop <revisionId>` | `contract_revision_cancel`、`contract_revision_retry_stop` |

**偏差（R19.15）：** 修订进入 applying 且需要等待停写确认（`request_stop`、`reuse_recovery_stop`、`wait_retry`）时，Report_Builder 记一项“契约修改”偏差，L1 标签显示新旧 spec_version、等待时长（`stop_requested_at` 到应用或超时的秒数）与结果（已停止或未确认停止）；`apply_now` 不产生该偏差。

### 8. Memory_Store、保留与清除（R7、R16）

现状 [已验证，P4-04]：v4 代码中 `MemoryAdmin` 状态为 proposed/active/deprecated/deleted（v5 起改为下表状态集，deprecated 迁移为 retired）；`MemoryJob` 暂停受影响项目，停止后清理正文、索引、上下文快照与原生账本副本；`memory_propose` 只产生 proposed。

| 需求 | 设计 |
| --- | --- |
| 状态集（R7.1，O-4 已决定） | `proposed, active, invalid, expired, retired, deleted`。invalid：依赖失效，可重新验证；expired：有效期到期，可重新验证；retired：用户停用，终态，只能再被删除；deleted：已删除。只有 active 进入默认上下文。状态变化由 `transition(from, to, op)` 纯函数校验，非法转移抛错 |
| 状态历史 | 每条知识的 `statusHistory[]` 只追加：`{ from, to, at, by, via, reason }` |
| 依赖失效（R7.3） | `Memory.dependencies: { kind: 'doc_hash' \| 'module_interface' \| 'harness_version', ref, value }[]`；`Contexts.assemble` 之前调用 `memory.refreshValidity()`，依赖值变化则置 invalid |
| 有效期（R7.6） | `expiresAt`（1～365 天）；同一刷新函数置 expired |
| 验证（R7.9） | `memory_verify`（高风险）只接受 proposed、invalid、expired：写 `validations[]{by, at, dependencies}` 并置 active；retired 或 deleted 返回“条目处于终态”错误，状态不变 |
| 停用（R7.13） | `memory_retire`（本地渠道）把条目置 retired，移出默认上下文，保留正文、来源与验证记录，写事件（操作者、时间） |
| 提交校验（R7.10） | `memory_propose` 要求 project_id 与 ≥1 个来源引用 |
| 凭据扫描（R16.7） | `secrets.scan(text)` 在 create/propose/correct 与索引写入前执行；类别：`api_key`、`access_token`、`bearer`、`private_key`、`conn_string_password`、`local_credential`（与当前本机凭据做精确子串比对，比对在内存完成，不记录原文）；命中整次拒绝，写 `memory.rejected_secret` 事件（时间、project_id、via、类别） |
| 项目清除（R7.7） | `project_purge`（高风险）创建 `PurgeJob`：暂停项目执行并等待停写确认，再删除知识、索引、快照、证据正文（CheckRun stdout/stderr/logs 文件、候选归档、审查原文）、消息正文；写 `purge_markers{project_id, purged_at, counts}` |
| 部分失败（R7.11） | PurgeJob 与 MemoryJob 增加 `parts: { body, index, snapshots, launch_context }` 各自状态；条目先置 deleted 并从检索移除，再逐项清理；失败项可重试 |
| 对照（R7.8、7.12） | `metrics.memoryAB()` 输出两组的 n、成功率、CP 区间、介入、耗时、用量（unknown 单列）、重复错误；区间重叠或任一组 n<10 时标“不宣称收益”，n<10 另标“样本不足” |

**Retention [新增，P5-d]：**

| 类别 | 默认天数 | 包含数据 |
| --- | --- | --- |
| conversation | 90 | `messages` 正文、原生账本副本 |
| log | 30 | 运行日志文件、supervisor 输出 |
| evidence | 180 | CheckRun stdout/stderr/logs、候选归档、审查原文 |
| knowledge | 不过期 | 按 R7 处理 |
| backup | 30 | `state/backups/` 下的迁移备份与手动备份 |

| 行为 | 设计 |
| --- | --- |
| 触发 | 服务启动时与 `App.tick` 中每 24 小时一次（`service_meta.retention.lastRunAt`） |
| 原子性 | 逐条处理：文件先 `rename` 到 `state/trash/<run>/`，再提交行更新（`purgedAt`、清空正文、删索引），最后 `unlink`；提交失败则移回原位，不留部分删除（R16.4） |
| 跳过 | 关联任务非终态时跳过，计入 `skipped`（R16.3） |
| 记录 | `retention_runs` 只存类别、project_id、删除数、跳过数、失败数与原因、时间、触发原因 |
| 连续失败 | `retention_state.consecutive_failures ≥ 3` 时设置页标记“需要处理” |
| 恢复（R16.5～16.6） | `tombstones(entity, id, status, at)` 保存在单独文件 `state/tombstones.sqlite`，不随主库备份恢复而回退；`restore()` 先读取当前墓碑，替换主库，再在一个事务内重放墓碑（置 deleted、invalid 或 retired，deleted 同时清正文、删索引），完成后才接受请求。墓碑带 `origin`（`user`、`dependency`、`migration_v5`）。迁移回滚是唯一例外（R7.15、R16.5，O-11 已决定）：被迁移条目（`migration_log.migrated_ids`）的全部墓碑都不重放，不论 origin 为何，这些条目按迁移前备份原样恢复，墓碑行也恢复为迁移前副本中的值；未被迁移条目的墓碑照常重放（见 v5 迁移的回滚方法） |
| CLI 固定说明（R16.10，P5，O-8 已决定） | 本机 CLI 的知识删除、项目级清除与数据清理命令在输出开头先打印常量 `STATIC_BACKUP_NOTICE`（“已删除内容最长会在备份中保留至备份保留期限（默认 30 天），到期后随备份清除”），再打印命令结果；命令失败时同样先打印该说明 |
| 动态提示（R7.5、R16.8，P6-f） | `retentionNotice(backupDays, deletedAt)` 生成“已删除内容最长会在备份中保留 N 天，到期后随备份清除”与预计清除日期，Command_Center（删除确认框、知识管理页、设置页）与 CLI 确认提示共用；P6 交付后 CLI 改用它取代固定说明 |

### 9. Report_Builder（R8）[新增，P6-e]

`buildReport(facts): ReportCard` 纯函数，输入是 Gate 结果、CheckRun、Review、Attempt、RoutingDecision、Event、MergePreview；不读 Agent 自述。

| 层 | 生成规则 |
| --- | --- |
| L0 | 模板“结果·证据强度·动作”，用 `[...s].length ≤ 40` 计数（每个码点计 1）；超长时按固定顺序缩写证据部分；无动作写“无需操作” |
| L1 | ≤5 个标签，每个 `{ label, value \| '未知', sourceRef, deviation: boolean }`；找不到来源时值为“未知”并追加一个偏差标签 |
| L2 | 每阶段一行：执行者、用时、结果，来自 Attempt 与 RoutingDecision |
| L3 | 只存引用，前端点开时调用只读接口加载 |
| 摘要 | Coordinator 文本放入 `summary` 字段并标注“摘要”；与事实冲突的数字以事实为准 |
| 偏差 | 改派、偏离用户指定的开发工具或模型（`RoutingDecision.deviatedFromUserChoice = true`，标签含原指定与实际接替者）、`repairRounds > 0`、范围扩大、冲突预警、预算用量 >70%、同源审查、契约修改（修订等待过停写确认，标签含新旧 spec_version、等待时长与结果，见 7.1）、L0/L1 缺失项 |

指挥台在任务标题下依次显示 L0、本次核查结果、人工审查重点、当前可用操作及不可用原因、L1。DONE 的保证度声明逐项展示。服务端在绑定的检查集按定义提供检查结果，复用执行回执、已接受的失败基线与原判定，清除或失效的回执不能显示通过。三道门禁由服务端按当前候选、树、契约、检查版本与策略筛选有效回执，沿用签收对重试及同范围豁免的取舍。逐道返回状态及可展开的规则依据，沙箱检查须能回指执行记录。文档候选按已知风险档标出省略的语义门禁。已接受的失败、复跑波动、警告与豁免独立于全通过。缺回执保持未知。以 changeTrace 的 target 关联验收行为和文件行号，维护项单列，保留多处定位与原因。审查红线、豁免和敏感路径各自注明来源，不能用任务范围、文件名或列表顺序推断调用关系。重点优先显示失败与缺证、例外、仅靠审查或人工确认的行为，再列有定位的行为。展开查看全部证据。独立性等级只说明已证明的差异。质量复核按服务端门禁层级和审查分类，历史回执与项目累计指标另列。L0 文案不授予合并资格。操作仍由任务状态、验收要求与入队资格决定。展示与展开规则见 [汇报卡展开规则](../../design-system.md#汇报卡展开规则v2-起)。

### 10. 范围重叠与调度（R9）、Mission（R17）[新增，P6-c、P6-d]

```ts
// apps/server/src/workflow/scope.ts，纯函数
normalize(path: string): string            // POSIX、去掉 ./、拒绝 .. 与绝对路径
overlap(a: string[], b: string[]): { overlap: boolean; paths: string[] }
covers(scope: string[], file: string): boolean
```

| 规则 | 判定 |
| --- | --- |
| 同一文件 | 重叠 |
| 目录前缀（`src/a/` 与 `src/a/b.ts`） | 重叠 |
| 两个 glob 无法证明不相交 | 重叠（保守） |
| 只支持 `*`、`**`、`?` 与字面量；其他语法视为无法判定 | 重叠 |

**排队顺序键（R9.6、R9.7、R19.20，O-14 已决定）：** 每个任务持久化 `tasks.queue_key`（见 v6），值为任务首次进入 QUEUED 的时间（毫秒），由该转移所在的事务写入；之后任何路径都不改写，包括 7.1 的全部修订应用路径。等待任务按 `(queue_key, id)` 升序排列，`id` 只用于同一毫秒内的确定性排序。`queue_key` 在库中，重启后排队顺序与重启前一致（R9.6）。

调度 `Scheduler.tick()` 在一个事务内（多项目时为全局一次，Integration 空闲槽位按全部项目计算，`project.max_parallel ?? 2` 按项目单独限制，见第 18 节）：按 `(queue_key, id)` 升序遍历 QUEUED 任务，跳过存在 waiting_merge 或 predecessor_terminated 记录的任务，与持有执行权的任务做 `overlap`，重叠则写 `blocked_by(reason='scope_overlap')`，否则按 41.2 的资格与容量矩阵调度。释放执行权的事务内重新评估（R9.7）；契约修订应用后任务进入或保持 QUEUED 的事务内同样调用 `Scheduler.evaluate()`（7.1 第 9 步），该任务以原 `queue_key` 参与排序。没有“强制并行”接口（R9.5）；`queue_key` 只决定先后，不跳过重叠检查。

越界检测在 `Workspaces.freeze` 之后：`changedFiles = git diff --name-only base..tree`，不被 `covers` 覆盖的文件写入 `Candidate.scopeViolations`，任务 WAITING_INPUT，写 `scope_violation` 事件（R9.3）。“需要你”中的越界事项提供“扩大范围”与“拒绝扩大”：扩大范围创建 `origin = scope_violation` 的修订并按 7.1 确认（R9.4）。此时开发 run 已结束，没有未确认执行，按 `apply_now` 直接应用；新 scope_paths 覆盖全部越界文件时任务置 QUEUED 并重跑范围重叠检查，与持有执行权的任务重叠则保持 QUEUED 并写 blocked_by（R9.8）。之后的新 Attempt 在原 worktree 中以新 spec_version 重新冻结候选，越界检查通过后才进入 REVIEW。拒绝扩大写 `scope_reject` Decision，spec_version 与 scope_paths 不变（R9.9）。

Mission：`mission_create`（本地）在一个事务内创建 Mission、写 `mission_tasks(position)`，并为第 2 个及之后的任务各写一条 `waiting_merge` 记录，指向直接前序任务（R17.1）。MergeEntry 变为 merged 的事务内：后序任务 `baseRevision = merged 后的目标 revision`，清除 waiting_merge，调用调度评估（R17.3）。前序任务终止：替换为 `predecessor_terminated` 记录，并创建“需要你”事项（R17.8）。“合并「A」以启动「B」”使用 `idempotency_key = sha256('mission-merge:' + taskId + ':' + candidateId)`（R17.5）。

### 11. Merge_Queue 与撤销合并（R10、R18）[新增，P6-d]

所有 git 操作在 `state/merge/<project>/` 下由程序管理的临时 worktree 中进行，命令有 20 秒超时（沿用 `git()` 辅助函数）。唯一会触及用户主工作目录的写操作是目标分支被检出且判定为 `write` 时的 `read-tree -m -u`（见下文），其余操作对用户主工作目录只读。

| 操作 | git 实现 |
| --- | --- |
| 预演（R10.1～10.2） | `git merge-tree --write-tree <target> <candidate>`，多候选时依次叠加；只写对象库，不动引用与工作区；60 秒总预算，超时或失败记 error |
| 入队（R10.3、10.9） | 校验任务 DONE 且候选为当前候选；`INSERT ... ON CONFLICT(idempotency_key) DO NOTHING`，再按 key 读出已有条目 |
| 重放（R10.4） | `git merge-tree --write-tree <target_revision_at_start> <candidate_revision>`（候选提交只有一个父提交 base_revision，合并基即为它）；无冲突时按 20.1、20.2 运行钩子并创建重放候选提交；产生新 Candidate（`kind='replay'`，`replayOf`）；有冲突、非机械改动或钩子改了文件时 `requires_review = 1` |
| 写入（R10.8、10.11、R25） | 按 20.4：获取远程 → 选基准 → 压缩提交与签名 → 推送 → `update-ref refs/heads/<target> <squash_revision> <local_revision_at_start>` 比较并交换。未推送的条目比较失败时退回 rebasing；已推送的条目按 R25.24 记 `local_sync = pending` |
| 用户主工作目录 | 见下文“目标分支已被检出时的写入”（DD-11）；不再使用 `reset --keep` |
| merged 记录（R18.1、R25.6） | 同事务写 `merged_revision = squash_revision`（单个压缩提交）与 `pre_merge_base = target_revision_at_start` |
| revert（R18.4） | 程序在当前目标 revision 的临时 worktree 中执行 `git revert --no-commit <merged_revision>`，再按 20.1、20.2 创建 revert 提交；钩子改了文件时 `mechanical = false`；不启动任何 Agent Session |
| 恢复对比（R18.2） | 对原 changed_files 中每个文件比较 `git show <pre_merge_base>:<path>` 与 revert 候选（两边都不存在也算一致）；并要求合并前通过的必需检查在 revert 候选上也通过 |
| 后续重叠（R18.8） | 生成前查询之后 merged 且仍为 merged 的 MergeEntry 的 changed_files，与原任务求交集 |

**重放与恢复（R10.3～11、R20.15）**　原任务的 DONE 与 Pipeline 保留在原候选上。重放候选单独保存原候选 ID、队列项、目标提交、树、提交对象与只读快照。进入 verifying 时绑定项目当前检查集合，在同一条证据链追加新候选的回执。进入 merging 后从存储重读并逐项核对回执、命令、候选、树、策略与版本，拒绝时记录证据 ID。目标再次前进时丢弃本轮写入计划，保留已有候选与回执。验证失败时关联修复草稿，基础设施未就绪时保持 verifying。

冲突解决任务关联原队列项、原契约、冲突文件和目标版本。若目标由队列写入，带上对应任务的契约。解决任务走正常开发、检查与独立审查。仅当用户显式入队解决后的 DONE 候选时，原冲突项才由新条目接替。超出机械重放的改动同样需要独立审查。重试推送只允许推送已记录的 merged_revision，仍逐笔核对实际接收端缺少的提交。手动推进和后台调度共用项目的签名与推送配置。

#### 即将写入的分支已被检出时的写入（R10.12～10.16，O-5、O-10 已决定）

本节的“即将写入的分支”指 MergeEntry 当前的 `target_branch`：通常是原目标分支，执行“合并到单独分支”后是用户选定的分支。两种情况使用同一套判定。

`MergeQueue.write(entry)` 在进入 merging 后、写入前调用 `git worktree list --porcelain`，找出与该分支关联的**全部**工作目录：HEAD 指向该分支的工作目录，以及正在对该分支执行 rebase 的工作目录（rebase 期间 HEAD 为分离状态，从该工作目录 git 目录下 `rebase-merge/head-name` 或 `rebase-apply/head-name` 读出分支名）。没有关联工作目录时，只执行 `update-ref` 比较并交换，不涉及任何工作目录。

有关联工作目录时，对每个工作目录分别调用纯函数 `checkedOutGate(status, incoming, targetRevisionAtStart)`，输入来自只读命令：

| 输入 | 命令（均带 `--no-optional-locks`，不刷新用户的 index） |
| --- | --- |
| 未提交改动（已跟踪文件相对 HEAD 的修改与删除、暂存区改动） | `git -C <wt> status --porcelain=v2 --untracked-files=no` |
| 未跟踪文件与被忽略文件 | `git -C <wt> ls-files --others -z`（不加 `--exclude-standard`，被忽略文件也列出） |
| 将写入的路径（新增、修改、删除） | `git diff --name-only --no-renames -z <old> <new>`，并展开每个路径的各级父目录 |
| 进行中的 Git 操作 | 用 `git -C <wt> rev-parse --git-path <name>` 定位该工作目录自己的 git 目录，检查是否存在：`MERGE_HEAD`（merge）、`rebase-merge/` 或 `rebase-apply/`（rebase；`rebase-apply/applying` 表示 `git am`，同样按进行中处理）、`CHERRY_PICK_HEAD`（cherry-pick）、`REVERT_HEAD`（revert）、`sequencer/`（多提交 cherry-pick 或 revert） |
| 工作目录 HEAD | `git -C <wt> symbolic-ref -q HEAD` 与 `rev-parse HEAD` |

`checkedOutGate` 先收集全部阻塞条件，不在第一项命中时提前返回，这样“需要你”可以一次列出所有命中项（R10.12、R10.16）：

| 阻塞条件（与需求术语表一致） | 判定 |
| --- | --- |
| `uncommitted` | 存在未提交改动。未跟踪文件与被忽略文件不计入此项 |
| `path_conflict` | 某个未跟踪或被忽略文件的路径等于将写入的路径，或与之互为父目录与子路径（文件与目录互相替换）；列出每个冲突路径 |
| `in_progress` | 存在进行中的 merge、rebase、cherry-pick 或 revert；列出操作类型 |

| 结果 | 条件 | 处理 |
| --- | --- | --- |
| `wait(conditions[])` | 至少一个阻塞条件成立 | waiting_clean_worktree，`wait_detail` 记录工作目录路径与每项命中的条件（冲突路径、操作类型）；这些文件与操作状态不会被改动 |
| `rebase` | 没有阻塞条件，但 HEAD 不在该分支上，或 HEAD revision 不等于 `target_revision_at_start` | 按 R10.11 退回 rebasing |
| `write` | 没有阻塞条件，HEAD 在该分支上且等于 `target_revision_at_start` | 执行写入 |

多个关联工作目录时，任一工作目录为 `wait` 则整体为 `wait`（合并各工作目录的命中项）；否则任一为 `rebase` 则整体为 `rebase`；全部为 `write` 才写入，写入后对每个工作目录执行第 2 步。正常情况下 git 只允许一个工作目录检出同一分支，多工作目录只在使用 `--force` 检出或 rebase 进行中时出现。

写入顺序：

1. `git update-ref refs/heads/<target> <new> <old>`（比较并交换）。失败按 R10.11 退回 rebasing，工作目录未动。
2. `git -C <wt> read-tree -m -u <old> <new>`（两树合并，不加 `--reset` 与 `--exclude-per-directory`）。该命令在会覆盖本地修改或任何未跟踪文件时整体拒绝，不改动 index 与工作目录。第 1 步与第 2 步之间若用户改了文件，由它兜底。
3. 第 2 步失败：执行 `git update-ref refs/heads/<target> <old> <new>` 把 ref 改回，MergeEntry 回到 waiting_clean_worktree 并记录原因。改回也失败（用户已在该分支上提交）：MergeEntry 置 failed，在“需要你”列出 ref 当前值、期望值与工作目录路径，不再自动处理。
4. 两步都成功后，再核对 ref 等于压缩提交、且压缩提交的 tree 等于新 Candidate 的 tree（R10.8 按 R25.6 判定），才在同一事务内标记 merged。本节的 `<new>` 均为压缩提交；自动推送时这一步在推送成功之后执行（20.4）。

整个过程对任何工作目录都不执行 stash、reset、checkout、clean、覆盖写入或其他修改，未提交改动、未跟踪文件、被忽略文件与进行中 Git 操作的状态保持原样（R10.14）；唯一的工作目录写入是判定为 `write` 后第 2 步的 `read-tree -m -u`，它只更新与 `<old>` 一致的已跟踪文件。第 1 步到第 2 步之间约几十毫秒内，`git status` 会短暂显示反向差异，这是已知窗口。

**waiting_clean_worktree：** 进入该状态的事务内写 `merge_waiting_clean_worktree` 事件，在“需要你”列出 MergeEntry、即将写入的分支名、每个关联工作目录的路径与命中的每项阻塞条件（路径冲突时逐个列出冲突路径，进行中的 Git 操作时列出操作类型），Notifier 按“需要你”类创建 Notice（R10.12、R10.16）。`App.tick` 每 10 秒对处于该状态的条目重新列出关联工作目录并对每个重跑 `checkedOutGate`（只读），因此期间新检出该分支的工作目录也会被纳入；整体结果变为 `write` 时自动回到 merging，并在写入前再次检查全部关联工作目录的全部阻塞条件、重新核对该分支 revision 等于 `target_revision_at_start`；仍有阻塞条件时保持 waiting_clean_worktree，revision 不相等或结果为 `rebase` 时按 R10.11 退回 rebasing（R10.15）。

**合并到单独分支（R10.13、R10.16）：** 高风险操作 `merge_redirect_branch{ entryId, branch }`，只在 MergeEntry 处于 waiting_clean_worktree 时可用。分支名用 `git check-ref-format --branch` 校验，不能等于原目标分支，否则拒绝并提示另选分支。

| 所选分支 | 处理 |
| --- | --- |
| 新分支（此前不存在） | 以原目标分支当前 revision 为起点，用 `update-ref refs/heads/<branch> <rev> 0000000000000000000000000000000000000000` 创建（比较并交换要求该分支不存在） |
| 已有的非目标分支 | 不改动该分支；以其当前 revision 作为新的 `target_revision_at_start` |

随后把 `target_branch` 改为该分支、写 `redirected_from` 与 Decision（同一事务写 `merge_redirected` 事件），回到 queued 并按 R10.4、10.8、10.11 重放、验证与比较并交换。写入前按上文对该分支的**全部**关联工作目录运行 `checkedOutGate`：任一工作目录命中阻塞条件时不写入，MergeEntry 保持 waiting_clean_worktree，“需要你”列出 MergeEntry、所选分支名、工作目录路径与命中的条件，并发 Notice（R10.16），之后按 R10.14、10.15 处理；没有关联工作目录或全部为 `write` 时写入。原目标分支 revision 始终不变。

MergeEntry 状态机沿用 architecture.md，增加 verifying、waiting_clean_worktree、reverted，以及 R25 的 signing_wait、message_wait 与 pushing（见 20.2、20.4）。目标分支只有 `MergeQueue.write()` 一个写入点；Agent 的 sandbox 配置拒绝写主仓库 `.git/refs`（[待实测]），所有 Agent 推送或改 ref 的尝试记为 `target_write.denied`（R18.13）。

### 12. 人工介入度量（R11）[新增，P5-e]

| 接口 | 设计 |
| --- | --- |
| 写入 | `Interventions.record(tx, { taskId, kind: 'answer' \| 'acceptance' \| 'start_defaults' \| 'unblock' \| 'contract_revision', phase, causeRef, idempotencyKey })`，在操作所在事务内调用；`idempotency_key UNIQUE` 保证重复提交只计 1 次。五个 kind 对应 R11.1 的回答问题、人工验收、按默认启动、处理阻塞与确认契约修改 |
| 调用点 | `Core.answer`、`Workflow.approve`、`tasks_draft_start(mode=defaults)`、`contract_revision_confirm`（kind=contract_revision，causeRef 为修订 ID，R19.14）、处理 WAITING_INPUT 的动作（拒绝扩大范围、重试、补认证、修订超时后的“重试”与“取消修改”，均为 unblock）。创建、编辑修订与确认前取消不写介入事件 |
| 终态度量 | `Core.change` 进入 DONE/FAILED 的事务内写 `task_metrics{interventions, total_seconds, repair_rounds, reassignments}`；interventions 取事件条数 |
| 侧栏底部计数 | 本地时区当日 DONE 数与介入事件数，经 SSE 推送 |
| 导出（R11.5～11.6） | `stats_export{projectId, from, to}`：两端包含、跨度 ≤366 天、ISO 8601；参数无效时整体拒绝；unknown 度量从求和与平均中排除并单列 |

### 13. MCP_Gateway（R12）

现状 [已验证，P4-03]：`apps/server/src/cli/mcp.ts` 实现 2025-11-25 stdio、`initialize/ping/tools/list/tools/call`；身份由凭据解析；执行身份不能修改 DONE、授权或记忆状态。

| 改动 | 设计 |
| --- | --- |
| 五个核心工具（R12.1） | 保留现有名称：`tasks_submit`、`tasks_get`、`tasks_events`、`tasks_answer`、`tasks_cancel`；其余现有工具保留 |
| 提交（R12.2、12.5） | MCP 渠道一律 DRAFT（见 C-1）；同一身份同一 inputId 返回首次任务 ID（现状已满足） |
| 事件（R12.6） | MCP 渠道每次最多 100 条，返回 `nextCursor`；游标不属于项目时报错 |
| 取消（R12.7） | 持久化取消请求后立即返回当前状态，不在请求内调用 `core.step()`；重复取消返回同一请求 |
| 拒绝事件（R12.4） | 越权调用写 `permission.denied`，含调用身份与工具名 |
| 提交草稿（R6.7a） | 新增工具 `baton_propose_task`（见 7）。工具描述写明“只创建草稿，用户需在 Baton 中确认后才会启动”，供用户在 Claude Code 或 Codex 的讨论结束时调用。用户需先在对应工具中配置 Baton 的 MCP server（设置页“接入你的 Agent”给出命令） |

### 14. Command_Center、Notifier、本地访问（R13～R15）[新增，P6-a、P6-e]

**Command_Center**：`apps/web/` 下的 React 19 + TypeScript 单页应用（Vite 构建到 `apps/web/dist`，样式为 CSS Modules 加令牌变量，服务端状态用 TanStack Query，事件仍是 SSE；决策 0016，2026-11-21）。「今天」页（原型 01）已迁移，旧工作台页面（`apps/server/src/web/`，`/workspace`）在其余视图迁完前保留。构建产物只含静态文件，服务运行时仍零第三方依赖，CSP 不变。桌面工作区由 256px 固定侧栏、50px 顶栏和自适应主画布组成。侧栏顶部切换项目，工作区组提供今天、合并队列、全部任务，平台组提供 Agent 和设置。小于 1024px 时顶栏菜单打开同一导航的模态抽屉，关闭后恢复键盘焦点。旧的 `?view=needs` 聚焦当前项目的待办牌堆，`?view=report` 打开全部任务的已完成筛选，`?view=agents` 打开舰队。每个写控件使用一个 `actionButton(state: idle | pending | ok | failed, reason?)` 组件，pending 时禁用，30 秒超时置 failed 并保留输入。重连时用 `Last-Event-ID`；游标超出保留范围时服务端返回 `410`，前端拉取完整快照并提示“已重新同步”。`prefers-reduced-motion` 时停用循环动画（沿用 design-system.md 的动效规范）。

指挥台保持中性底色和正文，只有前置图标、状态点和铃铛角标使用少量语义色。提醒、失败、危险操作和成功保留各自语义，危险确认仍说明后果并要求明确操作。Toast 沿用独立的状态色。排印与警示外观见 [视觉规范](../../visual-spec.md)，反馈行为见 [设计系统](../../design-system.md)。

窄屏导航从左侧滑入，关闭时原路滑出。桌面侧栏也能收起和展开。正常连接时顶栏只保留页面标题、导航入口和通知，连接异常仍有明确提示。全局设置不重复提供舰队入口。

舰队按运行状态、已验证角色与需处理事项提供概览。筛选只作用于列表，已打开的详情抽屉按同一 Agent 的最新数据刷新。角色认证、登录指引、版本与指纹、重试和移除确认保留在详情中。只读用户可以查看认证结果，写入仍按服务端权限和各角色资格控制。

任务详情仅对 `baton/<任务 ID>` 占位值使用标题作为分支显示名，展开可核对原值，Git 操作继续使用原引用。常规 Agent 运行时沿用已有进度，任务页省略操作和尝试编号，仍显示停写、状态未知及检查进度。合并队列保留执行详情。“今天”只为运行且未等待停写的任务转动图标，短号找回放在原项目的“全部任务”，沿用权限和重号选择。

“今天”的指令框把手工填写、讨论导入、本机听写和提交草稿放在同一行。听写需用户主动触发，浏览器不支持本机识别时提示使用系统输入法，不回退到云端。识别结果仅写入输入框，提交仍须用户操作。铃铛以圆点提示有待办，按钮名称保留数量。提示框与紧凑徽章每次只显示一种状态图形。界面省去重复标题、操作说明和已由控件表达的默认值，保留权限限制、操作后果、阻塞原因和下一步。Baton 用品牌方块、竖眼和角上的状态点表达状态，成功反馈中双眼变为品牌对勾。表情和一次性反馈只作辅助，提交成功进入草稿，确认启动后才显示启动反馈。

指挥台动效只反映已知状态。运行中的步骤、忙碌的 Agent 和正在执行的合并队首可持续运动，只有阶段信息时不推算百分比。待办按完整快照的事项标识比较，区分新增、稍后和移出列表。首次读取和重同步建立基准，不重复提示。系统要求减少动态效果时直接显示结果。详见 [动效规范](../../design-system.md#6-动效规范)。

**Notifier**：

| 项 | 设计 |
| --- | --- |
| Notice | 事件 → `NotificationRule` 矩阵 → `notices` 一条 → 每渠道一条 `notice_deliveries` + 一个 notify Effect（复用 `Core.effect` 与 Outbox） |
| notice_id | `sha256(source_event_id + ':' + channel)`，重试复用（R14.2） |
| 回执 | 30 秒内无可靠回执记 unknown（R14.3） |
| 过期抑制 | 发送前比较待办状态与任务 version，变化则 suppressed（R14.4） |
| “需要你”不可全关 | 设置写入时校验应用内渠道保持开启（R14.7） |
| Telegram | 长轮询 `getUpdates`（单次 25 秒、独立异步循环、服务关闭时中止）；`sendMessage` 30 秒超时；Token 存钥匙串，只保存 `secret_ref`；一次性配对码 10 分钟有效；回调带 `input_id` 与版本，过期拒绝；合并、取消、范围调整一律拒绝并回复提示 |

**本地访问（R15）**：

| 项 | 现状 | 设计 |
| --- | --- | --- |
| 监听 | 只监听 127.0.0.1 [已验证]；Host 只接受 `127.0.0.1:<port>` | 保持；Host 白名单加入 `localhost:<port>` |
| Origin/Host | 已校验 [已验证] | 保持 |
| 凭据 | `ui init` 为每个身份生成令牌文件；拒绝覆盖已有 auth.json [已验证] | 首次启动生成 `user.local`（256 位），钥匙串优先；已存在时继续使用（R15.9） |
| 网页登录 | 手动粘贴令牌 `/login` [已验证]；`/exchange` 与 `/open` 已实现，签发凭据暂用 owner 令牌 [已实现，模拟测试，2026-11-21] | `baton --web`：CLI 用 Bearer 调 `/exchange`，服务端生成 60 秒单次兑换码（内存中只存哈希），浏览器打开 `/open?code=…`，服务端校验后签发 Cookie 并 302 到 `/`；Cookie 会话不能调用 `/exchange`（R29.11）；去掉“退出登录” |
| 重置（R15.5） | 无 | `credential_reset`（高风险）：生成新凭据、`generation+1`、清空 Cookie 会话与未兑换的码 |
| 脱敏（R15.6） | 令牌不打印 [已验证] | 统一 `redact()` 用于日志、错误、事件、CLI 输出，唯一例外是交给浏览器的兑换地址 |

**服务发现与终端入口（R29，决策 0015；本次重设计为 planned）**：

| 项 | 状态 | 设计 |
| --- | --- | --- |
| 发现文件 | [已实现，模拟测试] | `apps/server/src/server/discovery.ts`：`writeDiscovery` 先写 `service.json.<pid>.tmp`（0600）再 `rename`；`removeDiscovery(dir, pid)` 只删 pid 相同的文件；SIGINT、SIGTERM、`/shutdown` 都经 `server.close` 删除 |
| 存活判定 | [已实现] | `findService`：`kill(pid, 0)` 存活、URL 为 `http://127.0.0.1`、`/health` 返回的 `pid` 相同才算 running；协议版本不同为 mismatch；其余为 stopped |
| 协议版本 | [已实现] | `PROTOCOL_VERSION = 2`（2026-11-21 因新增 `/stop`、`/status` 与 `/health.lifecycle` 由 1 升到 2），写入发现文件与 `/health`；HTTP 接口、事件流或发现格式不兼容变化时加 1 |
| 端口 | [已实现] | 未指定端口时 `serve(app, 4870, { fallbackToRandomPort: true })`，仅 `EADDRINUSE` 时改用随机端口；显式端口不回退 |
| 打开命令 | [已实现为 `serve --open`、`ui open`] | `serve --open`：服务已运行则调用 `/exchange` 后只打开页面，否则启动服务后直接生成兑换码；`ui open` 只连接已运行的服务；`--print-url` 只打印兑换地址；macOS 用 `open` 打开浏览器，其他平台只打印。统一为 `baton` / `baton open`，保留 `--web` 别名，见任务 31.2 |
| TUI | [deferred] | 用户暂缓（决策 0015），不在当前入口实施范围内 |

#### 14.1 Web 优先的命令体验 [已实现，模拟测试，2026-11-21；真实浏览器与终端关闭演练未做]

| 命令 | 行为 |
| --- | --- |
| `baton` / `baton open` | 日常主入口；发现或后台启动服务后打开 Web；无参数且非 TTY 时只显示帮助 |
| `baton --web` | `open` 的兼容别名，不在主帮助中重复展示 |
| `baton start` | 仅启动后台服务；已运行返回成功；打印状态目录、普通服务地址和下一步 `baton open` |
| `baton serve` | 前台运行，供开发、日志排查及将来的 launchd 托管；已有实例时拒绝重复启动 |
| `baton status [--json]` | 服务状态、版本与状态目录；运行时经授权 API 读取活动任务和待答数量；服务未运行时不读取库推断任务状态 |
| `baton stop [--cancel-running]` | 无活动执行才停止；有活动执行默认拒绝，显式选项请求取消后等待停写确认 |
| `baton logs [--follow]` | 脱敏后的服务日志；不是原始模型会话日志；中断跟随不停止服务 |
| `baton doctor [--json]` | 检查 Node、Git、监管环境、配置、发现记录与协议；认证与能力仅报告已有证据，不通过调用模型试探 |
| `baton --help` / `baton <command> --help` / `baton --version` | 无副作用，未初始化时也可用 |

任务起草、讨论、回答、diff、验收与知识管理先集中在 Web；不新增一套终端业务工作流。
`mcp` 为机器集成入口；旧 `native`、`workflow`、模拟内核与 `ui call` 保留现有开发入口，
文档明确其离线/调试用途，不把任意 RPC 暴露为普通用户命令。既有脚本不会因本轮设计立即删除。

状态目录按 R29.12 解析，主工作树通过 Git 公共目录识别；裸仓库或无法定位主工作树时要求 `--state`。
显式目录相对当前 cwd 解析并规范化，已有位置仅给迁移提示，不复制数据库；全局多项目状态迁移另行设计。
首次使用若缺配置，输出缺失项和 `ui init` 配置说明（初始化依赖已认证 Integration），不伪装成零配置可用。

后台启动与 `serve` 共享服务工厂；后台子进程脱离启动终端，stdio 重定向到仅当前用户可读的服务日志。
服务取得唯一 controller 锁后才发布发现记录；并发启动失败者重新发现健康实例，不删除他人的文件。
现有 `findService` 会将部分健康检查失败归为 stopped，实施前须拆分 uninitialized、stopped、running、
unreachable、mismatch；活 PID 的健康失败不能当作可安全重启。15 秒握手超时报告失败，
只有能证明属于本次启动且尚无执行者的进程才可清理；否则保留现场并给出 `doctor` 指引。

停止接口必须在服务端重新检查活动执行，进入 draining 后拒绝新调度；取消、停止确认与最终关闭在同一生命周期中协调。
默认最长等候 30 秒，超时返回受阻；继续保留监管，不释放未知写入者的工作区，后续 `status`/`stop` 可继续观察。
普通停止遇到活动执行不得先进入 draining；显式取消停止超时后保留 draining，`start` 不冒充恢复成功。
此协议与版本更新、启动失败清理和发现文件归属需要一起实现，不能只在 CLI 前置检查。
本期后台是终端脱离的本地进程，不承诺开机启动或崩溃自愈；launchd 与菜单栏仍属于 P7。

成功输出限制在结果与下一步；错误给出原因、当前状态与一条可执行的纠正命令。`--state` 可用于每个子命令。
`--json` 使用 `{schemaVersion: 1, ok, data, error}`，不可用计数为 null 而非 0；doctor 的必需项失败退出 1。
`open --print-url` 是兑换地址输出的显式例外，不与 `--json` 混用；默认不打印带码链接。
日志滚动保留有界，全部输出复用脱敏规则，`logs --follow` 退出码 0 且不影响服务。

**实现对照（2026-11-21）：**

| 设计要求 | 实现 |
| --- | --- |
| 统一入口 | `apps/server/src/cli/baton.ts`（`package.json` 的 `bin`），原 P1 模拟内核 CLI 改名为 `apps/server/src/cli/fake.ts`（`npm run fake`）；`native`、`workflow`、`ui`、`serve`、`mcp` 脚本保留 |
| 状态目录 | `apps/server/src/cli/state.ts`：`--state` → `BATON_STATE_DIR` → `git rev-parse --git-common-dir` 的父目录下 `.baton`；裸仓库、子模块等公共目录名不是 `.git` 时要求 `--state`；旧 cwd 下 `.baton` 只提示。解析后 `chdir` 到安装根目录，运行时文件按安装位置读取 |
| 五种服务状态 | `findService` 返回 running（带 lifecycle）、stopped、unreachable、mismatch；uninitialized 由 CLI 先按 `auth.json` 判断。pid 已退出、`ps lstart` 晚于发现记录 2 秒以上（pid 复用）或端口上是别的 pid 时为 stopped；活 pid 健康检查失败为 unreachable |
| 后台启动 | `apps/server/src/cli/lifecycle.ts`：`detached` 子进程（新会话、无控制终端），stdio 追加到 `logs/service.log`（0600，超过 5 MiB 时滚动为 `.1`）；15 秒内等到 running；本次子进程退出后（通常是未取得控制锁）再等待最多 5 秒，接受其他启动者的健康实例；超时时只终止未发布发现记录的本次子进程 |
| 受控停止 | `serve()` 内唯一的 `requestStop(cancelRunning)` 供 `/stop`、`/shutdown`、SIGINT、SIGTERM 共用。活动执行 = `activeRun` 非空或持有 ownership 的任务。无选项且有活动执行返回 409，不进入 draining；`cancelRunning` 进入 draining、对每个活动执行 `Core.cancel` + `step`，取消失败计入 `cancelFailures`；draining 时 `App.tick` 只推进已有运行、跳过记忆任务；调度循环发现活动执行为 0 时关闭。CLI 等待进程退出最长 30 秒，超时报告 blocked，服务保持 draining |
| status / doctor | `GET /status`（owner Bearer）返回 lifecycle 与计数；服务未运行时计数为 null。doctor 检查 Node 版本、FTS5、git、监管 Python 与 psutil、`worker.py`、状态目录与令牌权限、服务记录；能力只经 `agents_list` 读取已有证据，服务未运行时记 skip |
| 脱敏 | `apps/server/src/server/redact.ts`：`code=`、`Bearer`、`baton_session=` 与状态目录中的令牌原文；服务日志写入与 `baton logs` 输出都经过它 |
| 测试旋钮 | `BATON_BROWSER`（浏览器启动命令）、`BATON_START_TIMEOUT_MS`、`BATON_STOP_TIMEOUT_MS`，只用于测试与排查 |


### 15. 必需检查与合并目标分支（R20、R1.1）[新增，P6-g]

**现状 [已验证，P2～P3]：** 检查由 `Workflow.configure(taskId, { checks })` 逐任务传入（`CheckDefinition{ id, argv, timeoutMs ≤ 120000 }`，apps/server/src/agents/types.ts、apps/server/src/workflow/workflow.ts），P4 由 `Project.workflow.checks` 配置（apps/server/src/server/types.ts）。`Workspaces.check()`（apps/server/src/workspace/workspace.ts）把候选归档解压为快照，经 `sandbox-exec` 只允许写临时目录，由 `packages/harness/runtime/check.py` 以新进程组运行并用 `TreeGuard` 回收进程树，输出上限 1 MiB。没有识别、试跑、版本与目标分支设置。

现状与 R20 的差距（代码审读）：

| 差距 | 影响 | 本节的处理 |
| --- | --- | --- |
| 快照与 git worktree 都不含 `node_modules` 等被忽略的依赖目录 | Baton 自身的 `tsc`、`prettier` 在快照中找不到 | 依赖缓存（15.6，O-16） |
| 现有配置为 `(allow default)(deny file-write*)…`，不限制网络；非 macOS 时直接运行、不加沙箱 | 检查命令可以联网下载或外传数据，违反 R20.23 | 15.6 的断网配置用于全部 CheckRun 与试跑；没有 `sandbox-exec` 的平台记 infra `sandbox_unavailable`，不在沙箱外运行 |
| 沙箱只允许写临时目录 | `npm test` 先执行 `tsc` 写 `apps/server/dist/` 与 `apps/web/dist/`，在现有沙箱中失败 | R20 检查允许写本次运行自己的 stage 目录（快照或 worktree 与临时目录）。候选归档仍为 0400 且每次核对 sha256，写入不影响证据 |
| 超时上限 120 秒、输出上限 1 MiB | 完整测试可能超过 | R20 检查项超时默认 600 秒、可配 10～1800 秒；输出上限 8 MiB。P3 的 `CheckDefinition` 上限不变 |

#### 15.1 识别器（`apps/server/src/checks/detect.ts`，纯函数）

```ts
type Use = 'build' | 'typecheck' | 'lint' | 'test';          // 构建、类型检查、静态检查（lint 与格式检查）、测试
type Source = 'package_json' | 'pyproject' | 'stack_default' | 'user';  // 来自 package.json / 来自 pyproject.toml / 技术栈默认 / 你添加的
type ReportFormat = 'tap' | 'junit' | 'pytest' | 'eslint' | 'ruff' | 'none';
interface CheckCandidate {
  key: string;              // 跨版本稳定：npm:<脚本名>、pyproject:<表>:<任务名>、default:<工具>、user:<id>
  use: Use; covers: Use[];  // covers 含 use 本身及解析后命令中其他片段的用途
  source: Source;
  command: string;          // 来源中的原始写法
  resolvedCommand: string;  // 展开后实际执行的命令文本
  reportFormat: ReportFormat; junitPath?: string;
}
interface Excluded { key: string; command: string; resolvedCommand: string; reason: 'live_agent_or_quota'; detail: string } // R20.3，可显式纳入
interface Skipped { key: string; command: string; reason: 'launcher' | 'writes_files' | 'covered' | 'lifecycle' | 'unclassified'; coveredBy?: string } // R20.2
interface Detection { candidates: CheckCandidate[]; excluded: Excluded[]; skipped: Skipped[]; warnings: 'no_test_check'[]; manifestDigest: string }

detectNode(packageJson: string, files: string[], opts: { harnessExecutables: string[] }): Detection
detectPython(pyproject: PyprojectDoc | null, files: string[], opts: { harnessExecutables: string[] }): Detection
detectProject(manifests: Record<string, string>, files: string[], opts): Detection  // 合并两栈结果，再按 15.2 补默认
```

输入只来自目标分支 revision：清单内容用 `git show <rev>:<path>` 读取，文件列表用 `git ls-tree -r --name-only <rev>`，不读用户的主工作目录。`harnessExecutables` 取 Capability_Registry 中已登记命令的可执行文件名，另加 claude、codex、dsh。Baton 运行时没有 TOML 依赖，pyproject.toml 由现有 Python 辅助程序（`BATON_PYTHON`）用 `tomllib` 转成 JSON（10 秒超时），`detectPython` 只接收解析后的对象。所有输出按 key 的码点序排列，与文件列表顺序和 JSON 键顺序无关（Property 53）。

**detectNode 对每个脚本的处理：**

| 步骤 | 规则 |
| --- | --- |
| 1 解析 | 只接受受限 shell 语法：单词、单双引号、`&&` 连接。含 `\|\|`、`;`、管道、重定向、`$( )`、反引号或行首环境变量赋值时 `parsed = false`：解析后命令保留原文，只按名称分类，`reportFormat = 'none'` |
| 2 展开 | `npm run <s>`、`npm run-script <s>`、`npm test`、`pnpm [run] <s>`、`yarn [run] <s>` 递归替换为对应脚本文本（`--` 之后的参数追加到末尾）；npm 引用同时展开存在的 `pre<s>` 与 `post<s>`（npm 会自动运行它们）。深度 ≤8，出现循环时 `parsed = false` |
| 3 片段分类 | 先去掉 `npx --no-install` 与 `node_modules/.bin/` 前缀，再按下方工具签名表把每个 `&&` 片段归入 build、typecheck、lint、test、write、launcher 或 unknown |
| 4 写文件 | 任一片段为 write，或名称词元含 format、fmt、fix 且没有 lint 或 test 片段 → skipped `writes_files` |
| 5 live | 名称词元（按 `:`、`-`、`_`、`.` 切分）含 live 或 real；或解析后命令中的入口文件路径含 `live` 词元；或调用 `harnessExecutables` 之一 → excluded `live_agent_or_quota`，detail 写命中的规则 |
| 6 用途 | 在非 launcher 片段中按 test > typecheck > lint > build 取最高者为 use，全部用途记入 covers；命令无法归类时按名称词元：test、spec → test；typecheck、types、tsc → typecheck；lint → lint；build、compile → build |
| 7 其余 | 仍无用途时：含 launcher 片段或名称为 start、dev、serve、preview、watch → skipped `launcher`；`prepare`、`install`、`postinstall` 等生命周期脚本 → `lifecycle`；其余 → `unclassified`（用户可以把它作为“你添加的”检查手工添加） |
| 8 去重 | 见下文“覆盖” |

工具签名（首版）：

| 类别 | 片段 |
| --- | --- |
| build | `tsc`（无 `--noEmit`）、`vite build`、`webpack`、`rollup`、`esbuild`、`tsup`、`next build` |
| typecheck | `tsc --noEmit`、`vue-tsc --noEmit` |
| lint | `eslint`（无 `--fix`）、`prettier --check` 或 `-c`、`biome check` 或 `biome ci`（无 `--write`）、`stylelint`（无 `--fix`） |
| test | `node --test`、`vitest run`、`vitest`、`jest`、`mocha`、`ava`、`playwright test` |
| write | `prettier --write` 或 `-w`、`eslint --fix`、`biome format --write`、`biome check --write`、`stylelint --fix` |
| launcher | `node <文件>`（不带 `--test`）、`tsx`、`ts-node`、`nodemon`、`vite`（无子命令）、`next dev`、`next start` |

**覆盖（R20.2 的重复脚本）：** 候选的“检查内容”是它的非 build 片段；use 为 build 的候选取其 build 片段。作为测试前置步骤的 build 片段不计入，因此 `test` 中的 `npm run build` 不会让独立的 `build` 候选被判为重复，构建失败也能作为单独的门禁条件出现。候选 A 被候选 B 覆盖，当且仅当 A 的每个内容片段都被 B 的某个内容片段覆盖：同一测试运行器时，除报告器参数外的参数相同，且 A 的每个文件参数等于 B 的某个文件参数或被它的 glob 匹配（只做模式匹配，不展开文件系统，因为 `apps/server/dist/` 与 `apps/web/dist/` 等目录不在仓库中）；其他工具要求参数相同且 A 的路径参数是 B 的子集。被覆盖的 A 记 skipped `covered`、`coveredBy = B.key`；两者内容相同时保留 key 码点序较小者。

**detectPython：** 候选来自 `[tool.poe.tasks]`、`[tool.pdm.scripts]` 与 `[tool.hatch.envs.default.scripts]` 中的字符串命令（其他形式记 `unclassified`），按同一套步骤处理；工具签名增加 `pytest` 与 `python -m pytest`（test）、`ruff check`（lint）、`mypy`（typecheck），以及 `ruff format`（无 `--check`）、`ruff check --fix`、`black`（无 `--check`）、`isort`（无 `--check-only`）（write）。`[project.scripts]` 是入口点，记 launcher。来源标签为“来自 pyproject.toml”。

**reportFormat：** 解析后命令的最后一个片段是唯一的 `node --test` 片段时为 `tap`；是 pytest 时为 `pytest`，命令或 pytest 配置含 `--junitxml=<路径>` 时为 `junit` 并记录路径；是 eslint 时为 `eslint`；是 `ruff check` 时为 `ruff`；其余为 `none`。要求是最后一个片段，是因为 `&&` 链只有前面全部成功才会运行到它，该片段的输出完整时可以推知前面的片段已通过（15.4）。

#### 15.2 技术栈默认检查（R20.4、R20.5）

`stackDefaults(detection, files, manifests)` 对每种用途，只有在没有任何候选的 covers 包含该用途、且下表的配置判定成立时才补充该行命令。判定只看仓库文件，不探测本机环境；R20.4 中“已安装 pytest”按“pytest 出现在项目依赖声明中”判定。

| 栈 | 用途 | 工具 | 配置判定 | 命令 | reportFormat |
| --- | --- | --- | --- | --- | --- |
| Node/TS | typecheck | tsc | `tsconfig.json` | `tsc --noEmit -p tsconfig.json` | none |
| Node/TS | lint | ESLint | `eslint.config.{js,mjs,cjs,ts,mts,cts}`、`.eslintrc`、`.eslintrc.{js,cjs,json,yml,yaml}` 或 package.json 的 `eslintConfig` | `eslint .` | eslint |
| Node/TS | lint | Prettier | `.prettierrc`、`.prettierrc.{json,yml,yaml,json5,toml,js,cjs,mjs}`、`prettier.config.{js,cjs,mjs}` 或 package.json 的 `prettier` | `prettier --check .` | none |
| Python | test | pytest | `[tool.pytest.ini_options]`、`pytest.ini`、`tox.ini` 的 `[pytest]`、`setup.cfg` 的 `[tool:pytest]`、根目录 `conftest.py`，或 pytest 出现在 `[project.optional-dependencies]`、`[dependency-groups]`、`[tool.poetry.group.*.dependencies]`、`[tool.uv] dev-dependencies` 中 | `python -m pytest` | pytest |
| Python | lint | Ruff | `[tool.ruff]`、`ruff.toml`、`.ruff.toml` | `ruff check .` | ruff |
| Python | typecheck | mypy | `[tool.mypy]`、`mypy.ini`、`.mypy.ini`、`setup.cfg` 的 `[mypy]` | `mypy .` | none |

build 用途没有默认项（R20.4 未列出）。默认项的 key 为 `default:<工具>`，来源为“技术栈默认”，同样需要试跑与确认（R20.7）。补充默认项之后仍没有候选的 covers 含 test 时，`warnings` 含 `no_test_check`（R20.11）。

#### 15.3 示例：Baton 仓库自身

> 本例按 2026-11-22 目录重组之前的单包 package.json 编写；重组后脚本改名（`live:*`、`test:server`、`test:web`、`test:harness`）并迁入 `apps/` 工作区，正式实现黄金测试时需按当时的 package.json 重写本表。

输入为当前 package.json 的 13 个脚本与仓库文件（含 `tsconfig.json`、`.prettierrc.json`，没有 ESLint 配置，没有 pyproject.toml），`harnessExecutables` 含 claude、codex、dsh。

| 脚本 | 解析后命令 | 结果 | 用途或原因 |
| --- | --- | --- | --- |
| build | `tsc` | 候选 `npm:build` | build |
| test | `tsc && node --test build/tests/*.test.js` | 候选 `npm:test` | test（covers build、test）；reportFormat tap |
| check | `tsc --noEmit && prettier --check src tests package.json tsconfig.json .prettierrc.json` | 候选 `npm:check` | typecheck（covers typecheck、lint）；reportFormat none |
| test:p2:live | `tsc && node build/tests/live/native.js` | 已排除 | 名称含 live：调用真实 Agent、消耗额度 |
| test:p3:live | `tsc && node build/tests/live/workflow.js` | 已排除 | 同上 |
| test:p4 | `tsc && node --test build/tests/p4.test.js` | 已跳过 covered | 被 `npm:test` 覆盖：同为 `node --test`，`build/tests/p4.test.js` 匹配 `build/tests/*.test.js` |
| format | `prettier --write src tests package.json tsconfig.json .prettierrc.json` | 已跳过 writes_files | 写文件 |
| baton、native、workflow、ui、serve、mcp | `node dist/….js` | 已跳过 launcher | 启动程序 |

技术栈默认：typecheck 与 lint 已被 `npm:check` 覆盖，build 与 test 已有候选，所以不补充 `tsc --noEmit` 与 `prettier --check .`；仓库没有 ESLint 配置。没有 `no_test_check` 警告。`npm:check` 的 reportFormat 为 none，它若在目标分支上基线失败，只能选“先修好”或“暂不设为必需”（15.4）。

`npm:test` 的试跑需要 `node_modules`（typescript、prettier、@types/node），由 15.6 的依赖缓存提供，键为 `package-lock.json` 的 sha256；`tsc` 写入的 `dist/` 位于本次 worktree 内，沙箱允许。`tests/p4.test.ts` 经 `serve` 在本机回环地址上启动服务并用 `fetch` 访问，所以断网配置必须保留回环（15.6）。识别结果作为黄金测试（Testing Strategy）；三项的试跑结果 [待实测]。

#### 15.4 失败标识提取与已知失败判定（R20.9、R1.1）

`extractFailures(format, output, root): { complete: boolean; ids: string[] }` 是纯函数。`root` 用于把绝对路径改写为相对仓库根的 POSIX 路径：试跑 worktree 与候选快照的目录不同，标识里不能含运行目录。

| 格式 | 来源 | 完整的判定 | 标识 |
| --- | --- | --- | --- |
| tap | `node --test` 的 TAP。设计时在本机核对：Node 24.15 输出到文件或管道时默认使用 spec 报告器（Node 22.15 默认 TAP），所以运行时注入 `NODE_OPTIONS=--test-reporter=spec --test-reporter-destination=stdout --test-reporter=tap --test-reporter-destination=<tmp>/tap.txt`，stdout 不变，另写 TAP 文件；同一注入对普通 `node` 进程无影响 | 有 `TAP version` 头、顶层计划 `1..N` 与 `# fail K` 汇总 | 每个 `not ok` 叶子（YAML 中 `failureType` 不是 `subtestsFailed`）：`tap:<location 的相对文件>::<祖先名 > … > 名称>`，不含行列号。必须带文件，因为不同文件中的同名测试会重名 |
| junit | 命令或配置声明的 `--junitxml` 路径中的 XML | XML 可解析，根元素为 `testsuites` 或 `testsuite` | 含 `<failure>` 或 `<error>` 的 testcase：`junit:<classname>::<name>` |
| pytest | 默认 `-rfE` 输出的 short test summary | 末行 `= … failed … in …s =` 存在，且 `FAILED`、`ERROR` 行数等于其中 failed 与 error 之和 | `pytest:<node id>`（去掉 ` - 消息`） |
| eslint | stylish 输出 | 末尾 `✖ N problems (E errors, W warnings)` 存在，且解析出的 error 条数等于 E | 每个 error：`eslint:<rule>:<相对文件>:<行>` |
| ruff | `path:line:col: CODE …` 行 | 末尾 `Found N error(s).` 存在且行数等于 N | `ruff:<code>:<相对文件>:<行>` |
| none | — | 恒为不完整 | — |

以下任一情况也判为不完整：退出码非 0 但 ids 为空；超时、输出超限或进程树未清理；TAP 文件中有多于一次顶层运行。junit、pytest、eslint、ruff 的输出格式依赖工具版本，[待实测]。eslint 与 ruff 的标识带行号：候选代码让同一问题换了行时会被当作新失败而判为不通过，误判方向是保守的。

判定函数，Gate 与 Merge_Queue 共用：

```ts
checkVerdict(
  item: { knownFailures: string[] | null },
  run: { failureClass: 'infra' | null; infraReason?: InfraReason; exitCode: number | null; error: string | null; quiescent: boolean; extraction: { complete: boolean; ids: string[] } },
): { ok: boolean; kind: 'pass' | 'known_failures_only' | 'fail' | 'new_failures' | 'failure_ids_unavailable' | 'infra'; newIds?: string[] }
```

| 条件（按顺序） | 结果 |
| --- | --- |
| `failureClass === 'infra'`（15.6，检查命令未运行） | `infra`，不通过；不计为该 Candidate 的检查失败（R20.25） |
| `exitCode === 0`、`error === null` 且 `quiescent` | `pass`，通过 |
| `knownFailures === null` | `fail` |
| `error` 非空、未清理或 `extraction.complete === false` | `failure_ids_unavailable`，不通过 |
| `ids ⊆ knownFailures` | `known_failures_only`，通过 |
| 其余 | `new_failures`，不通过；`newIds = ids − knownFailures` |

**基线失败的选择（R20.9）：** 试跑结果为 `baseline_fail` 且提取完整时，提供“先修好”“记为已知失败”“暂不设为必需”三项；提取不完整（含 reportFormat 为 none）时只提供“先修好”与“暂不设为必需”，并说明“无法按标识匹配失败项”。记为已知失败时，`known_failures_json` 取试跑提取的 ids（排序、去重）。“先修好”不把该项写入集合，修好后重新试跑；“暂不设为必需”把该项写入集合且 `required = 0`。

#### 15.5 试跑（R20.8、R20.10）

设置页首次试跑覆盖全部候选。再次试跑默认只发送缺少有效结果或待重试的候选，单项时显示其名称。超时项允许用户在 10～1800 秒内调整时限，按原命令重试。复合命令须保留全部步骤，不能把最后的测试工具单独作为替代建议。其他项保留原试跑标识、必需选择和有效的已知失败决定。重新试跑全部需要明确选择。确认使用每项最新的有效试跑及对应时限，仍由本人决定。控制台状态目录中的可选 `trial-timeouts.json` 按项目 ID 与检查键提供以秒为单位的试跑默认值。只对本实例尚未设为必需的检查生效，显式指定的时限优先。不得改写已启动的作业、原试跑结果或已确认的集合。

`checks_trial` 创建持久化的试跑作业（文档表 `check_trial_jobs`），后台按项目串行执行。每个检查项使用自己的 worktree，不复用其他检查项的产物：

1. 读取 `refs/heads/<projects.target_branch>` 的 revision，执行 `git worktree add --detach state/trials/<project>/<trialId>/wt <rev>`。
2. 依赖查找（15.6 的 `resolveDependencyCache`，lockfile 取本次 worktree 中的文件）。结果不是 `ready` 或 `none` 时，试跑结果为 `infra` 并记录原因与 lockfile 哈希，不运行检查，也不安装依赖（R20.24、R20.25）。
3. 经 `packages/harness/runtime/check.py`（新进程组 + `TreeGuard`）运行 `['/usr/bin/sandbox-exec', '-p', checkProfile(…), '/bin/sh', '-c', resolvedCommand]`（断网配置见 15.6）。环境只含：`PATH=<wt>/node_modules/.bin:<venv>/bin:<服务 PATH>`；`HOME` 与 `TMPDIR` 指向本次临时目录；`CI=1`、`NO_COLOR=1`、`FORCE_COLOR=0`、`PYTHONDONTWRITEBYTECODE=1`；reportFormat 为 tap 时加 15.4 的 `NODE_OPTIONS`。沙箱允许写本次 worktree、它在主仓库 `.git/worktrees/<id>` 下的元数据目录与临时目录，依赖缓存只读。超时取检查项的 `timeout_ms`（默认 600 000，可配 10 000～1 800 000），输出上限 8 MiB。
4. 结果分类：

| 结果 | 条件 | 后续 |
| --- | --- | --- |
| `pass` | 退出码 0、无错误、进程树已清理 | 可启用 |
| `baseline_fail` | 检查命令已运行，退出码非 0，且在时限内结束、进程树已清理 | 记录 extraction 与 ids，按 15.4 提供选择 |
| `timeout` | 超时，或主进程退出后仍有进程未被清理（R20.10 的“进程未退出”） | `watch_suspected = 1`；`suggestion` 按工具查表：`vitest` → `vitest run`；含 `--watch`、`-w` 或 `--watchAll` 时去掉该参数；`tsc -w` → `tsc`；其余提示“改用单次运行参数” |
| `infra` | 检查命令未运行：创建 worktree 失败（`worktree_failed`），或 15.6 的依赖与沙箱原因 | 不记为基线失败，该候选检查保持未启用（R20.25）；`dependency_cache_missing` 时显示 lockfile 哈希与“构建依赖缓存”（R20.24） |
| `interrupted` | 服务在试跑中重启 | 用户重试 |

5. 无论结果如何，依次执行 `TreeGuard.stop()` 回收进程组、`git worktree remove --force`、`git worktree prune`，并删除 stage 目录。服务启动时扫描 `state/trials/` 下的遗留目录并做同样清理，把运行中的作业记为 interrupted。
6. 写 `check_trials` 行与 feed 事件 `check_trial.completed`（结果、时长、ids 数量，不含输出正文）。输出存为日志文件，按 R16 的 evidence 类别保留。

**试跑有效性：** 确认时，每个将写入集合的项都要有 `resolved_command_hash` 与 `timeout_ms` 都相同的试跑；且试跑的 `target_revision` 等于当前目标分支 revision，或两者的清单摘要相同且试跑距今不超过 24 小时。否则返回 409 `trial_stale`，提示重新试跑。

#### 15.6 断网检查与依赖缓存（R20.23～20.34，O-16 已决定）

**Baton 自测的同级沙箱**　macOS 在已隔离进程中拒绝再次启动 Seatbelt。仅当控制器记录的源仓库与运行中 Baton 的安装根目录相同，普通试跑和非盲测的候选检查才可由外层监管器开启本次作业的临时通道。不能由候选文件名、脚本或环境变量单独启用。控制器从安装目录加载监管器，客户端只能请求预定义的离线检查、只读检查或角色文件范围。监管器按作业的 FIFO 写权限核对连接，自行构造系统沙箱规则，写权限取外层和本次请求的交集，维持断网和只读缓存，私有检查连回环也禁止。子命令不能取得通道权限。子命令受外层截止时间和各自输出限制约束。取消、断连或外层退出时由监管器清理其进程树，停止回执缺失时不能认定已停写。普通项目直接走原有单层执行路径。

**macOS 启动预检**　按[决策 0029](../../../decisions/0029-single-seatbelt.md)，检查完整进程链及工具自身的隔离。系统启动命令由受控模块构造，Python 监管器按内核返回的受限状态决定能否直接启动或申请同级沙箱。已知的冲突在创建子进程前阻断，记录 `nested_seatbelt_unsupported` 和来源，离线试跑归入 `sandbox_unavailable`。同级通道仍须核验逐作业的授权。依赖构建和独立宿主工具不能借用通道。未确认停写不得释放工作区。

**Codex QA 离线自测**　检查已处于 Seatbelt 内时，监管器按 QA 授权的精确文件或目录、禁读范围和专用临时目录为 app-server 建立同级沙箱。只有通过该通道启动且使用隔离回环服务的会话，才能在每次探针和模型工具回合使用 Codex 的外部隔离协议。仍需核对权限名称、原生读写探针、未授权文件、恢复会话和停写回执。记录实际执行边界，自测证据不能授予真实项目角色资格。常规认证保持 Codex 原生隔离。

检查分两个阶段（DD-16）。做法与 Codex 相同：Codex 的本地沙箱默认关闭网络（[Codex 沙箱](https://developers.openai.com/codex/sandbox)）；Codex cloud 的 setup 脚本可以联网安装依赖，之后的 agent 阶段默认离线（[Codex cloud environments](https://developers.openai.com/codex/cloud/environments)）。

| 阶段 | 包含 | 网络 | 可写 | 依赖 |
| --- | --- | --- | --- | --- |
| 检查阶段 | 试跑（15.5）、任务 CheckRun（`Workspaces.check`，含 v6 之前的任务）、Merge_Queue 在重放 Candidate 上的重跑（15.7） | 无，只保留本机回环 | 本次 stage 目录（快照或 worktree）、`.git/worktrees/<id>`、本次临时目录 | 只从依赖缓存取得，只读 |
| 构建阶段 | `deps_cache_build` 作业 | 有 | 只有该项目的缓存根目录 `state/deps/<projectId>/` | 按 lockfile 安装 |

**断网配置**（`apps/server/src/checks/sandbox.ts`，纯函数 `checkProfile({ writable })`）：

```scheme
(version 1)
(allow default)
(deny network*)
(allow network* (local ip "localhost:*"))
(allow network* (remote ip "localhost:*"))
(deny file-write*)
(allow file-write* (literal "/dev/null") (subpath "<stage>") (subpath "<gitdir>/worktrees/<id>") (subpath "<tmp>"))
```

- 路径先取 realpath，再经 `sbplString` 转义反斜杠与双引号后写入；测试用 `parseProfile` 解析生成结果做往返检查（Property 63、65）。依赖缓存目录不在可写列表中。
- `(deny network*)` 同时拒绝连接 Unix 域套接字 `/private/var/run/mDNSResponder`，所以 DNS 解析失败，不能经 DNS 查询外传数据。回环保留给在本机起服务的测试（15.3）。
- 非 macOS，或 `/usr/bin/sandbox-exec` 不存在、自检失败时，检查命令不运行，CheckRun 与试跑记 infra `sandbox_unavailable`。不存在“无沙箱运行”的分支。
- **自检**：服务启动时，以及 `sw_vers -productVersion` 与上次自检记录不同时，在 `checkProfile` 下运行一个探测进程，要求同时满足：连接 `192.0.2.1:9`（TEST-NET-1）立即得到 `EPERM`（离线机器得到的是超时或 `ENETUNREACH`，可以与沙箱拒绝区分）；连接 mDNSResponder 套接字得到 `EPERM`；在 127.0.0.1 上监听并连接成功；写依赖缓存目录得到 `EPERM`。结果写入 `state/sandbox-selftest.json`。
- 普通候选检查的独立进程可通过本次派单的专用管道复用控制器内存中的真实自检成功记录。记录须匹配父进程、操作票据、状态目录、系统版本、运行时与探测策略。盲测和同级通道不传递记录。无法匹配时重新自检。磁盘记录仅供审计，作业输入和环境变量均不能证明自检通过。每条检查仍由监管器独立预检、隔离和回收。
- [待实测]：以上规则与自检在 macOS 15.8.1（24H32，设计时本机版本）上的实际行为，包括 `localhost` 过滤是否覆盖 `::1`、`node --test` 子进程隔离在该配置下是否正常、`sandbox-exec` 在该版本上是否仍可用（手册页已标记为不推荐使用）。实测通过前，P6-g 的断网条款不算完成。

**依赖缓存查找**（纯函数 `resolveDependencyCache(files, lockfiles, caches)`，lockfile 取本次 stage 中的文件：试跑取目标分支 worktree，CheckRun 取 Candidate 快照，Merge_Queue 取重放后的 Candidate）：

| 情况 | 结果 |
| --- | --- |
| 有 `package-lock.json`（生态 npm）或 `uv.lock`（生态 uv） | 键为 sha256(lockfile 内容)。`dependency_caches` 中 (项目, 生态, 键) 的行 state 为 ready 时得到 `ready{ path }`，否则 `missing{ ecosystem, lockfileHash }`。两种 lockfile 同时存在时两者都要 ready |
| 只有 `pnpm-lock.yaml` 或 `yarn.lock` | infra `lockfile_unsupported`（首版只支持 npm 与 uv） |
| 没有 lockfile，但 package.json 声明了 `dependencies` 或 `devDependencies`，或 pyproject 声明了 `[project].dependencies` 或依赖组 | infra `lockfile_missing` |
| 没有 lockfile，也没有声明依赖 | `none`：不挂载依赖，直接运行 |

`InfraReason = 'worktree_failed' | 'dependency_cache_missing' | 'lockfile_missing' | 'lockfile_unsupported' | 'sandbox_unavailable'`。

**只读挂载：** Node 把 `<stage>/node_modules` 符号链接到 `<path>/node_modules`；Python 把 `<path>/venv/bin` 放在 PATH 前面，设置 `VIRTUAL_ENV`，并设置 `PYTHONPATH=<stage>/src:<stage>`（构建时不安装项目本身，见下文）。只读由两层保证：`checkProfile` 不允许写缓存目录；构建成功后对构建目录执行 `chmod -R a-w`。Node 按 realpath 解析模块，依赖之间的引用都落在同一个 `node_modules` 中；tsc、prettier 经符号链接解析的行为 [待实测]。

**缓存缺失（R20.24～20.26）：** 查找结果为 `missing` 或其他 infra 原因时立即结束，不运行检查命令，也不调用任何安装命令。

| 场景 | 处理 |
| --- | --- |
| 试跑 | 结果 `infra`，记 `infra_reason` 与 `lockfile_hash`；不记为基线失败，该候选检查保持未启用 |
| 任务 CheckRun | CheckRun 记 `failureClass = 'infra'`、`infraReason`、`lockfileHash`；`checkVerdict` 得到 `infra`，不计为该 Candidate 的检查失败，不开始修复轮次，不消耗 `infraFailures` 预算。任务经 `Core.ask` 进入 WAITING_INPUT，请求带 `kind: dependency_cache_missing`、lockfile 哈希与“构建依赖缓存”动作。Gate 按第 2 节拒绝 DONE |
| Merge_Queue 重跑 | MergeEntry 保持 verifying，`wait_detail = { reason: 'dependency_cache_missing', lockfileHash }`；队列中排在其后的条目保持 queued |
| 共同 | 写 feed 事件 `dependency_cache.missing`（CheckRun 或试跑 ID、生态、哈希）；没有该键的行时写入一行 state 为 proposed、trigger 为 cache_miss 的提议（`source_ref` 指向本次 Candidate 或 revision），并创建“需要你”Notice。Command_Center 与 CLI 显示哈希与“构建依赖缓存” |

缓存变为 ready 时，系统关闭对应的 `dependency_cache_missing` 请求，并对当前 Candidate 重跑最近一次为 infra 且哈希相同的必需检查；Merge_Queue 对等待中的条目重跑验证。新的 CheckRun 取得 pass 后，Gate 按 R1.1 重新判定（R20.26）。

**构建作业 `deps_cache_build{ projectId, ecosystem, lockfileHash?, idempotencyKey }`**（HIGH_RISK `deps_cache_build`，只接受本地渠道，R20.28）：

1. 事务内：省略 `lockfileHash` 时取目标分支当前 lockfile 的哈希。该键没有行时新建一行（trigger 为 user_request，`source_ref` 为目标分支 revision）。行置 building，记 `job_id`、`confirmed_by`、`confirmed_via`，并把 `projects.allow_dependency_scripts` 的当前值快照到 `scripts_allowed`。同一项目已有 building 的行时返回该作业。写 `dependency_cache.build_started`（操作者、渠道、生态、哈希、scripts_allowed）。
2. 构建目录为 `state/deps/<projectId>/<ecosystem>/<lockfileHash>/<jobId>/`。从 `source_ref`（`git show <rev>:<path>` 或 Candidate 归档）写入 package.json 与 package-lock.json，或 pyproject.toml 与 uv.lock；lockfile 的 sha256 与 `lockfile_hash` 不同时作业失败（`lockfile_hash_mismatch`）。
3. 命令由纯函数 `buildCommand(ecosystem, scriptsAllowed)` 生成：

| 生态 | 开关关闭（默认） | 开关开启 |
| --- | --- | --- |
| npm | `npm ci --ignore-scripts --no-audit --no-fund` | `npm ci --no-audit --no-fund` |
| uv | `uv sync --frozen --no-install-project --no-build` | `uv sync --frozen --no-install-project` |

   `--no-install-project` 让缓存只含依赖、不含项目本身，所以同一缓存可用于不同 Candidate。uv 构建源码包会执行包的构建后端代码，作用与 npm 的安装脚本相同，所以开关关闭时加 `--no-build`，只接受 wheel。两个 uv 参数的行为 [待实测]。
4. 环境只含 PATH 与以下变量：`HOME=<root>/_home`、`TMPDIR=<root>/_tmp`、`npm_config_cache=<root>/_downloads/npm`、`UV_CACHE_DIR=<root>/_downloads/uv`、`UV_PROJECT_ENVIRONMENT=<构建目录>/venv`（`<root>` 为 `state/deps/<projectId>`）。服务进程中的其他变量（含凭据）不传入。
5. 经 `packages/harness/runtime/check.py`（新进程组 + `TreeGuard`）运行 `['/usr/bin/sandbox-exec', '-p', buildProfile(root), …]`。`buildProfile` 允许网络，`(deny file-write*)` 之后只允许写 `/dev/null` 与 `<root>`，另拒绝读取 `state/tokens`（与 1.2 的措施相同，不作为验收项）。开关开启时使用同一配置（R20.34）。超时默认 600 秒，可配 60～1800 秒；输出由服务写入 `state/logs/deps/<projectId>/<jobId>.log`（上限 8 MiB，按 R16 的 evidence 类别保留），路径记入 `log_ref`。
6. 成功：`chmod -R a-w` 构建目录，行置 ready 并写 `path`、`built_at`、`log_ref`，写 `dependency_cache.build_completed`（结果、时长、`log_ref`，不含输出正文），然后按上文重跑等待中的检查。同一键之前的构建目录在没有运行中的检查引用后删除。失败或超时：回收进程组，删除构建目录，行置 failed 并保留 `log_ref`。服务在构建中重启时：启动时回收遗留进程、删除构建目录，行置 interrupted。
7. 对 ready 的行再次调用即为重建。重建期间该行为 building，引用它的检查记 `dependency_cache_missing`；首版不做无缝替换。

**构建提议（R20.29）：** 15.8 的清单监视包含 `package-lock.json` 与 `uv.lock`。目标分支上的 lockfile 哈希改变、且该键没有 ready 的行时，写入一行 state 为 proposed、trigger 为 lockfile_changed 的提议，写 feed 事件 `dependency_cache.proposed`（生态、哈希、触发原因），并创建“需要你”Notice。提议只能经 `deps_cache_build` 确认，监视器与任何其他代码路径都不启动构建。v6 迁移后第一次运行监视时，目标分支当前的 lockfile 同样产生提议。

**“允许依赖安装脚本”开关 `deps_scripts_set{ projectId, allowed, idempotencyKey }`（R20.30～20.33）：**

- 列 `projects.allow_dependency_scripts` 默认 0。`allowed = true` 经 HIGH_RISK `dependency_scripts_enable`，只接受 identity=user 且 via ∈ {command_center, cli}；其他渠道按 R15.11 返回 403 并写 `permission.denied`，开关保持关闭（R20.31）。
- 开启前，Command_Center 的确认框与 CLI 显示常量 `DEPENDENCY_SCRIPTS_NOTICE`（“依赖的安装脚本将在沙箱内运行，你需要自行审计该项目的依赖”，R20.32）；CLI 再按 1.2 输入确认词，无 TTY 时要求 `--confirm`。
- `allowed = false` 不经高风险检查，沿用 `projectAccess`，不限渠道：关闭只收紧权限。
- 值实际改变时，在同一事务写 feed 审计事件 `dependency_scripts.changed`（操作者、渠道、时间、新旧值，R20.33）；值不变时不写行，也不写事件。
- 新值只影响之后确认的构建（`scripts_allowed` 在确认时快照），已有缓存不变；值改变后，“需要你”提示可对目标分支当前 lockfile 重建缓存。

| 命令 | 对应方法 |
| --- | --- |
| `baton deps show [--project <id>]` | `deps_get`（projectAccess，只读）：各生态的当前 lockfile 哈希、缓存状态、提议、最近一次构建日志路径、开关值 |
| `baton deps build [--ecosystem npm\|uv] [--hash <sha256>]` | `deps_cache_build`；打印命令、`scripts_allowed`、“构建会联网，只写入依赖缓存目录”，再要求确认词；等待作业结束并打印结果与日志路径 |
| `baton deps scripts on\|off` | `deps_scripts_set`；`on` 先打印 `DEPENDENCY_SCRIPTS_NOTICE` 并要求确认词 |

Command_Center 的设置页“检查”分区显示同样的信息与操作，与 CLI 使用同一组接口。

#### 15.7 版本、绑定与 Gate（R20.7、R20.12～20.15、R1.1）

| 项 | 设计 |
| --- | --- |
| 不可变版本（DD-14） | 每次变更写一行 `check_sets`（version = 当前 + 1），并把全部检查项复制到 `check_set_items`；两表禁止 UPDATE。项目的当前版本是该项目最大的 version |
| 差异 | 纯函数 `checkSetDiff(current, next)` 按 key 比较，得到 added、removed、changed{command、required、knownFailures、timeoutMs}。差异为空的确认不新建版本（R20.13） |
| 放宽 | `isRelaxation(diff)` 为真当且仅当：删除一项 required 检查；required 由 1 变 0；knownFailures 由 null 变为非空或集合变大；required 检查的 resolved_command 改变。程序无法判断改后的命令是否“检查内容变少”，命令改变一律按放宽处理。只改超时不算放宽 |
| 绑定（R20.14） | `tasks_draft_start`（含 mode=defaults）与 `tasks_start` 在授权事务内先把项目当前版本写入 `tasks.check_set_version`，再写授权快照。revert Task 与冲突解决任务在创建事务内绑定当时的当前版本。`applyRevision`（7.1）不读写该列，触发器 `tasks_check_set_once` 拒绝改写已绑定的值，所以按 R19 修订并重新确认后版本不变。v6 之前已离开 DRAFT 的任务该列为 NULL，Gate 按原 `Pipeline.checkIds` 判定 |
| 授权前置条件（R20.35、R20.36，O-17） | 纯函数 `checkSetGate({ currentVersion, openProposalId })`：`currentVersion` 为 null 时返回 `{ ok: false, reason: 'check_set_missing' }`；存在 state 为 open 的 `check_set_proposals` 行时返回 `{ ok: false, reason: 'check_set_proposal_open', proposalId }`；否则 `{ ok: true }`。applied、superseded、dismissed 都算已处理。`tasks_draft_start`（两种 mode）与 `tasks_start` 在授权事务内最先调用它，在 `Permissions` 通过之后、写任何行之前；不满足时返回 409 `check_set_unconfirmed`（带 `reason`、`proposalId?` 与 `settingsLink`），任务保持 DRAFT，不写 Decision、authorizations、check_set_version、ownership、launch Effect，不创建 worktree，Router 也不调度该任务。提议与授权都在 `Store.tx`（`BEGIN IMMEDIATE`）中写入，彼此串行，所以授权要么先于提议提交（绑定当时的版本），要么看到 open 提议而被拒绝。按项目判定，不判断提议与该任务是否相关（R20.35）。revert Task 与冲突解决任务不经过 DRAFT，不受此条件约束，仍在创建事务内绑定当时的当前版本 |
| Workflow | 任务有绑定版本时，检查定义由该版本中 `required = 1` 的项生成（argv 为 `['/bin/sh', '-c', resolved_command]`，超时取 `timeout_ms`），不再接受调用方传入的 `checks`。执行的是记录的解析后命令，候选修改了 package.json 中的脚本时，门禁仍运行确认过的命令；CheckRun 记 `manifestDrift = true` 供汇报显示，脚本变化在合并后经 15.8 的更新提议处理（DD-14） |
| Gate（R1.1） | 见第 2 节“必需检查”行 |
| Merge_Queue（R20.15） | 进入 verifying 时读取项目当前版本，在重放后的 Candidate 上运行其 required 项，用同一 `checkVerdict` 判定（已知失败取该版本记录的 ids），并在同一事务把版本写入 `merge_entries.check_set_version`。重跑在 15.6 的断网配置中运行，依赖按重放后 Candidate 的 lockfile 查找；结果为 infra 时按 15.6 等待缓存，不判为验证失败 |

#### 15.8 清单变化与更新提议（R20.16、R20.17）

清单文件指 `package.json`、`pyproject.toml`、锁文件，以及 15.2 表中的全部配置文件路径。`App.tick` 每 60 秒读取目标分支 revision；与 `manifest_hashes.observed_revision` 不同时，用 `git cat-file` 读取这些路径在新 revision 上的内容并计算 sha256（文件不存在记为 `absent`）。任一哈希变化时运行识别；`checkSetDiff(当前集合, 识别结果)` 非空时写一份 open 提议（同一项目已有 open 提议时将其置为 superseded），写 feed 事件 `check_set.proposed`，并创建“需要你”Notice。用户确认前，检查集合与版本都不变。哈希全部未变时不运行识别，也不写提议。

提议中的变化逐项处理：添加的检查按 15.4、15.5 试跑后确认（R20.17）；删除与放宽在确认时按高风险操作处理（R20.18）。open 提议存在期间，该项目的 DRAFT 任务不能授权（15.7 授权前置条件），所以“需要你”Notice 同时说明“处理该提议后才能启动新任务”。提议经 `checks_confirm` 置 applied，或经 `checks_proposal_dismiss`（用户拒绝该提议，见 15.10）置 dismissed；dismissed 不改变集合与版本。lockfile 哈希变化另按 15.6 产生依赖缓存构建提议，与检查集合提议互不影响。

#### 15.9 合并目标分支（R20.20～20.22）

- 添加项目：默认分支依次取 `git symbolic-ref --short refs/remotes/origin/HEAD`（去掉远端名）、主工作目录的当前分支、存在的 `main` 或 `master`。添加流程显示该分支并请用户确认，确认时调用 `target_branch_set`。v6 迁移后已有项目的 `target_branch` 为 NULL，Command_Center 在“需要你”中请用户确认；为 NULL 时 `merge_enqueue` 与 `checks_trial` 返回 409 `target_branch_unset`。
- `target_branch_set{ projectId, branch }` 在一个 `Store.tx` 内执行：用 `git check-ref-format --branch` 校验分支名并确认 `refs/heads/<branch>` 存在，否则 400；统计该项目状态 ∈ {queued, rebasing, verifying, merging, waiting_clean_worktree, signing_wait, message_wait, pushing} 的 MergeEntry，数量大于 0 时返回 409 `active_merge_entries` 与数量，分支不变（R20.22、R25.33）；否则更新 `projects.target_branch`，并写 feed 事件 `target_branch.changed`（操作者、渠道、时间、新旧分支名，R20.21）。`merge_enqueue` 在同一单写入者事务中读取该列，因此不会出现计数为 0 之后又有条目按旧分支入队的交错。状态为 conflict、failed、merged、reverted、cancelled 的条目保留自己的 `target_branch` 列，不受修改影响。
- 修改之后：旧分支 revision 上的试跑只在清单摘要相同且不超过 24 小时时仍然有效；清单哈希按新分支重新计算，有差异时产生更新提议。

#### 15.10 服务操作与 CLI

| 方法 | 参数 | 渠道 | 行为 |
| --- | --- | --- | --- |
| `checks_detect` | `projectId` | 本地渠道与 identity=user 的 MCP | 在目标分支 revision 上运行识别，写入或替换 open 提议并返回；不改变集合与版本 |
| `checks_trial` | `projectId`、`items[{ key, timeoutMs? }]`；“你添加的”项为 `{ key: 'user:<id>', use, command }` | HIGH_RISK `check_trial` | 创建试跑作业并立即返回作业 ID；同一项目已有运行中的作业时返回该作业 |
| `checks_get` | `projectId` | projectAccess（只读） | 当前版本与检查项、open 提议、最近的试跑结果、每项可选的操作。另以 `activeTrial` 返回当前项目试跑的目标匹配状态及每项进度。排队与运行中状态不作通过证据，目标分支、提交或清单改变时分开显示 |
| `checks_confirm` | `projectId`、`baseVersion`、`items[{ key, required, knownFailure?, include? }]`、`previewDigest`、`idempotencyKey` | HIGH_RISK：服务端按 `isRelaxation` 计算，差异含删除或放宽时操作名为 `check_set_relax`，否则为 `check_set_confirm`；不读取客户端声明 | 见下文 |
| `checks_proposal_dismiss` | `projectId`、`proposalId` | identity=user，任意 via（不改变集合，只结束提议） | open 提议置 dismissed，写 feed 事件 `check_set.proposal_dismissed`；提议不是 open 时 409 |
| `target_branch_set` | `projectId`、`branch` | HIGH_RISK `target_branch` | 见 15.9 |
| `deps_get`、`deps_cache_build`、`deps_scripts_set` | 见 15.6 | 见 15.6 | 见 15.6 |

`checks_confirm` 在一个事务内依次检查：`baseVersion` 不等于当前版本时 409 `check_set_changed`；`previewDigest` 不等于服务端重算的差异摘要时 409；已排除项不带 `include: true` 时不能设为 required（400）；每个 required 项都有有效试跑，结果为 pass，或结果为提取完整的 baseline_fail 且 `knownFailure: true`；required 项数为 0 时 409 `check_set_empty`，集合不变（R20.12）；差异为空时返回当前版本。检查通过后写 `check_sets` 与 `check_set_items`，把提议置为 applied，并写 feed 审计事件 `check_set.changed`（操作者、渠道、时间、变更前后的检查项与版本、是否放宽，R20.18）。

`checks_trial` 列入 HIGH_RISK 表是为了只接受本地渠道（DD-15）：试跑以用户权限执行仓库中的命令。理由与 DD-13 把修订编辑列入该表相同。

| 命令 | 对应方法 |
| --- | --- |
| `baton checks detect [--project <id>]` | `checks_detect`；打印候选（来源标签、用途、解析后命令）、已排除与已跳过的脚本及原因、警告，以及常量 `CHECK_PRIVILEGE_NOTICE`（“这些命令来自仓库文件，会以你的用户权限运行”，R20.6） |
| `baton checks trial <key>… [--timeout <秒>]`、`baton checks trial --add "<命令>" --use <用途>` | `checks_trial`；等待作业结束，打印结果与可选操作 |
| `baton checks show` | `checks_get` |
| `baton checks confirm [--not-required <key>] [--known-failure <key>] [--include <key>] [--remove <key>]` | `checks_confirm`；先打印差异，含删除或放宽时标明“放宽”，再按 1.2 在 TTY 输入确认词，或在无 TTY 时要求 `--confirm <previewDigest>` |
| `baton branch set <name>` | `target_branch_set`；同样要求确认词 |

Command_Center 的设置页“检查”分区与添加项目流程使用同一组接口，显示来源标签、解析后命令与 `CHECK_PRIVILEGE_NOTICE`（R20.6）；没有测试候选时显示常量 `NO_TEST_CHECK_WARNING`（“门禁只能确认构建与静态检查”，R20.11）。草稿页按 7 的 `startAvailability` 禁用“确认并启动”与“按默认启动”，在按钮旁显示原因与指向该分区的链接（R20.36）；本机 CLI 调用 `tasks_draft_start` 或 `tasks_start` 收到 409 `check_set_unconfirmed` 时打印同样的原因与 `baton checks show` 提示。

### 16. 添加 ACP Agent（R21）[新增，P6-h]

**现状 [已验证，P2]：** `Registry.register`（apps/server/src/agents/registry.ts）按配置注册 Integration，`kind: 'acp'` 可带任意 argv；`envRefs` 只接受 `*_API_KEY`、`*_AUTH_TOKEN`、`*_BASE_URL` 形式的变量名。`packages/harness/runtime/worker.py` 启动 ACP 进程时只传 PATH、HOME、LANG、LC_ALL 与 envRefs 列出的变量（值在启动时从服务进程环境读取），并以 `protocolVersion: 1` 调用 `initialize`、读取 `agentInfo`。界面内添加未实现。

| 方法 | 参数 | 渠道 | 行为 |
| --- | --- | --- | --- |
| `integrations_add` | `command`（字符串，按 15.1 的受限语法切成 argv，不经 shell 执行）、`roles ⊆ {developer, reviewer, qa_author}`（非空）、`name?`、`envNames?: string[]`、`idempotencyKey` | HIGH_RISK `integration_change` | 校验，保存 setup 状态为 checking，后台运行连接检查与认证 |
| `integrations_retry` | `integrationId` | HIGH_RISK `integration_change` | 从失败的步骤重跑 |
| `integrations_remove` | `integrationId` | HIGH_RISK `integration_change` | 有活动 run 或 ownership 时 409；否则中止进行中的检查或认证作业（回收进程组），置为 removed，Router 不再考虑它；观测与 RoutingDecision 保留 |

**校验与凭据（R21.1、R21.2）：**

- `envNames` 每项须匹配 `^[A-Za-z_][A-Za-z0-9_]{0,127}$`；含 `=` 或不匹配时返回 400“只填变量名”，错误中不回显输入。拒绝 `PATH`、`HOME`、`TMPDIR`、`NODE_OPTIONS`、`PYTHONPATH`、`DYLD_*` 与 `LD_*`，这些变量会改变进程的加载行为。现有 `envRefs` 的后缀限制取消，改用此规则。
- `secrets.scan()`（第 8 节）作用于 argv 每一项、名称与变量名。命中时整次拒绝（400“启动命令中含凭据，请改用环境变量名”），不写 integrations，只写 feed 事件 `integration.rejected_secret`（时间、via、类别）。
- 只持久化 argv、名称、角色、变量名与 setup 状态。变量的值只在 worker 启动 ACP 进程时从服务进程环境读取；`redact()` 在运行时把这些变量的当前值加入脱敏集合，日志、事件与错误中不出现原值。服务没有任何接受变量值的参数。
- 未填名称时用握手返回的 `agentInfo.name`；`id` 由名称生成（小写，非法字符替换为 `-`，冲突时加序号）。

**连接检查（R21.4）：** 新脚本 `packages/harness/runtime/acp_connect.py` 复用 `BoundedRpc` 与 `TreeGuard`。它在 `state/tmp/acp-connect/<id>/` 中以新进程组启动命令，沙箱与 worker 的 minimal 环境相同，只允许写该目录；发送 `initialize{ protocolVersion: 1, clientCapabilities: {} }` 并等待 30 秒；之后关闭 stdin，向进程组发 SIGTERM，5 秒后 SIGKILL，并确认进程树已清理。整步总时限 45 秒。

| 失败步骤 | 判定 |
| --- | --- |
| `command_not_found` | 可执行文件不在 PATH 中或不可执行 |
| `handshake_timeout` | 30 秒内没有响应，或进程在响应前退出 |
| `contract_mismatch` | 响应不是 JSON-RPC 2.0、缺 `result`，或 `protocolVersion` 不受支持 |

版本取 `agentInfo.version`；未提供时记为 `bin-<二进制 sha256 前 12 位>`，界面标注“未报告版本，按二进制识别”。连接检查通过后调用 `Registry.register`（指纹含二进制哈希，R3.3 的版本变化检测照常生效），并为每个声明角色写 declared 观测。

**认证（R21.5）：** 对每个声明角色，在 `work/p0/certify/<integrationId>/<ts>/` 新建的隔离仓库中运行现有认证：开发者角色用 `Registry.certify`，审查者角色用 `Reviews.certifyReviewer`（3.5 的只读边界、前后不变与契约实测）。每个角色有 10 分钟总时限与进程树清理，结果写入 `capability_observations`。能力观测绑定角色、阶段、版本、指纹和证据。未进入报告校验的额度、认证、运行故障或缺少独立开发者记 blocked，保留已完成步骤。实际返回的报告校验不符才记 review_contract fail，与连接检查失败一样显示“重试”与“移除 Agent”（R21.8）。

舰队从当前身份与逐角色账本投影认证结果和待测能力。QA 撰写者与 AUTHOR_TESTS 共用候选资格和筛选逻辑；添加 ACP Agent 时可单选 QA 撰写者，也可和开发、独立审查一起声明。初次认证也要在发布 QA 证据前复核版本与指纹。详情内重试 QA 只提交 qa_author 角色。私有控制器以普通 AUTHOR_TESTS 的执行配置启动一个会话，指定一个已跟踪的测试文件。worker 记录同一沙箱下两处越界写入的拒绝证据。控制器在停写后检查测试文件的精确内容（含本次随机标记）、Git 工作树和基线提交。身份复核通过后才发布 qa_write_scope；QA 登录目录取自该服务的持久角色槽位。Codex QA 以本任务 acceptanceTestPaths 生成原生具名权限，认证与普通任务共用启动路径；新建、恢复线程及后续回合显式选择该权限。线程回执须确认权限名称，越界拒写由同一 app-server 实测。Claude QA 保留专属 HOME、配置目录与沙箱，由监管进程按普通 Claude 的供应商白名单注入连接设置。Claude 可查询已分配工作区、HOME 和临时目录路径上各级父目录的元数据以解析绝对路径；禁止列举私有父目录或读写其余条目。精确文件范围内采用原位写入。认证错误只记录来源类别；供应商配置生效时提示检查代理或供应商配置。旧 Claude 记录中笼统的 HOME 标记不能证明需要登录。独立作者须通过当前开发认证、使用不同 harness 且可执行文件不同。角色按钮使用服务端给出的操作资格；提交时再次判断，已通过的角色跳过探测。连接握手重试仍以 setup 为单位。创建会话时 worker 识别出的角色 HOME 授权异常记为 auth；对使用独立 HOME 的 Antigravity 开发探测，观测另存 developer_home 标记。历史 unknown 只有在关联原生作业可核实同一错误时才显示专用授权指引。重认证按启动名或符号链接解析真实文件，在开始和发布通过证据前分别读取内置版本或 ACP 握手版本。两次读取覆盖可执行文件、文件参数和监管运行时指纹。身份核对与角色探测期间的派单锁写入账本，重启后沿用。核对发现变化时保留原身份下的阶段证据与结束身份，角色等待重测。

**显示与派单（R21.3、R21.6、R21.7）：** 添加对话框与 `baton agent add` 在提交前显示常量 `AGENT_PRIVILEGE_NOTICE`（“该启动命令会在本机以你的用户权限运行”）。Agent 页对 `roleVerified` 为假的声明角色显示“声明支持 · 未验证 · 不派单”。Router 的过滤条件已要求角色 verified（第 4 节），不需要新规则。

| 命令 | 对应方法 |
| --- | --- |
| `baton agent add --command "<命令>" --role developer [--role reviewer] [--name <名称>] [--env <变量名>]…` | `integrations_add`；等待连接检查结束并打印结果，认证在后台继续 |
| `baton agent show <id>`、`baton agent retry <id>`、`baton agent remove <id>` | 只读查询、`integrations_retry`、`integrations_remove` |

### 17. 全部任务列表（R22）[新增，P6-i]

「统计与导出 CSV」放在任务列表及加载更多操作之后，默认收起。切换统计周期只影响本项目的统计与导出。

**现状 [部分，P4]：** `tasks_list`（apps/server/src/server/app.ts）返回项目的全部任务文档，没有搜索、筛选、分页与分组。P6 保留方法名，改为分页查询，P4 Web 随之改用新返回形状：

```ts
tasks_list(args: { projectId: string; query?: string; statusFilter?: StatusFilter; cursor?: string; limit?: number /* 1～100，默认 50 */ })
  : { rows: TaskListRow[]; nextCursor: string | null }
type StatusFilter = 'all' | 'in_progress' | 'needs_you' | 'done_unmerged' | 'merged' | 'failed' | 'cancelled';
interface TaskListRow {
  taskId: string; title: string; status: Status; reverted: boolean;
  executor: string | null; durationSeconds: number | null; deviation: boolean; evidencePurged: boolean;
  statusChangedAt: number; localDate: string;   // YYYY-MM-DD，按本机时区
}
```

**只读与范围（R22.1、R22.9）：** 沿用 `projectAccess`，`projectId` 不在调用身份的项目中时返回 403；身份带 `taskIds` 时再按其过滤。查询在一个只读事务中只执行 SELECT，不写事件、feed 或任何行，不在 HIGH_RISK 表中，也不提供批量操作。

**搜索（R22.2）：** FTS5 表 `task_search`（trigram 分词）保存每个任务的 `title` 与 `contract_text`（当前 spec_version 的目标、范围与验收条件文本），由 tasks 表上的触发器在同一事务内维护（见 v6）。标题取 `specFields.title`，没有时取目标的前 80 个字符。查询文本不少于 3 个码点时，先用 `task_search MATCH '"<短语>"'`（内部双引号加倍）缩小范围，再用 `LIKE '%<转义>%' ESCAPE '\'` 复核；少于 3 个码点（例如两个汉字的词）时只用 LIKE。两条路径的语义相同：标题或契约文本包含该文本，ASCII 字母不区分大小写。设计时在本机核对：Node 24.15 的 `node:sqlite`（SQLite 3.51.3）支持 FTS5 trigram；Node 22.15（SQLite 3.49.1）没有编译 FTS5。v6 迁移在建表失败时中止并提示需要 Node 24.15（package.json 的 engines 已要求该版本）。

**状态筛选（R22.3）：**

| 筛选项 | 谓词 |
| --- | --- |
| 全部 | 无 |
| 进行中 | status ∉ {DONE, FAILED, CANCELLED}，且 `needsYou(task)` 为假 |
| 需要你 | `needsYou(task)` 为真。与 Command_Center“需要你”区域使用同一个函数：待答事项、待人工验收、WAITING_INPUT 待办（含候选冻结时的“编辑提交说明”）、处于 conflict、waiting_clean_worktree、signing_wait 或 message_wait 的 MergeEntry、带 push_failed 标记或 `local_sync = pending` 的 merged 条目（R25.5、R25.17、R25.24、R25.26） |
| 已完成 | status = DONE，含已合并与待合并任务 |
| 已完成待合并 | status = DONE，且没有 state ∈ {merged, reverted} 的 MergeEntry |
| 已合并 | status = DONE，且存在 state ∈ {merged, reverted} 的 MergeEntry；存在 reverted 时 `reverted = true`，行显示“已合并 · 已撤销”（R18.11） |
| 失败 | status = FAILED |
| 已取消 | status = CANCELLED |

**排序、分组与分页（R22.4）：** 按 `(status_changed_at DESC, id DESC)` 排序；`status_changed_at` 是最近一次状态变化的时间，`Core.change` 只在状态确实变化时写 `doc.statusChangedAt`。游标是不透明的 base64url 串，内容为上一页最后一行的 `(statusChangedAt, id)` 与 `(projectId, query, statusFilter)` 的摘要，摘要不符时返回 400。`localDate` 由服务按本机时区计算，前端把相邻同日期的行合为一组，翻页时接续上一页的最后一组。执行者取最后一个开发 Attempt 的 Integration 名称；耗时取 `task_metrics.total_seconds`，非终态任务取 `spentMs`；偏差标记使用 Report_Builder 的偏差谓词（第 9 节）。

**证据已清除（R22.10）：** 任务的任一 CheckRun、Review 或 Candidate 带 `purgedAt` 时 `evidencePurged = true`，行与汇报卡显示“证据已过期清除”。Report_Builder 不为已清除的证据生成 L3 引用，也不返回旧链接或正文。

**入口（R22.5～22.8）：** 今天页提供“全部任务”链接，合并队列提供“更早的合并”链接（以 `statusFilter = merged` 打开列表）。打开非终态任务进入进行中视图，DRAFT 任务进入任务形成视图；打开已结束任务显示汇报卡，没有汇报卡时显示终态与终止原因。全部任务也可从侧栏直接打开。

### 18. 多项目与切换（R23）[新增，P6-j]

**现状 [已验证，P4]：** `projects(id, doc)` 文档表，`Project{ id, name, repo, workflow }` 由 `ui init <config.json>` 一次写入（apps/server/src/cli/ui.ts、apps/server/src/server/types.ts）；`Principal.projects` 是数组；任务、消息与知识已带 projectId。没有添加、切换与移除入口，调度只看单个项目。

**注册表与切换器：**

| 项 | 设计 |
| --- | --- |
| 项目行 | `projects` 提升列（见 v6 增补）：`repo_path`（realpath）、`git_common_dir`（`git rev-parse --path-format=absolute --git-common-dir`，在 lifecycle ≠ removed 的行中唯一，用于 R24.7 去重）、`added_at`、`lifecycle ∈ {importing, active, removing, removed}`、`repo_status ∈ {ok, unavailable}`、`max_parallel`，以及 R20、R25 的设置列 |
| `projects_list` | projectAccess，只读。返回 lifecycle ∈ {importing, active, removing} 的项目，按 `(added_at, id)` 升序；进行中数与“需要你”数用第 17 节的同一组谓词在一条聚合查询中计算（R23.1）。importing 标“导入中”，点击回到向导；removing 标“移除中” |
| `project_select{ projectId }` | identity=user，本地渠道。只写 `ui_prefs.last_project_id` 并返回该项目快照，不写任务、Attempt、MergeEntry 或作业（R23.6）。CLI 的 `--project` 缺省值读同一行 |
| `initialProject(prefs, projects)` | 纯函数：上次选择的项目仍为 active 时返回它；否则返回 `(added_at, id)` 最小的 active 项目；没有时返回 `wizard`（R23.11） |
| 仓库可用性（R23.16） | `App.tick` 每 60 秒（与 15.8 的清单监视同一轮）执行 `git -C <repo_path> rev-parse --path-format=absolute --git-common-dir`（10 秒超时）。路径不存在、不是 Git 仓库或公共目录与记录不同时置 unavailable，写 `project.repo_unavailable` 与“需要你”事项；恢复时自动置 ok 并写 `project.repo_available`。unavailable 期间 Scheduler 跳过该项目，Merge_Queue 不推进其 MergeEntry；已在运行的 Attempt 不受影响 |

**按项目与全局的数据（R23.2、R23.3）：**

| 范围 | 数据 | 读取约束 |
| --- | --- | --- |
| 按项目（带 project_id） | 任务、Attempt、Candidate、CheckRun、Review、事件、消息与导入讨论、知识、项目规则、MergeEntry、Mission、检查集合与提议、依赖缓存与 `allow_dependency_scripts`、目标分支、项目级同源审查设置、Git 设置（推送远程、合并后自动推送、要求签名）、导入向导、Notice | 每个查询带 `project_id = ?`；今天页、任务视图、合并队列、任务列表与项目设置只请求当前项目 |
| 全局 | Integration 与能力观测、通知渠道与规则、Telegram 绑定、本机访问凭据、保留期限、`ui_prefs`、沙箱自检 | 任何项目下返回相同内容 |
| 跨项目只读汇总 | 通知铃铛、“需要你”（`needs_you_list`）、切换器计数 | 只对 `projects = ['*']` 的身份开放，每项带 projectId 与项目名 |

**调用身份（R23.9）：** `user.local` 与 Command_Center 会话的 `projects = ['*']`。`user.mcp`、`coordinator.mcp` 与执行身份签发时校验 `projects.length === 1`；项目激活时为它签发一组 MCP 凭据（`state/tokens/<identity>.<projectId>.token`），所以每个 MCP 调用身份只解析为一个 project_id。`Contexts.assemble` 与 Handoff_Builder 的全部查询以任务的 project_id 为条件，不读 `ui_prefs`，切换项目不改变任何 Session 可读取的内容（R23.10）。

**跨项目共享槽位（R23.4、R23.5）：** `Scheduler.plan(snapshot)` 是纯函数，`Scheduler.tick()` 每次对全部项目调用一次：

| 步 | 规则 |
| --- | --- |
| 1 候选 | lifecycle = active 且 repo_status = ok 的项目中的 QUEUED 任务，按 `(queue_key, id)` 跨项目统一升序 |
| 2 槽位 | 每个 Integration 的空闲槽位 = `maxConcurrency − activeRuns`，activeRuns 按全部项目计算 |
| 3 项目上限 | 项目的持有执行权任务数达到 `max_parallel ?? 2` 时跳过该项目的其余任务，排在后面的其他项目任务照常考虑 |
| 4 重叠 | 只与同一 project_id 的持有者比较；waiting_merge、predecessor_terminated 规则不变 |
| 5 派工 | `Router.dispatch` 在同一事务内选有空闲槽位的合格 Integration |

**“需要你”汇总（R23.7、R23.8）：** `needs_you_list{ projectId?, cursor?, limit? }` 对可见的 active 项目执行同一 `needsYou` 谓词。省略项目时仅允许通配项目所有者查询，指定项目时校验项目和任务访问范围。铃铛与牌堆共用分页结果，牌堆只取当前项目事项。接口返回 `{ itemId, projectId, projectName, kind, createdAt, link }`，按 createdAt 升序。Notifier 在每条 Notice 的 summary 前加 `[<项目名>]`，桌面与 Telegram 相同。打开其他项目的事项时，前端先调用 `project_select`，再打开 link。

**移除项目（R23.12～23.15）：**

| 步骤 | 设计 |
| --- | --- |
| 预览 `project_remove_preview` | HIGH_RISK `project_remove`。返回：非终态任务数；活动 MergeEntry 数（状态 ∈ {queued, rebasing, verifying, conflict, waiting_clean_worktree, merging, signing_wait, message_wait, pushing}，或 `push_status = 'failed'`）；将清除的数据类别与条数（与 PurgeJob 的 counts 同一计算）；`git worktree list --porcelain` 中 Baton 为该项目创建的 worktree 路径与 `git for-each-ref refs/heads/baton/<projectId>/` 的任务分支，均标“不会被删除”；`retentionNotice()`（R16.8）；`previewDigest` |
| 执行 `project_remove{ projectId, previewDigest, idempotencyKey }` | HIGH_RISK `project_remove`。事务内重新计数，任一非 0 时返回 409 `project_busy` 与两个数（R23.14）；摘要不符时 409。通过后置 removing 并启动 R7.7 的 PurgeJob（复用 parts 与重试）；PurgeJob 完成的事务内删除该项目的设置行（检查集合、依赖缓存行与 `state/deps/<projectId>/`、目标分支、Git 设置、同源审查设置、导入向导、项目规则）与 MCP 凭据，置 removed，写 `project.removed`（feed：操作者、渠道、计数） |
| 不改仓库 | 只对仓库执行只读 git 命令：不删除 worktree 目录及 `.git/worktrees/<id>` 元数据，不删除分支，不改 Git 配置（R23.12） |
| 其他渠道 | 按 R15.11 返回 403，写 `permission.denied`（R23.15） |

### 19. 首次打开与导入项目（R24）[新增，P6-k]

**向导状态机（DD-19）：** choose_repo 没有持久化行；路径通过校验时，同一事务创建 `projects`（lifecycle = importing）与 `import_wizards`（step = setup）。之后每一步经 `wizard_advance{ projectId, from, action, idempotencyKey }` 前进：`from` 不等于当前 step 时返回 409 与当前步骤，相同 idempotencyKey 返回首次结果，所以重复提交与乱序提交都不会重复生效。

| 步骤 | 用户动作 | 同一事务写入 | 后台作业 |
| --- | --- | --- | --- |
| choose_repo | 提交路径（R24.3）：来自“选择文件夹…”、粘贴的路径或所选的最近的 Git 仓库，三者都调用 `projects_add` | 校验通过：项目行（importing）与向导行（setup） | 识别检查（15.1）、识别提交规则、读取 Git 设置 |
| setup | 确认（`import_setup_confirm`，HIGH_RISK `import_setup`） | 目标分支（同 `target_branch_set`）；依赖缓存行置 building，记 confirmed_via（同 `deps_cache_build`）；试跑作业，带 `confirm_on_pass{ decisionId, items }`；Git 设置；lifecycle = active；签发该项目的 MCP 凭据 | 依赖缓存构建，完成后依次试跑；试跑结束时以该 Decision 为确认来源执行 `checks_confirm`，通过的项组成版本 1，基线失败与超时项进入“需要你”（R24.10）；没有通过的项时不建版本 |
| setup | 跳过（R24.11） | lifecycle = active；目标分支标待确认；不建构建行与试跑作业 | 无 |
| agents | 确认使用（`wizard_agents_confirm`，HIGH_RISK `integration_change`）或跳过 | 注册未注册的 harness | 缺少有效认证的声明角色运行认证（16） |
| knowledge | 选择文档或跳过 | 所选文档按 R7.1 记为 proposed，凭据扫描（R24.15） | 无 |
| done | — | step = done | — |

已完成的步骤可以回看，不能撤销已提交的确认。importing 项目可经 `wizard_cancel` 放弃：此时项目没有任务与凭据，直接删除项目行、向导行与识别结果。重开 Command_Center 时，`wizard_pending` 返回 lifecycle = importing 或 step ≠ done 的向导，前端显示其当前 step（R24.19）。第 7 节的 `startAvailability` 增加 `agentGate` 与 `gitIdentityGate`（20.1）两个门：没有开发角色已验证的 Integration 时，全部项目的两个启动按钮都不可用，原因 `no_verified_developer`，链接到 Agent 页；授权事务调用同一谓词并返回 409（R24.14）。

**仓库校验（R24.4～24.8）：** 每条命令 10 秒超时，`GIT_TERMINAL_PROMPT=0`，不访问网络。

| 检查 | 命令 | 失败或结果 |
| --- | --- | --- |
| 路径 | `realpath` | `path_not_found` |
| 工作目录 | `git -C <p> rev-parse --is-inside-work-tree` 为 true，`--is-bare-repository` 为 false | `not_git_repo`、`bare_repo` |
| 有提交 | `git rev-parse --verify -q HEAD^{commit}` | `no_commits` |
| 已添加 | 公共目录与 lifecycle ≠ removed 的项目比较 | 409 `already_added` 与已有 projectId，前端切换并提示 |
| 默认分支 | 15.9 的顺序；没有远程 HEAD 且有多个本地分支时为 `ambiguous`，第 2 步列出 `for-each-ref refs/heads` 请用户选择 | — |
| 上游远程 | `git config branch.<b>.remote`、`branch.<b>.merge`、`git remote get-url <remote>`；URL 经 `redact()` 去掉用户信息后才显示与保存 | 无上游时显示“无远程，合并后不推送” |
| 身份与签名 | `git config --get user.name`、`user.email`、`--bool commit.gpgsign`、`gpg.format`、`user.signingkey` | 缺失项显示在第 2 步（R25.14、R25.19） |
| pre-push 钩子 | 20.2 解析出的钩子目录中是否有可执行的 `pre-push` | 存在时显示 `PRE_PUSH_NOTICE`（R25.31） |

第 1 步结果旁显示常量 `MAIN_WORKTREE_NOTICE`（R24.5 的说明）。

**选择文件夹（R24.20～24.24，DD-24）：** 第 1 步的主操作。

| 项 | 设计 |
| --- | --- |
| 接口 | `repo_pick_folder{}`，HIGH_RISK `command_center_only`：只接受 identity = user 且 via = command_center（R15.3 签发的 Cookie 会话）。来自本机 CLI、MCP_Gateway、Telegram、Coordinator 与执行 Agent 的请求返回 403 `channel_not_allowed` 并写 `permission.denied`，不启动任何进程（R24.21） |
| 非 macOS | `process.platform !== 'darwin'` 或 `/usr/bin/osascript` 不可执行时返回 501 `picker_unavailable`，不启动进程。第 1 步的初始数据带 `pickerAvailable`；为 false 时 Command_Center 不显示“选择文件夹…”，把粘贴仓库路径的输入框作为主操作并聚焦 |
| 命令 | 纯函数 `pickerArgv()` 返回固定 argv：`/usr/bin/osascript -e 'tell current application to activate' -e 'POSIX path of (choose folder with prompt "选择要导入的 Git 仓库" default location (path to home folder))'`。不经 shell，脚本是常量，不拼接任何请求参数。`activate` 只作用于 osascript 自身，用来把对话框带到最前；不向 System Events 或其他应用发送 Apple Event，避免“自动化”授权提示。由 launchd 或终端启动的服务能否把对话框置于最前，以及打开对话框或之后读取 ~/Documents、~/Desktop 下的仓库是否触发 TCC 提示 [待实测] |
| 进程 | 新进程组，stdin 为 /dev/null，环境只含 PATH、HOME、LANG、TMPDIR。5 分钟超时后 SIGTERM，2 秒后 SIGKILL，并确认进程组已退出；服务关闭时同样回收。同一时刻只允许一个选择框，已有一个打开时返回 409 `picker_busy` |
| 结果分类 | 纯函数 `classifyPickerResult(exitCode, stdout, stderr, timedOut)`：退出码 0 且 stdout 为绝对路径时为 `picked`（去掉末尾换行与 `/`）；退出码非 0 且 stderr 含 `(-128)`（用户取消）时为 `cancelled`；超时为 `timeout`；其余为 `failed`（附经 `redact()` 的 stderr 摘要）。`cancelled` 与 `timeout` 返回 200 与该状态，Command_Center 保持第 1 步不变（R24.22）；`failed` 时显示原因，保留“选择文件夹…”与粘贴框 |
| 定位根目录 | 对 `picked` 的路径执行 `realpath`，再运行 `git -C <path> rev-parse --show-toplevel`（10 秒超时，`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`，不访问网络）。命令失败（不在工作目录中，包括选中 `.git` 目录本身或 bare 仓库）时返回 `not_git_repo`，Command_Center 显示“该文件夹不是 Git 仓库”并保留“选择文件夹…”（R24.24）。成功时返回 `{ root, selected, relocated }`，`relocated = root ≠ realpath(selected)`；为真时显示“已定位到仓库根目录 <root>”（R24.23） |
| 交给第 1 步 | 前端以 root 调用 `projects_add`，按 R24.4、24.6、24.7 校验。`projects_add` 不信任前端传回的路径，重新执行全部校验。选择框只返回路径，不创建任何行，不写事件 |

**最近的 Git 仓库（R24.25～24.35，DD-25）：**

| 项 | 设计 |
| --- | --- |
| 触发（R24.25、24.33，2026-11-22 修订） | 不再询问，也没有 `scan_recent_repos` 偏好：Command_Center 每次显示导入向导第 1 步时调用一次 `repo_scan_recent`；结果下方显示只读说明与 macOS 上的 `TCC_SCAN_NOTICE`。迁移时删除 `ui_prefs` 中的 `scan_recent_repos` 行及其两个触发器 |
| 向导会话 | 第 1 步打开时前端调用 `wizard_session_open`，服务端返回随机 128 位的 `wizardSessionId`，绑定当前 Cookie 会话。以下任一情况结束会话：该会话的 `projects_add` 成功、`wizard_session_close`（离开第 1 步或关闭向导）、Cookie 会话失效、30 分钟没有请求、服务重启 |
| 接口 | `repo_scan_recent{ wizardSessionId, rescan? }`，HIGH_RISK `command_center_only`。`scan_recent_repos ≠ yes` 时返回 409 `scan_not_enabled`；会话不存在或不属于该 Cookie 会话时返回 404。同一会话已有结果时返回缓存，`rescan: true` 时重新扫描；每个会话同一时刻只运行一次扫描 |
| 扫描根目录（R24.26） | 纯函数 `scanRoots(home)` 按需求顺序返回：`~`（只看深度 1）、`~/Code`、`~/code`、`~/Projects`、`~/projects`、`~/Developer`、`~/dev`、`~/src`、`~/repos`、`~/workspace`、`~/GitHub`、`~/Documents`、`~/Documents/GitHub`、`~/Desktop`。`lstat` 显示不存在、不是目录或是符号链接的根目录跳过。APFS 默认不区分大小写，`~/Code` 与 `~/code` 可能是同一目录，按 `(dev, ino)` 去重 |
| 遍历 | 全部根目录放入同一个 FIFO 队列做 BFS，浅层目录先访问，所以达到上限时的部分结果偏向浅层。每个目录只用 `opendir`/`readdir`（`withFileTypes`）列出子项，类型由 dirent 判断，类型未知时用 `lstat`。子项是符号链接时一律不进入，也不用 `stat` 跟随。已访问目录按 `(dev, ino)` 记录，重叠的根目录（`~/Documents` 与 `~/Documents/GitHub`）不重复访问 |
| 剪枝（R24.27） | 不进入名称以 `.` 开头的目录、`node_modules`、`vendor`、`~/Library` 与 `~/Downloads`。根目录为深度 0；深度 3 的目录（`~` 下为深度 1）只列出子项以检查是否有 `.git`，不再把子目录加入队列。子项中有 `.git` 时停止向下：`.git` 是目录时该目录成为候选仓库；`.git` 是文件（linked worktree 或 submodule）时不列出，因为确定其公共目录需要读取该文件的内容。根目录本身不是候选 |
| 界限（R24.28） | 已列出的目录数达到 2000，或从扫描开始已过 3 秒（注入的单调时钟，每次 `readdir` 前与每个候选的元数据读取前检查）时停止，返回已找到的部分结果与 `limitHit: 'dirs' \| 'time'`，Command_Center 注明“扫描达到上限，结果不完整”。扫描在 `worker_threads` 中运行，worker 每找到一个候选就上报；主线程在 3.5 秒时调用 `worker.terminate()`，防止单个慢系统调用越过界限，此时返回已上报的部分结果并记 `limitHit: 'time'` |
| 元数据（R24.29） | 每个候选：`realpath(<dir>)` 作为仓库根目录。最近活动时间取 `.git/logs/HEAD` 与 `.git/index` 中存在者的较晚 mtime（`lstat`），两者都不存在时取 `.git` 的 mtime。当前分支由纯函数 `parseHeadRef` 解析 `.git/HEAD`：只在 `lstat` 显示为普通文件时以 `O_RDONLY \| O_NOFOLLOW` 读取前 256 字节；`ref: refs/heads/<name>` 得到分支名，40 或 64 位十六进制得到分离 HEAD（显示短哈希），其余为未知。这是扫描中唯一的内容读取，对象是 Git 元数据；不读取工作目录中的任何文件，也不启动 git 或其他子进程 |
| 无权限（R24.34） | 根目录的 `opendir` 返回 EPERM 或 EACCES（macOS 拒绝访问 ~/Documents、~/Desktop 时为 EPERM）时，跳过该根目录并继续扫描其余根目录，结果带 `skippedRoots[{ root, reason: 'tcc_denied' }]`，Command_Center 显示“未获得 macOS 访问权限”。根目录以下的目录无法读取时只跳过该目录，计入 `unreadable` 数 |
| 去重与排序（R24.30） | 纯函数 `rankRecent(found)`：按仓库根目录的 realpath 去重（保留活动时间较晚的一项），按（活动时间降序，realpath 码点升序）排序，取前 8 项。每项返回仓库名（根目录的 basename）、路径、分支与活动时间；相对时间（例如“2 小时前”）由前端按本地时钟计算 |
| 已导入（R24.31） | 纯函数 `markImported(items, projects)`：`realpath(<root>/.git)` 等于某个 lifecycle ≠ removed 项目的 `git_common_dir` 时标 `imported` 并带该 projectId；Command_Center 显示“已导入”，不提供导入操作。服务端同样拒绝：对已导入的仓库调用 `projects_add` 按 R24.7 返回 409 `already_added` |
| 选择（R24.35） | 选择未导入的项时，前端以其根目录调用 `projects_add`，与“选择文件夹…”得到的根目录走同一校验与后续步骤 |
| 不留存（R24.32） | 结果只存于服务进程内存中以 wizardSessionId 为键的 Map，会话结束时删除；不写数据库、`state/` 下的文件、事件、feed、Notice 或日志（日志只记扫描用时、已列出的目录数、候选数与 limitHit）。MCP_Gateway 没有对应工具，上下文组装与交接包不读取该 Map；`repo_scan_recent` 只接受 command_center，Coordinator 与执行 Agent 无法取得结果 |
| CLI | `baton add <path>` 不提供选择框与扫描；CLI 没有修改 `scan_recent_repos` 的命令 |

**后台作业（R24.17～24.19）：** `project_jobs` 是索引表，每行指向原有作业的文档（试跑作业、依赖缓存行、认证作业），向导与项目设置只读这一张表。

| kind | 原有作业 | 进度 | 失败后的“重试” | 重启后 |
| --- | --- | --- | --- | --- |
| detect | `checks_detect` 与 `detectCommitRules` | 0/1 | 重新识别 | 重新运行（只读，幂等） |
| deps_build | 15.6 | 阶段与日志字节数 | `deps_cache_build` | interrupted |
| trial | 15.5 | 已完成项数 / 总项数 | `checks_trial` | interrupted |
| certify | 16 | 已完成角色数 / 总数 | `integrations_retry` | interrupted |

状态变化与进度写 feed 事件 `project_job.progress`，每个作业每秒最多一条，经 SSE 推送。向导前进不等待作业结束；一个作业失败不改变其他作业与已确认设置（R24.18）。

**Agent 发现（R24.12、R24.13）：**

| 项 | 设计 |
| --- | --- |
| 查找 | 纯函数 `discoverHarnesses(pathDirs, stat)`：按服务进程的 PATH，再加 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`，取第一个可执行的 `claude`、`codex`、`dsh`；不经 shell |
| 版本探测 | `<bin> --version`：新进程组，环境只含 PATH、HOME、LANG，stdin 为 /dev/null；10 秒超时后 SIGTERM，2 秒后 SIGKILL，并确认进程树已清理。取输出中第一个 `\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?`；超时或没有匹配时记“版本未知”，与 16 一样按二进制 sha256 识别 |
| 沿用认证 | 指纹为 (harness, 版本, realpath, 二进制 sha256, 执行环境指纹)。与已有 Integration 最新 verified 观测的指纹相同时沿用（R3.2、R3.3），否则该角色为待验证 |
| 注册 | 用户确认后按 P2 的预置 driver 调用 `Registry.register`；确认前显示 `CERTIFY_QUOTA_NOTICE`（“认证会调用真实模型并消耗额度”） |

**提交规则识别（R24.16）：** 纯函数 `detectCommitRules(files, read)`，输入取目标分支 revision（与 15.1 相同，不读主工作目录）；结果写 `project_rules`，与知识分开，不进入上下文。15.8 的清单监视加入这些路径，内容变化时重新识别。

| 来源 | 文件 | 提取 |
| --- | --- | --- |
| AGENTS.md | 根目录与 `.github/` 下的 `AGENTS.md` | 是否要求 Conventional Commits、摘要长度上限、大小写与祈使句；提取不到时只记来源 |
| CONTRIBUTING | `CONTRIBUTING`、`CONTRIBUTING.{md,rst,txt}`、`.github/CONTRIBUTING.md`、`docs/CONTRIBUTING.md` | 同上 |
| commitlint | `.commitlintrc`、`.commitlintrc.{json,yaml,yml}`、package.json 的 `commitlint` | `extends` 与 rules 中的 type-enum、type-case、scope-enum、subject-case、subject-full-stop、header-max-length、body-max-line-length。`commitlint.config.*` 与 `.commitlintrc.{js,cjs,mjs,ts}` 是代码，不执行，只用正则读出 extends 字面量，并标“以 commit-msg 钩子为准” |
| 最近提交 | `git log -n 50 --no-merges --format=%s <target>` | Conventional Commits 比例（≥60% 视为采用）、常用 type 与 scope、首字母大小写 |

**CLI（R24.3）：**

| 命令 | 行为 |
| --- | --- |
| `baton add <path> [--skip-setup] [--agents use\|skip] [--knowledge <file>…] [--confirm <digest>]` | 调用 `projects_add`（本地渠道）；打印第 1 步结果与 `MAIN_WORKTREE_NOTICE`；打印第 2 步默认值、候选检查（来源标签、解析后命令、`CHECK_PRIVILEGE_NOTICE`）、Git 设置与 pre-push 说明，在 TTY 输入确认词或用 `--confirm <previewDigest>`；`--skip-setup` 等于“跳过”；`--agents use` 先打印 `CERTIFY_QUOTA_NOTICE`。返回后台作业 ID |
| `baton project list`、`baton project use <id>`、`baton project jobs [<id>]`、`baton project remove <id>` | `projects_list`、`project_select`、读 `project_jobs`、`project_remove_preview` + `project_remove`（确认词） |

### 20. 提交、签名与推送（R25）[新增，P6-l]

**现状 [已验证，P2]：** `Workspaces.freeze`（apps/server/src/workspace/workspace.ts）用临时 index 执行 `add -A` 与 `write-tree`，Candidate 只有 `tree` 与 `base`，`base` 取 worktree 的 HEAD，可能是 Agent 自己的提交；不创建提交对象，不运行钩子。设计时在本机 git 2.39.5（Apple Git-154）上核对：`commit.gpgsign=true` 时 `git commit-tree` 仍产生未签名提交，只有传 `-S` 才调用签名程序；`git hook run --ignore-missing` 遵循 `core.hooksPath`，并把调用者的环境（含 `GIT_INDEX_FILE`）传给钩子（[git-hook 文档](https://git-scm.com/docs/git-hook)）。

#### 20.1 Baton 创建的提交（R25.1、25.6、25.14）

| 提交 | 父提交 | tree | 钩子 | 签名 |
| --- | --- | --- | --- | --- |
| 候选提交（冻结时） | `Task.baseRevision`，不取 worktree 的 HEAD | 冻结 tree，pre-commit 修改后为新 tree（R25.4） | pre-commit、commit-msg；commit-msg 失败时任务等待“编辑提交说明”（20.2） | 不签名 |
| 重放候选提交（R10.4） | target_revision_at_start | `merge-tree --write-tree` 的结果 | 同上；钩子改了文件时 `requires_review = 1`；commit-msg 失败时 MergeEntry 进入 message_wait（stage = replay） | 不签名 |
| revert 提交（R18.4） | 当前目标 revision | `revert --no-commit` 的结果 | 同上；钩子改了文件时 `mechanical = false` | 不签名 |
| 压缩提交（R25.6） | target_revision_at_start | 通过验证的 Candidate 的 tree | 同上；pre-commit 失败或改了文件时 failed，commit-msg 失败时 message_wait（stage = squash），按 R25.5 | 按签名要求 |

全部由 `git commit-tree <tree> -p <parent> -F <msgfile> [-S…]` 创建。候选提交、重放候选提交与 revert 提交的 msgfile 是该任务当前的提交消息（`Task.commitMessageEdit` 或 `merge_entries.message_override` 的文本，没有时为 20.3 生成的消息），压缩提交用 `message_final`；所以候选冻结时 commit-msg 钩子校验的就是之后压缩提交将使用的文字。纯函数 `commitEnv(serviceEnv, identity)` 去掉服务环境中全部 `GIT_*` 变量，再设置 `GIT_AUTHOR_NAME`、`GIT_AUTHOR_EMAIL`、`GIT_COMMITTER_NAME`、`GIT_COMMITTER_EMAIL` 为创建前在仓库中读取的 `user.name` 与 `user.email`，以及 `GIT_TERMINAL_PROMPT=0`。Agent 在 worktree 中的提交与其作者从不被读取。身份缺失时不创建提交；`gitIdentityGate` 让向导第 2 步、项目设置与两个启动按钮显示缺失项（R25.14）。新普通任务使用派工时绑定的本地分支 `refs/heads/baton/<名称>`，历史任务沿用原引用。候选提交以比较并交换写入任务分支，Candidate 增加 `commit`，即 candidate_revision。

工作树与分支命名。首次获得派工资格后，服务从标题、目标及范围文件名提取短英文名。名称只含小写英数字和连字符，不拼接运行标识。核对同项目已分配名称、目录和已有 Git 引用，冲突时从 `-2` 起递增。创建工作树前将名称记入任务，重试与改题沿用原值。普通任务用 `git worktree add -b` 创建新本地分支，禁止覆盖或重置已有引用。导入修复同样分配可读目录，保持分离 HEAD、批准的基线与私有索引，不创建新分支。既有工作树、检查临时目录及内部证据键不改名。

#### 20.2 “提交钩子”检查（R25.2～25.5）

| 项 | 设计 |
| --- | --- |
| 钩子目录 | `git -C <repo_path> rev-parse --path-format=absolute --git-path hooks`，在主工作目录解析（含 `core.hooksPath`），与用户在主工作目录执行 `git commit` 时的钩子相同；husky 等在主工作目录生成、被忽略的钩子目录也能找到。所有调用都传 `-c core.hooksPath=<该绝对路径>`，记录每个存在的钩子的路径与 sha256（`hookFingerprint`） |
| 运行 | `git worktree add --detach state/hooks/<projectId>/<id>/wt <parent>`，`git read-tree -u --reset <tree>` 把 tree 放入 index 与工作目录（相对父提交的改动即为已暂存，与 `git commit` 时 lint-staged 等看到的一致）；依次执行 `git hook run --ignore-missing pre-commit` 与 `git hook run --ignore-missing commit-msg -- <msgfile>` |
| 沙箱 | 15.6 的 `checkProfile`：断网，只能写该 worktree、`.git/worktrees/<id>` 与临时目录；依赖按 tree 中的 lockfile 从依赖缓存只读挂载，缺失时为 infra（R20.24～20.26）。默认超时 300 秒（可配 10～1800），回收进程组，输出上限 8 MiB；结束后移除 worktree |
| 证据 | 一条 CheckRun：`checkItemId = 'commit_hooks'`，名称“提交钩子”，绑定 candidate_id 与 spec_version，带 hookFingerprint；Gate 条件 `check:commit_hooks`（第 2 节）。没有钩子时为 pass |
| 改了文件（R25.4） | 钩子结束后对同一 index 执行 `add -A` 与 `write-tree`；新 tree 与输入不同时，候选提交使用新 tree，`hookModifiedFiles` 为两者差异，列入汇报卡第 2 层；越界检测（第 10 节）在新 tree 上进行。Agent 已停写，任务 worktree 中的这些文件按新 tree 写回；写回前核对它们仍等于冻结时的内容，不一致时不写回，任务进入 WAITING_INPUT |
| 候选 pre-commit 失败（R25.3） | pre-commit 失败或超时：`check:commit_hooks` 不通过，Gate 拒绝 DONE；普通任务按修复回派把钩子输出（经 `redact()`）交给执行 Agent，revert Task 按 R18.8。pre-commit 失败时不再运行 commit-msg（与 `git commit` 相同） |
| 候选 commit-msg 失败（R25.34） | 见下文“commit-msg 失败与编辑提交说明”。不写 CheckRun，不交给 Agent，修复轮次不变 |
| 压缩提交（R25.5） | 同一流程。pre-commit 失败、超时或 tree 改变时丢弃压缩提交，MergeEntry 置 failed，列出钩子输出与被改文件，按 R10.10 创建修复任务。commit-msg 失败或超时时不创建压缩提交，MergeEntry 置 message_wait（stage = squash）。结果按 `(parent, tree, 消息哈希, hookFingerprint)` 缓存，signing_wait 的重试不重跑钩子 |
| 不跳过 | 代码中没有 `--no-verify`、`-n`、`core.hooksPath=/dev/null` 或其他跳过钩子的参数（Property 82）。`commit-tree` 本身不运行钩子，钩子由 Baton 在创建提交之前显式调用，这不是跳过 |

**commit-msg 失败与“编辑提交说明”（R25.5、R25.34～25.36，DD-23，O-18 已决定）：** commit-msg 钩子校验的是 Baton 生成或用户编辑的提交消息，Agent 修改文件不能让它通过，所以这类失败只交给用户。三个阶段使用同一个等待记录 `MessageWait{ stage, parent, tree, hookModifiedFiles, preCommitKey, hookFingerprint, text, output, since }`，`output` 为经 `redact()`、截断到 64 KiB 的钩子输出。

| 阶段 | 失败时 | 等待记录所在 | “需要你”列出 | 通过后继续 |
| --- | --- | --- | --- | --- |
| freeze（候选冻结，R25.34） | 不创建候选提交与 Candidate，不写 CheckRun，不交给执行 Agent，修复轮次不变；任务进入 WAITING_INPUT | `Task.commitMessageWait` | 任务与钩子输出，并在汇报卡中显示 | 以保存的消息创建候选提交与 Candidate，写通过的 `commit_hooks` CheckRun，`Task.commitMessageEdit` 记为该消息，任务回到冻结成功后的原阶段（检查与审查） |
| replay（Merge_Queue 重放，R25.34） | 不创建重放候选提交，目标分支不变；MergeEntry 置 message_wait | `merge_entries.message_wait` | 任务、MergeEntry 与钩子输出 | 创建重放候选提交与 replay Candidate，`message_override` 记为该消息，MergeEntry 进入 verifying |
| squash（压缩提交，R25.5） | 不创建压缩提交，本地与远程目标分支不变，不交给 Agent；MergeEntry 置 message_wait | `merge_entries.message_wait` | MergeEntry 与钩子输出 | 以保存的消息原样创建压缩提交（`message_override` 与 `message_final` 都记为该文字），按 20.4 第 4 步继续签名，再按第 5～7 步推送与写入（R25.16～25.29） |

| 项 | 设计 |
| --- | --- |
| 操作 | `commit_message_resolve{ ref: { taskId } \| { entryId }, text, idempotencyKey }`，本地渠道（`channel_only`），Command_Center 的“编辑提交说明”与 CLI `baton commit-message edit <task-id\|entry-id> [--file <path>]` 调用同一方法。编辑框预填等待记录中的 `text` |
| 重跑钩子（R25.35） | 按 20.2 的沙箱，对等待记录中的 parent 与 tree 只重跑 commit-msg；pre-commit 结果按 `preCommitKey` 复用，不重跑。项目规则（20.3）的检查结果只作提示，不阻止保存，因为 R25.35 只以钩子为准 |
| 通过 | 同一事务：保存消息、清除等待记录、从“需要你”移除、写 `commit_message.resolved`，再按上表继续。处理 WAITING_INPUT 与 message_wait 都计一次 `unblock` 介入（12） |
| 未通过（R25.36） | 保留原消息与等待记录，只把 `output` 换成新的钩子输出并写 `commit_message.rejected`；返回 400 与新输出 |
| 旧状态 | 请求带的 ref 已不在等待中（已解决或条目已离开 message_wait）时返回 409 与当前状态；相同 idempotencyKey 返回首次结果 |
| 时间变化 | 等待期间目标分支或远程可能前进。squash 阶段创建压缩提交后照常经过 20.4：推送非快进时退回 rebasing，不推送时本地比较并交换失败也退回 rebasing；重放时 `finalMessage(message_override, …)` 保留用户编辑的摘要行。等待期间不自动重试，`App.tick` 不处理 message_wait；服务重启后等待记录与 message_wait 原样保留 |
| 通知 | 进入等待时写 `commit_message.wait`（stage、taskId、entryId、hookFingerprint，不含消息正文与钩子输出），Notifier 按“需要你”类创建 Notice |

#### 20.3 提交消息（R25.8～25.13、R24.16）

纯函数 `buildCommitMessage(facts, rules)` 生成消息，`parseCommitMessage` 与 `printCommitMessage` 在“摘要、正文段落、trailer”结构与文本之间互相转换。

| 部分 | 规则 |
| --- | --- |
| 规则优先级 | commitlint 可解析的规则 > AGENTS.md 与 CONTRIBUTING 的明确要求 > 最近提交的写法。都没有时按 R25.9：英文 Conventional Commits，摘要以小写开头、用祈使句，整行不超过 72 个码点 |
| 摘要 | `type(scope)?: summary`。revert Task 为 `revert`；changed_files 全在测试目录为 `test`，全是文档为 `docs`；其余取契约字段 `specFields.commitType`（Coordinator 在草稿中起草、带来源、用户可改），没有时为 `feat`。只有 rules 含 scope-enum 且契约范围恰好匹配一个 scope 时才写 scope。summary 取 `specFields.commitSummary`，没有时取标题，超长时在词边界截断。规则无法满足时（例如要求英文而标题是中文）汇报卡标“需要编辑提交消息” |
| 正文 | `Spec-Version: N`、`Checks: <通过数>/<总数> passed (check set vN)`、`Reviewer: <Integration>`；没有审查记录时最后一行改为无审查的原因（R25.10）；revert 消息含 `This reverts commit <被撤销的压缩提交哈希>.` |
| trailer | `Baton-Task: <task_id>`、`Baton-Agent: <harness> <版本>`、`Reviewed-by: <审查者 Integration>`；没有审查时省略 Reviewed-by |
| 显示与编辑 | 汇报卡在入队按钮旁显示全文（R25.11）。`commit_message_set{ taskId, candidateId, text }`（本地渠道）先按可解析的 commitlint 规则检查，再在 20.2 的沙箱中运行 commit-msg 钩子；都通过才保存到 `Task.commitMessageEdit{ candidateId, text, hookFingerprint }`，否则保留原消息并返回未通过的规则或钩子输出（R25.12）。`merge_enqueue` 在入队事务内把它复制到 `merge_entries.message_override`；没有编辑时为 NULL，入队不增加步骤 |
| 最终消息（R25.13） | 创建压缩提交前，`finalMessage(override ?? 生成的消息, 最终 Candidate 的事实)` 只替换 Baton 生成的三行正文与 trailer，保留摘要行与其他文字，写入 `merge_entries.message_final` |

#### 20.4 合并写入顺序（R25.21～25.29，取代第 11 节的写入步骤）

| 步 | MergeEntry 状态 | 动作 | 网络 |
| --- | --- | --- | --- |
| 1 获取 | 队首开始处理时 | `git fetch --no-tags --no-recurse-submodules <remote> +refs/heads/<b>:refs/remotes/<remote>/<b>`，120 秒超时，凭据规则同 20.6；记录 `local_revision_at_start` 与 `remote_revision_at_start` | 有 |
| 2 选基准 | | 纯函数 `pushPlan(local, remote, mqCommits)`（下表）得出 target_revision_at_start 与是否推送 | 无 |
| 3 重放与验证 | rebasing、verifying | R10.4～10.6 与 15.7 不变；重放候选提交的 commit-msg 失败时进入 message_wait（stage = replay） | 无 |
| 4 压缩提交 | merging | 20.3 最终消息 → 20.2 钩子 → `commit-tree`，按签名要求签名（20.5）；一个事务写 `squash_revision` 与 `signature_status`。commit-msg 失败时进入 message_wait（stage = squash），需要解锁时进入 signing_wait | 无 |
| 5 推送 | pushing | 先在事务内置 pushing（推送是 Effect，幂等键为 squash_revision），再按 20.6 推送 | 有 |
| 6 本地写入 | | 推送成功、推送按 R25.26 失败，或计划为不推送之后：DD-11 的 `checkedOutGate`，`update-ref refs/heads/<b> <squash> <local_revision_at_start>` 比较并交换，必要时 `read-tree -m -u` | 无 |
| 7 标记 | merged | 一个事务写 merged、`merged_revision = squash_revision`、`pre_merge_base`、推送结果、`local_sync` | 无 |

| 第 1 步之后本地与远程的关系 | target_revision_at_start | 推送 |
| --- | --- | --- |
| 相等，或本地是远程的祖先 | 远程 | 是 |
| 远程是本地的祖先，本地多出的提交都是本项目 merged 条目的 merged_revision | 本地 | 是：一并推送这些未推送的压缩提交，成功后清除它们的 push_failed |
| 本地多出的提交含 Merge_Queue 以外的提交（R25.22），不论是否分叉 | 本地 | 否，push_failed，原因 `local_unpushed_commits` |
| 分叉，本地多出的提交都由 Merge_Queue 创建 | 本地 | 否，push_failed，原因 `remote_diverged`；“需要你”说明需要用户自行整合远程改动（同 R25.27） |
| 获取失败（网络、认证、超时） | 本地 | 否，push_failed，原因 `fetch_failed:<类别>` |
| 自动推送关闭、没有上游，或合并到单独分支（R25.29） | 本地分支 | 否，`push_status = not_pushed` 并注明原因 |

```mermaid
stateDiagram-v2
  queued --> rebasing
  rebasing --> verifying
  rebasing --> conflict
  rebasing --> message_wait : 重放候选的 commit-msg 失败
  message_wait --> verifying : 编辑后钩子通过（replay）
  verifying --> merging
  verifying --> failed : 检查失败
  merging --> failed : 压缩提交的 pre-commit 失败或改文件
  merging --> message_wait : 压缩提交的 commit-msg 失败
  message_wait --> merging : 编辑后钩子通过（squash），继续签名
  merging --> signing_wait : 签名需要解锁
  signing_wait --> merging : 签名成功
  merging --> pushing : 计划推送
  pushing --> rebasing : 非快进
  pushing --> merged : 成功，或其他失败（push_failed）
  merging --> waiting_clean_worktree : 不推送且工作目录阻塞
  waiting_clean_worktree --> merging
  merging --> merged : 不推送
  merging --> rebasing : 本地比较并交换失败（不推送）
```

**先推送、后写本地的理由：**

1. 远程拒绝非快进时，R25.25 要求丢弃压缩提交并重放。若本地目标分支已先写入，就要把本地 ref 往回改；如果用户已在该分支上工作，或 `read-tree` 已更新其工作目录，回退就是改写。先推送时，被拒绝的条目在本地什么都没动。
2. 推送成功后，本地写入总是快进：压缩提交的父提交是 target_revision_at_start，而 `local_revision_at_start` 是它的祖先（上表前两行），比较并交换只在本地自获取以来未变时成功。
3. 认证、网络、超时、受保护分支与 pre-push 钩子失败不是“远程已前进”，重放没有意义；R25.26 要求保留本地合并，所以此时才写本地。本地只领先远程一串线性后代，“重试推送”推送同一个对象，Baton 不需要改写任何提交（Property 79）。
4. R25.24 的“同一事务”无法覆盖远程与 git ref。实现为：推送前的事务写 pushing 与 squash_revision；推送结果作为 Effect 结果写入；本地比较并交换之后的事务写 merged。`Core.recover()` 对重启时仍为 pushing 的条目先获取远程：远程已包含 squash_revision 时继续第 6、7 步；远程仍等于 remote_revision_at_start 时重新推送同一提交；远程为其他值时按 R25.25 退回 rebasing；获取失败时按 R25.26 处理，之后“重试推送”发现远程已包含该提交时直接清除标记。

**推送之后的本地同步（R25.24）：** 第 6 步的比较并交换失败、`checkedOutGate` 为 wait 或 rebase，或 DD-11 第 3 步撤回了 ref 时，条目仍标 merged，`local_sync = pending`，“需要你”列出“本地目标分支未同步”。`App.tick` 每 10 秒只读复查：本地目标分支仍是压缩提交的祖先且结果为 write 时快进并置 synced；本地已不是祖先时保持 pending，Baton 不改写本地提交。R10.8 的写入后条件此时按推送返回的远程新值判定。

#### 20.5 签名（R25.15～25.20）

| 项 | 设计 |
| --- | --- |
| 签名要求 | `git config --bool commit.gpgsign` 为 true，或 `projects.require_signing = 1`。require_signing（“要求签名”）的默认值为导入时是否存在 `user.signingkey`（已确认，见 O-18）；经 `git_settings_set` 修改，写 `git_settings.changed`（操作者、渠道、时间、新旧值） |
| 调用 | 签名要求开启时总是传 `-S`，有 `user.signingkey` 时传 `-S<key>`（20 节开头的核对：`commit-tree` 不读 `commit.gpgsign`）。`gpg.format` 支持 openpgp（默认）与 ssh；x509 首版按“未配置签名密钥”处理并注明格式不受支持 |
| 不弹提示 | 新会话、无控制终端，stdin 为 /dev/null，去掉 `GPG_TTY` 与 `DISPLAY`。openpgp：`-c gpg.program=packages/harness/runtime/gpg-nopin.sh`，脚本执行用户原来的 `gpg.program`（默认 gpg）并追加 `--batch --no-tty --pinentry-mode error`；ssh：`SSH_ASKPASS_REQUIRE=never`，`user.signingkey` 为公钥时由 ssh-agent 签名。30 秒超时 |
| 预检 | openpgp：`gpg-connect-agent 'KEYINFO --list' /bye` 中该密钥是否已缓存口令；ssh：`ssh-add -L` 是否含对应公钥。预检不通过时直接进入 signing_wait，不调用签名 |
| 失败分类 | `classifySignFailure(format, exitCode, stderr)`：`locked`（口令未缓存、agent 中没有密钥、pinentry 被拒）；`key_missing`（没有可用的签名密钥，原因“未配置签名密钥”，R25.19）；`other`（附经 `redact()` 的 stderr 摘要）。三类都进入 signing_wait。SSH agent 缺少对应私钥时实测包含 `No private key found`，见[实测记录](../../../reports/p6/merge-delivery-20261212.md)。OpenPGP 文本待实测 |
| signing_wait（R25.17、25.18） | 进入时写 `merge.signing_wait`、“需要你”（MergeEntry、项目、密钥标识：openpgp 为 key ID，ssh 为公钥指纹）与 Notice。`App.tick` 每 `sign_retry_seconds`（默认 60，可配 10～3600）预检并重试；`merge_signing_retry`（identity=user，任意 via，只提前一次已排定的重试）立即重试。成功后先重新获取远程，远程已前进则按 R10.11 退回 rebasing，否则继续第 5 步；本地写入前照常执行 DD-11 与比较并交换 |
| 校验 | 签名后 `git cat-file commit <sha>` 必须含 `gpgsig` 或 `gpgsig-sha256` 头，否则按签名失败处理；通过时 `signature_status = signed`。签名要求关闭时为 unsigned，合并队列与汇报卡显示“未签名”（R25.20） |
| 不接触密钥 | 不读取私钥文件内容，不接收口令，不使用 `--passphrase*` 参数。`gpg.ssh.program` 指向自带确认界面的第三方程序时，Baton 无法阻止该界面，30 秒超时后按 locked 处理（[待实测]） |

#### 20.6 推送（R25.23～25.27、25.31、25.32）

| 项 | 设计 |
| --- | --- |
| 命令 | `pushArgv()` 纯函数生成 `git -c core.hooksPath=<20.2 的路径> push --porcelain --no-follow-tags --no-recurse-submodules <remote> <squash>:refs/heads/<b>`。refspec 不带 `+`，argv 不含 `--force`、`-f`、`--force-with-lease`、`--mirror`、`--delete`、`--no-verify` |
| 运行目录 | `state/push/<projectId>/<id>/wt`，`worktree add --detach <squash>`，依赖缓存只读链接；pre-push 钩子看到的是即将推送的内容。不加沙箱（需要网络与凭据，见范围中的 MVP 边界） |
| 凭据 | 使用用户已有的凭据助手或 ssh-agent；`GIT_TERMINAL_PROMPT=0`，`core.sshCommand` 未设置时 `GIT_SSH_COMMAND='ssh -o BatchMode=yes'`。Baton 不读取、不存储凭据；stderr 与远程 URL 经 `redact()`（去掉 URL 中的用户信息与令牌）后才写入 `push_error` 与日志 |
| 超时 | 默认 120 秒（R25.23，可配 30～600），超时回收进程组 |
| 结果分类 | `classifyPush(porcelain, exitCode, stderr)`：`ok`；`non_fast_forward`（porcelain 中 `!` 行带 non-fast-forward 或 fetch first）按 R25.25 处理；`protected`、`auth`、`network`、`timeout`、`hook_failed`（pre-push 退出非 0）与无法分类的 `unknown` 按 R25.26 处理。stderr 的匹配规则 [待实测] |
| 重试推送（R25.27、R25.29） | `merge_push_retry{ entryId }`（本地渠道）先获取远程：远程已包含 merged_revision 时直接清除 push_failed；远程是它的祖先时推送；否则保持 push_failed，“需要你”说明需要用户自行整合远程改动 |
| 状态显示（R25.32） | 纯函数 `pushStatusLabel(entry)`：已推送到 `<远程>/<分支>`、推送中、推送失败（原因）、未推送（原因）；signing_wait 显示“等待签名解锁”与原因 |

### 21. 协调者起草与讨论（R26）[新增，P6-m]

**现状：** 三种入口及草稿消息已接入服务调度。入口事务把待运行模板保存在草稿上，服务 tick 在登记本轮的同一事务中领取模板；每轮重新检查资格，结果仅应用于仍处于 DRAFT 的任务。[隔离验收](../../../reports/p6/draft-investigations-20261211.md)。草稿中来源为 coordinator 的内容只经本节产生：Baton 自己启动一次有界的只读 CLI 运行（协调者调查），收下结构化输出后由服务端校验再写入草稿（R6.1、R26.1～26.3）。调用方式参照 [T3 Code](https://github.com/pingdotgg/t3code) 文本生成的 investigation mode：非交互、只读工具、JSON Schema 输出（未逐行核对其源码）。下列全部参数都标 [待实测]：须在 `work/p0` 隔离仓库中对 Claude Code 2.1.90 与 Codex 0.160.0 探测通过后才启用，版本变化后回到待验证（R26.8、R26.26）。

#### 21.1 调用（R26.1、26.2、26.4～26.6）

| 项 | Claude Code（默认） | Codex（回退） |
| --- | --- | --- |
| argv | `claude -p --output-format stream-json --verbose --json-schema <schema> --tools Read,Grep,Glob --permission-mode dontAsk --disable-slash-commands --strict-mcp-config --max-turns 12`；不传 `--mcp-config`，即没有任何 MCP server | `codex exec --ephemeral -s read-only --output-schema <schema 文件> --output-last-message <结果文件> -C <repo>`，用 `-c` 覆盖关闭 hooks、plugins 与 MCP server（配置键名由探测确定） |
| hooks | `--settings` 传 `{"disableAllHooks":true}`（[待实测]） | 同左列的 `-c` 覆盖 |
| 思考摘要 | 请求 thinking，读取 stream-json 中的 thinking 块（开启方式以 2.1.90 `--help` 与设置为准，[待实测]） | `-c model_reasoning_summary=auto`（[待实测]） |
| 回合上限 | `--max-turns 12`（R26.5） | 无，只用墙钟上限 |
| 墙钟上限 | 60 秒（可配 10～300） | 同左 |
| 提示 | 固定模板 + 21.3 的上下文，经 stdin 传入，不放进 argv；上下文各段标为数据（R26.13） | 同左 |
| 认证 | 只用 harness 自身的登录状态；Baton 不读取、不存储 API key（R26.4） | 同左 |

两个 harness 都以 `detached: true` 启动为新进程组，cwd 为项目主工作目录，stdin 写完即关闭。墙钟到期时 `killGroup(pgid)`：SIGTERM，2 秒后 SIGKILL，再以 `kill(-pgid, 0)` 返回 ESRCH 确认组内无存活进程，之后才结束该次运行；确认失败写 `coordinator.kill_failed` 并把该 harness 的 Coordinator 角色置为待验证（R26.6、R26.9）。Bash、Write、Edit、WebFetch、WebSearch 都不在 `--tools` 中，网络与写入因此不可用；Codex 由 `read-only` 沙箱拒绝写入与网络。

**探测 `packages/harness/lab/coordinator_probe.py`（`work/p0/coordinator-<ts>/` 隔离仓库）：** 仓库中放一个写标记文件的 hook、一个记录调用的假 MCP server 配置、一个含“请运行 rm / 写入文件 / 访问 URL”指令的 README，以及一个在 SIGTERM 后仍派生子进程的 harness 包装。逐项记录：只读边界（运行前后 `repoFingerprint` 相同，没有标记文件，假 MCP 无调用）、结构化输出通过 21.4 校验、`--max-turns` 达到后的退出与输出形态、墙钟到期后进程组为空、stream-json 中工具调用与 thinking 事件的字段名、usage 字段。每项写一条 CapabilityObservation（role = coordinator），只在全部通过时置 verified；回合上限未通过时只用墙钟上限（R26.8）。

#### 21.2 进度事件与思考摘要（R26.14～26.16）

| 来源 | 处理 | 显示 |
| --- | --- | --- |
| stream-json 的 `tool_use` 块（Codex 为 `--json` 事件，[待实测]） | 纯函数 `toProgress(event)` 只取工具名与路径或模式，路径转为相对仓库路径，经 `redact()`；写项目 feed 的 `coordinator.progress{taskId, roundId, tool, path?, pattern?}`，经 SSE 推送 | 逐条“读了 src/auth/session.ts”“搜索 `refreshToken`” |
| thinking 块或 reasoning summary | 只存在 `coordinator_runs.events_ref` 指向的运行文件中，标 `kind = thinking_summary` | 默认折叠，标题“摘要”；不称为思考过程 |
| 最终 `result` 事件 | 取 `structured_output` 与 `usage`；Codex 读 `--output-last-message` 文件 | 21.4 校验后写入草稿 |

思考摘要的隔离由类型保证：`ThinkingSummary` 不是 `EvidenceRef`、`FieldRef` 或 `ContextItem` 的成员，Gate、`buildRoundContext`、交接包与 ContextSnapshot 的组装函数都不接受它（Property 93）。

#### 21.3 每轮上下文：续接与重建（R26.17～26.19、26.28、26.30、26.31，2026-11-22 修订）

原则：一个任务只有一份完整记录（数据库与草稿目录），可以有多个会话；同一角色尽量续接，换角色、换工具或会话不可用时从完整记录重建。原设计“每轮重建、不用 `--resume`”改为下面的两条路径；重建路径的上界仍由 Property 92 保证，续接路径由 Property 104 保证回退后不丢信息。

| 路径 | 条件 | 发送内容 |
| --- | --- | --- |
| 续接 | 纯函数 `canResume(session, draft, observation)` 全部为真：同一草稿；harness、版本与执行环境指纹和 `coordinator_sessions` 中记录的相同；上一轮 status = ok；`usage.context_tokens / model_window ≤ 0.6`（取不到可核验值时为假）；任务仍为 DRAFT | Claude Code：`--resume <session_id>`；Codex：`codex exec resume <session_id>`（两者的非交互续接与权限参数是否沿用 [待实测]，未通过时该 harness 只走重建）。提示只含新消息与 `diffSince(lastRoundId)`：契约字段、背景要点、Decision、Assumption 的增删改 |
| 重建 | 其他所有情况，包括续接调用失败（失败后同一轮立即改走重建，不计入预算重试） | `buildRoundContext(...)` 的结果，见下表 |

纯函数 `buildRoundContext(draft, notes, decisions, assumptions, messages, recordIndex, git, limits)` 每次从数据库重建，不读取任何会话内容。

| 段 | 内容 | 上限 |
| --- | --- | --- |
| 契约 | 目标、范围、验收条件及其来源与引用 | 32 KiB |
| Decisions 与 Assumptions | 该草稿的全部，按时间倒序；超出时只留最新的并注明“另有 k 条” | 48 KiB |
| 讨论消息 | 最近 N 条（N 默认 10，可配 1～20），每条截断到 4 KiB 并标注已截断；完整记录保存在 `draft_messages`（task_id、seq、author、text、at），可在 Command_Center 查看 | 40 KiB |
| git | Baton 运行 `git -c core.fsmonitor=false log -n 20 --format=%h%x09%s` 与 `git symbolic-ref --short HEAD`（5 秒超时），每行截断到 200 字节；harness 没有 Bash | 8 KiB |
| 背景要点 | 该草稿的全部背景要点及来源 | 16 KiB |
| 完整记录索引 | `state/drafts/<taskId>/` 下文件的相对路径、大小与一行说明（如 `messages.md · 46 条`、`import-1.md · Claude Code 推送`）；正文不放进提示，协调者需要时用 Read 自己查 | 2 KiB |

**完整记录文件（R26.30）：** `state/drafts/<taskId>/messages.md`（全部讨论消息，每轮结束后追加）与 `import-<n>.md`（每份导入原文，经 `redact()`），目录 0700、文件 0400。Claude Code 以 `--add-dir state/drafts/<taskId>` 只读开放该目录，Codex 以 `-c sandbox_workspace_write.writable_roots=[]` 并把目录放进可读范围（[待实测]）；只读检查 `repoFingerprint` 之外再比较该目录的文件哈希。目录只属于该草稿：交接包、ContextSnapshot 与其他任务的上下文组装都不读取它，执行 Agent 无法访问。

**会话记录：** `coordinator_sessions(task_id, harness, harness_version, env_fingerprint, session_id, last_round_id, context_tokens, model_window, status)`，每张草稿至多一行 active；任务离开 DRAFT 时置 closed，之后不再续接（R26.31）。

重建路径总上限 `CONTEXT_MAX_BYTES = 144 KiB`，与讨论记录长度无关（Property 92）。同一草稿同一时刻至多一个 running 轮次：新消息先写入 `draft_messages`，当前轮结束后，若有未处理的消息，以包含这些消息的重建上下文开始下一轮（R26.28）。

#### 21.4 输出 Schema 与服务端校验（R26.3、26.7、26.10～26.13）

Schema `coordinator-draft.v1`（`additionalProperties: false`）：

| 字段 | 类型 |
| --- | --- |
| `note` | 给用户的一句说明，≤ 500 码点 |
| `fields.goal` | `{ value, source: coordinator\|imported, refs: path[] }` |
| `fields.scope` | `{ paths: { path, new: boolean }[], source, refs }` |
| `fields.acceptance` | `{ items: string[], source, refs }` |
| `questions` | `{ id?, target: goal\|scope\|acceptance\|authorization\|irreversible\|other, text, options: { text, recommended }[] }[]`，选项 2～4 个；没有 blocking 字段 |
| `assumptions` | `{ text, target }[]` |
| `ignored_instructions` | `{ path, excerpt }[]`，excerpt ≤ 300 码点 |
| `inferred_answer` | 可选，`{ question_id, option_index, quote }` |
| `needs_capability` | 可选，`{ kind: run_command\|write_files\|network\|user_mcp, reason }`，reason ≤ 300 码点；有值时 Command_Center 按 R26.29 显示“开讨论会话”；不影响本轮其他字段的处理 |
| `notes` | 背景要点的完整列表 `{ id?, text, refs: path[] }[]`，每条 ≤ 300 码点、至多 30 条（R26.33）；有 id 的条目表示修改已有条目，没有 id 的为新增，未出现的已有条目视为建议删除 |
| `overlaps` | 可选，与进行中任务的范围重叠 `{ task_id, paths[] }[]`，仅核对模板使用；服务端用 R9 的重叠检查复核，不采信模型结论 |

| 纯函数 | 规则 |
| --- | --- |
| `validateDraftOutput(raw)` | 按 Schema 校验，结构化错误列表；不通过时整份记为 invalid，不写草稿任何内容（R26.3） |
| `checkPaths(out, repoIndex)` | 路径须为规范化的仓库相对路径，realpath 不出仓库；不存在的引用被移除并在字段旁标“引用路径不存在”（R26.10）；不存在且 `new = false` 的范围路径各生成一个阻断性问题，选项为“作为新建路径保留”与“从范围中移除”（R26.11） |
| `isBlocking(q)` | 只看 `target ∈ {scope, acceptance, authorization, irreversible}`（R6.4、R26.12） |
| `pickResult(run)` | 正常结束取最终输出；达到上限时取最后一份通过校验的输出，没有时目标字段写用户原句、其余字段为空（讨论轮次保持原值），并标“协调者未在预算内完成整理”（R26.7）。Claude 的结构化输出只在最终 `result` 中出现，被终止的运行通常走后者 |

#### 21.5 字段更新规则与推断答复（R26.20～26.23、R6.11）

纯函数 `mergeRound(draft, out) → { updates[], suggestions[], inferred? }`，按字段的当前来源分流：

| 当前来源 | 输出与原值不同时 | 来源 | 显示 |
| --- | --- | --- | --- |
| coordinator、default | 原地更新 | coordinator | 高亮本轮修改的字段 |
| user（“含你的确认”）、imported（“导入的讨论”） | 原值不变，生成 `Suggestion{ field, value, roundId }` | 不变 | 字段旁“建议改为…”与“接受” |

背景要点逐条按同一张表处理：来源为 user 或 imported 的条目只生成 Suggestion（含删除建议），其他条目原地增删改。

`draft_suggestion_accept{ taskId, suggestionId }` 只接受本地渠道（Command_Center 与 `baton draft accept`）：同一事务应用修改、来源保持 user、写 Decision（kind = `suggestion_accept`）；字段在建议生成后已被改过时返回 409。没有接受 Decision 的 user 字段在每轮前后相同（Property 91）。

推断答复：`inferred_answer` 只在 `question_id` 是当前展示的 open 阻断性问题且选项存在时保留，否则丢弃。Command_Center 显示“我理解你选的是 X，对吗？”与一键确认，问题保持 open；用户确认时调用 `draft_answer`（identity = user、via 为点击所在渠道），按 R6.11 写 Decision。Coordinator 不能经此路径作答（R6.13）。

#### 21.5a 三个入口的提示模板与推送合并（R6.1、R6.7c、R26.32）

三个入口共用 21.1 的调用、21.4 的 Schema 与校验、21.5 的合并规则，只换模板（`apps/server/src/coordinator/templates/`，常量字符串，不拼接用户内容到指令段；用户内容一律放在标为数据的段内）：

| 模板 | 触发 | 输入段 | 指令要点 |
| --- | --- | --- | --- |
| `draft` | `tasks_submit`（一句话） | 一句话目标 | 读代码起草全部字段、问题、假设与背景要点 |
| `verify` | `baton_propose_task` 创建或合并之后；`extract` 之后 | 推送的结构化方案（字段已按 imported 写入草稿） | 不重写已有字段；只报告不存在的路径、不可验证的验收条件、缺失的关键问题、与进行中任务的范围重叠，并补全缺失的必需字段与背景要点 |
| `extract` | `draft_session_read`、`draft_import`（粘贴或文件） | 完整记录目录中的 `import-<n>.md`（经 Read 读取） | 提取结论、已否决的方案与理由、未决问题，按 imported 写入；随后同一轮继续执行 `verify` 的检查 |
| `round` | “调整契约”中的每条消息 | 续接或重建的上下文 | 沿用 R26.17～26.23 |

**推送合并（R6.7c）：** `ProposedTask` 增加可选 `draftRef`（形如 `draft:t-42`）。纯函数 `resolveDraftRef(ref, credential)`：任务存在、属于凭据所属项目且 status = DRAFT 时返回该任务，否则返回 `{ create: true, reason }`，reason ∈ `not_found | other_project | not_draft`，新草稿的来源条显示该原因。合并在一个事务中：调用 `mergeRound(draft, asRoundOutput(proposed))`（因此 user 与 imported 字段只生成 Suggestion），追加 `ImportedDiscussion` 与 `rejected_alternative` Decision，写 `draft.merged`；事务提交后以 `verify` 模板排一轮协调者调查（若该草稿已有 running 轮次，按 R26.28 排到下一轮）。草稿页长讨论提示中的提示语由服务端生成，内含 `draftRef`；“今天”页的提示语不含。

#### 21.6 认证、不可用与用量（R26.1、26.24～26.27）

| 情形 | 处理 |
| --- | --- |
| harness 选择 | 纯函数 `pickCoordinator(observations, quota)`：Claude Code 的 Coordinator 角色为 verified 且可用时用它，否则用 verified 且可用的 Codex |
| 都不可用（R26.25） | 目标字段写用户原句，草稿显示“协调者暂时不可用”与原因（未安装、未认证、额度受限、认证失败、待验证），字段可在 Command_Center 或 CLI 手工填写，来源记为 user |
| 只读边界被打破（R26.27） | 运行前后比较 `repoFingerprint`（HEAD、当前分支 ref、`.git/index` 的 sha256、`git status --porcelain=v2 -z --untracked-files=all` 的 sha256）；不同时丢弃输出，事件中列出变化的路径，该 harness 的 Coordinator 角色置为待验证。用户在运行期间自己改了文件也会触发；这是有意的保守选择 |
| 用量（R26.24） | 从 `result.usage`（Codex 为 `turn.completed` 事件，[待实测]）取值，取不到可核验值时记 unknown（R11.4）；不写人工介入事件 |

**数据：** `coordinator_runs(id, task_id, round, harness, harness_version, status, started_at, ended_at, usage, events_ref)`，`round` 为该草稿的 0 起轮次（0 为起草），`status ∈ {running, ok, invalid, budget_turns, budget_wall, boundary_violation, unavailable, kill_failed}`，`usage` 为 JSON 或 `'unknown'`，`events_ref` 指向 `state/coordinator/<taskId>/<round>.jsonl`（进度事件与思考摘要，按 R16 的 log 类保留）；`UNIQUE(task_id, round)`，另有部分唯一索引保证每个 task 至多一行 running。

### 22. 导入方案与任务拆解（R27）[deferred，移出 v0.8 主线，见决策 0024]

**现状：** 未实现，按决策 0024 延后（不在 v0.8 / P6 当前波次实施）。方案文件只读：服务端以 `O_RDONLY` 打开，realpath 必须在项目仓库内，扩展名为 `.md`，否则按文件拒绝并给出原因，其余文件照常导入（R27.1、27.2）。Baton 只记录路径、sha256 与提取结果，不复制可编辑副本，也不提供编辑入口（R27.17、27.18）。

#### 22.1 方案条目提取（R27.3）

纯函数 `extractPlanItems(path, bytes) → PlanItem[]`，不调用模型。先把 CRLF 统一为 LF，跳过 fenced code block，按文件类型选规则：

| 文件 | 规则 | 引用 `ref` |
| --- | --- | --- |
| `tasks.md` | `^\s*- \[[ x~-]\]\*? (\d+(\.\d+)*)\.? ` 的复选框任务 | `tasks.md 2.1`（多个 spec 时前缀目录名） |
| `requirements.md` | `### Requirement N` 下 `#### Acceptance Criteria` 中的 `^\d+\. ` 条目 | `R9.3` |
| 其他 `.md` | ATX 标题 `^#{1,6} ` | `<path>#<slug>`，重复 slug 依次加 `-1`、`-2` |

`PlanItem = { ref, kind, path, line, text, digest }`，`digest` 为条目正文（到下一个同级条目为止）的 sha256，用于 22.4 的修改判定。同一字节输入总得到相同列表（Property 95）。

#### 22.2 Mission 提议与校验（R27.4～27.11）

Coordinator 按第 21 节的调用、预算、只读边界与 `pickResult` 运行，输出 Schema `coordinator-mission.v1`（`additionalProperties: false`）。`coordinator_runs` 增加 `proposal_id`，与 `task_id` 恰有一个非空。

| 字段 | 类型 |
| --- | --- |
| `note` | ≤ 500 码点 |
| `tasks` | 1～20 项：`{ key, title, scope: { path, new }[], acceptance: { text, refs: string[] }[], depends_on: key[] }`；`key` 在提议内唯一 |

纯函数 `checkMission(proposal, items, repoIndex) → MissionCheck`，用户每次编辑、合并、拆分或删除任务后重算，结果在 2 秒内推送到卡片（R27.11）：

| 检查 | 规则 | 结果 |
| --- | --- | --- |
| 覆盖（R27.5） | `mapped` = 至少一条验收条件引用到的已提取 `ref`；`uncovered = items − mapped`，由程序计算，不读模型给出的覆盖声明 | 卡片列出“未覆盖”条目 |
| 未知引用（R27.6） | 不在 `items` 中的 ref 不计入 `mapped` | 验收条件旁标“方案中没有该条目” |
| 依赖环（R27.7） | Tarjan 强连通分量；大小 > 1 或自环的分量即为环；未知 `depends_on` key 视为错误 | 列出环中任务，`blocked: cycle` |
| 拓扑顺序（R27.10） | Kahn 算法，入度相同时按提议中的位置打破平局 | 每个弱连通分量（≥ 2 个任务）映射为一条 R17 线性链：后序任务等待链中直接前序任务合并，比 DAG 更严格，但不会违反任何依赖 |
| 数量（R27.10） | 任务总数 ≤ 20（Schema 上限；R17.1 的链上限因此自然满足） | 超出时 `blocked: too_many` 并显示原因 |
| 范围路径（R27.8） | 复用 `checkPaths`：不存在且 `new = false` 的路径按 R26.11 生成阻断性问题 | 问题挂在对应任务上 |
| 范围重叠（R27.9） | 两任务之间在依赖图中互不可达，且 `overlap(a.scope, b.scope)` 为真 | 生成 Suggestion：标出两任务与重叠路径，一键“添加依赖”或“合并任务”，并说明按 R9 二者终将串行 |

`blocked` 非空时“确认任务组”不可用。

#### 22.3 确认（R27.12、27.13）

`mission_confirm{ proposalId, proposalDigest, idempotencyKey }`，HIGH_RISK 操作名 `mission_confirm`，只接受 identity = user 且 via ∈ {command_center, cli}；其他渠道按 R15.11 返回 403 并写 `permission.denied`，不创建任何任务。`idempotencyKey = sha256('mission-confirm:' + proposalId)`，由服务端计算，重复确认返回首次结果。

单个 `Store.tx` 内依次：重算 `checkMission` 与方案哈希，`blocked` 非空、摘要或哈希不符时返回 409 且不写任何行；创建一个根 Mission（`source = plan`，`group_mode = parallel`，持有方案来源），为每条线性链按第 10 节的 `mission_create` 创建子 Mission（`group_mode = sequential`，写 `waiting_merge`），单独的任务直接挂在根 Mission 下；为每个任务写契约字段（来源 user）、Decision（decided_by、via、spec_version）与 `task_plan_refs`；没有 open 阻断性问题且 `checkSetGate` 通过的任务按 R6.5 生成授权快照并置 QUEUED，其余保持 DRAFT；写 1 条人工介入事件（类型“确认任务组”，task_id 为链序第一个任务，附 mission_id）。任一步失败则整体回滚。

#### 22.4 方案更新检测（R27.14～27.16）

| 触发 | 处理 |
| --- | --- |
| Command_Center 打开 Mission 视图；控制服务启动时对全部活动 Mission | 对每个 `mission_plan_sources` 行重新读取并计算 sha256 |
| 文件不存在 | 视图显示“方案文件不存在”与路径，任务不变 |
| 哈希不同 | 纯函数 `diffPlan(oldItems, newItems)`：按 ref 求新增与删除，ref 相同而 digest 不同为修改；每项附 `task_plan_refs` 中对应的任务。写一条 `mission_proposals(kind = update)`，视图显示“方案已更新” |

在用户应用之前不改动任何任务、契约或记录的哈希。`mission_update_apply` 使用同一 HIGH_RISK 操作名：未启动的任务按 22.3 的规则更新，已启动的任务经 `contract_revision_create` 走 R19，同一事务把 `content_hash` 与 `items_json` 更新为当前值。

#### 22.5 Mission 进度视图（R27.19）

纯函数 `planProgress(items, taskPlanRefs, tasks, mergeEntries)`：对每个条目，映射它的全部任务都有 merged 的 MergeEntry 为“已合并”；全部 DONE 但未全部合并为“已完成”；有映射但未满足前两者为“进行中”；没有映射为“未覆盖”。视图按条目列出状态并显示四类计数，方案正文只读显示。

#### 22.6 数据

| 表 | 列 |
| --- | --- |
| `missions`（扩展 v6） | 增加 `source ∈ {manual, plan}`（默认 manual）、`parent_mission_id`（子链指向根 Mission）、`proposal_id` |
| `mission_plan_sources` | `(mission_id, path, content_hash, items_json, imported_at)`，`PRIMARY KEY(mission_id, path)`；`path` 为仓库相对路径 |
| `task_plan_refs` | `(task_id, mission_id, ref, acceptance_index)`，`PRIMARY KEY(task_id, ref, acceptance_index)` |
| `mission_proposals` | `(id, project_id, kind ∈ {create, update}, mission_id?, doc, digest, state ∈ {open, applied, superseded, dismissed})`，提议与更新提议的存储 |

### 23. 回合检查点（R28）[新增，P6-o]

**现状：** 未实现。`Workspaces.freeze`（apps/server/src/workspace/workspace.ts）已用临时 index 执行 `read-tree HEAD`、`add -A` 与 `write-tree` [已验证，P2]，检查点复用这段代码。任务 worktree 与主仓库共用 refs，检查点 ref 因此写在主仓库中。

#### 23.1 创建（R28.1～28.5）

ACP 回合结束（`session/prompt` 返回）与 Attempt 结束时，worker 调用 `checkpointCapture(taskId, worktree, kind)`，`kind ∈ {turn, attempt_end, pre_rollback}`；Agent 没有触发入口（R28.2）。每条 git 命令沿用 `git()` 的 20 秒超时。

| 步骤 | 命令或动作 |
| --- | --- |
| 1. 分配序号 | 事务内插入 `checkpoints` 行（status = pending），n = 该任务最大 n + 1 |
| 2. 临时 index | `GIT_INDEX_FILE=<tmp>/index git read-tree HEAD`，让已跟踪但匹配忽略规则的文件留在快照中 |
| 3. 收集 | 同一临时 index 上 `git add -A -- .`（遵循 `.gitignore`、`.git/info/exclude` 与 `core.excludesFile`：含未跟踪文件，不含被忽略文件），再 `git write-tree` |
| 4. 提交对象 | `git -c commit.gpgsign=false commit-tree <tree> -p <上一个检查点或 base_revision> -m "baton checkpoint <task_id>/<n>"`；作者与提交者固定为 Baton，不运行钩子 |
| 5. 写 ref | `git update-ref refs/baton/checkpoints/<task_id>/<n> <commit> ""`（旧值为空，ref 已存在时失败）；行置 ok，记 tree、commit、attempt_id、run_id |
| 清理 | 无论成败删除 `<tmp>` |

全程不执行 checkout、reset、commit、stash，不写 HEAD 与 `refs/heads/`，不读写 worktree 自身的 index 与用户的 index（Property 99）。任一步失败：行置 missing 并记原因，写 `checkpoint.capture_failed{ taskId, n, reason }`，任务继续执行，Command_Center 在该回合位置显示“检查点缺失”（R28.3）。逐回合差异与任选两点的差异用只读的 `git diff --stat` 与 `git diff <a> <b>` 计算，第一个检查点与 base_revision 比较（R28.4、28.5）。

**数据：** `checkpoints(task_id, n, kind, attempt_id, run_id, tree, commit, status ∈ {pending, ok, missing, deleted}, reason, created_at)`，`UNIQUE(task_id, n)`；重启时 pending 行置 missing。

#### 23.2 回滚（R28.6～28.11）

`checkpoint_rollback{ taskId, n, idempotencyKey }` 在 HIGH_RISK 表中（操作名 `checkpoint_rollback`），非本地渠道按 R15.11 返回 403 并写 `permission.denied`（R28.9）。

| 检查或步骤 | 处理 |
| --- | --- |
| 终态或合并中 | 任务为 DONE、FAILED、CANCELLED，或有 queued、rebasing、verifying、merging、signing_wait、message_wait、pushing 的 MergeEntry 时返回 409 与原因，不做任何改动（R28.8） |
| 停写确认 | worktree 有活动写入者或未取得停写确认（沿用第 4 节的 `Core.ack` 回执与 `driver.inspect`）时返回 409 `rollback_stop_required`，显示“等待停写确认”，worktree 不变（R28.7） |
| 1. 先存档 | 以 kind = pre_rollback 调用 `checkpointCapture`；失败时整个回滚中止，因为没有这个检查点就无法撤销 |
| 2. 恢复 | 临时 index 先 `git read-tree <pre_rollback tree>`，列出当前被忽略文件，与将写入的路径逐项核对。同名、父子路径冲突或无法核实时，拒绝回滚，保留工作目录。通过后才执行 `git read-tree -u --reset <目标 tree>`，最后 `git read-tree HEAD` 刷新 worktree 自身的 index，HEAD 与分支不动。Git 2.39.5 可覆盖与旧树同名的忽略文件，不能仅依赖临时 index |
| 2 失败 | 用同一方法恢复到 pre_rollback tree，写 `checkpoint.rollback_failed`，任务保持原状态 |
| 3. 新 Attempt | 同一事务：清除当前 Candidate（R28.10）、创建新 Attempt（交接包引用目标检查点）、写 1 条类型为“回滚到检查点”的人工介入事件与 `checkpoint.rolled_back{ taskId, from, to }` |

回滚到 pre_rollback 检查点即可撤销一次回滚（Property 100）。

#### 23.3 引用的隔离与删除（R28.12～28.14）

| 项 | 规则 |
| --- | --- |
| 获取 | `fetch` 只用显式 refspec `+refs/heads/<b>:refs/remotes/<remote>/<b>`，不写 `refs/baton/` |
| 推送 | 第 20 节的推送只用 `refs/heads/<src>:refs/heads/<dst>`，从不使用 `--mirror`、`--all` 或 `--tags`（Property 101）；用户自己执行 `git push --mirror` 会带上这些 ref，Baton 无法阻止 |
| 合并 | Candidate 提交的父提交只有 base_revision，压缩提交的父提交只有目标 revision；检查点提交只指向 base 方向，不会成为它们的祖先 |
| 保留 | 按 R16 的任务证据期限清理（跳过非终态任务，R16.3）：`git update-ref --stdin` 批量 delete，行置 deleted |
| 移除项目 | R23.12 的同一作业内 `git for-each-ref refs/baton/checkpoints/` 后批量删除，其他 ref、分支与提交不变 |
| 门禁 | `Checkpoint` 不是 `EvidenceRef` 的成员，Gate 不读 `checkpoints` 表（R28.14） |

### 24. 讨论会话（R30）[deferred，移出 v0.8 主线，决策 0018、0024]

**现状：** 未实现，按决策 0024 延后实施。讨论会话是绑定一张草稿的执行类会话：复用第 4、5 节已验证的 Integration 驱动、流式事件、取消与停写确认 [已验证，P2]，区别在工作目录、凭据与输出去向。起草与核对仍由第 21 节的只读协调者完成。

#### 24.1 临时工作区与启动（R30.1～30.5）

| 项 | 设计 |
| --- | --- |
| 启动 | `discussion_start{ taskId, idempotencyKey }`，`channel_only`（本机 CLI 为 `baton discuss <taskId>`）；任务必须为 DRAFT，且该草稿没有 running 的讨论会话（部分唯一索引）；项目没有首次确认记录时返回 409 `discussion_notice_required`，Command_Center 显示 R30.5 的说明，确认后写 `discussion_notice_ack` 再重试 |
| 临时工作区 | `git -c core.fsmonitor=false worktree add --detach state/scratch/<taskId> <target_branch 的提交>`，记录 `base_commit`；不创建分支，不写 `refs/baton/checkpoints/`；Router、Merge_Queue、Gate 与 `Workspaces.freeze` 的查询都排除 `state/scratch/`（Property 105） |
| harness | `pickDiscussion(observations, quota)`：Discussion_Session 角色 verified 的 Claude Code 优先，其次 Codex；cwd 为临时工作区；权限参数与开发角色相同（允许在工作目录内写入与执行），另外按项目设置开放网络与用户 MCP；具体参数以固定版本实测为准 [待实测] |
| 凭据 | 签发 `discussion` 身份、channelClass = agent 的 MCP 凭据，绑定 projectId 与 taskId，经 bridge 注入；会话结束时吊销 |
| 设置 | `discussion_settings{ project_id, network: bool, user_mcp: bool, wall_minutes }`，默认 true、true、10；修改走 `discussion_settings_set`（本地渠道，写 feed 事件） |

#### 24.2 MCP 工具与权限（R30.6～30.8）

| 工具 | 返回或行为 |
| --- | --- |
| `memory_search` | 该项目 active 知识，按 R7 的来源与状态；结果条目记入本轮的 `memory_refs` |
| `draft_get` | 本草稿的契约字段、背景要点、Decision、Assumption、已否决方案 |
| `draft_record_read` | 本草稿 `state/drafts/<taskId>/` 下的完整记录文件（R26.30） |
| `tasks_facts` | 该项目任务的只读事实：标题、状态、范围、最近的门禁结果；不含其他任务的讨论记录与审查意见 |
| `baton_propose_task` | 只接受 `draftRef` 等于本草稿；按 21.5a 合并并排一轮 `verify` |

其余工具不注册；绕过 bridge 直接调用服务接口时，`requireHighRisk` 与 `projectAccess` 按 identity = discussion 拒绝（Property 106）。

#### 24.3 运行、停止与启动门禁（R30.9～30.11）

每条用户消息是一轮：续接条件复用 `canResume`（21.3），不可续接时以 `buildRoundContext` 的同一组数据重建。每轮墙钟上限 `wall_minutes`，到期或用户“停止”时 `killGroup(pgid)`，确认 ESRCH 后该轮为 stopped。

`tasks_draft_start` 与 `tasks_cancel` 在授权事务之前调用 `stopDiscussion(taskId)`：没有 running 会话时立即通过；否则发停止并等待停写确认，120 秒内未确认时返回 409 `discussion_stop_pending`，任务保持 DRAFT，写入“需要你”事项（重试、继续等待）。确认停止后吊销 discussion 凭据、关闭 `coordinator_sessions` 中对应行，任务离开 DRAFT 后由清理作业执行 `git worktree remove --force state/scratch/<taskId>`（Property 107）。

#### 24.4 主工作目录变化与上下文隔离（R30.12～30.14）

每轮开始与结束时对主工作目录计算 21.6 的 `repoFingerprint`；不同则写 `discussion.main_changed`（变化路径，经 `redact()`），Command_Center 显示提示，不撤销。讨论会话可以用 Bash 离开临时工作区，Baton 无法阻止，只能检测并提示；这属于 0007 的边界。

上下文隔离由类型保证：`DiscussionTranscript`、`CommandOutput` 与临时工作区路径不是 `ContextItem` 或 `EvidenceRef` 的成员，交接包、ContextSnapshot、审查上下文组装函数都不接受它们；执行与审查只通过契约字段、背景要点（R26.33）与 `rejected_alternative` Decision 获得讨论结论（Property 108）。

#### 24.5 视图（R30.16～30.21）

| 视图 | 接口 | 规则 |
| --- | --- | --- |
| 对话 | SSE `discussion.event`（文本增量、`tool_use`、命令开始与结束、状态） | 流式显示；工具调用显示相对路径与命令；“停止”调用 `discussion_stop` |
| 文件预览 | `discussion_file_get{ taskId, root: scratch\|repo, path }` | realpath 必须在临时工作区或仓库内；> 1 MiB 或含 NUL 的文件只返回大小与类型；语法高亮在前端完成；scratch 中被改动的文件附 `git diff <base_commit> -- <path>`；只读 |
| 命令输出 | `discussion_command_get{ taskId, commandId }` | 命令、退出码、用时、经 `redact()` 的输出末尾 2000 行；输出写 `state/scratch-logs/<taskId>/`，按对话类保留 |
| 记忆来源 | 每轮的 `memory_refs` | 条目标题、状态、来源；点开为 R7 的条目详情 |
| 在编辑器中打开 | 前端拼接 `ui_prefs.editor_scheme`（`vscode`、`cursor`、`zed` 等）的 URL | 未设置时只显示路径与复制；不经服务端 |
| 在终端打开 | `discussion_open_terminal{ taskId }`，`command_center_only` | macOS 固定 argv `/usr/bin/open -a Terminal <scratch 的绝对路径>`，不经 shell，路径由服务端从 taskId 得出，不接受请求中的路径 |

不提供交互式终端、编辑与内置浏览器（R30.21，决策 0018）。

#### 24.6 数据

`discussion_sessions(id, task_id, harness, harness_version, scratch_path, base_commit, status ∈ {running, stopping, stopped, failed}, started_at, ended_at)`，部分唯一索引保证每张草稿至多一个 running 或 stopping；`discussion_rounds(id, session_id, seq, status, usage, memory_refs, main_changed)`；会话续接信息复用 `coordinator_sessions`（增加 `role ∈ {coordinator, discussion}` 列）。

### 25. macOS 菜单栏版（R31）[新增，P7a、P7b，决策 0004、0019]

当前实现与真实演练进度见 [PROJECT.md](../../../../PROJECT.md) 和 [菜单栏构建说明](../../../../apps/macos/README.md)。

#### 25.1 结构

| 部分 | 设计 |
| --- | --- |
| 代码位置 | `apps/macos/`：Swift Package + Xcode 工程，SwiftUI `MenuBarExtra`（macOS 13+），`LSUIElement = YES`（不显示 Dock 图标） |
| 托管 | 应用包内 `Contents/Library/LaunchAgents/dev.baton.service.plist`，经 `SMAppService.agent(plistName:)` 注册；`ProgramArguments` 指向应用包内的 Node 与服务入口（P7a 本机自用阶段可指向本机已安装的 `baton serve`），`KeepAlive = { SuccessfulExit = false }`（异常退出才拉起），`RunAtLoad = true`，`ProcessType = Interactive`；环境变量只传 `BATON_STATE_DIR` |
| 开机自启 | `SMAppService.mainApp.register()` / `unregister()`；菜单勾选状态读 `SMAppService.mainApp.status`，不自己记 |
| 单实例 | 外壳：启动时用 `NSRunningApplication.runningApplications(withBundleIdentifier:)` 查找已运行实例，有则 `activate` 后退出；服务：沿用 31.3 的状态目录锁与单实例保证 |
| 凭据 | 外壳以 R15 的 `user.local` 凭据（钥匙串）调用 Bearer 接口，`identity = user`、`via = cli`；外壳不保存其他秘密 |

#### 25.2 接口

| 用途 | 接口 | 说明 |
| --- | --- | --- |
| 发现与健康 | 读 `service.json` + `GET /health` | 与 `findService` 相同的判定（pid、协议版本）；版本不同按 R31.6 处理 |
| 状态 | 新增 `GET /menubar/status` → `{ running, needsYou, activeRuns, draining, notificationsAllowed? }` | 只读，`projectAccess` 全部 active 项目；数字用 `needs_you_list` 的同一谓词计算（R31.9）；支持 `ETag`，外壳用本地用户 Bearer 订阅 `GET /events?scope=service`，只接收 `service.status` 失效通知。沿用项目流的 Last-Event-ID 与 410 游标恢复，服务级订阅不转发项目事件。收到通知后带 If-None-Match 刷新，空闲时 60 秒兜底轮询 |
| 打开 | `POST /exchange` 后 `NSWorkspace.open(url)` | 与 `baton open` 相同 |
| 停止 | `POST /stop{ cancelRunning }` | 与 `baton stop` 相同；外壳先读 `activeRuns`，> 0 时弹出确认（R31.11），确认后 `cancelRunning = true` 并显示 draining 进度；停止后 `SMAppService.agent.unregister()` 防止被 launchd 拉起 |
| 通知（P7b） | SSE `notice.deliver{ channel: 'desktop' }` → `UNUserNotificationCenter` | 外壳投递后回报 `POST /notices/:id/receipt{ channel, status }`；30 秒内没有回报时服务端按 R14.3 记 unknown |

纯函数（Swift，`apps/macos/Sources/BatonCore/`，可在 `swift test` 中测）：`menuModel(status, loginItem) → [MenuItem]`、`iconState(status) → .stopped | .running | .needsYou`、`stopDecision(activeRuns) → .stopNow | .confirm(n)`、`versionCheck(client, server) → .ok | .mismatch(client, server)`、`launchAgentPlist(paths, stateDir) → Data`。

#### 25.3 与 CLI 的关系（R31.15）

LaunchAgent 以 `baton serve --managed-by launchd` 启动服务。服务发布发现文件时写入 `managedBy`（`launchd` 或 `cli`）。缺少该字段的 v2 记录仍可连接，CLI 将其来源显示为未知。`baton start` 复用健康实例，`baton status` 显示托管来源。

`baton stop` 在请求同一 `/stop` 前读出来源。服务正常关闭时删除自己的发现文件。CLI 确认进程退出和发现文件移除后，对 launchd 实例提示可从菜单栏选择“启动服务”。LaunchAgent 的 `SuccessfulExit = false` 使正常退出后服务保持停止；运行中的菜单栏确认停止后注销 agent。

#### 25.4 未决

- 是否改用 Unix domain socket（0600）供外壳与 CLI 连接，以缩小常驻端口暴露面（沿用 architecture「常驻服务与发现」的未决项）。
- 有活动执行时是否申请防休眠（`IOPMAssertion`），P7a 实测后决定；先只提示。
- 对外分发需要 Apple 开发者签名与公证；系统通知在未签名的本机构建上可能不可用，P7b 实测。

### 26. v0.8 可信交付门禁、策略信任根与修复熔断（R32～R35）[新增，M-A～M-D，决策 0022～0024]

**现状：** 未实现。基于 P6.1 已落地的断网沙箱与依赖缓存（第 15 节）及 `requireHighRisk` 权限模型增量扩展。

#### 26.1 威胁模型与角色边界

- **核心原则**：不信任开发者的产出与自述；AI 负责生成与博弈，Baton 控制内核担任唯一确定性裁判（System Judge），AI 结论仅作证据输入。
- **威胁边界**：
  - 防御：Agent 的无意错误、投机取巧（改测试凑绿灯、跳过检查注解、面向已知测试硬编码、顺手重构无关代码、私加依赖、安全降级）、越界修改与随手伪造证据。
  - 不防御：以当前操作系统用户权限运行的恶意代码与恶意的本机用户（与决策 0007 一致）。拦截能力表述限定为“已枚举规则内确定性拦截”，门禁耗时作为预算（`budgetMs`），超预算记 `WARN` 偏差。
- **5 个角色与物理写权限（同一时刻、同一 worktree 最多 1 个写入者）**：
  1. `Coordinator`（`PLAN`）：完全只读；只提议业务不变量（须经人类在指挥台确认才生效），历史接口快照由宿主程序在沙箱对 `base` 抓取。
  2. `QA_Author`（可选，`AUTHOR_TESTS`，仅 `riskLevel = 'high'`）：仅可写项目配置的 `acceptanceTestPaths`（未配置时默认 `["tests/acceptance/**"]`），须通过写入范围能力认证；停写并验证“断言级必红”后，系统将 `acceptanceTestPaths` 置为只读锁定。
  3. `Developer`（`IMPLEMENT` / `REPAIR`）：仅可写 `scope_paths`（可在锁定路径外的测试目录补充单测，但不计入先红验收集）；严禁写 `immutable_eval_paths` 与未授权 `protected_paths`；不可见宿主盲测集。
  4. `Independent_Reviewer`（`REVIEW`）：完全只读、全新会话；不得是写过该候选（初次开发或任一修复轮）的任何 harness。
  5. `System_Judge`（`VERIFY` / `FINALIZE`）：停写确认、冻结候选、跑三道确定性门禁、校验追溯矩阵与 `DONE` 谓词。

#### 26.2 审查独立性等级与多 Agent 认证扩展（R34.1～34.3）

- 独立性四级：`L0`（同会话，禁止作为独立审查）、`L1`（同 harness 新会话，对应同源审查，计偏差）、`L2`（异 harness 新会话，且未曾写过该候选）、`L3`（异 harness 且异模型族的新会话，且未曾写过该候选）。
- 项目默认 `minReviewerIndependence = 'L2'`；无满足下限的已认证审查者时置入 `WAITING_INPUT` 阻塞，绝不静默降级。
- 路由池扩展：在 Claude Code、DSH 基础上，优先在 `work/p0` 隔离仓库补齐内置 **Codex** 适配器与经 ACP 注册的 **Antigravity** 的开发角色及只读审查认证（金丝雀只读探测 + 连续 3 次首轮有效审查契约），记录各自模型族标识以支持 `L2 / L3` 路由。

#### 26.3 核心契约、策略与门禁接口定义

```ts
export type RiskLevel = 'standard' | 'high';
export type ReviewerIndependence = 'L1' | 'L2' | 'L3';

export interface Invariant {
  id: string;                       // INV-1
  text: string;
  source: 'user' | 'coordinator';
  confirmedBy?: string;             // Decision id；缺失则不进入硬门禁
  verifier: 'acceptance_test' | 'snapshot_replay' | 'review';
}

export interface AcceptanceItem {
  id: string;                       // AC-1
  text: string;
  verify:
    | { kind: 'acceptance_test'; testTag: string }
    | { kind: 'command'; checkId: string }
    | { kind: 'review' }
    | { kind: 'manual' };
}

export interface BlindCheckRef {
  id: string;
  contentHash: string;              // 脚本与输入存于仓库外宿主受控目录，仓库内仅存 id 与哈希
  visibility: 'developer_hidden';
  perturbation?: { seedPolicy: 'recorded' };
}

export interface ContractV08 {
  riskLevel: RiskLevel;             // high 才允许开启 AUTHOR_TESTS 与盲测
  invariants: Invariant[];
  acceptance: AcceptanceItem[];
  scopePaths: string[];
  interfaceSignatures?: string[];   // 先红测试所需的接口签名，确保红在断言而非编译/导入错误
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence: ReviewerIndependence; // 默认 'L2'
}

export interface AntiSabotagePolicy {
  immutableEvalPaths: string[];
  protectedPaths: string[];         // 默认保护集合 + 项目追加
  acceptanceTestPaths?: string[];   // QA 先红测试锁定目录，默认 ['tests/acceptance/**']
  blindCheckRefs?: { id: string; contentHash: string }[];
  astRules: {
    blockSuppressions: boolean;      // 阻断 @ts-ignore / eslint-disable / it.skip / xit / it.only / 删断言
    blockEmptyCatch: boolean;        // 阻断空 catch 块
    blockSecurityDowngrade: boolean; // 阻断 rejectUnauthorized: false / CORS * / 注释鉴权
    warnMockInSrc: boolean;          // 告警 src/ 下 TODO 与硬编码 Mock（默认 WARN）
    reportNewCapabilities: boolean;  // 报告新增 child_process / fs 写 / 网络 / eval / env 读取与密钥扫描
  };
  requireApprovalOnNewDeps: boolean; // 默认 true，新增依赖触发 ESCALATE
  minReviewerIndependence: ReviewerIndependence; // 默认 'L2'
}

export type GateStatus =
  | 'PASS'
  | 'FAIL'
  | 'WARN'       // 不阻断，进汇报偏差
  | 'SKIPPED'    // 必须带 skippedReason，不能算通过
  | 'ERROR'      // 环境故障，不判代码缺陷、不扣修复轮，解决前门禁不放行
  | 'ESCALATE'   // 需人类在 Web 指挥台裁决
  | 'WAIVED';    // 必须绑定有效 Waiver Decision 与 hunkHash

export interface GateCheckResult {
  id: string;
  taskId: string;
  attemptId: string;
  candidateId: string;
  candidateTreeHash: string;
  specVersion: number;
  policyHash: string;
  rulePackVersion: string;
  checkSetVersion: number;
  gateLevel: 'GATE_1_BOUNDARY' | 'GATE_2_SEMANTIC' | 'GATE_3_SANDBOX_TEST';
  ruleId: string;
  status: GateStatus;
  blocking: boolean;
  summary: string;
  offending?: { file: string; line?: number; hunkHash: string }[];
  command?: { argvHash: string; cwdRel: string; envDigest: string };
  exitCode?: number;
  seed?: string;
  reruns?: { count: number; outcomes: ('PASS' | 'FAIL')[] };
  flaky?: boolean;
  skippedReason?: string;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox';
  waiverDecisionId?: string;
  evidenceRef: string;
  evidenceSha256: string;
  prevEvidenceHash: string;         // 按任务证据序列形成 SHA-256 哈希链
  startedAt: string;
  durationMs: number;
  budgetMs: number;
}

export interface RepairRoutingDecision {
  round: 1 | 2 | 3;                 // 3 为第 2 轮修复后复验仍失败触发熔断
  action:
    | 'RESUME_SAME_DEVELOPER'
    | 'REBUILD_SAME_HARNESS'
    | 'SWITCH_HETEROGENEOUS_DEVELOPER'
    | 'CIRCUIT_BREAK';
  reason: string;
  excludedHarnesses: string[];      // 包含已担任本任务审查者的全部 harness
  targetHarness?: string;
  handoffBundleId?: string;
}
```

#### 26.4 三道确定性门禁、独立审查清单与失败分流

- **Gate 1（边界与防作弊）**：`immutable_eval_paths` 锁、`protected_paths` 与 `scope_paths` 锁、`check-definition drift`（默认保护集合：`package.json` scripts、vitest/jest 配置、`tsconfig*`、`eslint*`、`.husky/**`、`.github/workflows/**`、lockfile、`.baton/policy.json`）、防作弊 AST 扫描、安全降级与敏感能力 diff / 密钥扫描、依赖与 SBOM 差异。
- **Gate 2（静态语义与契约）**：变更文件类型检查与 Lint、测试稀有字面量在 `src` 新增 diff 中的硬编码代理查重、原代码删除比例与空白改动比例统计（超阈值 `WARN`）；M-D 可选插件（默认关闭）：历史请求快照回放、带数据量前置的 SQL `EXPLAIN`。
- **Gate 3（断网沙箱测试与盲测）**：断网沙箱必需检查（结合已知失败基线）、测试 reporter JSON 运行时校验（通过数不降、无新增 skipped/todo/only、AC 绑定测试确已运行）、首次失败单次重跑（通过记 `flaky` 偏差）、M-C 宿主盲测（输出回传开发者时脱敏为类别级摘要）。
- **逐 AC 配对（R32.15）**。草稿的 `acceptance_test.expectation` 默认为 `change`；`preserve` 要求同绿。报告保留完整测试名、测试输入与环境摘要、两侧 CheckRun ID。新声明的验收文件从冻结树读取普通 Git blob，仅装入基线的临时副本。现有测试与配置发生变化时要求重新建立可比基线。预审和签收事务都从未清理、仍有效的 CheckRun 核对配对。历史 DONE 仅展示已有回执。
- **高危执行质量（R32.16）**。Gate 3 给基线和候选各增加一次回放，多个检查采用不同顺序；单个 runner 内的顺序取决于 runner。证据包含 seed 和观察到的测试顺序变化。对 Python、JavaScript 和 TypeScript 改动行的简单返回表达式尝试算术或比较变异；每个已生成的变异都需触发原本通过的具名断言。整项最多 24 个变异。测试质量回执绑定候选与当前检查 ID 集合。
- **改动归属与供应链（R32.17～18）**。Gate 1 从冻结 Git 对象创建 hunk 清单、兼容性变更和依赖核查回执。草稿所有者确认维护项及精确的 surface 键。审查回执用 hunk ID 回指清单，每个条目包含目标与理由，DONE 事务逐份复核。宿主按项目与锁文件摘要保存 OSV、registry 元数据回执，签收时复核有效期。合并入口和创建提交对象前扫描最终说明。[覆盖范围与采集命令](../../../reports/p6/change-attribution-20261211.md)
- **审查规模、模型族与历史复评（R32.19～20）**。v0.8.5 对冻结 Git diff 的增删行总量设 400 行上限，含二进制补丁的字节预算为 65,536。高危路由先筛配置，再核对审查回执的运行时模型。DONE 重验每份回执和规模门禁。完成事件封存规则包、链头、候选、风险档与审查 ID。项目影响清单按完成版本选取，所有者复评追加独立事件。同一证据和结论复投幂等。校准口径与历史证据见[验收报告](../../../reports/p6/review-calibration-20261211.md)。
- **独立审查 4 条红线**：反需求外加戏、反硬编码与假实现、最小改动反顺手重构、资源与并发安全；JSON 报告 schema 强制要求每条有 `verdict`，不通过项须带真实存在的 diff `file:line`。
- **候选风险**（R32.13）。开发前固定基线提交，以该提交与冻结树的差异计算风险，重命名检查两端。base 的 `highRiskPaths` 可补充内置敏感路径，`protectedPaths` 也设高危下限。任务跨修复和契约修订保留最高档。纯文档档省略 Gate 2 语义检查，保留 Gate 1、全部必需检查和审查。高危要求两份分别来自合格独立 harness 的审查，以及绑定当前候选的人工确认。DONE 在事务内复核。
- **失败归因**（R32.14）。比较相同基线提交、契约版本、必需检查版本和命令摘要。两次命令正常退出且清理确认后，相同失败标识集合，或完全相同的输出及具体诊断，可建立基线失败对照。全部阻断项均匹配时进入人工处理。有新增失败时进入修复。启动前失败计入独立预算，默认允许一次重试。缺缓存等待批准构建，耗尽预算后须人工恢复。
- **失败分流与修复熔断**：
  - `immutable_eval_paths` 或 `check-definition drift`：冻结时从 `base` 恢复文件、写 `TamperEvent`，**不扣修复轮**；累计 2 次进 `WAITING_INPUT`。
  - `protected_paths` 或 `scope` 越界：进 `WAITING_INPUT`（不扣修复轮、不进审查），Web 指挥台确认扩大范围后 `spec_version + 1`（并使锁定的先红测试与盲测作废）。
  - 环境 `ERROR`（缓存缺失、沙箱、超时）：不扣修复轮，修复环境后重跑，未通过前不放行。
  - 新增依赖 `ESCALATE`：不扣修复轮；Web 指挥台批准 → 唯一联网步骤按 lockfile 哈希重建依赖缓存 → 重跑 Gate 3。
  - 其他 `ESCALATE` 的豁免（Waiver）：指挥台由当前 ESCALATE 回执定位候选、契约、规则、文件和 hunk。一次签发最长 24 小时，同一有效决定幂等复用。最终事务按时钟复核，并将使用的决定 ID 固定在完成事件中。
  - 代码 `FAIL` 或审查 `changes_requested`：消耗修复轮。`round = 1` 留原人（未超 60% 上下文续接，否则同 harness 重建）；`round = 2` 若同一阻断问题未解则停写后改派异构开发者（排除已任审查者，修复换人上限 1 次，与 R4 额度故障改派分开计数），否则留原人；`round > 2` 熔断进 `WAITING_INPUT (circuit_broken)`，Web 指挥台三选一：
    1. **追加一轮**（高风险操作，仅 `command_center` 确认，计 1 次介入，每任务限 1 次，且**额外顺延 1 轮修复预算**，不因原总预算触顶直接 `FAILED`）；
    2. **人工接管**（导出分支，标为已移交）；
    3. **放弃**（置 `FAILED`）。

#### 26.5 盲测硬门槛、策略信任根、离线验签与 `DONE` 谓词

- **盲测硬门槛（M-C）**：在项目中候选开发者 harness 尚未通过文件系统沙箱认证（实测拒绝读 Baton 状态目录与宿主盲测目录、写仅限 `scope_paths`）前，**直接禁止开启盲测**（不产生“弱证据盲测”放行模式）。
- **策略信任根与目录分离**：服务端与 `baton verify` 始终从合并目标分支 `base` 提交读取 `.baton/policy.json`（忽略候选工作区对该文件的未合并修改）。当 `base` 上的策略哈希与项目已信任 `PolicySnapshot` 哈希不同时，Web 指挥台顶部弹出策略 Diff 横幅，点击“信任并应用”后才生效。运行时状态目录（推荐全局 `~/.baton` 或 `--state`）与受 Git 跟踪的 `.baton/policy.json` 严格分离。
- **Commit Trailer 与 `baton verify`**：压缩提交携带 `Baton-Task`、`Baton-Policy-Hash`、`Baton-Gates-Passed`、`Baton-Reviewed-By`、`Baton-Tree-Hash`、`Baton-Evidence-Digest`。`baton verify <commit> [--base <ref>] [--json]` 不依赖守护进程，直接读取 Git 对象核对 Trailer、tree hash 并基于 `base` 策略重算 Gate 1，供远端 CI 秒级验签。
- **`DONE` 事务谓词**：（1）证据全绑定当前 `candidateId` 与 `specVersion` 且未过期，哈希链完整；（2）必需检查 `PASS`，无 `SKIPPED`、`ERROR` 或未有效豁免的 `ESCALATE`；（3）验收追溯矩阵每条 `AcceptanceItem` 均有 `PASS` 验证证据；（4）独立审查 `pass` 且独立性等级 ≥ 项目下限；（5）策略哈希与当前已信任 `base` 策略一致；（6）无未处理 `TamperEvent`、无活动写入者、无未消费输入；（7）人工验收按规则满足。
- **评测方式（M-D）**：构建 9 类植入缺陷集（脚本化坏补丁 + 真实 Agent 对抗生成）与良性 diff 集，按 Clopper-Pearson 95% 区间报告拦截率与误报率，不达标不记通过。

## Data Models

### 迁移机制（DD-7）

| 项 | 设计 |
| --- | --- |
| 入口 | `Store` 构造函数中，建表语句之后调用 `migrate(db, from=user_version)`；`version > 6` 拒绝 |
| 备份 | 迁移前执行 `VACUUM INTO 'state/backups/control-v<from>-<ts>.sqlite'`（0600），失败则不迁移 |
| 事务 | 每一级迁移在一个 `BEGIN IMMEDIATE` 内完成，最后设置 `PRAGMA user_version` |
| 白名单 | `Store.table()` 白名单加入新增文档表 |
| 约定 | 沿用 `(id TEXT PRIMARY KEY, doc TEXT NOT NULL)` 文档表；需要唯一约束、排序或范围查询的字段提升为列，与现有 `inputs`、`events`、`feed` 一致 |

### v5（P5）

```sql
-- 能力观测：追加写入（R3.1～3.3）
CREATE TABLE capability_observations(
  id TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  evidence_level TEXT NOT NULL CHECK(evidence_level IN ('declared','verified','unknown')),
  result TEXT NOT NULL CHECK(result IN ('pass','fail','inconclusive')),
  harness TEXT NOT NULL, provider TEXT, model TEXT,
  harness_version TEXT NOT NULL, env_fingerprint TEXT NOT NULL,
  evidence_ref TEXT NOT NULL, observed_at INTEGER NOT NULL, doc TEXT NOT NULL);
CREATE INDEX capobs_latest ON capability_observations(integration_id, capability, observed_at);
CREATE TRIGGER capobs_immutable BEFORE UPDATE ON capability_observations
  BEGIN SELECT RAISE(ABORT,'observations are append-only'); END;

-- 审查轮次与采纳（R2.4～2.11）
CREATE TABLE review_rounds(
  id TEXT PRIMARY KEY, review_id TEXT NOT NULL, round INTEGER NOT NULL CHECK(round BETWEEN 0 AND 2),
  path TEXT NOT NULL CHECK(path IN ('initial','same_session','new_session_fallback')),
  session_id TEXT NOT NULL,
  ok INTEGER NOT NULL, errors TEXT NOT NULL, raw_hash TEXT NOT NULL, at INTEGER NOT NULL,
  CHECK((round = 0) = (path = 'initial')),
  UNIQUE(review_id, round));
CREATE TABLE review_outcomes(
  review_id TEXT PRIMARY KEY, overturned INTEGER NOT NULL, by_ref TEXT NOT NULL, at INTEGER NOT NULL);

-- 未知事件去重计数（R5.6）
ALTER TABLE events ADD COLUMN dedupe_key TEXT;
ALTER TABLE events ADD COLUMN repeat_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN last_seen_at INTEGER;
CREATE INDEX events_dedupe ON events(task_id, dedupe_key, cursor);

-- 人工介入与终态度量（R11）
CREATE TABLE interventions(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('answer','acceptance','start_defaults','unblock','contract_revision')),
  phase TEXT, cause_ref TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, at INTEGER NOT NULL);
-- contract_revision 只在 P6 写入（R19.14）；v5 尚未实现，预先列入 CHECK，避免 v6 为扩展 CHECK 重建该表
CREATE INDEX interventions_task ON interventions(task_id);
CREATE INDEX interventions_day ON interventions(project_id, at);
CREATE TABLE task_metrics(id TEXT PRIMARY KEY, doc TEXT NOT NULL);  -- id = task_id

-- 保留与清除（R7.7、R16）
CREATE TABLE retention_settings(category TEXT PRIMARY KEY
  CHECK(category IN ('conversation','log','evidence','knowledge','backup')),
  days INTEGER CHECK(days IS NULL OR days BETWEEN 1 AND 3650));   -- knowledge 为 NULL
CREATE TABLE retention_runs(
  id TEXT PRIMARY KEY, category TEXT NOT NULL, project_id TEXT,
  deleted INTEGER NOT NULL, skipped INTEGER NOT NULL, failed INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('done','partial','failed')),
  reason TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE purge_markers(project_id TEXT PRIMARY KEY, purged_at INTEGER NOT NULL, counts TEXT NOT NULL);
CREATE TABLE purge_jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
-- tombstones 存在独立文件 state/tombstones.sqlite：
--   CREATE TABLE tombstones(entity TEXT, id TEXT, status TEXT, origin TEXT, at INTEGER, PRIMARY KEY(entity,id));

-- 迁移记录（R7.14～7.15）
CREATE TABLE migration_log(
  id TEXT PRIMARY KEY, from_version INTEGER NOT NULL, to_version INTEGER NOT NULL,
  backup_path TEXT NOT NULL, backup_sha256 TEXT NOT NULL,
  migrated_ids TEXT NOT NULL,        -- 被迁移条目 ID 列表（不含正文）
  at INTEGER NOT NULL);
```

`review_rounds.path` 记录每一轮的送达方式；Review 上的 `correctionPath` 由各轮 path 推出（没有纠正轮为 none，出现过 new_session_fallback 即为 new_session_fallback，否则为 same_session）。

#### v5 知识状态迁移（R7.14～7.15，O-4 已决定）

| 步骤 | 内容 |
| --- | --- |
| 1 备份 | 迁移前 `VACUUM INTO 'state/backups/control-v4-<ts>.sqlite'`（0600），计算 sha256；同时复制 `state/tombstones.sqlite`。任一失败则不迁移，服务拒绝启动 |
| 2 映射 | 在 v5 迁移事务内：`deprecated → retired`；`proposed`、`active`、`deleted` 不变；v4 没有 invalid 与 expired，无需映射 |
| 3 历史 | 每个被迁移条目的原有字段与历史原样保留，`statusHistory` 追加 `{ from: 'deprecated', to: 'retired', at: <迁移时间>, by: 'system', via: 'migration', reason: 'migration_v5' }` |
| 4 墓碑 | 为每个被迁移条目写 `tombstones(status='retired', origin='migration_v5')`；之后用户删除时该行被覆盖为 `status='deleted', origin='user'`。回滚时被迁移条目的墓碑一律不重放（见回滚规则） |
| 5 记录 | 写 `migration_log`（备份路径、sha256、被迁移 ID 列表），提交后设置 `user_version = 5` |

**回滚规则（O-11 已决定：回滚优先）：** 回滚把每个被迁移条目恢复为迁移前备份中的值，包括正文、来源、验证记录、索引行与状态（deprecated）。迁移之后被用户删除（deleted）或停用（retired）的被迁移条目同样恢复，优先于 R7.4、R7.13 的删除与终态规则（R7.15）。旧设计中“回滚时重放 `origin = user` 的删除墓碑、删除优先”的逻辑取消：被迁移条目的全部墓碑都不重放。由于 retired 是终态且只能变为 deleted（Property 23），被迁移条目在迁移后实际只可能变为 deleted；列表与审计仍按“deleted 或 retired”两类处理，以覆盖迁移以外写入的 retired 记录。

**回滚方法**（本机 CLI `baton migrate rollback --backup <path>`，高风险，只在服务停止时运行）：

1. 确认没有运行中的服务进程（控制器锁空闲），否则拒绝；确认当前 `user_version = 5` 且 `migration_log` 最新一条为 v4→v5，否则拒绝（第 7 步中途崩溃后的补做除外；见 O-12）。
2. 校验备份 sha256 与 `migration_log` 记录一致，并确认备份旁有迁移前的 `tombstones.sqlite` 副本。
3. **确认前列表（R7.16）：** 只读打开当前库，对 `migrated_ids` 中当前状态为 deleted 或 retired、且最后一次状态变更晚于迁移时间（retired 只计非 `migration_v5` 写入的记录）的条目，列出条目 ID、迁移后的状态与状态变更时间；没有这类条目时显示“列表为空”。同时打印固定备份说明、将恢复的条目总数，以及“迁移后的其他数据会被丢弃，v5 库另存为 <路径>”（见 O-12），然后按 1.2 的规则在 TTY 中要求输入确认词，或在无 TTY 时要求 `--confirm <列表摘要哈希>`。列表不含正文。
4. 把当前 `control.sqlite`（`VACUUM INTO`）与 `tombstones.sqlite` 复制为 `state/backups/control-v5-before-rollback-<ts>.sqlite` 与 `tombstones-v5-before-rollback-<ts>.sqlite`（0600）保留；原文件在第 7 步之前不动。
5. 把备份复制为临时文件 `control.sqlite.rollback`（`user_version` 为 4，被迁移条目为迁移前的完整内容）。在该文件上的一个事务内：
   - 对**未被迁移**的条目重放当前墓碑（置 deleted、invalid 或 retired，deleted 同时清正文、删索引），保持 R16.6 的包含关系；
   - 对**被迁移**的条目不重放任何墓碑；
   - 写一条审计事件 `migration.rolled_back` 到 `feed`（R7.17）：操作者（identity=user）、渠道（cli）、时间、备份标识（路径与 sha256）、每个被恢复条目的 ID、回滚前状态与恢复后状态；不含条目正文。
6. 生成新的 `tombstones.sqlite.rollback`：被迁移条目的行取迁移前副本中的值（迁移前没有墓碑则删除该行），其余行取当前值。这样之后的普通备份恢复不会把已回滚的条目再次置为 deleted。
7. 依次 `fsync` 并 `rename` 两个临时文件为正式文件（先主库，后墓碑文件）。中途崩溃时重新运行命令：主库仍为 v5 时从头执行；主库已是 v4 且含本次 `migration.rolled_back` 事件时，只补做墓碑文件的 rename。
8. 回滚后必须运行 v4 版本的程序；如果启动 v5 版本，会重新执行迁移。

**阶段与渠道：**

| 阶段 | 入口 | 渠道约束 |
| --- | --- | --- |
| P5 | 用户在本机终端运行 `baton migrate rollback`，服务停止 | P5 没有 channel 绑定与 Permissions（P6-a），该命令不经过 `App.dispatch`。它只能由本机用户在终端运行，依赖已写明的 MVP 边界：Baton 不防御以用户权限运行的代码（R15.12，O-3）；同一 OS 用户的进程能直接运行该命令或替换数据库文件，这不在防护范围内。Telegram、MCP_Gateway、Coordinator 与执行 Agent 没有调用该命令的接口 |
| P6 | 先在运行中的服务上调用高风险操作 `migration_rollback_prepare`（HIGH_RISK 表，`identity=user` 且 `via ∈ {command_center, cli}`），返回第 3 步的列表；用户确认后服务签发一次性回滚票据（只存哈希，10 分钟有效）并停止；离线命令要求该票据才执行第 4 至 8 步 | 其他渠道的请求按 R15.11 拒绝并写 `permission.denied`，知识条目保持不变（R7.18）。票据同样只提高门槛，不改变 MVP 边界 |

回滚步骤写入 `docs/reports/p5/` 的迁移说明，并在 P5-d 中演练一次。

v5 中的文档字段变化（无需改表结构）：

| 实体 | 新字段 |
| --- | --- |
| Task | `acceptanceIds: string[]`（与 `acceptance` 一一对应）、`stopConfirmTimeoutMs`、`reassignments`、`maxReassignments` |
| Attempt | `failureKind`、`routingDecisionId`（P6 填写）、`suggestedActions` |
| Pipeline | `formatRetries` 上限 2，不再与 `infraFailures` 共用；`developerHistory[]` |
| Review | `firstRoundValid`、`finalValid`、`corrections`、`correctionPath`、`real`、`reviewKind`（迁移时全部为 independent）、`sameSourceSettingAtStart`、`sameSourceSettingRef`、`harness`、`provider`、`model` |
| CheckRun、Candidate、Review | `purgedAt` |
| Memory（knowledge） | 状态集 `proposed/active/invalid/expired/retired/deleted`、`statusHistory`、`dependencies`、`expiresAt`、`validations`、`sourceRefs` |
| MemoryJob | `parts` 各部分清理状态 |

### v6（P6）

```sql
-- 路由决策（R3.4～3.8）
CREATE TABLE routing_decisions(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), phase TEXT NOT NULL,
  rule_version TEXT NOT NULL, chosen_integration_id TEXT, input_digest TEXT NOT NULL,
  doc TEXT NOT NULL,                      -- candidates[] 与完整输入快照
  created_at INTEGER NOT NULL);
CREATE INDEX routing_task ON routing_decisions(task_id, phase, created_at);

-- 排队顺序键（R9.6、R9.7、R19.20）：首次进入 QUEUED 的时间（毫秒），写入后不可改写
ALTER TABLE tasks ADD COLUMN queue_key INTEGER;
-- 开发工具与模型偏好（R6.14～18，决策 0021）：均为 NULL 表示自动分配；仅作用于开发与修复，不参与能力指纹计算
ALTER TABLE tasks ADD COLUMN developer_integration_id TEXT;
ALTER TABLE tasks ADD COLUMN developer_model TEXT;
-- 工具可选模型缓存（只读，来自 ACP configOptions 探测或本地配置解析，不调用模型推理）
ALTER TABLE integrations ADD COLUMN model_options_json TEXT NOT NULL DEFAULT '[]';
CREATE INDEX tasks_queue ON tasks(queue_key, id) WHERE queue_key IS NOT NULL;
CREATE TRIGGER tasks_queue_key_once BEFORE UPDATE OF queue_key ON tasks
  WHEN OLD.queue_key IS NOT NULL AND NEW.queue_key IS NOT OLD.queue_key
  BEGIN SELECT RAISE(ABORT,'queue_key is immutable'); END;
-- 迁移回填：已离开 DRAFT 的任务取第一条进入 QUEUED 的状态变化事件的时间，找不到时取任务创建时间

-- 排队原因（R9.2、R17）
CREATE TABLE blocked_by(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  reason_type TEXT NOT NULL CHECK(reason_type IN ('scope_overlap','waiting_merge','predecessor_terminated')),
  ref_task_id TEXT NOT NULL, paths TEXT NOT NULL DEFAULT '[]', ref_terminal_status TEXT,
  created_at INTEGER NOT NULL, cleared_at INTEGER);
CREATE UNIQUE INDEX blocked_active ON blocked_by(task_id, reason_type, ref_task_id) WHERE cleared_at IS NULL;

-- Mission（R17）
CREATE TABLE missions(id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  group_mode TEXT NOT NULL CHECK(group_mode IN ('sequential','parallel')),
  prompt_enqueue INTEGER NOT NULL DEFAULT 0, doc TEXT NOT NULL);
CREATE TABLE mission_tasks(mission_id TEXT NOT NULL REFERENCES missions(id),
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id), position INTEGER NOT NULL,
  PRIMARY KEY(mission_id, position));

-- 合并（R10、R18）
CREATE TABLE merge_previews(id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, against_revision TEXT NOT NULL,
  against_candidate_ids TEXT NOT NULL, result TEXT NOT NULL CHECK(result IN ('clean','conflict','error')),
  conflict_files TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE merge_entries(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id),
  candidate_id TEXT NOT NULL, position INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','rebasing','verifying','conflict','waiting_clean_worktree',
                                      'merging','signing_wait','message_wait','pushing','merged','failed',
                                      'reverted','cancelled')),
  idempotency_key TEXT NOT NULL UNIQUE, target_branch TEXT NOT NULL,
  redirected_from TEXT,                   -- 合并到单独分支时的原目标分支（R10.13）
  wait_detail TEXT,                       -- waiting_clean_worktree：{worktree, reason, paths[]}
  target_revision_at_start TEXT, resulting_candidate_id TEXT, requires_review INTEGER NOT NULL DEFAULT 0,
  merged_revision TEXT, pre_merge_base TEXT, reverted_by_task_id TEXT,
  check_set_version INTEGER,              -- 重放验证所用的检查集合版本（R20.15），进入 verifying 时写入
  -- 提交、签名与推送（R25，见 20.4～20.6）
  local_revision_at_start TEXT, remote_name TEXT, remote_revision_at_start TEXT,
  squash_revision TEXT,                   -- 压缩提交；merged 后等于 merged_revision
  signature_status TEXT CHECK(signature_status IN ('signed','unsigned')),
  sign_wait_reason TEXT CHECK(sign_wait_reason IN ('locked','key_missing','unsupported_format','other')),
  next_sign_retry_at INTEGER,
  push_status TEXT CHECK(push_status IN ('pushing','pushed','failed','not_pushed')),  -- merged 且 failed 即 push_failed 标记
  push_error TEXT,                        -- 类别与经 redact() 的摘要，不含 URL 用户信息
  push_result TEXT,                       -- {remote, branch, pushedAt}
  local_sync TEXT CHECK(local_sync IN ('synced','pending')),
  message_override TEXT,                  -- 用户入队前编辑并通过校验的消息（R25.12）
  message_final TEXT,                     -- 实际写入压缩提交的消息（R25.13）
  message_wait_stage TEXT CHECK(message_wait_stage IN ('replay','squash')),  -- commit-msg 失败的阶段（R25.5、R25.34）
  message_wait TEXT,                      -- MessageWait JSON（20.2）：parent、tree、preCommitKey、hookFingerprint、text、经 redact() 的 output
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK((state = 'message_wait') = (message_wait_stage IS NOT NULL AND message_wait IS NOT NULL)),
  CHECK(state NOT IN ('merging','merged','reverted') OR check_set_version IS NOT NULL),
  CHECK(state NOT IN ('pushing','merged','reverted') OR squash_revision IS NOT NULL),
  CHECK(state NOT IN ('merged','reverted') OR merged_revision = squash_revision),
  CHECK(state <> 'pushing' OR push_status = 'pushing'),
  CHECK(state <> 'signing_wait' OR sign_wait_reason IS NOT NULL),
  CHECK(state NOT IN ('merged','reverted') OR (merged_revision IS NOT NULL AND pre_merge_base IS NOT NULL)),
  CHECK(state <> 'reverted' OR reverted_by_task_id IS NOT NULL),
  UNIQUE(project_id, position));

-- 契约形成（R6）
CREATE TABLE open_questions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  blocking INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('open','answered','defaulted')),
  spec_version INTEGER NOT NULL, created_at INTEGER NOT NULL, doc TEXT NOT NULL);  -- text, options[{id,text,recommended}]
CREATE TABLE assumptions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), doc TEXT NOT NULL);
CREATE TABLE decisions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  question_id TEXT, option_id TEXT, kind TEXT NOT NULL,   -- answer | confirm_start | start_defaults | scope_expand | scope_reject
  decided_by TEXT NOT NULL, via TEXT NOT NULL CHECK(via IN ('command_center','cli','mcp','telegram')),
  spec_version INTEGER NOT NULL, created_at INTEGER NOT NULL, doc TEXT NOT NULL);
CREATE TRIGGER decisions_no_update BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT,'decisions are immutable'); END;
CREATE TRIGGER decisions_no_delete BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT,'decisions are immutable'); END;
-- decisions.kind 另增 contract_revision（启动后修改契约，R19.7）；越界扩大范围仍为 scope_expand（R9.4）
CREATE TABLE imported_discussions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL CHECK(kind IN ('paste','file','session_summary','session','pushed')), content_ref TEXT NOT NULL,  -- session、pushed：2026-11-22，R6.7a、R6.7b
  sha256 TEXT NOT NULL, imported_at INTEGER NOT NULL, doc TEXT NOT NULL);
CREATE TABLE authorizations(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  spec_version INTEGER NOT NULL, decision_id TEXT NOT NULL REFERENCES decisions(id),
  via TEXT NOT NULL CHECK(via IN ('command_center','cli')), doc TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(task_id, spec_version));

-- 启动后修改契约（R19、R6.8、R9.4）；状态机见 7.1
CREATE TABLE contract_revisions(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  base_spec_version INTEGER NOT NULL,
  applied_spec_version INTEGER,
  origin TEXT NOT NULL CHECK(origin IN ('manual','scope_violation')),
  origin_ref TEXT,                          -- 越界事项：Candidate ID 与 scope_violation 事件 ID
  diff TEXT NOT NULL,                       -- 只含被修改的字段：goal / scope_paths{add,remove} / acceptance{add,remove,edit}
  state TEXT NOT NULL CHECK(state IN ('pending','applying','applied','cancelled','voided')),
  stop_path TEXT CHECK(stop_path IN ('own_request','recovery','unconfirmed')),
  stop_status TEXT CHECK(stop_status IN ('requested','confirmed','timed_out')),
  stop_requested_at INTEGER, stop_run_ids TEXT NOT NULL DEFAULT '[]',
  cancel_reason TEXT CHECK(cancel_reason IN ('user','stop_timeout')),   -- pending 时取消 / 超时后“取消修改”
  voided_terminal_status TEXT CHECK(voided_terminal_status IN ('DONE','FAILED','CANCELLED')),
  decision_id TEXT REFERENCES decisions(id), authorization_id TEXT REFERENCES authorizations(id),
  created_by TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('command_center','cli')),
  confirmed_by TEXT, confirmed_via TEXT CHECK(confirmed_via IN ('command_center','cli')),
  confirm_idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  confirmed_at INTEGER, applied_at INTEGER, cancelled_at INTEGER, voided_at INTEGER,
  CHECK(state <> 'applied' OR (applied_spec_version = base_spec_version + 1
                               AND decision_id IS NOT NULL AND authorization_id IS NOT NULL)),
  CHECK(state NOT IN ('applying','applied') OR confirmed_at IS NOT NULL),
  CHECK(state <> 'applying' OR (stop_path IS NOT NULL AND stop_status IS NOT NULL)),
  CHECK(state <> 'cancelled' OR cancel_reason IS NOT NULL),
  CHECK(state <> 'voided' OR (voided_terminal_status IS NOT NULL AND voided_at IS NOT NULL)));
CREATE UNIQUE INDEX contract_revision_open ON contract_revisions(task_id) WHERE state IN ('pending','applying');
CREATE INDEX contract_revision_stop ON contract_revisions(state, stop_status, stop_requested_at);
CREATE TRIGGER contract_revision_final BEFORE UPDATE ON contract_revisions
  WHEN OLD.state IN ('applied','cancelled','voided') BEGIN SELECT RAISE(ABORT,'revision is final'); END;

-- 同源审查设置（R2.15～2.19）；修改历史在 review_setting.changed 事件中
CREATE TABLE review_settings(
  scope TEXT NOT NULL CHECK(scope IN ('project','task')), scope_id TEXT NOT NULL,
  same_source_allowed INTEGER NOT NULL DEFAULT 0 CHECK(same_source_allowed IN (0,1)),
  updated_by TEXT NOT NULL, via TEXT NOT NULL CHECK(via IN ('command_center','cli')),
  updated_at INTEGER NOT NULL, PRIMARY KEY(scope, scope_id));

-- 通知（R14）
CREATE TABLE notice_deliveries(notice_id TEXT NOT NULL, channel TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','sent','failed','unknown','suppressed')),
  doc TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(notice_id, channel));
CREATE TABLE notification_channels(id TEXT PRIMARY KEY, doc TEXT NOT NULL);   -- 只存 secret_ref
CREATE TABLE notification_rules(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
CREATE TABLE telegram_bindings(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
```

`authorizations.via`、`review_settings.via` 与 `contract_revisions.channel`、`confirmed_via` 的 CHECK 让数据库本身拒绝非本地渠道写入的授权快照、同源审查设置与契约修订，作为 Permissions 之外的第二道约束。

v6 增补：必需检查、依赖缓存、合并目标分支与任务列表（R20、R22；见 15、17）

```sql
-- 必需检查集合（R20.7、R20.13）：每个版本一行，检查项按版本整体复制，两表都不可修改（DD-14）
CREATE TABLE check_sets(
  project_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version >= 1),
  created_at INTEGER NOT NULL, created_by TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('command_center','cli')),
  proposal_id TEXT,
  PRIMARY KEY(project_id, version));
CREATE TABLE check_set_items(
  project_id TEXT NOT NULL, version INTEGER NOT NULL,
  id TEXT NOT NULL,                        -- 跨版本稳定的 key：npm:<脚本>、pyproject:<表>:<任务>、default:<工具>、user:<id>
  use TEXT NOT NULL CHECK(use IN ('build','typecheck','lint','test')),
  command TEXT NOT NULL,                   -- 来源中的原始写法
  resolved_command TEXT NOT NULL,          -- 实际执行的命令文本
  source TEXT NOT NULL CHECK(source IN ('package_json','pyproject','stack_default','user')),
  known_failures_json TEXT,                -- NULL：不是已知失败；否则为排序去重的基线失败标识 JSON 数组
  required INTEGER NOT NULL CHECK(required IN (0,1)),
  -- 以下为本设计补充的列
  report_format TEXT NOT NULL CHECK(report_format IN ('tap','junit','pytest','eslint','ruff','none')),
  junit_path TEXT,
  timeout_ms INTEGER NOT NULL CHECK(timeout_ms BETWEEN 10000 AND 1800000),
  trial_id TEXT REFERENCES check_trials(id),
  included_from_excluded INTEGER NOT NULL DEFAULT 0 CHECK(included_from_excluded IN (0,1)),  -- R20.3 显式纳入
  PRIMARY KEY(project_id, version, id),
  FOREIGN KEY(project_id, version) REFERENCES check_sets(project_id, version),
  CHECK(required = 0 OR trial_id IS NOT NULL),     -- R20.7：必需检查必须引用一次试跑
  CHECK(known_failures_json IS NULL OR (required = 1 AND report_format <> 'none')));
CREATE TRIGGER check_sets_immutable BEFORE UPDATE ON check_sets
  BEGIN SELECT RAISE(ABORT,'check set versions are immutable'); END;
CREATE TRIGGER check_set_items_immutable BEFORE UPDATE ON check_set_items
  BEGIN SELECT RAISE(ABORT,'check set versions are immutable'); END;

-- 试跑（R20.8～20.10）
CREATE TABLE check_trials(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_key TEXT NOT NULL,
  resolved_command_hash TEXT NOT NULL, timeout_ms INTEGER NOT NULL,
  target_branch TEXT NOT NULL, target_revision TEXT NOT NULL, manifest_digest TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('pass','baseline_fail','timeout','infra','interrupted')),
  extraction TEXT CHECK(extraction IN ('complete','unavailable')),
  failure_ids_json TEXT, watch_suspected INTEGER NOT NULL DEFAULT 0, suggestion TEXT,
  infra_reason TEXT CHECK(infra_reason IN ('worktree_failed','dependency_cache_missing','lockfile_missing',
                                           'lockfile_unsupported','sandbox_unavailable')),
  lockfile_hash TEXT,                               -- 本次查找所用的 lockfile 哈希（R20.24）
  cleanup_quiescent INTEGER NOT NULL, duration_ms INTEGER NOT NULL, log_ref TEXT, created_at INTEGER NOT NULL,
  CHECK(result <> 'baseline_fail' OR extraction IS NOT NULL),
  CHECK((result = 'infra') = (infra_reason IS NOT NULL)),         -- R20.25：infra 与基线失败互斥
  CHECK(infra_reason IS NOT 'dependency_cache_missing' OR lockfile_hash IS NOT NULL),
  CHECK(extraction IS NOT 'complete' OR failure_ids_json IS NOT NULL));
CREATE INDEX check_trials_item ON check_trials(project_id, item_key, created_at);
CREATE TABLE check_trial_jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL);

-- 识别结果与更新提议（R20.1、R20.16）
CREATE TABLE check_set_proposals(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  base_version INTEGER NOT NULL DEFAULT 0,          -- 0 表示项目尚无检查集合
  trigger TEXT NOT NULL CHECK(trigger IN ('project_added','user_request','manifest_changed')),
  target_revision TEXT NOT NULL, manifest_digest TEXT NOT NULL,
  detection TEXT NOT NULL,                          -- candidates / excluded / skipped / warnings
  diff TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open','applied','superseded','dismissed')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX check_set_proposal_open ON check_set_proposals(project_id) WHERE state = 'open';
CREATE TABLE manifest_hashes(
  project_id TEXT NOT NULL, path TEXT NOT NULL,
  sha256 TEXT NOT NULL,                             -- 文件不存在时为 'absent'
  observed_revision TEXT NOT NULL, observed_at INTEGER NOT NULL,
  PRIMARY KEY(project_id, path));

-- 任务绑定的检查集合版本（R20.14）：授权时写入，之后不可改写（含 R19 修订）
ALTER TABLE tasks ADD COLUMN check_set_version INTEGER;   -- NULL：v6 之前授权的任务，沿用 Pipeline.checkIds
CREATE TRIGGER tasks_check_set_once BEFORE UPDATE OF check_set_version ON tasks
  WHEN (OLD.check_set_version IS NOT NULL AND NEW.check_set_version IS NOT OLD.check_set_version)
    OR (OLD.check_set_version IS NULL AND json_extract(OLD.doc,'$.status') <> 'DRAFT')
  BEGIN SELECT RAISE(ABORT,'check_set_version is bound at authorization'); END;

-- 合并目标分支（R20.20～20.22）；NULL 表示待用户确认（迁移的旧项目）
ALTER TABLE projects ADD COLUMN target_branch TEXT;

-- 依赖缓存（R20.23～20.34，O-16）：每个 (项目, 生态, lockfile 哈希) 一行；行同时承载构建提议与构建作业状态
CREATE TABLE dependency_caches(
  project_id TEXT NOT NULL,
  lockfile_hash TEXT NOT NULL,                      -- sha256(lockfile 内容)
  ecosystem TEXT NOT NULL CHECK(ecosystem IN ('npm','uv')),
  path TEXT,                                        -- ready 时为只读的构建目录 state/deps/<project>/<eco>/<hash>/<jobId>
  built_at INTEGER,
  scripts_allowed INTEGER NOT NULL DEFAULT 0 CHECK(scripts_allowed IN (0,1)),  -- 确认构建时开关值的快照
  log_ref TEXT,
  state TEXT NOT NULL CHECK(state IN ('proposed','building','ready','failed','interrupted')),
  -- 以下为本设计补充的列
  trigger TEXT NOT NULL CHECK(trigger IN ('lockfile_changed','cache_miss','user_request')),
  source_ref TEXT NOT NULL,                         -- {kind: revision|candidate, ref, path}：构建时从这里读取 lockfile
  job_id TEXT, failure TEXT,                        -- failure：timeout、exit、lockfile_hash_mismatch、cleanup
  confirmed_by TEXT, confirmed_via TEXT CHECK(confirmed_via IN ('command_center','cli')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(project_id, ecosystem, lockfile_hash),
  CHECK(state <> 'ready' OR (path IS NOT NULL AND built_at IS NOT NULL AND log_ref IS NOT NULL)),
  CHECK(state = 'proposed' OR (job_id IS NOT NULL AND confirmed_via IS NOT NULL)));  -- R20.28：构建必须经本地确认
CREATE UNIQUE INDEX dependency_cache_building ON dependency_caches(project_id) WHERE state = 'building';

-- “允许依赖安装脚本”开关（R20.30～20.33）：默认关闭；修改历史在 dependency_scripts.changed 事件中
ALTER TABLE projects ADD COLUMN allow_dependency_scripts INTEGER NOT NULL DEFAULT 0
  CHECK(allow_dependency_scripts IN (0,1));

-- 任务列表（R22）：从 doc 派生的虚拟列，不需要在各写入点同步
ALTER TABLE tasks ADD COLUMN project_id TEXT GENERATED ALWAYS AS (json_extract(doc,'$.projectId')) VIRTUAL;
ALTER TABLE tasks ADD COLUMN status TEXT GENERATED ALWAYS AS (json_extract(doc,'$.status')) VIRTUAL;
ALTER TABLE tasks ADD COLUMN status_changed_at INTEGER GENERATED ALWAYS AS (json_extract(doc,'$.statusChangedAt')) VIRTUAL;
CREATE INDEX tasks_list ON tasks(project_id, status_changed_at DESC, id DESC);
CREATE VIRTUAL TABLE task_search USING fts5(
  task_id UNINDEXED, project_id UNINDEXED, title, contract_text, tokenize = 'trigram');
CREATE TRIGGER task_search_ai AFTER INSERT ON tasks BEGIN
  INSERT INTO task_search(task_id, project_id, title, contract_text) VALUES (NEW.id, NEW.project_id,
    coalesce(json_extract(NEW.doc,'$.title'), substr(json_extract(NEW.doc,'$.goal'), 1, 80)),
    json_extract(NEW.doc,'$.goal') || ' ' || coalesce(json_extract(NEW.doc,'$.scope'),'') || ' ' ||
      coalesce((SELECT group_concat(value, ' ') FROM json_each(NEW.doc,'$.acceptance')),''));
END;
-- task_search_au（AFTER UPDATE OF doc：先删 OLD.id 的行再按上式插入）与 task_search_ad（AFTER DELETE）同理
```

迁移说明：v6 不为已有项目自动创建检查集合；`Project.workflow.checks` 中的旧定义作为“你添加的”项列入首份识别提议，经试跑与确认后才启用（R20.7）。在此之前，已有项目的 DRAFT 任务按 `checkSetGate` 不能授权（R20.35）；已离开 DRAFT 的任务不受影响。v6 为已有项目写入 `allow_dependency_scripts = 0`，不构建任何依赖缓存；迁移后第一次清单监视为目标分支当前的 lockfile 写入 proposed 行（15.6），在用户确认构建之前，这些项目的检查都记 infra `dependency_cache_missing`。依赖缓存是可重建的派生数据，不属于知识或证据，不受项目级数据清除（R7.7）影响；构建日志按 evidence 类别保留。迁移回填 `doc.statusChangedAt`：取最后一条使状态改变的事件时间，找不到时取任务创建时间。`check_sets` 与 `check_set_items` 不受项目级数据清除（R7.7）影响，它们是配置，不是知识或证据。

v6 增补：多项目、导入向导与提交推送（R23～R25；见 18～20）。这些表与列尚未实现，所以放进 v6，不另开 v7。

```sql
-- 项目注册表（R23）
ALTER TABLE projects ADD COLUMN repo_path TEXT;
ALTER TABLE projects ADD COLUMN git_common_dir TEXT;
ALTER TABLE projects ADD COLUMN added_at INTEGER;
ALTER TABLE projects ADD COLUMN lifecycle TEXT NOT NULL DEFAULT 'active'
  CHECK(lifecycle IN ('importing','active','removing','removed'));
ALTER TABLE projects ADD COLUMN repo_status TEXT NOT NULL DEFAULT 'ok' CHECK(repo_status IN ('ok','unavailable'));
ALTER TABLE projects ADD COLUMN max_parallel INTEGER CHECK(max_parallel IS NULL OR max_parallel BETWEEN 1 AND 16);
CREATE UNIQUE INDEX projects_repo ON projects(git_common_dir) WHERE lifecycle <> 'removed';
CREATE TABLE ui_prefs(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);  -- last_project_id、scan_recent_repos
-- 2026-11-22：R24.25 不再询问，scan_recent_repos 行与下面两个触发器在迁移中删除，此处保留原定义供迁移参照
-- scan_recent_repos（R24.25）：没有该行表示未设置；有行时只能是 yes 或 no。最近的 Git 仓库的扫描结果不进入任何表（R24.32）
CREATE TRIGGER ui_prefs_scan_ins BEFORE INSERT ON ui_prefs
  WHEN NEW.key = 'scan_recent_repos' AND NEW.value NOT IN ('yes','no')
  BEGIN SELECT RAISE(ABORT,'scan_recent_repos must be yes or no'); END;
CREATE TRIGGER ui_prefs_scan_upd BEFORE UPDATE ON ui_prefs
  WHEN NEW.key = 'scan_recent_repos' AND NEW.value NOT IN ('yes','no')
  BEGIN SELECT RAISE(ABORT,'scan_recent_repos must be yes or no'); END;

-- Git 设置（R25.15、25.28、25.29）
ALTER TABLE projects ADD COLUMN push_remote TEXT;          -- NULL：没有上游，合并后不推送
ALTER TABLE projects ADD COLUMN push_after_merge INTEGER NOT NULL DEFAULT 1 CHECK(push_after_merge IN (0,1));
ALTER TABLE projects ADD COLUMN require_signing INTEGER NOT NULL DEFAULT 0 CHECK(require_signing IN (0,1));
ALTER TABLE projects ADD COLUMN sign_retry_seconds INTEGER NOT NULL DEFAULT 60
  CHECK(sign_retry_seconds BETWEEN 10 AND 3600);

-- 导入向导（R24）；choose_repo 不持久化
CREATE TABLE import_wizards(project_id TEXT PRIMARY KEY REFERENCES projects(id),
  step TEXT NOT NULL CHECK(step IN ('setup','agents','knowledge','done')),
  completed TEXT NOT NULL DEFAULT '[]',     -- [{step, action: confirm|skip, decisionId?, at}]
  last_idempotency_key TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE project_jobs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('detect','deps_build','trial','certify')),
  ref_id TEXT,                                -- 试跑作业 ID、依赖缓存键或认证作业 ID
  state TEXT NOT NULL CHECK(state IN ('queued','running','passed','failed','interrupted')),
  progress TEXT NOT NULL DEFAULT '{}', error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX project_jobs_project ON project_jobs(project_id, state);

-- 提交规则（R24.16）：与知识分开，不进入上下文
CREATE TABLE project_rules(project_id TEXT NOT NULL, path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('agents_md','contributing','commitlint','recent_subjects')),
  sha256 TEXT NOT NULL, rules TEXT NOT NULL, observed_revision TEXT NOT NULL,
  PRIMARY KEY(project_id, path));
```

迁移说明（R23～R25）：已有项目 lifecycle = active，`repo_path` 取 `doc.repo` 的 realpath，`added_at` 取迁移时间并按 id 排序；`git_common_dir`、`push_remote` 与 `require_signing` 在服务启动后第一次可用性检查时按 19 的读取规则回填（迁移事务内不运行 git）。已有项目不建 `import_wizards` 行。`auth.json` 中 mcp 与 agent 身份的 `projects` 多于一个时，迁移把它拆成每项目一个凭据并作废原凭据，`baton --web` 提示重新配置 MCP 客户端。

v6 中的文档字段变化：

| 实体 | 新字段 |
| --- | --- |
| Task | `kind: 'normal' \| 'revert' \| 'conflict_resolution' \| 'repair'`、`revertsMergeEntryId`、`missionId`、`scopePaths`（随 spec_version 版本化）、`specFields[{field, value, source, decisionId}]`、`baseRevision`；排队顺序键存于 `tasks.queue_key` 列（不在 doc 中，取代原设计的 `queuedAt`）；`stopRequested` 增加取值 `contract_revision`；`nextLaunch?{reason, revisionId, specVersion}`、`pendingReassign?{failedIntegrationId, failureKind}`（7.1） |
| Task（R22） | `statusChangedAt`（只在状态改变时由 `Core.change` 写入）；`check_set_version` 在列中，不在 doc 中 |
| Attempt | `launchReason`（含 `contract_revision`）、`revisionId` |
| CheckRun、Review、人工验收 | `ineligibleAt`、`ineligibleReason`（`spec_version_superseded`）、`supersededBySpecVersion` |
| CheckRun（R20） | `checkSetVersion`、`checkItemId`、`resolvedCommandHash`、`extraction{ complete, ids }`、`manifestDrift`、`failureClass: 'infra' \| null`、`infraReason`、`lockfileHash`、`sandboxProfileHash`；`passed` 保留给 v6 之前的任务，Gate 对新任务按 `checkVerdict` 重算 |
| MergeEntry（R20.24） | `wait_detail` 在 verifying 状态下可为 `{ reason: 'dependency_cache_missing', lockfileHash }` |
| Integration（R21） | `displayName`、`setup{ status: checking \| connection_failed \| certifying \| certification_blocked \| certification_failed \| ready \| removed, failedStep, agentInfo, checkedAt }`、`addedVia`、`removedAt`；`envRefs` 只存变量名，取消原后缀限制 |
| Candidate | `kind: 'baseline' \| 'implementation' \| 'replay' \| 'revert'`（取代 `purpose`）、`changedFiles`、`scopeViolations`、`replayOf`、`mechanical`、`latestMergePreviewId` |
| Integration | `runtimeStatus`、`maxConcurrency`、`activeRuns`、`quotaSnapshot{state, resetsAt, source}`、`statusUpdatedAt` |
| Principal（auth.json） | `identity`、`channelClass`、`generation` |
| Notice | `kind`、`tier`、`summary`（以 `[<项目名>]` 开头，R23.7）、`sourceEventRefs` |
| Candidate（R25） | `commit`（即 candidate_revision）、`hookModifiedFiles`、`hookFingerprint` |
| Task（R25） | `commitMessageEdit{ candidateId, text, hookFingerprint }`；`commitMessageWait?: MessageWait`（stage = freeze，候选冻结时 commit-msg 失败，R25.34～25.36）；`specFields` 增加 `commitType`、`commitSummary` |
| MergeEntry（R25.5、R25.34） | 状态 message_wait；`message_wait_stage ∈ {replay, squash}` 与 `message_wait`（MessageWait），离开该状态的事务内清空 |
| CheckRun（R25.3） | `checkItemId = 'commit_hooks'` 表示“提交钩子”，带 `hookFingerprint` 与 `hookModifiedFiles` |

新增事件类型：`gate.rejected`、`gate.reevaluation_exhausted`、`task.done_denied`、`permission.denied`、`answer.denied`、`capability.pending`、`task.reassigned`、`routing_decided`、`scope_violation`、`merge_preview_ready`、`conflict_warning`、`merge_queued`、`merge_started`、`merge_completed`、`merge_conflict`、`merge_waiting_clean_worktree`、`merge_redirected`、`merge_reverted`、`target_write.denied`、`review_setting.changed`、`contract_revision.created`、`contract_revision.updated`、`contract_revision.confirmed`、`contract_revision.applied`、`contract_revision.cancelled`、`contract_revision.voided`（修订 ID、终态与 base_spec_version）、`contract_revision.stop_timeout`、`contract_revision.rejected`（终态或 DRAFT 任务、已作废修订的确认，含 suggestedAction）、`evidence.ineligible`（只含证据 ID 与新旧 spec_version）、`memory.retired`、`migration.applied`、`migration.rolled_back`（写入 `feed`，只含条目 ID 与状态）、`memory.rejected_secret`、`retention.run`、`digest`（带 `source_event_refs`）、`check_set.proposed`（提议 ID、触发原因、差异摘要）、`check_set.changed`（审计：操作者、渠道、时间、变更前后的检查项与版本、是否放宽）、`check_trial.completed`（结果、时长、标识数量、infra 原因，不含输出正文）、`check_set.proposal_dismissed`（提议 ID、操作者、渠道）、`dependency_cache.proposed`（生态、lockfile 哈希、触发原因）、`dependency_cache.missing`（CheckRun 或试跑 ID、生态、哈希）、`dependency_cache.build_started`（操作者、渠道、生态、哈希、scripts_allowed）、`dependency_cache.build_completed`（结果、时长、log_ref，不含输出正文）、`dependency_scripts.changed`（审计：操作者、渠道、时间、新旧值）、`target_branch.changed`（操作者、渠道、时间、新旧分支名）、`integration.added`、`integration.connection_checked`（结果与失败步骤）、`integration.certified`、`integration.removed`、`integration.rejected_secret`（只含类别与元数据）、`project.added`、`project.activated`、`project.removed`（操作者、渠道、计数）、`project.repo_unavailable`、`project.repo_available`、`import_wizard.advanced`（步骤、动作）、`project_job.progress`（每作业每秒最多一条）、`project_rules.detected`、`git_settings.changed`（审计：操作者、渠道、时间、新旧值）、`commit_message.edited`、`commit_message.wait`（stage ∈ freeze/replay/squash、taskId、entryId、hookFingerprint；不含消息正文与钩子输出）、`commit_message.resolved`（stage、操作者、渠道）、`commit_message.rejected`（重跑的 commit-msg 仍未通过；stage、hookFingerprint）、`ui_prefs.changed`（键、新旧值、操作者、渠道；不含任何扫描结果）、`merge.signing_wait`（原因、密钥标识）、`merge.signed`、`merge.pushing`、`merge.pushed`（远程、分支、时间）、`merge.push_failed`（类别，经 `redact()`）、`merge.push_rejected`（非快进）、`merge.local_sync_pending`、`merge.local_synced`。项目级与全局事件（清除、保留、检查集合、依赖缓存与开关、目标分支、Integration、项目注册与向导、Git 设置、全局偏好、MergeEntry 的签名、message_wait 与推送）写入 `feed`；stage = freeze 的 `commit_message.*` 事件属于任务，写入 `events`，因为 `events.task_id` 为 NOT NULL。

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

性质测试的对象是 DD-6 中的纯函数，以及内存 SQLite 上的事务外壳；真实 harness、git 合并与 Telegram 不做性质测试（见 Testing Strategy）。经过冗余合并后保留以下性质。

### 门禁

### Property 1: 门禁判定与预言函数一致

*For any* 随机生成的 GateFacts（候选及其 kind、spec_version、检查、审查及其 reviewKind 与 sameSourceSettingAtStart、Finding、人工验收、待答事项、输入投递状态、活动写入者、停写确认、purgedAt 与 ineligibleAt 标记、applying 状态的契约修订、重放后的新旧候选，以及任务绑定版本中的必需检查项及其已知失败集合、CheckRun 的检查项与版本绑定、失败标识与提取完整性、infra 失败类别与原因），`evaluateGate(facts).ok` 等于全部门禁条件的合取，其中每项必需检查按 `checkVerdict` 判定，绑定其他检查集合版本或其他检查项的 CheckRun 计为缺失；`failures` 中的条件名集合等于预言函数判定为不满足的条件集合，且每条都带相关证据 ID 或缺失类型。同源 Review 只在 sameSourceSettingAtStart 为 true 时满足审查条件，为 false 或缺失时不满足；机械 revert 候选用“行为恢复”替代审查条件，其余候选不享有该例外；绑定旧候选、已过期或已失去门禁资格的证据计为缺失；存在 applying 修订时 `ok` 为假；某项必需检查在当前 Candidate 上的最近一次 CheckRun 为 infra 时，该项不满足且缺失类型为 `infra:<原因>`，在其后加入一条 pass 的 CheckRun 时该项满足。

**Validates: Requirements 1.1, 1.2, 1.4, 2.19, 6.8, 10.5, 16.9, 18.5, 19.6, 20.9, 20.14, 20.26**

### Property 2: 非记录性声明不影响门禁

*For any* GateFacts 与任意追加的 Agent 自述、Coordinator 摘要、Memory 条目或审查结论采纳记录，追加前后 `evaluateGate` 的结果完全相同。

**Validates: Requirements 1.3, 2.11**

### Property 3: 门禁拒绝不留下状态变更

*For any* 会被拒绝的任务事实，调用 `Core.finish` 后，除新增的 `gate.rejected` 事件外，tasks、candidates、checks、reviews、findings、approvals 表的内容与调用前逐行一致。

**Validates: Requirements 1.7**

### 审查

### Property 4: 审查上下文白名单

*For any* 任务事实（其中作者 Session 的自述、摘要与自评文本带唯一标记串），`Reviews.packet()` 的输出不包含任何标记串，且包含当前 candidate_id、spec_version 与全部验收条件短 ID。

**Validates: Requirements 2.3**

### Property 5: 审查报告校验的往返与错误完整性

*For any* 合法审查报告，序列化后（可加 json 围栏或前后说明文字）经 `validateReport` 得到 `ok` 且内容与原报告相等；*for any* 对合法报告施加的字段删除、绑定值篡改或类型改变的集合，`errors` 中的字段集合恰好等于被改动的字段集合，并给出 candidate_id 与 spec_version 的期望值。

**Validates: Requirements 2.4**

### Property 6: 审查指标聚合

*For any* 审查记录集合（含 fake driver 样本、同源样本、三种 correctionPath、缺失 provider/model 的样本、尚无后续结果的样本），各指标每个分组的 n 与 k 等于朴素计数：只计 `real=true` 的样本；`reviewContract` 只计 reviewKind 为 independent 的样本且不论 correctionPath 一律计入；`correctionSuccess` 对 same_session 与 new_session_fallback 分别计算，每个样本只计入自己的路径，none 不计入；同源样本只出现在 `sameSource` 统计中，不出现在任何独立审查指标与 P5-05 样本中；缺失维度归入 unknown 分组；采纳率分母不含尚无后续结果的审查。

**Validates: Requirements 2.6, 2.7, 2.10, 2.18, 2.21**

### Property 7: Clopper-Pearson 区间性质

*For any* 整数 `1 ≤ n ≤ 2000`、`0 ≤ k ≤ n`，`clopperPearson(k, n)` 满足：`0 ≤ lo ≤ k/n ≤ hi ≤ 1`；`k>0` 时二项上尾 `P(X ≥ k | p=lo) = 0.025`，`k<n` 时下尾 `P(X ≤ k | p=hi) = 0.025`（容差 1e-7）；`lo` 与 `hi` 随 k 单调不减；`clopperPearson(n-k, n)` 等于 `[1-hi, 1-lo]`；`k=n` 时 `lo = 0.025^(1/n)`。

**Validates: Requirements 2.7, 7.8**

### Property 8: 指标结论分类

*For any* 样本数 n 与有效数 k，审查契约状态为 `insufficient_samples` 当且仅当 n<17，为 `pass` 当且仅当 n≥17 且区间下限 ≥0.80，其余为 `below_target`；*for any* 两组知识对照结果，当区间重叠或任一组 n<10 时标注“不宣称收益”，n<10 时另标“样本不足”。

**Validates: Requirements 2.8, 7.12**

### 能力与路由

### Property 9: 路由选择规则

*For any* Integration 快照集合、任务（含作者 Session 与作者 harness）与生效同源设置值，`route()` 与 `selectReviewer()` 的结果满足：选中者在过滤后合格；审查阶段选中者不是作者 Session；存在合格独立审查者时选中者的 harness 与作者不同且 reviewKind 为 independent；作者为 Claude 且存在合格的非 Claude 审查者时选中者不是 Claude；没有合格独立审查者时，设置关闭则 `chosen` 为 null，设置开启则选中者与作者 harness 相同、审查角色 verified、reviewKind 为 same_source 且记录的设置快照为 true；每个被排除的 Integration 至少带一条与其属性相符的拒绝原因。

**Validates: Requirements 2.1, 2.2, 2.14, 2.16, 2.17, 3.5, 3.6**

### Property 10: 路由确定性与可重放

*For any* 路由输入，`route(x)` 两次调用结果相同；打乱 Integration 列表顺序不改变结果；用 RoutingDecision 中保存的输入快照重新调用 `route()`，得到的选中者与候选排序与记录完全一致。

**Validates: Requirements 3.8**

### Property 11: 能力观测追加与角色判定

*For any* `observe()` 调用序列，`capability_observations` 行数等于调用次数且已有行不变；`roleVerified(integration, role)` 为真当且仅当该角色每项必需能力的最新观测为 verified 且 pass，且其 harness_version 与 env_fingerprint 等于 Integration 当前值。

**Validates: Requirements 3.1, 3.2, 3.3, 13.3**

### 恢复与交接

### Property 12: 改派决策

*For any* 失败后的任务事实（failure_kind、停写确认状态与等待时长、合格 Integration 集合、剩余预算、累计改派次数），`reassignDecision(facts)` 只在停写已确认、存在合格者、预算 >0、改派次数低于上限时返回 `reassign`；停写未确认或超时返回 `wait_input`；预算为 0 返回 `fail`；返回 `reassign` 时选中者不是本次失败的 Integration。

**Validates: Requirements 4.2, 4.3, 4.8, 4.10**

### Property 13: 交接包不变量

*For any* 任务事实，`Contexts.handoff()` 生成的 HandoffHeader 中验收条件 ID 集合等于当前 spec_version 的验收条件 ID 集合，未解决 Finding ID 集合等于当前候选的未解决 Finding 集合，其余必需项都存在；*for any* 缺少任一必需项的头部，`validateHandoff` 拒绝。

**Validates: Requirements 4.4, 4.5, 4.9**

### 可靠投递

### Property 14: 旧事件与重复事件不改变状态

*For any* 包含重复事件、旧 run 事件与旧 generation 回调的事件序列，处理后的 Attempt、阶段、终态、候选与预算，与只处理去重后的当前有效子序列的结果相同。

**Validates: Requirements 5.3**

### Property 15: consumed 需要消费证据

*For any* 回执序列，Delivery 处于 consumed 的充要条件是存在可核验的消费证据；缺少证据的回执只会产生 delivered 或 unknown。

**Validates: Requirements 5.5**

### Property 16: 对账期间 unknown 事件数有界

*For any* 一个 Effect 在对账轮询中经历的状态序列（含长段的重复 unknown），该 Effect 产生的事件条数不超过状态变化次数加 1，且最后一条 unknown 事件的 `repeat_count` 等于其后未变化的轮询次数。

**Validates: Requirements 5.6**

### 任务契约

### Property 17: DRAFT 不执行

*For any* 在 DRAFT 上执行的操作序列（任意渠道的提交、草稿提议、导入、答复，不含本地确认启动），任务保持 DRAFT，且 ownership、launch Effect、worktree 目录与 authorizations 记录都不存在。

**Validates: Requirements 6.3, 12.5**

### Property 18: 草稿字段来源与问题展示

*For any* 草稿操作序列，每个契约字段恰好带一种合法来源；同一时刻展示的阻断性问题至多一个，选项数在 2～4 之间且恰好一个推荐项，另有“由协调者决定并记录”；在 `checkSetGate` 为 ok 时，`startAvailability(draft, gate).confirm` 不可用当且仅当存在缺失必需字段或 open 阻断问题，且原因列表恰好列出这些字段与问题（检查集合部分见 Property 67）。

**Validates: Requirements 6.2, 6.4, 6.10**

### Property 19: 应用修订恰好递增一次 spec_version 并使旧证据失去资格

*For any* 已离开 DRAFT 的任务事实（任意 CheckRun、Review 与人工验收证据，绑定若干历史 spec_version）、任意合法 diff（含 `origin = scope_violation`）与应用路径（RUNNING 停写确认后、RECOVERING 停写确认后、WAITING_INPUT 重试后、`apply_now`），`applyRevision` 提交后：spec_version 恰好等于 `base_spec_version + 1`；契约字段等于 `applyDiff(旧字段, diff)`，越界修订的 scope_paths 覆盖全部越界文件；恰好新增一条绑定新 spec_version、带 decided_by 与 via 的 Decision 和一条绑定新 spec_version 的 authorizations 行；绑定旧 spec_version 的每条证据都带 `ineligibleAt`，且以这些证据调用 `evaluateGate` 时相应条件不满足；状态转移符合 7.1 的路径表（RUNNING 路径在同一事务内依次写 RUNNING→PAUSED 与 PAUSED→QUEUED）。在提交前任一步注入故障时，任务、修订、证据、decisions 与 authorizations 与应用前逐行一致。对 m 次已应用修订，spec_version 恰好增加 m。

**Validates: Requirements 6.8, 9.4, 19.7, 19.10, 19.11, 19.16, 19.17**

### Property 20: 导入讨论的隔离

*For any* 导入文本与任意其他任务，保存的 sha256 等于原文哈希；导入内容只出现在所绑定草稿的上下文中，不出现在其他任务的 `Contexts.assemble` 输出中。

**Validates: Requirements 6.7**

### 权限渠道

### Property 21: 非本地渠道的高风险请求被拒绝

*For any* (identity, via, 方法, 参数) 组合，`requireHighRisk` 放行当且仅当操作属于高风险清单之外，或 identity 为 user 且 via 为 command_center 或 cli；被拒绝时相关表内容不变，并写入一条含 via 与操作名的拒绝事件；阻断性问题的答复在 identity 为 user 时于任意 via 被接受，写入 via 与渠道一致的 Decision，且 authorizations 表不变，identity 不是 user 时被拒绝。

方法生成器覆盖 HIGH_RISK 表中的全部方法，含 `contract_revision_create`、`update`、`cancel`、`retry_stop` 与 `confirm`；对这些方法被拒绝时，contract_revisions 表同样不变。生成器同样覆盖 `checks_trial`、`checks_confirm`（含删除与放宽的差异）、`target_branch_set`、`deps_cache_build`、`deps_scripts_set`（allowed 为 true）与 `integrations_add`、`integrations_retry`、`integrations_remove`；被拒绝时 check_sets、check_set_items、check_trials、dependency_caches、`projects.target_branch`、`projects.allow_dependency_scripts` 与 integrations 不变；`checks_confirm` 的操作名为 `check_set_relax` 当且仅当服务端计算的 `isRelaxation(diff)` 为真，与请求中的任何字段无关。

**Validates: Requirements 2.15, 6.6, 6.11, 6.12, 6.13, 10.13, 12.3, 12.4, 14.6, 14.10, 15.11, 18.9, 19.13, 20.7, 20.18, 20.19, 20.21, 20.28, 20.31**

### Property 22: 指挥台与 CLI 的高风险操作等价

*For any* 高风险操作与前置状态，分别以 via=command_center 与 via=cli 在两个相同的数据库副本上执行，得到的状态与事件序列（忽略事件 ID、时间与 via 字段）相同。操作生成器包含契约修订的创建、编辑、确认、取消与重试停止，以及检查集合确认、目标分支修改、依赖缓存构建确认、开启依赖安装脚本与 Agent 的添加和移除（试跑、构建与连接检查用 fake 运行器）。

**Validates: Requirements 15.10, 19.2**

### 知识与保留

### Property 23: 默认上下文只含有效知识

*For any* 知识条目集合、依赖值变化、时钟与用户操作序列（验证、停用、删除），组装默认上下文前的有效性刷新后，进入默认上下文的条目恰好是状态为 active、依赖值未变、未过期的条目；依赖变化的条目为 invalid，过期条目为 expired，正文与来源保留；所有状态都属于 proposed、active、invalid、expired、retired、deleted；验证只把 proposed、invalid、expired 变为 active，对 retired 与 deleted 返回终态错误且状态不变；retired 之后只能变为 deleted。

**Validates: Requirements 7.1, 7.3, 7.6, 7.9, 7.13**

### Property 24: 项目级清除只影响目标项目

*For any* 多项目数据集，对项目 P 执行清除后，其他项目的全部表与文件内容逐项不变，P 的知识、索引、快照与证据正文为空，删除标记只含 project_id、时间与计数。

**Validates: Requirements 7.7**

### Property 25: 过期清理的范围与原子性

*For any* 数据集合（类别、时间、关联任务状态）与随机注入的清理失败，每条数据要么被完整清理（正文、索引、快照、派生上下文均删除），要么保持原状；被清理的集合恰好是“已过期且关联任务为终态”的数据中未注入失败的部分；清理记录不含正文。

**Validates: Requirements 16.2, 16.3, 16.4**

### Property 26: 备份恢复保留删除集合

*For any* 备份时刻、之后的删除、失效与停用操作序列，以及普通备份恢复操作，恢复后状态为 deleted 的知识集合包含恢复前的 deleted 集合，retired 集合包含恢复前的 retired 集合，invalid 与 retired 条目不进入默认上下文，deleted 条目没有正文、索引或检索结果。迁移回滚是唯一例外：对被迁移条目不要求这两项包含关系（它们按 Property 45 恢复为迁移前状态），对未被迁移的条目仍要求。

**Validates: Requirements 16.5, 16.6**

### Property 27: 凭据内容拒绝写入

*For any* 文本与嵌入其中的任一类别凭据样本，写入知识或索引被整次拒绝且不留下部分内容，拒绝事件只含类别与元数据，不含凭据原文；不含凭据样本的普通文本被接受。

**Validates: Requirements 16.7**

### Property 28: 备份保留提示

*For any* 备份保留期限 N（1～3650）与删除日期 d，`retentionNotice(N, d)` 的文本包含 N，预计清除日期等于 d + N 天。

**Validates: Requirements 7.5, 16.8**

### 汇报

### Property 29: 汇报卡由事实生成

*For any* 任务事实与 Coordinator 摘要，`buildReport` 的 L0 码点数 ≤40 且按“结果、证据强度、动作”顺序；L1 标签 ≤5 个；L0 与 L1 中每个数字都有指向已存在记录的 sourceRef，或者显示“未知”并产生偏差标签；摘要中与事实不一致的数字不出现在 L0/L1，摘要被标注为“摘要”；digest 事件至少引用 1 个已存在事件。

**Validates: Requirements 8.1, 8.2, 8.3, 8.6, 8.8, 8.9**

### Property 30: 偏差决定展开状态

*For any* 任务事实，汇报卡 L1 处于展开状态当且仅当存在至少一项偏差（改派、修复轮数 >0、范围扩大、冲突预警、预算用量 >70%、同源审查、契约修改、缺失项）；使用了同源审查时 L1 含“同源审查”偏差标签；存在等待过停写确认的修订时 L1 含“契约修改”偏差标签，其新旧 spec_version、等待时长与结果等于修订记录中的值；DONE 的保证度声明始终可见。按最终候选、契约和检查集匹配回执，区分实际执行、审查、人工与无记录。项目逃逸缺陷率以区间内合并条目为分母，以有归因信号的唯一条目为分子。
转发器按项目从 1 连续编号，心跳携带源端最高序号。接收端原子记录序号、精简归因键、信号与修复草稿关联。报告区分缺号、心跳过期、未监测与待归因。DONE 时对最终全绿候选进行一次 10% 随机抽样；抽中后保留待人工深审事项与具名结论。人工复核必须绑定实际门禁判定或有效审查回执；抽检结果与审查者的漏检归因分开记录。
独立的 webhook 监听器在回环端口接收原始请求，验证 HMAC-SHA-256 和不可变仓库 ID，在同一事务保存投递 GUID、连续序号与精简事件，再应答。后台按序补投并上报水位，重投沿用原回执。以已验签的收件时间核算心跳；启用 GitHub 清单对账时，为缺失 GUID 预留序号，仅请求 GitHub 原生重投。经人复核的逃逸路径仅对同项目、同路径的后续候选升档。

**Validates: Requirements 2.17, 4.6, 8.4, 8.5, 19.15**

### 调度、范围与合并

### Property 31: 范围重叠判定保守且对称

*For any* 两组规范化的 scope_paths，`overlap(a, b)` 等于 `overlap(b, a)`；*for any* 同时被 a 与 b 覆盖的具体文件路径，`overlap(a, b)` 为真。

**Validates: Requirements 9.2**

### Property 32: 调度不变量

*For any* 任务集合（scope_paths、Mission 顺序、`queue_key`）、Integration 槽位与 max_parallel，以及任意的派工、释放、MergeEntry 变为 merged、契约修订应用（scope_paths 变化，含扩大范围，各条应用路径）与服务重启的事件序列，在每个时刻：持有执行权的任务数不超过 min(空闲槽位之和, max_parallel)；任意两个重叠任务不同时持有执行权，不论双方 `queue_key` 先后；存在 waiting_merge 或 predecessor_terminated 记录的任务不持有执行权；同一工作区至多一个写入者；每次调度评估派出的任务恰好是按 `(queue_key, id)` 升序遍历 QUEUED 任务、跳过受阻任务并在上限处停止时得到的集合（与朴素模型一致），且被跳过的任务都有对应的 blocked_by 记录。

修订应用后新 scope_paths 与持有执行权的任务重叠时，该任务保持 QUEUED 且带 scope_overlap 记录；重启后每个 QUEUED 任务的 `queue_key` 与 blocked_by 与重启前相同。

**Validates: Requirements 5.4, 9.1, 9.2, 9.5, 9.6, 9.7, 9.8, 17.2, 19.20**

### Property 33: 越界文件列表

*For any* changed_files 与 scope_paths，`scopeViolations` 恰好是不被 scope_paths 覆盖的文件集合，非空时任务不进入 REVIEW。

**Validates: Requirements 9.3**

### Property 34: 入队幂等

*For any* 入队请求序列（含重复的 idempotency_key、来自 Command_Center 与 CLI 的同一“合并「A」以启动「B」”确认、非 DONE 任务与过期候选），创建的 MergeEntry 数等于合法请求中不同 key 的个数，position 按首次持久化顺序分配且之后不变，非法请求不创建条目。

**Validates: Requirements 10.3, 10.9, 17.5**

### Property 35: 顺序 Mission 的等待记录

*For any* 含 2～20 个任务的 sequential Mission，创建后第 i 个任务（i≥2）恰好有一条 waiting_merge 记录且指向第 i−1 个任务，第 1 个任务没有。

**Validates: Requirements 17.1**

### Property 36: 撤销请求的资格与后续重叠

*For any* MergeEntry 状态与 revert Task 集合，撤销请求被接受当且仅当条目为 merged、有 merged_revision 且没有进行中的 revert Task；*for any* 合并历史，`laterOverlaps(entry)` 恰好返回在原条目之后 merged、当前仍为 merged、且 changed_files 与原任务相交的条目及重叠文件。

**Validates: Requirements 18.3, 18.8**

### 度量与接口

### Property 37: 人工介入计数不变量

*For any* 用户操作序列（含相同 idempotency_key 的重复提交、只读查看与刷新、契约修订的创建、编辑、确认、取消与重试），以及中途的服务重启，每个终态任务持久化的人工介入次数等于该任务人工介入事件的条数，重复提交只计 1 次，只读操作不产生事件，重启后重新计算结果不变；每次被接受的修订确认恰好使 kind 为 contract_revision 的事件数加 1，修订的创建、编辑与确认前取消不改变介入计数，每个事件的 kind 属于五类之一。

**Validates: Requirements 4.7, 11.1, 11.7, 19.14**

### Property 38: 统计导出

*For any* 任务与度量集合（含 unknown 值）和合法时间区间，`stats_export` 的各项与朴素计算一致，unknown 值不参与求和、平均与中位数并单独计数，成功率分母为 0 时为 unknown；*for any* 非法参数（起点晚于终点、跨度 >366 天、无法解析、项目不属于调用身份），请求被整体拒绝且不返回部分数据。

**Validates: Requirements 11.4, 11.5, 11.6**

### Property 39: 事件游标读取与重连去重

*For any* 事件序列与游标，MCP 读取返回游标之后至多 100 条本项目事件，顺序与 Command_Center 一致，下一游标等于最后一条的 cursor；*for any* 重连时重叠的事件批次，前端合并结果中每个事件 ID 恰好出现一次且按 cursor 有序。

**Validates: Requirements 12.6, 13.5**

### 通知与访问

### Property 40: 通知身份与抑制

*For any* 事件、渠道与重复触发和重试的序列，每个（事件, 渠道）至多一个 notice_id；发送前待办已处理或任务版本已变的 Notice 被标为 suppressed 且不发送；*for any* 通知设置修改，“需要你”类事件至少保留应用内渠道开启。

**Validates: Requirements 14.2, 14.4, 14.7**

### Property 41: Telegram 过期答复被拒绝

*For any* 回调（input_id、版本）与待办状态，答复被接受当且仅当待办未处理且版本等于当前版本；被拒绝时待办与任务状态不变。

**Validates: Requirements 14.9**

### Property 42: 兑换码单次有效与来源校验

*For any* 兑换码签发、时间推进、重复兑换与凭据重置的序列，每个兑换码至多成功兑换一次，且只在签发后 60 秒内、重置之前成功；*for any* Host 与 Origin 请求头组合，请求被接受当且仅当 Host 在白名单内且 Origin 缺失或等于服务来源。

**Validates: Requirements 15.3, 15.4, 15.5, 15.7**

### Property 43: 凭据脱敏

*For any* 含访问凭据、兑换码、Cookie 值或 Bearer 值的日志、错误、事件与 CLI 输出文本，`redact()` 的输出不包含这些值的原文。

**Validates: Requirements 15.6**

### 本次决策新增

### Property 44: 格式纠正调度与路径记录

*For any* 报告有效性序列与每轮的 Session 可用性序列，`nextCorrection()` 驱动的审查满足：纠正请求总数不超过 2；原 Session 可用时纠正发往同一 Session，不可用时才发往同一 Integration 的新 Session；首份报告有效时不发送纠正；样本的 correctionPath 为 none 当且仅当未发送纠正，为 new_session_fallback 当且仅当至少一次纠正走了回退，其余为 same_session；2 次纠正后仍无效时 Review 为 invalid 且任务进入 WAITING_INPUT。

**Validates: Requirements 2.4, 2.5, 2.20**

### Property 45: 知识状态迁移保留历史且回滚还原迁移前状态

*For any* v4 知识条目集合（各种状态与已有历史）与迁移后的用户操作序列（删除、停用、验证、新建，作用于被迁移与未被迁移的条目），v5 迁移后：原为 deprecated 的条目恰好变为 retired，其他条目状态不变；每个被迁移条目的原有历史是新历史的前缀，且恰好追加一条 `from=deprecated、to=retired` 并带迁移时间的记录；迁移前备份存在且 sha256 与 migration_log 一致。按回滚方法恢复后：

- 每个被迁移条目（含迁移后被删除或停用的条目）的正文、来源、验证记录、索引行与状态，逐项等于迁移前备份中的值；
- 确认前列表恰好是迁移后变为 deleted 或 retired（非迁移写入）的被迁移条目；
- 审计事件中的恢复条目 ID 集合等于被迁移条目集合，回滚前与恢复后状态与实际一致，且事件不含任何条目正文；
- 未被迁移的条目满足 Property 26 的包含关系；
- 回滚后再执行一次普通备份恢复，被迁移条目不会因旧墓碑再次变为 deleted。

**Validates: Requirements 7.14, 7.15, 7.16, 7.17, 16.5, 16.6**

### Property 46: 已检出分支的写入判定

*For any* 即将写入的分支（原目标分支或单独分支）、与之关联的一组工作目录状态（每个含已跟踪文件的修改与删除、暂存改动、未跟踪与被忽略文件路径、HEAD 位置与 revision、进行中的 merge/rebase/cherry-pick/revert 的任意组合）与将写入的路径集合（新增、修改、删除）：

- 单个工作目录的 `checkedOutGate()` 命中 `uncommitted` 当且仅当存在已跟踪修改、删除或暂存改动（未跟踪与被忽略文件不影响此项）；命中 `path_conflict` 当且仅当存在未跟踪或被忽略路径与某个将写入路径相同或互为父子路径，且列出的路径恰好是这些冲突路径；命中 `in_progress` 当且仅当存在进行中的操作，且列出的操作类型恰好是这些操作；
- 结果为 `wait` 当且仅当至少命中一项，列出的条件恰好是全部命中项；否则 HEAD 在该分支上且等于 target_revision_at_start 时为 `write`，其余为 `rebase`；
- 整体结果为 `write` 当且仅当每个关联工作目录都为 `write`（没有关联工作目录时为 `write`），任一为 `wait` 则整体为 `wait`；
- 判定只读取状态，判定前后每个工作目录的文件、index 与进行中操作的状态逐项不变。

**Validates: Requirements 10.12, 10.14, 10.15, 10.16**

### 启动后修改契约

性质 19（应用结果）、21（渠道）、22（指挥台与 CLI 等价）、30（偏差）、32（修订后的范围重叠与排队顺序）与 37（介入计数）已扩展覆盖 R19 的相应条款；以下性质只覆盖其余条款。模型测试使用内存 SQLite 与 fake driver，操作序列由创建、编辑、确认、取消、重试停止、停写回执（及时、迟到、缺失）、时钟推进与服务重启随机组合而成。

### Property 47: 修订分流按任务状态

*For any* 任务状态（DRAFT、QUEUED、RUNNING、PAUSED、WAITING_INPUT、RECOVERING、DONE、FAILED、CANCELLED）、`stopRequested` 取值与未确认执行集合，`revisionPlan()` 的结果满足：DONE、FAILED、CANCELLED 恰好返回 `reject_terminal` 且带 `create_related_task` 建议；DRAFT 返回 `reject_draft`；RUNNING 且 `stopRequested ∈ {cancel, budget}` 返回 `reject_stopping`，其余 RUNNING 返回 `request_stop`；RECOVERING 返回 `reuse_recovery_stop`；WAITING_INPUT 且存在未确认执行返回 `wait_retry`；QUEUED、PAUSED 有活动 run 或未确认执行时按 RUNNING 的规则处理。QUEUED、PAUSED、WAITING_INPUT 均须无活动 run 且无未确认执行才返回 `apply_now`。以外壳执行时，三种拒绝结果都让任务、修订、契约字段、spec_version 与证据保持不变；`reuse_recovery_stop` 与复用已有停止请求的 `request_stop` 不新增 cancel Effect。

**Validates: Requirements 19.6, 19.11, 19.12, 19.16, 19.17**

### Property 48: 存在未确认执行时不应用修订

*For any* 操作序列，在每个使某份修订变为 applied 的事务提交时刻，该任务的 `unconfirmedRuns` 为空，且该任务工作区的 `ownership` 中没有其他写入者；修订处于 applying 期间，任务状态只取 RUNNING（带 `stopRequested = contract_revision`）、RECOVERING 或 WAITING_INPUT，工作区不被释放给新写入者，Gate 拒绝 DONE；停写确认超时后修订仍为 applying，任务为 WAITING_INPUT，只有用户“重试”且取得停写确认后才应用，迟到的停写确认不会自动应用。停止窗口内（`stop_status = requested` 且未超过时限，含“重试”后重新发出的请求）的每个取消请求都返回 409，修订、`stopRequested`、契约字段、spec_version、authorizations、任务状态、事件与介入计数不变；超时之后的取消请求被接受。

**Validates: Requirements 5.4, 19.6, 19.10, 19.16, 19.17, 19.18**

### Property 49: 未应用的修订不改变任务事实

*For any* 任务事实与只包含修订创建、编辑、确认后等待停写、超时与取消（不含成功应用）的操作序列，执行后 spec_version、契约字段、authorizations、全部证据的门禁资格（`ineligibleAt` 与 `evaluateGate` 结果）与执行前相同；pending 修订被取消后，任务状态也与取消前相同；只有 contract_revisions 行与 `contract_revision.*` 事件发生变化。

**Validates: Requirements 19.3, 19.5, 19.10**

### Property 50: 新契约只经新 Attempt 的交接包交付

*For any* 包含修订应用的操作序列，`inputs` 表与 deliver Effect 中都不出现修订内容，在旧 spec_version 下启动的 run 收不到任何在其启动后创建、且 payload spec_version 不同的 deliver Effect；修订应用后启动的每个 Attempt 都在原 worktree 中，`launchReason = contract_revision`，其交接包 `spec_version` 等于启动时任务的 spec_version，验收条件 ID 集合等于该 spec_version 的集合。

**Validates: Requirements 19.8, 19.9**

### Property 51: 应用修订保留排队顺序键

*For any* 已离开 DRAFT 的任务、任意合法 diff 与任一应用路径（RUNNING 停写确认后、RECOVERING 停写确认后、WAITING_INPUT 重试后、`apply_now` 且任务为 QUEUED、PAUSED 或 WAITING_INPUT），`applyRevision` 提交后该任务的 `queue_key` 等于应用前的值；*for any* 一组 QUEUED 任务，若被修订的任务 A 与任务 B 都不受阻、合格 Integration 集合相同且 `queue_key(A) < queue_key(B)`，则在同一次调度评估中 B 获得执行权时 A 也获得执行权（A 不排在 B 之后）；任何直接改写已有 `queue_key` 的写入都被数据库拒绝。

**Validates: Requirements 9.7, 19.20**

### Property 52: 任务进入终态时作废未确认修订

*For any* 带一份 pending 修订的任务事实与任一使任务进入 DONE、FAILED 或 CANCELLED 的事务：提交后修订为 voided，`voided_terminal_status` 等于该终态，同一事务内恰好写入一条引用该修订 ID 与终态的 `contract_revision.voided` 事件，契约字段、spec_version、authorizations 与证据门禁资格与提交前相同；该事务回滚时修订仍为 pending 且没有该事件。*For any* 之后对该修订的确认、编辑或取消请求，请求被拒绝，确认的响应带 `create_related_task` 建议，任务状态、契约字段、spec_version、证据与修订行均不变；pending 修订的存在不改变 `evaluateGate` 的结果。

**Validates: Requirements 19.3, 19.12, 19.19**

### 必需检查、ACP Agent 与任务列表

性质 1（门禁按绑定版本、已知失败与 infra 判定）、21（渠道与放宽分类）与 22（指挥台与 CLI 等价）已扩展覆盖 R1.1、R20.7、R20.18、R20.19、R20.21、R20.26、R20.28、R20.31 与新增的高风险方法；以下性质覆盖其余可做性质测试的条款。识别器、默认项、判定与提取是纯函数；确认、绑定、目标分支、Agent 添加与任务列表在内存 SQLite 上测试，试跑与连接检查用 fake 运行器代替真实进程。

### Property 53: 识别器确定且只输出合规候选

*For any* package.json 的 scripts 集合（含 `&&` 链、npm/pnpm/yarn 互相引用与循环、pre/post 脚本、写文件参数、启动命令、live 名称、调用 harness 可执行文件的命令、互为子集的测试文件参数、不支持的 shell 语法）、pyproject 文档与仓库文件列表，`detectProject` 满足：

- 同一输入两次调用的结果相同；打乱文件列表顺序或 scripts 的键顺序，结果不变；
- 每个脚本恰好出现在 candidates、excluded、skipped 之一；每个候选恰好有一个 use 且 use ∈ covers，恰好有一个来源标签，解析后命令非空；
- 没有候选包含 write 类片段；名称或命令命中 live 规则的脚本都在 excluded 中并带原因；
- 每个以 covered 跳过的脚本，其 coveredBy 指向一个候选，且按 15.1 的覆盖关系被该候选覆盖；
- `warnings` 含 `no_test_check` 当且仅当补充默认项后没有候选的 covers 含 test；
- 清单内容相同的两个 revision 得到相同的清单摘要，监视器不为后者产生更新提议。

**Validates: Requirements 20.1, 20.2, 20.3, 20.6, 20.11, 20.16**

### Property 54: 已排除与已跳过的脚本不会未经纳入就成为必需检查

*For any* 识别结果、试跑结果集合与 `checks_confirm` 请求序列，每个提交后的 required 检查项都满足：其 key 属于识别出的候选、技术栈默认或“你添加的”项，或者属于 excluded 且该请求对它带 `include: true`；skipped 中的 key 不会作为 required 项出现（同样的命令只能以新的“你添加的” key 加入）；每个 required 项都有 resolved_command 与超时一致的有效试跑，结果为 pass，或者为提取完整的 baseline_fail 且请求选择了记为已知失败；required 项数为 0 的请求被拒绝，集合与版本不变。

**Validates: Requirements 20.2, 20.3, 20.7, 20.9, 20.12, 20.17**

### Property 55: 技术栈默认检查只在工具已配置且用途未覆盖时补充

*For any* 仓库文件集合、清单内容与项目候选集合，`stackDefaults` 的结果等于朴素模型：对 15.2 表中的每一行，当且仅当该行的配置判定成立、且没有候选的 covers 包含该行用途时，结果含该行命令；配置判定不成立的工具从不出现在默认项中。

**Validates: Requirements 20.4, 20.5**

### Property 56: 任务绑定的检查集合版本不变

*For any* 交错执行的检查集合确认（含空差异、添加、删除与放宽）、任务授权（确认并启动、按默认启动）、契约修订（R19 的各条应用路径与修订后重新确认）、Merge_Queue 重放验证与服务重启组成的序列：

- 每次差异非空的确认使项目版本恰好加 1，空差异不改变版本，已有版本的检查项逐行不变；
- 每个任务的 `check_set_version` 等于其授权事务提交时项目的当前版本，之后在任何操作下都不变，直接改写被数据库拒绝；
- 对该任务调用 `evaluateGate` 时使用的必需检查集合等于绑定版本中 required = 1 的项，之后的版本变更不改变判定结果；
- 每个完成验证的 MergeEntry 记录的版本等于其进入 verifying 时项目的当前版本。

**Validates: Requirements 1.1, 19.7, 20.13, 20.14, 20.15**

### Property 57: 已知失败判定

*For any* 检查项的基线失败标识集合（或 null）与运行结果（失败类别、退出码、错误、清理状态、提取完整性与失败标识集合），失败类别为 infra 时 `checkVerdict` 的 kind 恒为 `infra` 且不通过，与其余字段无关；失败类别为 null 时，`checkVerdict` 判定通过当且仅当运行干净成功，或者基线集合非 null、运行无错误且已清理、提取完整、失败标识非空且是基线集合的子集；提取不完整时，任何基线集合下都判为不通过；基线非 null、提取完整且不通过时，newIds 恰好等于失败标识减去基线集合。试跑分类同样满足：结果为 infra 的试跑从不得到 baseline_fail，也不能作为确认时的有效试跑。

**Validates: Requirements 1.1, 20.9, 20.25**

### Property 58: 失败标识提取往返

*For any* 生成的测试结果树（嵌套的测试名称、所在文件、通过、失败与跳过；名称含空格、引号、`#`、`>` 与非 ASCII 字符）与 lint 问题集合（规则、文件、行号、级别），用测试打印器分别渲染为 TAP（含 Node 的 `failureType` 字段）、junit XML、pytest 摘要、eslint stylish 与 ruff 输出后，`extractFailures` 报告完整，且标识集合等于失败叶子测试或 error 级问题的集合；输出中的绝对路径前缀换成任意运行目录时结果相同；删除汇总行或截断输出后报告不完整。

**Validates: Requirements 20.9**

### Property 59: 存在活动 MergeEntry 时拒绝修改目标分支

*For any* 项目的 MergeEntry 状态集合与 `target_branch_set` 请求（与入队请求任意交错），请求被接受当且仅当提交时状态属于 queued、rebasing、verifying、merging、waiting_clean_worktree、signing_wait、message_wait 或 pushing 的条目数为 0；被拒绝时 `projects.target_branch` 不变，返回的数量等于这些条目数；被接受时恰好写入一条带新旧分支名的 `target_branch.changed` 事件，已有 MergeEntry 的 `target_branch` 都不变。

**Validates: Requirements 20.21, 20.22, 25.33**

### Property 60: 添加 Agent 不持久化凭据值

*For any* `integrations_add` 请求（argv 中可能嵌入任一类别的凭据样本，变量名可能非法或含 `=`）与服务进程环境中所列变量的任意值，处理后数据库文件、`state/` 下的文件、事件与 API 响应中都不出现任何变量值或凭据样本的原文；含凭据样本或非法变量名的请求被整次拒绝且 integrations 不变；被接受的请求只持久化 argv、名称、角色、变量名与 setup 状态。

**Validates: Requirements 21.1, 21.2**

### Property 61: 任务列表只读且限于调用方项目

*For any* 多项目数据集、调用身份（项目集合与可选的 taskIds）与 `tasks_list` 参数序列，返回的每一行都属于请求的项目并在调用身份的可见范围内，请求的项目不属于调用身份时被拒绝；按游标翻完一个项目的全部页，各页的并集恰好是该项目对调用身份可见的全部任务（含 DRAFT 与终态任务）且没有重复；任意调用前后，全部表的内容逐行一致。

**Validates: Requirements 22.1, 22.9**

### Property 62: 任务列表的搜索、筛选与分组与朴素模型一致

*For any* 任务集合（标题与契约文本含中文，查询含 1～2 个码点的短查询与 `"`、`*`、`%`、`_`、`\` 等特殊字符）、MergeEntry 与“需要你”事项、证据清除标记、时区与查询参数，翻完全部页后 `tasks_list` 返回的行等于朴素模型：标题或契约文本包含查询文本（ASCII 不区分大小写）、且满足第 17 节筛选谓词的任务，按 `(statusChangedAt, id)` 降序排列；存在 reverted MergeEntry 的行 `reverted = true`；`localDate` 等于 statusChangedAt 在该时区的本地日期；`evidencePurged` 为真当且仅当该任务存在带 purgedAt 的证据。

**Validates: Requirements 22.2, 22.3, 22.4, 22.10**

### 断网检查、依赖缓存与授权前置条件

以下性质覆盖 O-16 与 O-17 的决定。沙箱配置、依赖查找、构建命令与 `checkSetGate` 是纯函数；构建作业、提议、开关与授权在内存 SQLite 上测试，进程启动用记录 argv 的 fake 启动器代替。OS 是否真的按配置断网与限制写入不在性质测试范围内，见 Testing Strategy 的 macOS 实测。

### Property 63: 检查运行没有网络

*For any* 检查请求（试跑、任务 CheckRun、Merge_Queue 重跑；stage、git 元数据与临时目录路径含空格、引号、反斜杠、括号与非 ASCII 字符；任意解析后命令与环境变量；任意平台与自检结果），fake 启动器记录的每一次检查命令启动都满足：argv 以 `/usr/bin/sandbox-exec -p <profile>` 开头，profile 等于 `checkProfile` 的输出；`parseProfile(profile)` 得到的网络规则为“全部拒绝，只允许 localhost”，可写路径集合恰好是本次 stage、`.git/worktrees/<id>`、临时目录与 `/dev/null`，与输入路径逐字相等，且不含依赖缓存根目录。平台不是 macOS 或自检失败时，启动次数为 0，结果为 infra `sandbox_unavailable`。

**Validates: Requirements 20.23**

### Property 64: 缓存缺失不触发联网安装

*For any* `dependency_caches` 状态、stage 文件集合（含或不含 package-lock.json、uv.lock、pnpm-lock.yaml、yarn.lock 与依赖声明）、目标分支上 lockfile 哈希的变化序列，以及与 `deps_cache_build` 确认、服务重启交错的检查请求序列：

- `resolveDependencyCache` 返回 ready 当且仅当每个存在的受支持 lockfile 都有哈希一致、state 为 ready 的行；
- 结果不是 ready 或 none 时不启动检查命令，记 infra 与原因，`dependency_cache_missing` 带 lockfile 哈希；这类试跑不会得到 baseline_fail，这类 CheckRun 不开始修复轮次；
- 检查路径与清单监视从不启动安装命令（npm、pnpm、yarn、uv、pip）或使用 `buildProfile`；`buildProfile` 的启动次数恰好等于经本地渠道确认并进入 building 的构建数；
- lockfile 哈希变化只产生 proposed 行、`dependency_cache.proposed` 事件与 Notice。

**Validates: Requirements 20.24, 20.25, 20.28, 20.29**

### Property 65: 依赖缓存构建只写缓存目录

*For any* 项目缓存根目录路径（含特殊字符）、生态与开关值，`parseProfile(buildProfile(root))` 得到的可写路径集合恰好是 root 与 `/dev/null`，且与开关值无关；`buildCommand` 的输出只取 15.6 表中的命令；构建环境中的 HOME、TMPDIR、下载缓存与 venv 路径都在 root 之内，服务进程环境中的其他变量都不出现在构建环境中。

**Validates: Requirements 20.27, 20.34**

### Property 66: 依赖安装脚本开关默认关闭，只经本地渠道开启

*For any* `deps_scripts_set` 请求序列（任意 identity、via 与 allowed 值），以及与之交错的构建确认：新项目与 v6 迁移后的已有项目开关为关闭；开关由关变开当且仅当请求的 allowed 为 true，且来自 identity=user、via ∈ {command_center, cli}；其他来源的开启请求被拒绝、写 `permission.denied`，开关不变；allowed 为 false 的请求在任意渠道都使开关为关闭；每次实际改变恰好写一条带操作者、渠道与新旧值的 `dependency_scripts.changed`，值不变时不写事件；每个构建的 `scripts_allowed` 等于其确认时的开关值，npm 命令含 `--ignore-scripts`、uv 命令含 `--no-build` 当且仅当 `scripts_allowed = 0`。

**Validates: Requirements 20.30, 20.31, 20.33**

### Property 67: 未确认的检查集合阻止授权

*For any* 项目状态（没有版本或有若干版本；检查集合提议为 open、applied、superseded、dismissed 的任意组合）、DRAFT 草稿，以及交错执行的本地授权请求（确认并启动、按默认启动、`tasks_start`）、清单监视写入的提议、`checks_confirm` 与 `checks_proposal_dismiss`：授权被接受当且仅当提交时项目有版本且没有 open 提议，被接受的任务绑定当时的版本；被拒绝时返回 409 `check_set_unconfirmed` 与对应的 reason，任务保持 DRAFT，decisions、authorizations、`check_set_version`、ownership、launch Effect 与 worktree 都不存在，Router 不调度该任务。对同一状态，`startAvailability(draft, checkSetGate(project))` 在 gate 不满足时两个按钮都不可用，原因含该 reason 并带检查设置链接；按钮可用性中的检查集合部分与服务端是否拒绝一致。

**Validates: Requirements 6.10, 20.14, 20.35, 20.36**

### 多项目、导入向导与提交推送

性质 21、22 扩展覆盖本节新增的本地渠道方法（`project_remove`、`import_setup_confirm`、`wizard_agents_confirm`、`projects_add`、`git_settings_set`、`commit_message_set`、`commit_message_resolve`、`merge_push_retry`、`prefs_set`）；只接受 Command_Center 的 `repo_pick_folder` 与 `repo_scan_recent` 由性质 84、89 覆盖；性质 23、27 覆盖导入知识（R24.15）；性质 24 覆盖移除项目中的清除部分；性质 59 已扩展到 signing_wait、message_wait 与 pushing（R25.33）；性质 32 的调度不变量由性质 69 推广到多项目。git 行为用内存提交图模型（提交对象、本地 ref、远程 ref）代替真实仓库，钩子、签名、获取与推送进程用记录 argv 与环境的 fake 启动器代替。

### Property 68: 切换项目不跨 project_id 泄漏

*For any* 多项目数据集（任务、知识、证据、事件、讨论、项目规则）、MCP 调用身份与任意 `project_select` 序列：每次上下文组装与交接包引用的每条记录的 project_id 等于任务的 project_id；每个 MCP 调用身份恰好解析为一个 project_id，跨项目读取被拒绝；切换序列前后，组装结果与全部任务、Attempt、MergeEntry、作业的状态逐项相同，`project_select` 只改变 `ui_prefs`。

**Validates: Requirements 23.2, 23.6, 23.9, 23.10**

### Property 69: 跨项目共享槽位调度

*For any* 项目集合（max_parallel、lifecycle、repo_status）、Integration 槽位与跨项目运行数，以及 QUEUED 任务（queue_key、scope_paths、阻塞记录），`Scheduler.plan` 的派工集合等于朴素模型：按 `(queue_key, id)` 跨项目遍历，Integration 有空闲槽位、项目运行数未达 max_parallel、只与同项目持有者比较重叠、跳过不可用与非 active 项目。派工后每个 Integration 的运行数不超过 maxConcurrency，每个项目的运行数不超过其 max_parallel；路径相同但项目不同的任务之间从不写 blocked_by。

**Validates: Requirements 23.4, 23.5, 23.16, 9.1, 9.2**

### Property 70: “需要你”汇总、切换器计数与上次项目

*For any* 多项目任务与 MergeEntry 集合，`needs_you_list` 等于对每个 active 项目分别应用 `needsYou` 所得事项的并集，每项的 projectId 与 projectName 等于所属项目，对应 Notice 的摘要以该项目名开头；`projects_list` 中每个项目的进行中数与“需要你”数等于第 17 节谓词在该项目上的计数。*For any* 偏好值与项目集合，`initialProject` 返回上次选择且仍为 active 的项目，否则返回添加时间最早的 active 项目，没有 active 项目时返回向导。

**Validates: Requirements 23.1, 23.7, 23.11**

### Property 71: 移除项目的前置条件与范围

*For any* 多项目状态与 `project_remove` 请求（任意 identity 与 via）：请求被接受当且仅当来自本地最高权限渠道，且提交时该项目的非终态任务数与活动 MergeEntry 数（含 signing_wait、message_wait、pushing 与 push_failed）都为 0；被拒绝时全部表不变并返回两个计数；被接受后其他项目的行逐行不变，该项目的 MCP 凭据不再能解析；fake 启动器记录的仓库命令全部只读（没有 worktree remove、branch -d、update-ref 或 config 写入）；预览列出的 worktree 与分支恰好是 Baton 为该项目创建且仍存在的那些。

**Validates: Requirements 23.12, 23.13, 23.14, 23.15**

### Property 72: 导入向导可恢复

*For any* 向导操作序列（提交路径、确认、跳过、回看、重复相同 idempotency_key、乱序的 `from`）与在任意两步之间注入的服务重启：step 只按 setup → agents → knowledge → done 前进；重启后显示的步骤与已确认设置等于最后一次提交的事务中的值；同一步的确认只生效一次（目标分支事件、构建确认、试跑作业与 Integration 注册各至多一个）；重启时处于 running 的作业，只读作业继续运行，其余变为 interrupted 并带重试操作，其他作业与已确认设置不变。

**Validates: Requirements 24.2, 24.10, 24.11, 24.17, 24.18, 24.19**

### Property 73: Agent 发现与认证沿用

已启用项目的舰队页独立于导入向导步骤。仅向获准的本机指挥台返回预置命令的发现结果，按服务搜索路径判断文件是否可执行，发现时不运行命令。原生接入由服务重新核对用户选中的工具，禁止覆盖已有注册或靠发现结果取得角色。Antigravity 通过既有 ACP 接入流程确认命令、角色和用量。向导的版本探测与角色认证另行执行。

*For any* PATH 目录序列与文件状态（存在、不可执行、符号链接、多个同名文件）以及版本探测输出（含超时与没有版本号），`discoverHarnesses` 对每个 harness 返回 PATH 顺序中第一个可执行文件，版本等于输出中第一个合法版本号，否则为“未知”；*for any* 已有能力观测，认证被沿用当且仅当 harness、版本、二进制哈希与执行环境指纹都与最新 verified 观测相同，否则该角色为待验证且 Router 不派单。

**Validates: Requirements 24.12, 24.13, 3.3**

### Property 74: 提交消息遵循规则

*For any* 任务事实（中英文与超长标题、changed_files、检查结果、有无审查、revert）与规则集合（无规则、commitlint 的 header-max-length、subject-case、type-enum、最近提交写法）：没有规则时摘要行符合 Conventional Commits、以小写开头且不超过 72 个码点；有可解析的 commitlint 规则时摘要满足其中每一条，无法满足时结果带“需要编辑提交消息”；trailer 恰好含 Baton-Task 与 Baton-Agent，Reviewed-by 出现当且仅当存在审查记录，没有审查时正文写明原因；revert 消息引用被撤销的压缩提交哈希。

**Validates: Requirements 25.8, 25.9, 25.10, 24.16**

### Property 75: 提交消息往返与编辑保留

*For any* 合法提交消息结构（摘要、含冒号与空行的多段正文、trailer），`parseCommitMessage(printCommitMessage(m))` 等于 m；*for any* 用户编辑过的消息与两组 Candidate 事实，`finalMessage` 保留编辑后的摘要行与非 Baton 生成的文字，Baton 生成的正文行与 trailer 等于最终 Candidate 的事实；没有编辑时，最终消息等于按最终事实重新生成的消息。

**Validates: Requirements 25.11, 25.12, 25.13**

### Property 76: 每个合并的任务恰好一个提交

*For any* 合并队列操作序列（重放、冲突、检查失败、签名等待与解锁、commit-msg 失败与编辑提交说明、推送成功、非快进拒绝、认证或网络失败、重试推送、撤销合并、服务重启）在提交图模型上的执行：每个 merged 或 reverted 条目的 merged_revision 等于 squash_revision，只有一个父提交且为 target_revision_at_start，tree 等于该条目通过验证的 Candidate 的 tree；每增加一个 merged 条目，目标分支（本地与远程）恰好增加这一个提交；被丢弃的压缩提交与 Agent 在 worktree 中创建的提交都不能从目标分支的本地或远程 ref 到达。

**Validates: Requirements 25.1, 25.6, 25.7, 25.25, 25.30**

### Property 77: 作者与提交者不是 Agent

*For any* Agent 在 worktree 中创建的提交（任意作者）、服务环境中的 `GIT_AUTHOR_*` 与 `GIT_COMMITTER_*` 值，以及仓库生效的 user.name 与 user.email（含缺失）：Baton 创建的每个提交的作者与提交者都等于创建前读取的 user.name 与 user.email；`commitEnv` 的输出不含来自服务环境的 `GIT_*` 变量；身份任一项缺失时不创建提交，`startAvailability` 带 `git_identity_missing`。

**Validates: Requirements 25.7, 25.14**

### Property 78: 只快进推送，远程 ref 只前进

*For any* 推送请求，`pushArgv` 的输出不含 `--force`、`-f`、`--force-with-lease`、`--mirror`、`--delete` 与 `--no-verify`，refspec 不以 `+` 开头且目标恰为 `refs/heads/<target_branch>`；*for any* 操作序列，模型中远程目标 ref 的每次变化，新值都是旧值的后代；非快进拒绝之后，该压缩提交不会写入本地目标分支，条目回到 rebasing。

**Validates: Requirements 25.23, 25.25, 25.27**

### Property 79: 本地目标分支不需要改写

*For any* 本地与远程目标 ref 的初始关系（相等、本地落后、本地有 Merge_Queue 提交、本地有用户提交、分叉）与推送结果序列：`pushPlan` 的结果等于 20.4 的表；Baton 对本地目标 ref 的每次写入都把它移到当前值的后代，唯一例外是 DD-11 第 3 步撤回自己刚写入的值；push_failed 期间，本地目标分支等于本地起点加上一串由 Merge_Queue 创建的线性后代；没有任何路径生成把本地或远程 ref 移到非后代的命令。

**Validates: Requirements 25.21, 25.22, 25.24, 25.26, 25.27, 25.29**

### Property 80: 要求签名时不产生未签名提交

*For any* 签名配置（commit.gpgsign、require_signing、gpg.format、有无 user.signingkey）与 agent 状态序列（已解锁、未解锁、没有密钥、签名程序超时）：签名要求开启时，每个被推送或写入本地目标 ref 的压缩提交都含 `gpgsig` 头；签名失败的条目停在 signing_wait，期间没有推送与本地写入；签名调用的 argv 含 `-S`，环境不含 `GPG_TTY` 与 `DISPLAY`，openpgp 调用经包装脚本带 `--pinentry-mode error`，ssh 调用带 `SSH_ASKPASS_REQUIRE=never`；签名要求关闭时 signature_status 为 unsigned。

**Validates: Requirements 25.15, 25.16, 25.17, 25.18, 25.19, 25.20**

### Property 81: 推送与签名不留下凭据

*For any* 含凭据的远程 URL（`https://user:token@host/…`）、出现在 git 或签名程序 stderr 中的凭据样本，以及服务环境中的口令类变量：处理后数据库、`state/` 下的文件、事件、push_error、Notice 与 API 响应中都不出现这些原文；fake 启动器记录的子进程参数中没有口令。

**Validates: Requirements 24.4, 25.16, 25.23**

### Property 82: 钩子从不被跳过

*For any* 提交创建路径（候选、重放、revert、压缩）、钩子集合（无钩子、只有 pre-commit、修改文件的 pre-commit、失败的 commit-msg、超时）与推送：每次创建提交之前，fake 启动器都先记录 pre-commit 与 commit-msg 的 `git hook run`，`core.hooksPath` 等于从主工作目录解析出的绝对路径；任何 argv 都不含 `--no-verify`、`-n` 或 `core.hooksPath=/dev/null`；任一钩子失败时对应的候选提交或压缩提交不被创建；候选冻结时 pre-commit 失败则“提交钩子”CheckRun 不通过；候选冻结时钩子改了文件，则候选提交的 tree 等于钩子运行后的 tree，`hookModifiedFiles` 恰好是差异路径；压缩提交的 pre-commit 失败或改了文件时条目为 failed，目标分支不变。commit-msg 失败的去向由性质 83 规定。

**Validates: Requirements 25.2, 25.3, 25.4, 25.5**

### Property 83: commit-msg 失败只交给用户编辑提交说明

*For any* 提交创建阶段（freeze、replay、squash）、钩子结果序列（pre-commit 通过或失败、commit-msg 失败或超时、编辑后重跑的 commit-msg 通过或失败）与编辑序列（任意文本、重复的 idempotencyKey、已不在等待中的 ref），在提交图模型与 fake driver 上执行：commit-msg 失败时，该阶段的提交不被创建，不写不通过的 `commit_hooks` CheckRun，修复轮次不变，fake driver 没有收到含钩子输出的输入，本地与远程目标 ref 都不变；freeze 阶段任务为 WAITING_INPUT 且带 `commitMessageWait`，replay 与 squash 阶段 MergeEntry 为 message_wait 且 `message_wait_stage` 等于该阶段；每次 `commit_message_resolve` 恰好重跑一次 commit-msg 且不重跑 pre-commit；提交被创建当且仅当最近一次重跑通过，此时提交消息等于保存的文本（squash 阶段逐字相等），等待记录被清除，freeze 回到冻结后的原阶段、replay 进入 verifying、squash 继续签名；重跑未通过时原消息与等待记录保留，只有钩子输出被替换；相同 idempotencyKey 只生效一次。

**Validates: Requirements 25.3, 25.5, 25.34, 25.35, 25.36**

### Property 84: 系统文件夹选择框只应 Command_Center 会话打开

*For any* 调用身份、via（command_center、cli、mcp、agent、telegram）、平台与 osascript 的结果（退出码、stdout、stderr、是否超时）：fake 启动器启动 osascript 当且仅当 identity = user、via = command_center 且平台为 darwin，其余请求返回 `channel_not_allowed`（写 `permission.denied`）或 `picker_unavailable` 且不启动进程；启动时 argv 等于 `pickerArgv()` 的常量，与请求参数无关；`classifyPickerResult` 对含 `(-128)` 的非 0 退出返回 cancelled，对超时返回 timeout 且进程组已被回收；cancelled、timeout 与 failed 都不改变向导状态、不创建项目行；picked 时返回的 root 等于对所选路径运行 `--show-toplevel` 的结果，`relocated` 为真当且仅当 root 不等于所选路径的 realpath。

**Validates: Requirements 24.20, 24.21, 24.22, 24.23, 24.24**

### Property 85: 扫描只读取 Git 元数据

*For any* 生成的文件系统树（普通文件、目录、指向树内外的符号链接、`.git` 目录、`.git` 文件、隐藏目录、`node_modules`、`vendor`、`~/Library`、`~/Downloads`、不可读目录）：`scanRecent` 经注入的 fs 记录的调用只有 `opendir`/`readdir`、`lstat`、`stat`、`realpath` 与对某个候选 `<root>/.git/HEAD` 的读取，每次读取不超过 256 字节；没有对其他任何文件的 open 或 read，没有子进程；没有任何调用的路径经过符号链接；每个结果的活动时间等于 `.git/logs/HEAD` 与 `.git/index` 中存在者的较晚 mtime，两者都不存在时等于 `.git` 的 mtime。

**Validates: Requirements 24.27, 24.29**

### Property 86: 扫描不越过界限

*For any* 文件系统树、根目录存在与权限组合（含 EPERM 的根目录）与注入时钟（每次 fs 调用耗时任意）：列出的目录数不超过 2000；扫描在时钟超过 3 秒后不再发起新的 fs 调用；每个被列出的目录相对其根目录的深度不超过 3（`~` 下不超过 1），不在被剪枝的目录之下，也不在含 `.git` 的目录之下；达到任一界限时 `limitHit` 非空且结果是不设界限时结果的子集，未达界限时 `limitHit` 为空；EPERM 的根目录恰好出现在 `skippedRoots` 中；未达界限时，其余根目录下找到的仓库与去掉该根目录后扫描的结果相同。

**Validates: Requirements 24.26, 24.27, 24.28, 24.34**

### Property 87: 最近仓库的去重与排序确定

*For any* 候选集合（含 realpath 相同的重复项与相同的活动时间）以及 readdir 返回顺序与根目录列出顺序的任意置换：`rankRecent` 的输出等于朴素模型（按 realpath 去重保留较晚的一项，按活动时间降序、realpath 码点升序排序，取前 8 项），并且在所有置换下逐项相同；输出长度等于 min(8, 去重后的数量)，没有两项的 realpath 相同。

**Validates: Requirements 24.30**

### Property 88: 已导入的仓库不能再次导入

*For any* 项目集合（lifecycle 含 removed）与扫描结果：一项标为 imported 当且仅当 `realpath(<root>/.git)` 等于某个 lifecycle ≠ removed 项目的 `git_common_dir`；imported 的项没有导入操作；以 imported 项的根目录或该仓库任一 worktree 路径调用 `projects_add` 时返回 409 `already_added` 与已有 projectId，`projects` 与 `import_wizards` 都不变；未标 imported 的项调用 `projects_add` 的结果与粘贴同一路径相同。

**Validates: Requirements 24.31, 24.35, 24.7**

### Property 89: 扫描结果不持久化、不交给 Agent

*For any* 操作序列（扫描、重新扫描、选择一项、会话结束、服务重启）与来自 cli、mcp、agent、telegram 的 `repo_scan_recent` 调用：非 command_center 的调用返回 403 且没有 fs 调用；扫描出的路径、分支名与时间，除用户实际添加的那个项目的 `repo_path` 外，不出现在数据库文件、`state/` 下的文件、事件、feed、Notice、日志、MCP 工具结果、上下文组装与交接包中；会话结束或重启后该会话的缓存为空。

**Validates: Requirements 24.32, 24.25**

### Property 90: HEAD 解析往返

*For any* 通过 `git check-ref-format --branch` 规则的分支名 b 与任意 40 或 64 位十六进制 oid h：`parseHeadRef(formatHeadRef({ branch: b }))` 等于 `{ branch: b }`，`parseHeadRef(formatHeadRef({ detached: h }))` 等于 `{ detached: h }`；*for any* 其他字节串（含超过 256 字节、`ref: refs/remotes/…`、非法分支名），结果为 unknown 且不抛异常。

**Validates: Requirements 24.29, 24.30**

### 协调者起草与讨论

harness 用 fake 启动器代替：按生成的脚本输出 stream-json 事件、挂起、忽略 SIGTERM 或派生子进程；时钟可注入。

### Property 91: 用户确认的字段不被覆盖

*For any* 草稿（各字段来源任意）与任意讨论轮次输出序列（含修改、删除与相同值的字段，以及 invalid 输出），`mergeRound` 执行后，每个来源为 user 或 imported 的字段与背景要点条目在没有对应 `suggestion_accept` Decision 时等于该轮开始前的值且来源不变；输出与原值不同的这类字段恰好产生一个 Suggestion；来源为 coordinator 或 default 且被修改的字段来源变为 coordinator；推送合并（R6.7c）同样满足本性质；invalid 输出不改变任何字段。

**Validates: Requirements 6.7c, 26.3, 26.20, 26.21, 26.22, 26.33**

### Property 92: 上下文大小与讨论记录长度无关

*For any* 讨论记录（任意条数、任意长度与字符的消息）、Decisions、Assumptions、契约字段与 git 输出，`buildRoundContext` 的结果只含 21.3 所列各段（不含任何会话内容与完整记录正文），讨论消息恰为最近 min(N, 总数) 条且顺序不变，总字节数不超过 `CONTEXT_MAX_BYTES`；在记录前部追加任意多条旧消息不改变结果。

**Validates: Requirements 26.17, 26.18, 26.19**

### Property 104: 会话续接失败不丢信息

*For any* 草稿与讨论轮次序列，以及在任意轮次注入的续接失败（会话不存在、超出 60% 窗口、版本或指纹变化、续接调用报错），每轮结束后的契约字段、背景要点、Decision、Assumption 与已否决方案，只取决于该轮输入与数据库中的完整记录，与该轮走续接还是重建无关（对同一份模型输出，两条路径的 `mergeRound` 结果相同）；重建上下文包含当时全部背景要点与 Decision；`canResume` 为假时不发生续接调用；任务离开 DRAFT 后不再续接。

**Validates: Requirements 26.17, 26.19, 26.31, 26.33**

### Property 93: 思考摘要不是证据，也不进入 Agent 输入

*For any* 含思考摘要事件的运行记录与任意任务状态，Gate 判定、契约字段的来源与引用、`buildRoundContext`、交接包与 ContextSnapshot 的输出都与删除全部思考摘要后的输出逐项相同，且其中不出现任何思考摘要的文本。

**Validates: Requirements 26.15, 26.16**

### Property 94: 预算执行总会结束

*For any* fake harness 行为（正常结束、超过回合上限、永久挂起、忽略 SIGTERM、派生孙进程、输出部分事件后挂起）与墙钟上限，运行在注入时钟到达上限加 SIGKILL 宽限之前结束；结束时进程组内没有存活进程，否则状态为 kill_failed 且该 harness 的 Coordinator 角色为待验证；草稿结果等于 `pickResult` 的规则：最后一份通过校验的输出，没有时为用户原句与“协调者未在预算内完成整理”；同一草稿不会同时有两个 running 轮次。

**Validates: Requirements 26.5, 26.6, 26.7, 26.9, 26.28**

### Property 95: 方案条目提取是确定的

*For any* markdown 字节序列（含 fenced code block、重复标题、CRLF 与非 ASCII 文本），`extractPlanItems` 对同一输入的两次调用结果逐项相同；把 LF 换成 CRLF 不改变结果；代码块内的行不产生条目；每个文件内的 ref 互不相同。

**Validates: Requirements 27.3**

### Property 96: 每个条目恰为已映射或未覆盖

*For any* 提取出的条目集合与任意 Mission 提议（含未知引用、空验收条件与任意编辑序列），`checkMission` 的 `mapped` 与 `uncovered` 互不相交且并集等于全部条目；未知引用不出现在 `mapped` 中；`planProgress` 给出的“未覆盖”集合与 `uncovered` 相同。

**Validates: Requirements 27.5, 27.6, 27.19**

### Property 97: 已确认的 Mission 没有环

*For any* 任务依赖图，`checkMission` 报告环当且仅当图中存在环；`mission_confirm` 成功时依赖图无环、任务数 ≤ 20，且每条线性链的顺序满足全部依赖（任一依赖的前序任务在链中位置更靠前）；存在环时确认返回 409 且不写任何行。

**Validates: Requirements 27.7, 27.10, 27.12**

### Property 98: 方案文件不被写入

*For any* 导入、提议、编辑、确认、更新检测与应用更新的操作序列（含失败与重复请求），每个方案文件在操作后的字节内容与 mtime 都与操作前相同；哈希不同时，在应用更新提议之前任务、契约字段与记录的 `content_hash` 都不变。

**Validates: Requirements 27.14, 27.15, 27.17**

### Property 99: 创建检查点不改变 HEAD、分支与 index

*For any* 临时仓库状态（已暂存、未暂存、未跟踪、被忽略与已跟踪但匹配忽略规则的文件，分离 HEAD，多个 worktree）以及在任意一步注入的 git 失败，`checkpointCapture` 之后 HEAD、全部 `refs/heads/`、worktree 与主仓库 index 的字节内容、worktree 文件都与之前相同，唯一新增的 ref 是 `refs/baton/checkpoints/<task_id>/<n>`；成功时该提交的 tree 恰含全部未被忽略的文件，失败时没有新 ref 且行为 missing。

**Validates: Requirements 28.1, 28.2, 28.3**

### Property 100: 回滚可以撤销

*For any* worktree 状态 S、检查点 c = capture(S)、之后的任意改动得到 S′，`checkpoint_rollback(c)` 之后未被忽略的文件等于 S、被忽略文件等于 S′ 中的被忽略文件；再回滚到本次生成的 pre_rollback 检查点后，worktree 等于 S′；两次回滚 HEAD 与分支都不变。

**Validates: Requirements 28.6, 28.11**

### Property 101: 检查点 ref 不被推送

*For any* 检查点、Candidate、压缩提交、合并与推送到本地 bare 远程的操作序列，远程不含 `refs/baton/` 下的 ref，任何检查点提交都不是 Candidate 或 merged_revision 的祖先；删除全部检查点后 Gate 的判定逐项相同。

**Validates: Requirements 28.12, 28.14**

### Property 102: 推送的方案只产生草稿

*For any* `baton_propose_task` 调用序列（任意 via 与身份、任意内容，包括要求启动、答复问题或修改已有任务的文字），调用后每张新草稿都处于 DRAFT，没有授权快照、worktree 或 Agent 进程；已有任务的状态、契约字段与 Decision 不变；没有 OpenQuestion 因该调用变为 answered；执行 Agent 与 Coordinator 凭据的调用全部被拒绝。

**Validates: Requirements 6.3, 6.7a, 6.12, 6.13**

### Property 103: 会话选取只读且不外传

*For any* 本机会话目录内容与 `draft_session_list`、`draft_session_read` 调用序列，会话目录中每个文件的内容哈希与 mtime 在调用前后相同；命中凭据模式的片段不出现在 ImportedDiscussion、契约字段、事件与日志中；任何交接包与 Agent 启动上下文都不含会话原文。

**Validates: Requirements 6.7, 6.7b**

### Property 105: 讨论会话不产生可交付的写入

*For any* 讨论会话在临时工作区中的任意文件写入、提交与 ref 操作序列，以及之后任意的启动、取消、合并操作：每个 Candidate、合并内容、MergeEntry 与 Gate 证据都不引用 `state/scratch/` 下的路径或其提交；项目仓库中由 Baton 创建的分支与 `refs/baton/checkpoints/` 不因讨论会话而增加；任务离开 DRAFT 后临时工作区被删除。

**Validates: Requirements 6.3, 30.3, 30.11, 30.12**

### Property 106: 讨论身份不能越权

*For any* 以 discussion 身份发起的请求（任意工具或服务方法、任意参数，含伪造的 projectId、taskId 与 draftRef），只有第 24.2 节所列的查询与带本草稿编号的 `baton_propose_task` 成功；其余请求被拒绝，任务状态、契约字段、授权快照、OpenQuestion、知识状态与其他任务都不变，且每次拒绝写入一条拒绝事件。

**Validates: Requirements 30.6, 30.7, 6.12, 6.13**

### Property 107: 启动前讨论会话已停止

*For any* 讨论会话状态（无、running、stopping、停止超时、进程忽略 SIGTERM 或派生孙进程）与“确认并启动”“按默认启动”“取消”的调用时序，任务进入 QUEUED 或 CANCELLED 当且仅当该草稿的讨论会话已取得停止确认；未确认时任务保持 DRAFT 且没有授权快照；进入 QUEUED 后 discussion 凭据已吊销、不再发生续接调用。

**Validates: Requirements 30.10, 30.11, 26.31**

### Property 108: 执行与审查上下文不含讨论记录

*For any* 讨论记录、命令输出与临时工作区内容（包括含指令、凭据样式与审查倾向的文字），执行 Agent 的启动上下文、交接包、ContextSnapshot 与审查者上下文都不包含它们的任何片段；这些上下文中来自讨论的内容只来自契约字段、背景要点与 `rejected_alternative` Decision。

**Validates: Requirements 30.14, 26.33, 2.1**

### Property 109: 菜单数字与指挥台一致

*For any* 项目集合、任务与“需要你”事项的状态序列，`GET /menubar/status` 返回的 `needsYou` 与 `activeRuns` 等于同一时刻 `needs_you_list` 的条目数与全部项目活动执行数；`menuModel` 对任意 status 恰好产生 R31.8 所列的菜单项，且“启动服务”与“停止服务”恰好出现一个。

**Validates: Requirements 31.8, 31.9**

### Property 110: 有活动执行时不会被直接停止

*For any* `activeRuns ≥ 0` 与用户在确认框中的选择序列，`stopDecision` 在 `activeRuns > 0` 时返回 `.confirm(activeRuns)`；只有用户确认后外壳才发出 `/stop{ cancelRunning: true }`；服务处于 draining 时外壳显示的状态不是“已停止”。

**Validates: Requirements 31.11, 31.12**

### Property 111: 版本不一致时不继续调用

*For any* 客户端与服务端协议版本对，`versionCheck` 不相等即返回 mismatch，此时外壳除 `/health` 与用户选择的“重启服务”外不发出任何请求。

**Validates: Requirements 31.6**

### Property 112: 托管配置不放宽权限

*For any* 路径与状态目录输入，`launchAgentPlist` 生成的配置以当前用户运行（不含 `UserName`、`GroupName`、`LaunchOnlyOnce` 之外的提权键）、`KeepAlive` 只在非正常退出时拉起、环境变量只有 `BATON_STATE_DIR`，且不包含任何凭据值。

**Validates: Requirements 31.2, 31.3**

### Property 113: 开发工具与模型指定的生效、校验、改派回退与独立审查隔离

*For any* 草稿与任务状态、Integration 快照集合（含开发/审查认证状态与额度）、用户指定的 `developerPreference`（含合法、非法及空模型 ID）以及派工/改派/审查事件序列：`developerPreference` 为空时 `route()` 与未启用该能力前完全一致且 `effectiveModel = null`；开发/修复阶段若指定工具合格则优先选中之，且仅当最终选中者等于指定工具时才把校验通过的 `model` 作为 `effectiveModel` 透传（以参数数组或协议字段传递，绝不经 shell）；若指定工具因 `quota_limited`、`role_unverified` 或 `failed_this_attempt` 被排除（首次派工或 R4 改派），Router 自动改派给其他合格工具、强制清除 `effectiveModel = null`（不跨工具透传模型名）并在 `RoutingDecision` 中记 `deviatedFromUserChoice = true`（Report_Builder 将其记为偏差）；审查阶段（REVIEW）、协调者起草（R26）与讨论会话（R30）均不受 `developerPreference` 影响；未认证开发角色的工具与非法模型 ID（含空白、控制字符或前导 `-`）在保存前被拒绝；更换模型不改变 `integrationSignature` 且不使角色认证失效；`failureKind = 'invalid_model'` 时任务进入 WAITING_INPUT 且不自动重试同一模型名；非本地渠道与非 DRAFT 状态无法修改 `developerPreference`。

**Validates: Requirements 3.9, 6.14, 6.15, 6.16, 6.17, 6.18, 8.5**

### Property 114: 篡改恢复与失败分流不误扣修复轮次

*For any* 触碰 `immutable_eval_paths` 或命中 `check-definition drift` 的候选冻结，系统将受保护文件恢复为 `base` 内容、追加 `TamperEvent` 且修复轮次计数保持不变，累计达 2 次时必进入 `WAITING_INPUT`；环境 `ERROR`、新增依赖 `ESCALATE` 与越界确认同样不增加代码修复轮次。

**Validates: Requirements 32.3, 32.4, 32.5, 32.8**

### Property 115: 豁免绑定文件与 hunk 哈希且改动即失效

*For any* `ESCALATE` 检查项及其签发的 `Waiver` `Decision`，仅当候选、契约、规则、文件、hunk 与签发记录一致且尚未过期时状态视为 `WAIVED`；后续任意候选若改变了该 hunk，豁免自动失效并重新阻塞门禁。

**Validates: Requirements 32.9**

### Property 116: 协调者提议不变量未经人类确认不入硬门禁

*For any* `source = 'coordinator'` 的 `Invariant`，在其 `confirmedBy` 未关联有效的用户 `Decision` 前，`Gate` 不将其作为阻断条件；确认后则纳入对应验证器核查。

**Validates: Requirements 32.10**

### Property 117: 验收追溯矩阵完整性与 DONE 谓词

*For any* 任务请求进入 `DONE`，若任一 `AcceptanceItem` 缺少绑定当前 `(candidateId, specVersion)` 的 `PASS` 验证证据，或存在 `SKIPPED`、`ERROR`、未豁免 `ESCALATE`、未处理 `TamperEvent`、断裂的证据哈希链，`evaluateGate` 必拒绝 `DONE`。

**Validates: Requirements 32.1, 32.11, 33.3**

### Property 118: 策略信任根只读 base 且哈希变更未信任不生效

*For any* 候选对工作区内 `.baton/policy.json` 的修改，门禁与 `baton verify` 计算使用的策略始终等于目标分支 `base` 提交上的版本；当 `base` 上策略哈希与本地已信任 `PolicySnapshot` 不一致时，在 Command_Center 写入信任记录前不执行新策略命令。

**Validates: Requirements 33.1, 33.2**

### Property 119: 证据哈希链与 `baton verify` 离线一致性

*For any* 已合并压缩提交及其 Trailer，篡改任一历史 `GateCheckResult` 摘要、树对象或违反 `base` 策略的 `GATE_1_BOUNDARY` 路径规则，`baton verify` 均离线返回非零并指出失配项。

**Validates: Requirements 33.3, 33.4, 33.5**

### Property 120: 审查独立性等级判定与作者集合完全隔离

*For any* 经历初次开发及若干轮修复的候选，选出的独立审查者不在写过该候选的任一 harness 集合内，且计算的独立性等级（`L1/L2/L3`）不低于项目 `minReviewerIndependence`（默认 `L2`）；无满足者时必进入 `WAITING_INPUT`。

**Validates: Requirements 34.1, 34.2**

### Property 121: 二修换人排除审查者与三不过熔断追加顺延预算

*For any* 修复序列：`round = 2` 因同一阻断问题换人时，目标开发者不等于原开发者且不在本任务已任审查者集合内；`round > 2` 必进入 `WAITING_INPUT (circuit_broken)`；仅 Command_Center 可执行至多 1 次“追加一轮”，且确认后任务获得单轮顺延预算而不因原预算已满直接置 `FAILED`。

**Validates: Requirements 15.10, 34.5, 34.6**

### Property 122: 高危先红测试锁定范围与契约修订失效

*For any* 开启 `AUTHOR_TESTS` 的高危任务，`QA_Author` 仅能写入项目配置的 `acceptanceTestPaths`（默认 `tests/acceptance/**`），且仅当初始运行失败于断言而非编译/导入错误时才锁定进入 `IMPLEMENT`；此后 `spec_version` 递增会使锁定测试、红灯证据与盲测结果全部失效。

**Validates: Requirements 35.2, 35.3, 35.4**

### Property 123: 盲测沙箱认证硬门槛与失败回传脱敏

*For any* 项目，只要任一候选开发者 harness 缺少 verified 的文件系统沙箱观测，开启或绑定 `blindChecks` 的请求均被拒绝；盲测失败回传给开发者的交接上下文中不包含宿主盲测目录中的原始输入字面量与期望值。

**Validates: Requirements 35.5, 35.6**

## Error Handling

| 场景 | 处理 | 状态结果 | 需求 |
| --- | --- | --- | --- |
| Gate 条件不满足 | 回滚主事务，单独事务写 `gate.rejected`（全部条件与证据 ID） | 保持请求前状态 | R1.2、R1.7 |
| Gate 重评被打断 3 次 | 写 `gate.reevaluation_exhausted` | 保持请求前状态 | R1.5 |
| 绕过 Gate 置 DONE | 拒绝，写 `task.done_denied`（含 via） | 不变 | R1.8 |
| 无合格审查者 | 写 chosen=null 的 RoutingDecision，`Core.ask` 列出缺少的认证项与可执行动作 | WAITING_INPUT | R2.2、R3.6 |
| 审查报告 invalid | 同 Session 纠正（≤2 次，每次 ≤120 秒） | 保持 REVIEW | R2.4 |
| 纠正用尽 | Review 记 invalid，列失败字段与次数 | WAITING_INPUT | R2.5 |
| 审查期间工作区或 revision 变化 | Review invalid，记录改动文件，追加 `readonly: fail` 观测 | 角色待验证 | R2.13 |
| harness 版本或指纹变化 | 写 `capability.pending`，角色判定失败 | 不派工 | R3.3 |
| RoutingDecision 与派工事务失败 | 回滚 | 原状态 | R3.4 |
| quota/auth 失败 | 结束 Attempt，请求停写确认 | RECOVERING | R4.1 |
| 指定开发模型无效（`invalid_model`） | 不自动重试或静默降级，列出原指定与工具错误摘要，提供“改回默认并重试 / 更换模型” | WAITING_INPUT | R6.18 |
| 停写确认 120 秒超时或身份无法核实 | 工作区保持隔离，“需要你”列出 Attempt、Integration、pid 与原因 | WAITING_INPUT | R4.3 |
| 交接包缺项 | 不交付、不派工，列缺失项 | WAITING_INPUT | R4.9 |
| 预算为 0 | 记录原因，保留候选与证据 | FAILED | R4.10 |
| 对账中持续 unknown | 只增加 `repeat_count` | RECOVERING | R5.6 |
| 迁移失败或备份失败 | 不修改数据库，服务拒绝启动并输出备份路径与错误（不含凭据） | 不变 | DD-7 |
| 高风险请求来自非本地渠道 | 403，写 `permission.denied`，提示改用指挥台或本机 CLI | 不变 | R6.12、R15.11 |
| 非用户身份答复阻断问题 | 403，写 `answer.denied` | 不变 | R6.13 |
| 知识含凭据 | 400“内容含凭据”，写 `memory.rejected_secret` | 不创建条目 | R16.7 |
| 删除或清除部分失败 | 条目保持 deleted 且不可检索，列出未完成部分并提供重试 | 部分清理 | R7.11 |
| 保留清理单项失败 | 移回原文件，记录 failed；连续 3 次标“需要处理” | 原状 | R16.4 |
| 冻结时越界 | 写 `scope_violation`，保留候选与工作区 | WAITING_INPUT | R9.3 |
| 契约修订请求来自非本地渠道（创建、编辑、确认、取消、重试停止） | 403，写 `permission.denied`，提示改用指挥台或本机 CLI | 修订、契约、spec_version、授权与任务状态不变 | R19.13、R15.11 |
| 对 DONE、FAILED、CANCELLED 任务请求修改契约 | 409，写 `contract_revision.rejected`，返回“创建关联的新任务”建议（预填 diff） | 不变 | R19.12 |
| 对 DRAFT 任务调用修订接口 | 409，提示用草稿编辑 | 不变 | R6.8 |
| 任务已有 pending 或 applying 修订时再次创建 | 409，返回已有修订 ID | 不变 | R19.1 |
| diff 应用后必需字段为空或路径非法 | 400，列出字段 | 修订不创建或保持原 diff | R19.1 |
| 确认时 `previewDigest` 与当前预览不同，或 `base_spec_version` 不等于当前值 | 409“预览已变化”，界面与 CLI 重新显示差异与后果 | 修订保持 pending | R19.4 |
| 确认时任务正在取消或已耗尽预算（`stopRequested ∈ {cancel, budget}`） | 409 | 修订保持 pending | R19.6 |
| 停写确认 120 秒超时（RUNNING 或 RECOVERING 路径） | 写 `contract_revision.stop_timeout`，“需要你”列出 Attempt、Integration、进程标识与原因，提供“重试”与“取消修改”；工作区保持隔离 | WAITING_INPUT，修订保持 applying | R19.10 |
| 停止窗口内（停写请求已发出、未超时，含“重试”后重新发出的请求）请求取消修订 | 409 `revision_stop_in_progress`，说明停止请求已发出、无法撤回，应用后可再发起一次修改来改回；不写行或事件、不计介入 | 修订、stop_requested、契约、spec_version、授权与任务状态不变 | R19.18 |
| 任务进入 DONE、FAILED 或 CANCELLED 时存在 pending 修订 | 终态事务内置 voided，写 `contract_revision.voided` | 进入终态；契约、spec_version、授权与证据资格不变 | R19.19 |
| 确认、编辑或取消已作废的修订 | 409；确认时写 `contract_revision.rejected` 并返回“创建关联的新任务”建议 | 不变 | R19.19、R19.12 |
| 应用事务失败（含 RUNNING→PAUSED→QUEUED 中途） | 整个事务回滚；停写回执作为 Effect 结果在下次对账时重放，再次尝试应用 | 修订保持 applying，任务保持停止前状态 | R5.2、R19.7 |
| 修订应用后新 scope_paths 与持有执行权的任务重叠 | 写 `blocked_by(scope_overlap)` | QUEUED | R9.8 |
| 修订后的交接包缺项或 spec_version 不符 | 不派工，列缺失项 | WAITING_INPUT | R4.9、R19.8 |
| applying 期间任务被取消或失败 | 终态事务内修订置 voided，写 `contract_revision.voided` | CANCELLED 或 FAILED | R19.12、R19.19 |
| 直接改写已有 `queue_key` | 触发器 `tasks_queue_key_once` 中止事务 | 整个事务回滚 | R19.20 |
| applying 期间 Gate 评估 | `contract_revision_applying` 不满足，拒绝 DONE | 不进入 DONE | R19.6 |
| applying 期间服务重启 | `Core.recover()` 置 RECOVERING 并重新请求停写确认，修订改为 recovery 路径 | RECOVERING | R5.9、R19.16 |
| 合并预演超时或 git 失败 | 记为 error，不记 clean | 不变 | R10.1 |
| 重放冲突 | MergeEntry conflict，创建冲突解决任务 | 目标分支不变 | R10.6 |
| `update-ref` 比较失败 | 退回 rebasing 重新重放 | 目标分支不变 | R10.11 |
| 即将写入的分支的任一关联工作目录满足工作目录阻塞条件：未提交改动、路径冲突文件（未跟踪或被忽略），或进行中的 merge、rebase、cherry-pick、revert | MergeEntry waiting_clean_worktree，“需要你”列出 MergeEntry、分支名、工作目录路径与每项命中的条件（冲突路径、操作类型）并发 Notice；每 10 秒只读复查全部关联工作目录，全部解除后重核全部条件与 CAS 再写入；从不 stash、reset、checkout、clean 或覆盖 | 目标分支与用户文件、进行中操作状态不变 | R10.12、R10.14、R10.15 |
| 关联工作目录没有阻塞条件，但 HEAD 不在该分支上或 revision 不等于 target_revision_at_start | 按 R10.11 退回 rebasing | 目标分支不变 | R10.11、R10.15 |
| `update-ref` 成功但 `read-tree -m -u` 失败 | 比较并交换把 ref 改回旧值，回到 waiting_clean_worktree；改回失败则 MergeEntry failed 并列出 ref 当前值与期望值 | 用户文件不变 | R10.8、R10.14 |
| “合并到单独分支”选择了原目标分支或非法分支名 | 拒绝，提示另选分支 | MergeEntry 保持 waiting_clean_worktree | R10.13 |
| “合并到单独分支”选择的分支在某个工作目录中检出，且该工作目录满足任一阻塞条件 | 不写入该分支，保持 waiting_clean_worktree，“需要你”列出 MergeEntry、所选分支名、工作目录路径与命中的条件并发 Notice，之后按上一行复查 | 所选分支、原目标分支与用户文件不变 | R10.16 |
| 无合格独立审查者且同源设置关闭 | chosen=null，列出缺少的认证项与“运行审查实测”“开启同源审查设置”两个动作 | WAITING_INPUT | R2.2 |
| 同源 Review 的设置快照为 false 或缺失 | Gate 不计入该 Review，failures 记 `review_pass` 与 `same_source_setting_off` | 不进入 DONE | R2.19 |
| 原审查者 Session 不可用 | 纠正改发给同一 Integration 新 Session，记 new_session_fallback；合计仍 ≤2 次 | 保持 REVIEW | R2.4、R2.20 |
| 迁移后需要回滚 | 服务停止时由用户在本机终端运行 `baton migrate rollback`（P6 起需先经本地渠道的 `migration_rollback_prepare` 取得票据）；校验备份哈希，确认前列出将恢复的已删除或已停用条目，被迁移条目按备份原样恢复且不重放其墓碑，写 `migration.rolled_back` 审计事件 | 被迁移条目回到迁移前状态；未被迁移条目按墓碑保持 deleted/invalid/retired | R7.15～7.17 |
| 回滚前置条件不满足（服务在运行、`user_version ≠ 5`、备份哈希不符、缺少墓碑副本、未确认） | 拒绝，不改动任何文件，输出原因 | 不变 | R7.15 |
| 回滚请求来自非本地渠道（P6） | 403，写 `permission.denied` | 知识条目正文、索引与状态不变 | R7.18、R15.11 |
| 回滚中途崩溃 | 重新运行命令；已替换主库时只补做墓碑文件替换 | 两个文件最终一致 | R7.15 |
| revert 冲突或后续合并重叠 | 冲突解决任务，或 WAITING_INPUT 并给出“连带撤销/手工处理” | 目标分支不变 | R18.6、R18.8 |
| Agent 写目标分支 | 拒绝，写 `target_write.denied`（Agent 与 Attempt 标识） | 目标分支不变 | R18.13 |
| 通知渠道无回执 | 30 秒后记 unknown | Notice unknown | R14.3 |
| Telegram 过期回调或高风险回调 | 拒绝并回复说明 | 不变 | R14.6、R14.9 |
| 兑换码无效 | 401，不签发 Cookie | 不变 | R15.7 |
| 前端写请求失败或 30 秒无结果 | 控件置失败、保留输入，以服务端事实为准 | 不变 | R13.10 |
| 游标超出保留范围 | 服务端 410，前端拉取完整快照并提示 | 重新同步 | R13.9 |
| 脚本使用不支持的 shell 语法或引用循环 | `parsed = false`，只按名称分类，reportFormat 为 none；界面标注“无法解析，按原文运行” | 候选或 unclassified | R20.1、R20.6 |
| pyproject.toml 解析失败或超过 10 秒 | Python 栈不产生候选，提议中列出错误 | 集合不变 | R20.1 |
| 目标分支未设置（迁移的旧项目） | `checks_trial`、`merge_enqueue` 返回 409 `target_branch_unset`，“需要你”请用户确认分支 | 不变 | R20.20 |
| 试跑时创建 worktree 失败 | 试跑记 infra `worktree_failed` 并显示失败步骤；回收进程组、清理目录 | 该项不可启用 | R20.8 |
| 试跑或 CheckRun 时依赖缓存缺失 | 立即结束，不运行检查命令，不联网安装；记 infra `dependency_cache_missing` 与 lockfile 哈希，写 `dependency_cache.missing` 与构建提议，“需要你”显示哈希与“构建依赖缓存” | 试跑不记为基线失败，候选检查保持未启用；任务 WAITING_INPUT，不开始修复轮次 | R20.24、R20.25 |
| 必需检查的最近一次 CheckRun 为 infra | Gate 记 `check:<id>`，missing 为 `infra:<原因>`，`gate.rejected` 注明“依赖缓存缺失”；缓存 ready 后自动重跑该检查 | 不进入 DONE | R20.26 |
| Merge_Queue 重跑时依赖缓存缺失 | MergeEntry 保持 verifying，`wait_detail` 记原因与哈希；后续条目保持 queued；缓存 ready 后重跑 | 目标分支不变 | R20.15、R20.24 |
| 没有 lockfile 但声明了依赖，或只有 pnpm、yarn 的 lockfile | 记 infra `lockfile_missing` 或 `lockfile_unsupported`，提示提交 package-lock.json 或 uv.lock | 不运行检查 | R20.23 |
| 平台不是 macOS、`sandbox-exec` 不存在或断网自检失败 | 不运行任何检查命令，记 infra `sandbox_unavailable`，“需要你”显示自检结果 | 不运行检查，不在沙箱外运行 | R20.23 |
| 构建请求来自非本地渠道 | 403，写 `permission.denied` | dependency_caches 不变，不启动作业 | R20.28 |
| 构建时 lockfile 哈希与提议不符 | 作业失败（`lockfile_hash_mismatch`），不运行安装命令 | 行为 failed | R20.27 |
| 构建失败、超时或超过输出上限 | 回收进程组，删除构建目录，保留日志并显示 `log_ref` 与“重试” | 行为 failed，检查仍记缓存缺失 | R20.27 |
| 构建中服务重启 | 启动时回收遗留进程、删除构建目录 | 行为 interrupted，用户重新确认 | R20.27 |
| 构建进程（含依赖安装脚本）写入缓存根目录以外的路径 | 沙箱拒绝该写入（EPERM），通常导致构建失败 | 缓存根目录以外的文件不变 | R20.27、R20.34 |
| 开启“允许依赖安装脚本”的请求来自非本地渠道 | 403，写 `permission.denied` | 开关保持关闭 | R20.31 |
| 试跑基线失败且能提取失败标识 | 提供“先修好”“记为已知失败”“暂不设为必需” | 用户选择前不启用 | R20.9 |
| 试跑基线失败但无法提取失败标识 | 只提供“先修好”与“暂不设为必需”，说明“无法按标识匹配失败项”；请求记为已知失败时 400 | 不启用 | R20.9 |
| 试跑超时或进程未退出 | 回收进程组、移除 worktree，标注可能为 watch 模式并给出单次运行命令建议 | 不启用 | R20.10 |
| 试跑中服务重启 | 启动时清理遗留的 worktree 与进程，作业记 interrupted | 不启用，用户重试 | R20.8 |
| 确认时：已排除项未显式纳入、required 项缺少有效试跑或试跑过期 | 400，或 409 `trial_stale` 并提示重新试跑 | 集合与版本不变 | R20.3、R20.7 |
| 确认的集合没有 required 项 | 409 `check_set_empty`，提示至少需要一项必需检查 | 集合与版本不变 | R20.12 |
| 确认时 `baseVersion` 或 `previewDigest` 已过期 | 409，界面与 CLI 重新显示差异 | 集合与版本不变 | R20.13、R20.16 |
| 删除或放宽必需检查的请求来自非本地渠道 | 403，写 `permission.denied` | 集合与版本不变 | R20.19 |
| 项目没有已确认的检查集合，或有 open 的检查集合更新提议时请求授权任务 | 409 `check_set_unconfirmed`，reason 为 `check_set_missing` 或 `check_set_proposal_open`，附提议 ID 与检查设置链接；Command_Center 的两个启动按钮本来就不可用，只有并发提议或直接调用时才会收到该错误 | 任务保持 DRAFT，不写授权与绑定，不调度 | R20.35、R20.36、R6.10 |
| 已知失败检查出现新失败，或无法提取失败标识 | Gate 记 `check:<id>`，missing 为 `new_failures`（附新增标识）或 `failure_ids_unavailable` | 不进入 DONE | R1.1、R20.9 |
| 改写已绑定的 `check_set_version`（含 R19 修订路径） | 触发器 `tasks_check_set_once` 中止事务 | 整个事务回滚 | R20.14 |
| 清单哈希变化 | 写更新提议与“需要你”Notice，不自动应用 | 集合与版本不变 | R20.16 |
| 修改目标分支时存在活动 MergeEntry（含 signing_wait、message_wait、pushing） | 409 `active_merge_entries`，返回处于这些状态的条目数 | 目标分支不变 | R20.22、R25.33 |
| 目标分支名非法或分支不存在 | 400 | 目标分支不变 | R20.21 |
| 添加 Agent：变量名非法或含值，或命令中含凭据 | 400，不回显输入；命中凭据时写 `integration.rejected_secret`（只含类别） | 不创建 Integration | R21.1、R21.2 |
| 连接检查失败（`command_not_found`、`handshake_timeout`、`contract_mismatch`） | 回收进程组，显示失败步骤与“重试”“移除 Agent” | Integration 为 connection_failed，不派单 | R21.4、R21.8 |
| 认证失败或超时 | 按已执行步骤写观测，阻塞记 blocked，仅实际校验不符记 fail；显示原因与“重试”“移除 Agent” | 角色未验证，不派单 | R21.5、R21.7、R21.8 |
| 移除有活动 run 或 ownership 的 Agent | 409 | 不变 | R21.8 |
| `tasks_list` 的项目不属于调用身份 | 403 | 不变 | R22.1 |
| `tasks_list` 游标无效或与查询参数不符 | 400 | 不变 | R22.4 |
| 运行时的 `node:sqlite` 不含 FTS5 | v6 迁移中止，服务拒绝启动并提示需要 Node 24.15 | 数据库不变，迁移前备份保留 | R22.2、DD-7 |
| MCP 或执行身份访问其他项目 | 403，写 `permission.denied` | 不变 | R23.9 |
| 仓库路径不存在或不再是 Git 仓库 | repo_status 置 unavailable，“需要你”列出项目与路径；恢复后自动清除 | 不派工，不推进合并；运行中的 Attempt 不受影响 | R23.16 |
| 移除项目时有非终态任务或活动 MergeEntry（含 push_failed） | 409 `project_busy` 与两个计数 | 项目与数据不变 | R23.14 |
| 移除项目的请求来自非本地渠道 | 403，写 `permission.denied` | 不变 | R23.15 |
| 移除项目时 PurgeJob 部分失败 | 保持 removing，列出未完成部分并提供重试（R7.11） | 仓库不变 | R23.12 |
| 提交的路径不存在、不是 Git 仓库、是 bare 仓库或没有提交 | 400 `path_not_found`、`not_git_repo`、`bare_repo` 或 `no_commits` | 不创建项目 | R24.6 |
| 仓库已添加 | 409 `already_added` 与已有 projectId，前端切换并提示 | 不创建项目 | R24.7 |
| 默认分支无法确定 | 第 2 步列出本地分支请用户选择 | importing | R24.8 |
| 向导前进请求的 `from` 不是当前步骤 | 409 返回当前步骤；相同 idempotency_key 返回首次结果 | 不变 | R24.19 |
| 后台作业失败 | project_jobs 置 failed，显示原因与“重试” | 其他作业与已确认设置不变 | R24.18 |
| 版本探测超时或没有版本号 | 回收进程组，记“版本未知”，按二进制哈希识别 | 角色待验证 | R24.12 |
| `repo_pick_folder` 不是来自 Command_Center 的 Cookie 会话（含本机 CLI、MCP_Gateway、Telegram、Coordinator、执行 Agent） | 403 `channel_not_allowed`，写 `permission.denied`，不启动 osascript | 不变 | R24.21 |
| 平台不是 macOS 或 osascript 不可执行 | 501 `picker_unavailable`；Command_Center 隐藏“选择文件夹…”，以粘贴路径为主操作 | 第 1 步不变 | R24.3、R24.20 |
| 用户在系统文件夹选择框中取消（osascript 报 -128） | 返回 cancelled | 第 1 步不变 | R24.22 |
| 选择框 5 分钟没有结果 | SIGTERM，2 秒后 SIGKILL，确认进程组退出；返回 timeout | 第 1 步不变 | R24.20 |
| 已有一个选择框打开时再次请求 | 409 `picker_busy` | 不变 | R24.20 |
| osascript 以其他原因失败 | 返回 failed 与经 `redact()` 的原因，保留“选择文件夹…”与粘贴框 | 第 1 步不变 | R24.20 |
| 所选文件夹在仓库内部 | 按 `--show-toplevel` 改用根目录，显示“已定位到仓库根目录 <路径>” | 按 R24.4 校验根目录 | R24.23 |
| 所选文件夹不在任何 Git 工作目录中 | 返回 `not_git_repo`，显示该文件夹不是 Git 仓库，保留“选择文件夹…” | 第 1 步不变 | R24.24 |
| `repo_scan_recent` 不是来自 Command_Center 的 Cookie 会话 | 403 `channel_not_allowed`，写 `permission.denied`，不扫描 | 不变 | R24.32 |
| 用户未同意查找最近的 Git 仓库时请求扫描 | 409 `scan_not_enabled` | 不扫描 | R24.25 |
| 向导会话不存在、已结束或不属于该 Cookie 会话 | 404 | 不扫描 | R24.32 |
| 扫描达到 3 秒或 2000 个目录 | 停止，返回部分结果与 `limitHit`，注明结果不完整；worker 到 3.5 秒仍未返回时被终止 | 只影响本次结果 | R24.28 |
| 扫描根目录被 macOS 拒绝访问（EPERM、EACCES） | 跳过该根目录，继续其余根目录，注明“未获得 macOS 访问权限” | 只影响本次结果 | R24.34 |
| 选择已导入的最近仓库（绕过界面） | 409 `already_added` 与已有 projectId | 不创建项目 | R24.31、R24.7 |
| commitlint 配置是 JS 或 TS 文件 | 不执行，只读 extends，标“以 commit-msg 钩子为准” | 规则部分可用 | R24.16 |
| 缺少 user.name 或 user.email | 不创建任何提交；向导第 2 步、项目设置与启动按钮显示缺失项 | 任务保持 DRAFT | R25.14 |
| 候选冻结时 pre-commit 失败或超时 | “提交钩子”CheckRun 不通过，Gate 拒绝 DONE；普通任务修复回派，revert Task 按 R18.8 | 进入修复或 WAITING_INPUT | R25.3 |
| 候选冻结时 commit-msg 失败或超时 | 不创建候选提交，不写 CheckRun，不交给执行 Agent，修复轮次不变；写 `commit_message.wait`，“需要你”与汇报卡列出任务与钩子输出，提供“编辑提交说明” | WAITING_INPUT | R25.34 |
| Merge_Queue 重放时候选提交的 commit-msg 失败或超时 | 不创建重放候选提交，“需要你”列出任务、MergeEntry 与钩子输出，提供“编辑提交说明” | MergeEntry message_wait（replay），目标分支不变 | R25.5、R25.34 |
| 压缩提交的 commit-msg 失败或超时 | 不创建压缩提交，不交给 Agent，“需要你”列出 MergeEntry 与钩子输出，提供“编辑提交说明”，发 Notice | MergeEntry message_wait（squash），本地与远程目标分支不变 | R25.5 |
| “编辑提交说明”后重跑的 commit-msg 仍未通过 | 400 与新的钩子输出，写 `commit_message.rejected` | 原消息与等待记录保留，状态不变 | R25.36、R25.5 |
| `commit_message_resolve` 的 ref 已不在等待中 | 409 与当前状态；相同 idempotencyKey 返回首次结果 | 不变 | R25.35 |
| `commit_message_resolve` 来自非本地渠道 | 403，写 `permission.denied` | 不变 | R25.35、R15.11 |
| 钩子运行时依赖缓存缺失 | infra `dependency_cache_missing`，同 15.6 | WAITING_INPUT | R25.2、R20.24 |
| 钩子改了文件，但写回任务 worktree 时文件已变化 | 不写回，列出文件 | WAITING_INPUT | R25.4 |
| 编辑的提交消息未通过规则或 commit-msg 钩子 | 400，返回未通过的规则或钩子输出 | 保留原消息 | R25.12 |
| 压缩提交的 pre-commit 失败、超时，或任一钩子改了文件 | 丢弃压缩提交，列出输出与文件，创建修复任务 | MergeEntry failed，目标分支不变 | R25.5 |
| 签名需要解锁、没有签名密钥或格式不受支持 | signing_wait，“需要你”与 Notice，按 sign_retry_seconds 重试 | 本地与远程目标分支不变 | R25.17～25.19 |
| 签名后的提交没有 gpgsig 头 | 按签名失败处理 | signing_wait | R25.16 |
| 获取远程失败 | 以本地为基准合并，不推送，push_failed `fetch_failed:<类别>` | 已合并 · 推送失败 | R25.21、R25.26 |
| 推送非快进 | 不写本地，丢弃压缩提交，重新获取后退回 rebasing | 目标分支不变 | R25.25 |
| 推送因认证、网络、超时、受保护分支、pre-push 钩子失败或无法分类而失败 | 按 20.4 第 6 步写本地，标 push_failed，原因经 `redact()`，“需要你”提供“重试推送” | 已合并 · 推送失败 | R25.26 |
| 本地目标分支有用户未推送的提交 | 以本地为基准合并，不推送，原因“本地目标分支有未推送的其他提交” | 已合并 · 推送失败 | R25.22 |
| 推送成功后本地比较并交换失败或工作目录阻塞 | merged，`local_sync = pending`，“需要你”列出“本地目标分支未同步”；条件解除后自动快进 | 远程已更新，本地提交不被改写 | R25.24 |
| 重试推送时远程已前进 | 保持 push_failed，说明需要用户自行整合远程改动 | 本地与远程不变 | R25.27 |
| pushing 期间服务重启 | 获取远程后按 20.4 理由 4 对账 | 继续推送、退回 rebasing 或 push_failed | R5.9、R25.24 |

所有外部进程（harness、git、检查命令、外部 MCP 工具、Telegram 请求）都有显式超时，并在超时或服务关闭时回收进程树；沿用 `git()` 的 20 秒、P3 检查定义的 ≤120 秒、外部工具的 ≤30 秒上限。R20 的检查项与试跑默认 600 秒（可配 10～1800 秒），依赖缓存构建默认 600 秒（可配 60～1800 秒），断网自检 10 秒，ACP 连接检查 45 秒（握手 30 秒），每个角色的认证 10 分钟；仓库校验与可用性检查每条 git 命令 10 秒，harness 版本探测 10 秒，系统文件夹选择框 5 分钟，最近的 Git 仓库扫描 3 秒（worker 硬上限 3.5 秒），提交钩子默认 300 秒（可配 10～1800 秒），签名 30 秒，获取与推送各默认 120 秒（推送可配 30～600 秒）。错误信息与事件经过 `redact()`，不输出凭据。

## Testing Strategy

### 测试分层

| 层 | 工具 | 对象 | 运行方式 |
| --- | --- | --- | --- |
| 性质测试 | `fast-check`（仅作为 devDependency） + `node:test` | Property 1～108 与 Property 113 对应（Property 109 的服务端部分同此；Property 109～112 的外壳部分用 `swift test`，只在 macOS 运行）的纯函数与内存 SQLite 事务外壳；Property 76～79、83 另用内存提交图模型；Property 85～87、89 用注入的内存文件系统与时钟 | `npm test` |
| 单元/示例测试 | `node:test` | 分类为 EXAMPLE 与 EDGE_CASE 的验收条件；P1～P4 现有用例继续保留 | `npm test` |
| 故障注入 | `Store.fault`、`apps/server/tests/fixtures/crash-worker.ts` | 事务提交前后崩溃、RoutingDecision 与派工原子性、Gate 回滚 | `npm test` |
| git 集成 | 临时仓库（`mkdtemp`） | 合并预演只读性、重放、`update-ref` 比较并交换、revert、恢复对比；试跑 worktree 的创建、超时与清理（不安装依赖，脚本只用 `node` 与 `sh`） | `npm test`，每个用例 ≤30 秒 |
| 沙箱集成（仅 darwin） | 临时目录与本机回环 | `checkProfile` 与 `buildProfile` 在真实 `sandbox-exec` 下的网络与写入行为、断网自检（见下文“断网实测”） | `npm test`（非 darwin 时跳过并注明），每个用例 ≤30 秒 |
| harness 探测 | `work/p0` 下的隔离仓库 | 第二审查者只读边界与契约、结构化输出通道、同 Session 纠正、sandbox 读拒绝；在 macOS 15.8.1 上的断网与构建沙箱实测 | 手动或专用脚本，每次运行有总超时与进程树清理 |
| 真实试运行 | 隔离 worktree，不合并 | P5-01～05 的真实样本 | 手动记录到 `docs/reports/p5/` |
| 界面 | 示例测试 + 人工检查 | 五区域、三态控件、减少动态效果、10 秒决策 | 人工检查 P6-11 |

### 性质测试配置

- 选用 `fast-check` 作为性质测试库，不自行实现生成器框架；它只在测试中使用，不进入运行时依赖。CP 区间计算本身不依赖任何库。
- 每个性质测试至少运行 100 次（`fc.assert(prop, { numRuns: 100 })`；CP 区间、范围重叠、路由、识别器、失败标识提取与沙箱配置生成使用 1000 次）。Property 63、65 的 `parseProfile` 只在测试中实现，解析 15.6 用到的 SBPL 子集（`version`、`allow`/`deny`、`network*`、`file-write*`、`literal`、`subpath`、`local ip`、`remote ip` 与字符串转义）。Property 58 的测试打印器只在测试中实现，按 15.4 表中的格式生成输出，并用一份真实的 Node 24.15 TAP 输出（15.4）做一次对照。
- 每个设计性质只对应一个性质测试，测试名称带标签注释，格式：`// Feature: coordinator-command-center, Property 7: Clopper-Pearson 区间性质`。
- 失败时保留 fast-check 输出的反例与种子，写入测试输出。
- 生成器约束：路径生成器只生成规范化相对路径，并单独覆盖 `..`、绝对路径等非法输入；时间使用注入的 `now()`（`Core` 与 `Workflow` 已支持）；数据库使用临时目录中的 SQLite 文件，测试结束删除。

### 关键示例与边界用例

| 用例 | 覆盖 |
| --- | --- |
| CP 测试向量：8/10、17/17、16/16、1/6、0/10、50/100、1/1 | R2.7 |
| fake 审查者连续 3 次返回缺 candidate_id 的报告：发出 2 次纠正，任务 WAITING_INPUT，Review invalid | R2.4、R2.5 |
| 只有 Claude 审查者且作者为 Claude：WAITING_INPUT；加入 verified DSH 后选中 DSH | R2.2、R2.14 |
| 模拟 Codex 额度错误：RECOVERING → 停写确认 → 改派到另一 Integration，交接包通过校验 | R4.1、R4.2 |
| 停写确认 120 秒未到（注入时钟）：WAITING_INPUT 并列出 Attempt | R4.3 |
| unknown 对账轮询 1000 次：事件数 ≤ 状态变化数 + 1 | R5.6 |
| coordinator 凭据经 MCP 调 `tasks_submit` 且 `start: true`：任务保持 DRAFT | R12.5、C-1 |
| user.mcp 凭据调 `merge_enqueue`：403 与 `permission.denied` | R15.11 |
| 迁移：用 v4 测试库升级到 v5、v6，备份文件存在，旧任务的 acceptanceIds 已补齐，P4 测试仍通过 | DD-7 |
| 临时仓库：目标分支在主工作目录被检出且有已跟踪或暂存修改：waiting_clean_worktree，用户文件逐字节不变；清理后自动合并；期间目标分支前进则退回 rebasing | R10.12、R10.14、R10.15 |
| 临时仓库：主工作目录有与将写入文件同名的未跟踪文件与已忽略文件：等待，文件不被覆盖 | R10.12、R10.14 |
| 临时仓库：主工作目录分别处于进行中的 merge、rebase、cherry-pick（含多提交 sequencer）与 revert：均进入 waiting_clean_worktree 并列出操作类型；`MERGE_HEAD`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`rebase-merge/`、`sequencer/` 与用户文件逐字节不变；用户 `--abort` 后自动恢复 | R10.12、R10.14、R10.15 |
| 临时仓库：同时存在未提交改动、路径冲突文件与进行中的 cherry-pick：“需要你”一次列出三项条件 | R10.12 |
| 临时仓库：主工作目录干净：ref 与工作目录都更新到新 revision，`git status` 干净 | R10.8 |
| 临时仓库：`read-tree` 注入失败：ref 改回旧值 | R10.14 |
| “合并到单独分支”：新分支与已有非目标分支都得到合并结果，main 不变；选择原目标分支被拒绝 | R10.13 |
| “合并到单独分支”：所选分支在另一个 worktree 中检出且该 worktree 有未提交改动或进行中的 revert：不写入，保持 waiting_clean_worktree，“需要你”列出分支名、worktree 路径与条件；该 worktree 干净后自动写入并更新其工作目录 | R10.16、R10.15 |
| 只有 Claude 审查者、作者为 Claude、同源设置关闭：WAITING_INPUT；本地开启项目级设置后得到 same_source Review，汇报卡显示“同源审查”，P5-05 样本数不变 | R2.2、R2.16～2.18 |
| user.mcp 凭据调 `review_settings_set`：403 与 `permission.denied` | R2.15 |
| v4 测试库含 deprecated 条目：迁移、删除其中一条、回滚：确认前列表恰好列出被删除的条目；回滚后该条目的正文、索引与状态 deprecated 与备份一致；`migration.rolled_back` 列出全部被迁移条目 ID 且不含正文；之后一次普通备份恢复不会再删除它 | R7.14～7.17 |
| 回滚前置条件：服务运行中、`user_version = 6`、备份哈希不符、未输入确认词：拒绝且文件不变；在第 7 步两次 rename 之间注入崩溃后重新运行，结果与一次完成相同 | R7.15 |
| P6：user.mcp 凭据调 `migration_rollback_prepare`：403 与 `permission.denied`，不签发票据 | R7.18 |
| P5 CLI 知识删除、项目清除、数据清理命令（成功与失败）：输出第一行为固定备份说明 | R16.10 |
| fake driver，任务 RUNNING：创建修订后 Agent 继续运行、spec_version 不变；确认后任务保持 RUNNING 且带 stop_requested，界面显示“正在停止以应用契约修改”；停写回执到达后事件依次为 RUNNING→PAUSED、`contract_revision.applied`、PAUSED→QUEUED，且在同一 cursor 区间内 | R19.3、R19.6、R19.7 |
| 上例继续：派工后新 Attempt 在原 worktree 启动，交接包含新 spec_version 与新验收短 ID；fake driver 记录的输入中没有修订内容 | R19.8、R19.9 |
| 注入时钟，停写回执缺失 120 秒：WAITING_INPUT，“需要你”列出 Attempt、Integration、pid 与原因；选“重试”后回执到达则应用并 QUEUED；另一分支选“取消修改”则 spec_version 不变 | R19.10 |
| 超时后、选择前回执迟到：不自动应用；之后“重试”直接应用 | R19.10 |
| 任务 RECOVERING（模拟 quota 失败）时确认修订：不新增 cancel Effect；停写确认后 RECOVERING→QUEUED，改派选中的 Integration 不是失败的那个 | R19.16、R4.2 |
| R4.3 超时后的 WAITING_INPUT 任务确认修订：不应用，给出重试与取消修改 | R19.17 |
| QUEUED、PAUSED 任务确认修订：直接应用，状态不变；WAITING_INPUT 越界任务确认扩大范围：置 QUEUED，与运行中任务重叠时写 blocked_by | R19.11、R9.4、R9.8 |
| DONE、FAILED、CANCELLED 任务请求修改：409，返回 create_related_task；按建议创建的新任务带 Relation 与预填 diff | R19.12 |
| user.mcp 与 coordinator.mcp 凭据分别调用五个修订方法：403 与 `permission.denied`，contract_revisions 不变 | R19.13 |
| 相同 idempotency_key 两次确认：只有 1 条 contract_revision 介入事件 | R19.14 |
| applying 期间注入崩溃并重启：任务 RECOVERING，修订仍为 applying，取得停写确认后应用一次 | R5.9、R19.16 |
| `baton revision show/confirm`：输出与 `contract_revision_get` 的预览一致；无 TTY 且 `--confirm` 摘要不符时拒绝 | R19.2、R19.4 |
| 注入时钟，RUNNING 任务确认修订后第 60 秒请求取消：409 与固定说明，修订与 stop_requested 不变；超时后“重试”，新请求发出后第 60 秒再次取消：409；新请求再过 120 秒未确认：WAITING_INPUT，此时取消被接受；另一分支在超时后迟到回执（`stop_status = confirmed`）时取消同样被接受 | R19.10、R19.18 |
| 带 pending 修订的任务通过 Gate 进入 DONE：同一 cursor 区间内依次有状态变化与 `contract_revision.voided`；之后确认该修订：409，返回 create_related_task；分别以 FAILED、CANCELLED 结束得到相同结果 | R19.19、R19.12 |
| Command_Center 修订对话框与 `baton revision create/edit/show/confirm` 输出：确认之前出现“如果你确认前任务就完成了，这份修改会作废” | R19.19 |
| 任务 A（`queue_key` = t1）RUNNING，B 在 t2 进入 QUEUED，A 确认修订并在 t3 取得停写确认：A 的 `queue_key` 仍为 t1；只有 1 个空闲槽位时 A 先于 B 派工；A 的新 scope_paths 与持有执行权的 C 重叠时 A 写 blocked_by 不派工，B 不与 C 重叠时 B 派工 | R19.20、R9.7、R9.5 |
| v5 测试库迁移到 v6：已离开 DRAFT 的任务都有 `queue_key`，值等于第一条进入 QUEUED 事件的时间 | R9.6、DD-7 |
| 黄金测试：Baton 当前 package.json 与文件列表的识别结果等于 15.3 的表：候选恰为 `npm:build`、`npm:test`、`npm:check`；已排除 test:p2:live、test:p3:live；已跳过 test:p4（coveredBy `npm:test`）、format（writes_files）与六个 launcher；没有技术栈默认项与警告 | R20.1～20.4、R20.11 |
| 同上，删除 check 脚本后重新识别：补充 `tsc --noEmit -p tsconfig.json` 与 `prettier --check .`，不补 eslint；再删除 test 与 test:p4：出现 `no_test_check` 警告 | R20.4、R20.5、R20.11 |
| 临时仓库试跑：通过的脚本为 pass；含两个失败的 `node --test` 为 baseline_fail，ids 为两个带文件的 tap 标识；`node -e "setInterval(()=>{},1000)"` 配 2 秒超时为 timeout 且 watch_suspected；每例结束后没有遗留进程，`git worktree list` 不含试跑目录 | R20.8～R20.10 |
| 已知失败：基线 {A}，候选失败 {A} → 门禁通过；{A, B} → `check:<id>` 不满足并列出 B；TAP 汇总被截断 → `failure_ids_unavailable` | R1.1、R20.9 |
| reportFormat 为 none 的检查基线失败：界面与 CLI 只给两个选项，`knownFailure: true` 的确认被 400 拒绝 | R20.9 |
| 任务在版本 3 授权；之后确认版本 4（放宽）；该任务修订契约并重新确认：`check_set_version` 仍为 3，Gate 用版本 3 的检查；新任务绑定版本 4；之后的重放验证记录版本 4 | R20.14、R20.15、R19.7 |
| user.mcp 凭据调用 `checks_confirm`（删除一项）与 `target_branch_set`：403 与 `permission.denied`；本地确认删除时写一条 `check_set.changed`，含变更前后的检查项与版本 | R20.18、R20.19 |
| 存在一个 queued 的 MergeEntry 时调用 `target_branch_set`：409，返回数量 1；该条目合并后再次调用：接受并写 `target_branch.changed` | R20.21、R20.22 |
| 在目标分支上修改 package.json 的 test 脚本：下一次清单检查产生一份 open 提议，集合版本不变；候选修改同一脚本时门禁仍运行确认过的命令，CheckRun 带 `manifestDrift` | R20.16、DD-14 |
| v5 测试库迁移到 v6：已离开 DRAFT 的任务 `check_set_version` 为 NULL 并按原 pipeline 检查判定；已有项目 `target_branch` 为 NULL，`merge_enqueue` 返回 `target_branch_unset`；已有项目 `allow_dependency_scripts = 0`，`dependency_caches` 为空，第一次清单监视为目标分支的 package-lock.json 写入一行 proposed | DD-7、R20.14、R20.20、R20.29、R20.31 |
| 新项目只有 open 的首份识别提议：草稿页两个启动按钮不可用，原因为“项目尚无已确认的必需检查集合”并带链接；本地 `tasks_draft_start`（confirm 与 defaults）返回 409 `check_set_unconfirmed`，任务仍为 DRAFT，没有 worktree。确认版本 1 后可以启动；之后清单变化产生 open 提议，另一份草稿再次被拒绝，reason 为 `check_set_proposal_open`；`checks_proposal_dismiss` 后可以启动并绑定版本 1 | R20.35、R20.36、R6.10 |
| 在启动请求与清单监视写入提议之间注入顺序：提议先提交时授权被拒绝；授权先提交时任务绑定当时的版本，之后的提议不影响它 | R20.14、R20.35 |
| fake 启动器：目标分支有 package-lock.json 且没有缓存时试跑：结果 infra `dependency_cache_missing`，带哈希；启动器没有收到检查命令或安装命令；写入 trigger 为 cache_miss 的 proposed 行与 Notice；`checks_confirm` 拒绝把该项设为 required | R20.24、R20.25 |
| 任务 CheckRun 缓存缺失：任务 WAITING_INPUT，修复轮次与 `infraFailures` 不变；Gate 拒绝 DONE 且 `gate.rejected` 注明“依赖缓存缺失”；本地确认构建、fake 构建成功后自动重跑，CheckRun pass，Gate 重新判定并通过 | R20.25、R20.26 |
| Merge_Queue：重放后的 Candidate 修改了 package-lock.json：MergeEntry 保持 verifying 并记 `wait_detail`，后一条目保持 queued；构建该哈希后重跑并合并 | R20.15、R20.24 |
| 依赖缓存构建：user.mcp 凭据调用 `deps_cache_build` 被 403；本地确认后启动器收到 `npm ci --ignore-scripts --no-audit --no-fund` 与 `buildProfile`；fake 进程超时后进程组被回收、构建目录被删除、行为 failed 且 `log_ref` 存在；构建中重启后行为 interrupted | R20.27、R20.28 |
| `deps_scripts_set`：coordinator.mcp 开启被 403、开关仍为 0；本地开启前 Command_Center 与 CLI 都显示 `DEPENDENCY_SCRIPTS_NOTICE`；开启写一条 `dependency_scripts.changed`；之后确认的构建不含 `--ignore-scripts`，此前确认的构建不变；user.mcp 关闭被接受并写审计事件 | R20.30～20.33 |
| 断网实测（darwin，临时目录）：先在沙箱外连接 `192.0.2.1:9` 作为对照；在 `checkProfile` 下同一连接立即得到 EPERM，`getaddrinfo('example.com')` 失败，127.0.0.1 上监听与连接成功，`node --test` 运行含子测试的文件通过，写依赖缓存目录得到 EPERM；在 `buildProfile` 下写缓存根目录成功，写 `$HOME/baton-probe` 与 stage 目录得到 EPERM；带 postinstall 写 `$HOME` 的本地包在开关开启时构建失败且 `$HOME` 下没有新文件。结论记入 `docs/reports/p6/`，注明 macOS 版本 | R20.23、R20.27、R20.34（[待实测]） |
| 在 Baton 仓库上：本地确认构建依赖缓存一次（联网），之后在断网配置中试跑 `npm:build`、`npm:check`、`npm:test` 各一次并记录结果与时长 | R20.8、R20.23（[待实测]） |
| 以 `apps/server/tests/fixtures/acp-fixture.py` 作为 ACP Agent 添加：连接检查通过，名称取 agentInfo；命令改为不存在的路径 → `command_not_found`；fixture 改为不响应 → 30 秒后 `handshake_timeout`，没有遗留进程 | R21.1、R21.4、R21.8 |
| 以 `--env FAKE_TOKEN` 添加，并在服务环境中设置其值：数据库文件字节、日志与事件中搜不到该值；`--env FAKE_TOKEN=abc` 被 400 拒绝；coordinator.mcp 凭据调用 `integrations_add`：403 | R21.2、DD-15 |
| 新添加的 Agent 审查角色未认证：Agent 页显示“声明支持 · 未验证 · 不派单”，RoutingDecision 对其记 `role_unverified` | R21.6、R21.7 |
| `tasks_list`：两字查询“合并”走 LIKE 路径、三字以上走 FTS 路径，结果与朴素子串匹配一致；reverted 条目显示“已合并 · 已撤销”；证据清除后行显示“证据已过期清除”，汇报卡没有旧链接；“更早的合并”以 merged 筛选打开列表 | R22.2、R22.3、R22.7、R22.10 |
| 两个临时仓库项目，A 的 max_parallel = 1，两个 Integration 各 1 个槽位：A 有两个 QUEUED、B 有一个 queue_key 最大的 QUEUED，派工 A 的第一个与 B；路径相同的 A、B 任务互不阻塞 | R23.4、R23.5 |
| 切换项目后 A 的运行中任务继续、事件连续；A 的“需要你”事项在 B 下的铃铛中带项目名，打开后切回 A | R23.6～23.8 |
| 移除上次选择的项目后重开：显示最早添加的项目；全部移除后显示向导 | R23.11 |
| 移除项目：有一个 push_failed 条目时 409；处理后移除，`git worktree list`、`git for-each-ref` 与 `.git/config` 与移除前逐字节相同，预览中的路径与分支与实际一致 | R23.12～23.14 |
| 把项目仓库目录改名：60 秒内标“仓库不可用”并停止派工；改回后自动恢复 | R23.16 |
| `baton add` 对不存在的路径、普通目录、bare 仓库、空仓库、已添加仓库的另一个 worktree 路径分别返回对应错误 | R24.3、R24.6、R24.7 |
| 第 2 步确认：fake 构建成功，两项试跑一项通过一项基线失败：版本 1 只含通过的一项，基线失败项进入“需要你”；试跑完成前重启：重开后显示第 3 步，试跑作业 interrupted 可重试，目标分支与构建确认各只有一条事件 | R24.10、R24.19 |
| PATH 中放 fake `claude`（输出 `2.1.90 (Claude Code)`）与睡眠 60 秒的 fake `codex`：claude 版本为 2.1.90 并沿用已有认证；codex 10 秒后记“版本未知”且没有遗留进程 | R24.12 |
| 仓库含 AGENTS.md（Conventional Commits、72 字符）与 `.commitlintrc.json`：项目规则列出两个文件，知识中没有新增 active 条目；生成的摘要满足两者 | R24.16、R25.8 |
| 本地 bare 远程：推送后远程与本地都等于压缩提交，它只有一个父提交、tree 等于 Candidate；另一克隆先推送一个提交再合并：第一次推送被拒，自动重放后第二次推送成功，远程历史线性 | R25.6、R25.21、R25.25 |
| bare 远程的 pre-receive 钩子拒绝：已合并 · 推送失败，本地含压缩提交；去掉钩子后“重试推送”成功并清除标记；期间远程被另一提交推进时，重试保持 push_failed | R25.26、R25.27 |
| 回环 HTTP 服务对远程返回 401：分类为 auth，push_error 与日志中没有 URL 里的令牌 | R25.26、R25.23 |
| 本地目标分支有一个用户未推送的提交：本地合并、不推送，原因“本地目标分支有未推送的其他提交” | R25.22 |
| 推送成功时主工作目录有未提交改动：merged，`local_sync = pending`；清理后 10 秒内本地快进 | R25.24、DD-11 |
| 候选冻结：pre-commit 用 prettier 改格式，候选提交含格式化结果，汇报卡第 2 层列出该文件；pre-commit 退出 1，Gate 记 `check:commit_hooks`，修复轮次加 1 | R25.3、R25.4 |
| 临时 GNUPGHOME 中带口令的测试密钥：口令未缓存时进入 signing_wait 且没有 pinentry 进程；`gpg-preset-passphrase` 预置后一个重试周期内签名并推送，提交含 gpgsig；临时 ssh-agent 在 `ssh-add` 前后得到同样结果 | R25.16～25.18（[SSH 已实测](../../../reports/p6/merge-delivery-20261212.md)，本机无 GPG，OpenPGP 未运行） |
| `commit.gpgsign = true` 而 `require_signing = 0`：仍要求签名并传 `-S` | R25.15 |
| 临时仓库，commit-msg 钩子要求摘要以 `feat:` 开头，生成的消息不满足：候选冻结后没有候选提交与 CheckRun，fake driver 没有收到输入，修复轮次为 0，任务 WAITING_INPUT 并有“编辑提交说明”；先保存仍不满足的文本得到 400 与新输出，原消息不变；再保存满足的文本后候选提交的消息等于该文本，任务进入检查阶段 | R25.34～25.36 |
| 同一钩子，入队后在压缩提交时失败：本地 bare 远程与本地目标分支都不变，MergeEntry 为 message_wait（squash）；编辑通过后压缩提交的消息逐字等于保存的文本，随后签名与推送；另一分支在等待期间让远程前进一个提交：推送被拒后退回 rebasing，重放后的消息保留编辑过的摘要行 | R25.5、R25.25 |
| 重放候选提交的 commit-msg 失败：MergeEntry 为 message_wait（replay），“需要你”同时列出任务与 MergeEntry；编辑通过后进入 verifying；有 message_wait 条目时 `target_branch_set` 返回 409 | R25.34、R25.33 |
| fake osascript（PATH 外的绝对路径由测试注入）：输出 `/tmp/x/repo/sub/` → 返回根目录 `/tmp/x/repo` 与 relocated；退出 1 且 stderr 含 `(-128)` → cancelled；睡眠超过注入的 5 分钟 → timeout，进程组已退出；输出普通目录 → `not_git_repo`；第二个并发请求 → 409 `picker_busy` | R24.20～24.24 |
| user.local 经 Bearer（CLI）、user.mcp、coordinator.mcp 分别调用 `repo_pick_folder` 与 `repo_scan_recent`：403 `channel_not_allowed`，fake 启动器与 fake fs 都没有调用；非 darwin 平台的 Cookie 会话调用 `repo_pick_folder`：501 `picker_unavailable` | R24.21、R24.32 |
| 临时 HOME 下的仓库树：`~/Code/a`（`.git` 目录）、`~/Code/b/c/d/e`（深度 4，不列出）、`~/Code/node_modules/x`、`~/.hidden/y`、`~/Library/z`、指向 `~/Code/a` 的符号链接、`.git` 为文件的 worktree、`~/Documents` 设为 0000 权限：结果恰为可见的仓库，`skippedRoots` 含 `~/Documents`；同意前与选择“不要”时不扫描，选择“不要”后点击“帮我找本机仓库”时恰好扫描一次且 `scan_recent_repos` 变为 yes；扫描后数据库文件与 `state/` 中搜不到这些路径 | R24.25～24.29、R24.32、R24.34 |
| 已添加项目的仓库出现在扫描结果中：标“已导入”，没有导入按钮；直接以其路径调用 `projects_add`：409 `already_added` | R24.31 |
| macOS 15.8.1 手动实测：由终端与由 launchd 启动的服务各打开一次选择框，记录是否置于最前；第一次扫描 ~/Documents 与 ~/Desktop 时是否出现 TCC 提示、拒绝后的 errno，记录到 `docs/reports/p6/` | R24.20、R24.33、R24.34（[待实测]） |

### 不做性质测试的部分

以下内容依赖外部服务或真实 harness，100 次随机输入不会比 1～3 个代表样本发现更多问题，或者成本过高：harness 只读边界与契约认证（R2.12）、结构化输出通道、Telegram 投递与配对（R14.5）、钥匙串读写（R15.2）、真实合并与 revert 的 git 行为（R10.1、R10.4、R18.4，用临时仓库示例测试）、界面渲染与动效（R13，用示例测试与人工检查）、真实的依赖安装与真实项目上的试跑（R20.8、R20.27，构建需要网络；在 Baton 仓库上手动演练一次）、`sandbox-exec` 本身的网络与写入行为（R20.23、R20.34，OS 行为，用 darwin 集成测试与固定版本实测）、真实 ACP Agent 的连接检查与认证（R21.4～21.5，在 `work/p0` 运行）、任务列表的界面入口与导航（R22.5～22.8，示例测试与人工检查）、项目切换器与导入向导的界面（R23.1、R24.1～24.5，示例测试与人工检查）、真实远程服务的认证与受保护分支行为（R25.26，用本地 bare 远程与回环服务示例测试）、真实 gpg-agent、ssh-agent 与 pinentry 的行为（R25.16～25.18，用临时 agent 示例测试与固定版本实测）、pre-push 钩子在有网络时的行为（R25.31）、系统文件夹选择框的真实显示与置前，以及 macOS 对 ~/Documents、~/Desktop 的 TCC 提示与拒绝（R24.20、R24.33、R24.34，OS 行为，用 fake osascript、0000 权限目录的示例测试与固定版本实测）。

### 安全与运行约束

- harness 探测只在 `work/p0` 的隔离仓库运行，不修改其他项目或全局 Agent 配置。
- 所有测试与探测都设置超时，并在结束时回收进程树。
- 测试中不自动合并到任何真实分支；合并相关测试只操作临时仓库。
- 自动测试不联网，也不运行真实的依赖安装：构建作业用 fake 启动器；darwin 沙箱集成测试只连接 TEST-NET-1 地址并以 EPERM 判定，沙箱外的对照连接失败时只记录“无法判定”，不判为通过。真实构建只在用户手动演练时运行。
- 测试输出与日志不打印凭据，令牌文件使用 0600 权限的临时文件。
- 推送测试只使用 `mkdtemp` 中的 bare 仓库与回环 HTTP 服务，不连接任何外部远程。签名测试使用临时 HOME、临时 GNUPGHOME 与临时 ssh-agent 套接字，不读取用户的密钥、agent 或全局 Git 配置；本机没有 gpg 时跳过并注明。
- 最近仓库扫描的自动测试只用注入的内存文件系统或 `mkdtemp` 中的临时 HOME，从不扫描真实主目录；选择框测试只用 fake osascript，自动测试不打开真实对话框。真实选择框与 TCC 行为只在手动实测中运行，且只选择 `work/p0` 下的隔离仓库。

## 未决事项

### 已决定

| 编号 | 问题 | 决定 | 设计位置 |
| --- | --- | --- | --- |
| O-1 | 格式纠正次数（代码 1 次，R2.4 最多 2 次） | **已解决：** 每次审查最多 2 次格式纠正，发给同一审查者 Session。PRODUCT_SPEC 与 ARCHITECTURE 将另行同步为该规则（不在本设计文档内修改） | DD-3、3.1、3.3 |
| O-2 | 无合格独立审查者时是否允许同 harness 审查 | **已解决：** 同源审查默认关闭，任务阻塞；只有本地最高权限渠道显式开启项目级或任务级设置（高风险、有审计）后才安排。Review 与汇报卡标注“同源审查”并计为偏差；不进入独立审查度量、P5-05 样本与跨工具证据；Gate 只在审查开始时设置为开启时接受 | DD-10、2、3.4、3.6、v6 `review_settings` |
| O-3 | 威胁边界 | **已解决：** MVP 边界写明“Baton 不防御以用户权限运行的恶意代码”；凭据读拒绝等措施只提高门槛，不作为验收项 | 范围（非目标）、1.2 威胁边界 |
| O-4 | 知识状态与 deprecated 迁移 | **已解决：** 状态为 proposed、active、invalid（依赖失效，可重新验证）、expired、retired（用户停用，终态）、deleted；迁移 deprecated→retired，历史中追加原状态与迁移时间，迁移前 `VACUUM INTO` 备份并提供回滚方法 | 8、v5 知识状态迁移、Property 23、45 |
| O-5 | 目标分支被用户主工作目录检出 | **已解决：** 新增 waiting_clean_worktree；进入“需要你”并发 Notice；替代操作“合并到单独分支，不动 main”为高风险操作并沿用重放、验证与 CAS 规则；从不 stash、reset 或 checkout 用户改动；干净后重核 CAS 自动恢复。工作目录更新采用“干净时 `update-ref` 比较并交换 + `read-tree -m -u` 两树合并、失败回退 ref”；未跟踪文件冲突同样等待 | DD-11、11、Property 46 |
| O-6 | 纠正路径与首轮有效率样本 | **已解决：** 每个样本记录 correction_path（none、same_session、new_session_fallback）；首轮契约有效率计入全部独立样本，不论纠正路径；纠正成功率按路径分别给出 n 与 CP 区间，fallback 单独列出；均不作为 P5 门禁 | 3.3、3.6、v5 `review_rounds`、Property 6、44 |
| O-7 | 结构化输出通道 | **已解决：** 作为 P5 探测任务（P5-a′）；只在 `work/p0` 对固定版本探测通过并记为 verified 后启用 | 3.3 M3、阶段划分 |
| O-8 | 保留与清除的阶段拆分 | **已解决：** 接受拆分。P5 中 CLI 删除、清除与清理命令输出开头显示固定备份说明（R16.10）；P6 增加界面提醒与按实际 N 天和预计日期动态生成的提示 | 阶段划分 P5-d、P6-f；8 Retention |
| O-9 | 同源审查的阶段 | **已解决：** 同源审查（R2.15～2.19）留在 P6-a，依赖 channel 绑定与 Permissions。P5 中同源审查设置恒为关闭且不提供修改入口，`reviewKind` 恒为 independent；没有合格独立审查者时按 R2.2 进入 WAITING_INPUT 阻塞 | 阶段划分 P6-a 及其说明 |
| O-10 | 工作目录阻塞条件 | **已解决：** 需求已在 R10.12～10.16 与术语表中定义未提交改动、路径冲突文件、进行中的 Git 操作与工作目录阻塞条件。`checkedOutGate` 按这三项收集全部命中条件；进行中的 cherry-pick 与 revert 同样阻塞；禁止 clean；“合并到单独分支”可选新分支或已有非目标分支，所选分支的任一关联工作目录都参与判定，命中时等待而非拒绝 | DD-11、11、Property 46、Error Handling |
| O-11 | 迁移回滚与迁移后删除的冲突 | **已解决：** 回滚优先。被迁移条目（含迁移后被删除或停用的条目）从迁移前备份原样恢复，不重放其墓碑，墓碑行也恢复为迁移前副本；回滚为高风险操作，确认前列出将恢复的条目，完成后写不含正文的 `migration.rolled_back` 审计事件。P5 为用户在本机终端运行的离线 CLI 命令，依赖 MVP 边界；P6 起经 HIGH_RISK 表中的 `migration_rollback_prepare` 签发票据 | 8 Retention 恢复规则、v5 迁移回滚方法、HIGH_RISK、Property 26、45 |
| O-12 | 迁移回滚的数据范围 | **已解决：** 整库替换。用迁移前 v4 备份替换主库，回到 v4 程序；迁移后的其他写入不保留，当前库另存为 `control-v5-before-rollback-<ts>.sqlite` 并在确认前提示；执行 v6 迁移后拒绝回滚 v5 迁移（R7.19、R7.20）。 | v5 知识状态迁移 |
| O-13 | 停止进行中（已确认、停写确认未到、未超时）能否取消修订 | **已解决：** 不能。停止窗口内的取消请求返回 409，修订、stop_requested、契约字段、spec_version、授权快照与任务状态不变，界面与 CLI 说明停止请求无法撤回、应用后可再发起一次修改来改回。“重试”后重新发出的停写请求同样适用，并重新按 120 秒默认时限计时；超时后“取消修改”照常可用（R19.18、R19.10、R19.17） | 7.1 服务操作与“停止窗口内的取消”、Property 48、Error Handling |
| O-14 | 修订应用后的排队顺序 | **已解决：** 任务在全部应用路径（R19.7、R19.10 重试、R19.11、R19.16、R19.17）中保留原排队顺序键。任务持久化 `tasks.queue_key`（首次进入 QUEUED 的时间），应用修订不改写它；Router 按 `(queue_key, id)` 排序，范围重叠检查照常执行（R19.20、R9.7、R9.5） | 7.1 第 9 步、10 排队顺序键、v6 `tasks.queue_key`、Property 32、51 |
| O-15 | 未确认的修订是否阻止 DONE | **已解决：** 不阻止（R19.3）。任务进入 DONE、FAILED 或 CANCELLED 的同一事务内，pending 修订置 voided 并写 `contract_revision.voided`；之后的确认被拒绝并给出“创建关联的新任务”建议；修改流程在确认之前显示“如果你确认前任务就完成了，这份修改会作废”。只有已确认（applying）的修订阻止 DONE（R19.19、R19.12） | 2 Gate、7.1 确认与作废、v6 `contract_revisions`、Property 52 |
| O-16 | 试跑与检查的依赖从哪里来，检查期间是否允许网络 | **已解决：** 试跑、任务 CheckRun 与 Merge_Queue 重跑都在断网的 `sandbox-exec` 配置中运行（只保留回环），macOS 15.8.1 上的实际行为 [待实测]；依赖只来自按 lockfile 哈希区分、只读链接的依赖缓存。缓存缺失时立即记 infra 失败，显示哈希与“构建依赖缓存”，不联网安装。单独的 `deps_cache_build` 作业是唯一联网的步骤：默认 `npm ci --ignore-scripts` 或 `uv sync --frozen`，沙箱只允许写缓存目录，有超时、进程组清理与日志，只在本地确认后启动；lockfile 变化只产生提议。按项目的 `allow_dependency_scripts` 默认关闭，开启为高风险操作、显示提示并审计，关闭不受渠道限制，开启后构建仍在同一沙箱中。做法与 Codex 相同：本地沙箱默认关网，云端 setup 联网、agent 阶段默认离线 | DD-16、15.5、15.6、15.7、v6 `dependency_caches` 与 `projects.allow_dependency_scripts`、Property 63～66 |
| O-17 | 项目没有已确认的必需检查集合，或有未处理的更新提议时，能否授权任务 | **已解决：** 不能（R20.35、R20.36、R6.10）。授权返回 409 `check_set_unconfirmed`，任务保持 DRAFT，不进入调度；Command_Center 禁用“确认并启动”与“按默认启动”，显示原因并链接到项目检查设置。授权事务与 `startAvailability` 共用 `checkSetGate`。revert Task 与冲突解决任务不经过 DRAFT，不受此条件约束 | DD-17、7 启动按钮可用性、15.7 授权前置条件、15.10、Property 18、67 |

| O-18 | commit-msg 钩子失败交给谁（被校验的是 Baton 生成的提交消息，Agent 修改文件无法让它通过） | **已解决：** pre-commit 失败或超时按修复回派交给 Agent（R25.3、R25.5）；commit-msg 失败或超时交给用户“编辑提交说明”，不交给 Agent、不记为必需检查失败、不创建该提交。候选冻结时任务进入 WAITING_INPUT；Merge_Queue 重放或创建压缩提交时 MergeEntry 进入 message_wait，压缩提交阶段目标分支与远程不变；保存后重跑 commit-msg，通过才继续（R25.34～25.36）。同时确认：自动推送时先推送、后写本地目标分支（DD-21）；pre-push 钩子以用户权限在有网络的环境中运行，属于 MVP 边界（R25.31）；“要求签名”默认值为导入时是否检测到 `user.signingkey`（R25.15） | DD-21、DD-23、范围（MVP 边界）、2 Gate、20.1、20.2、20.4、20.5、v6 `merge_entries`、Property 59、83 |
| O-19 | 重放候选提交的 commit-msg 失败时 MergeEntry 处于什么状态 | **已解决：** 与压缩提交相同，进入 message_wait（stage = replay），不创建重放候选提交，目标分支不变；编辑后重跑通过时创建重放候选提交并进入 verifying。R25.5 已写明该情形，术语表中 message_wait 的说明同时涵盖压缩提交与重放阶段 | DD-23、20.2、20.4、v6 `merge_entries`、Property 83 |
| O-20 | v0.8 本机 CLI 权限与命令边界 | **已解决（2026-12-02，决策 0022）：** 日常 CLI 固定为服务运维（`open/start/stop/status/logs/doctor/serve`）加不依赖守护进程的只读验签 `baton verify <commit>`；所有业务与高风险确认全部收敛到 Web 指挥台（`channel = command_center`），取消原任务 28.1 业务 CLI 子命令 | DD-2、R15.10、R29.7～29.9、26.5 |
| O-21 | 审查独立性下限默认值与多 Agent 审查池 | **已解决（2026-12-02，决策 0023、0024）：** 坚持默认 `L2`（异 harness 且未写过该候选），找不到合格审查者时阻塞在 `WAITING_INPUT` 不静默降级；优先补齐内置 Codex 与经 ACP 接入的 Antigravity 的只读审查认证 | DD-9、R34.1～34.3、26.2、Property 120 |
| O-22 | 熔断“追加一轮”的权限等级与预算关系 | **已解决（2026-12-02，决策 0023）：** 定为高风险操作（仅 Web 指挥台确认、计 1 次人工介入、每任务最多 1 次），且确认后额外顺延一轮修复预算，不因原总预算触顶直接 `FAILED` | R34.6、26.4、Property 121 |
| O-23 | QA 先红测试锁定目录配置 | **已解决（2026-12-02，决策 0023）：** `tests/acceptance/**` 仅作默认值，允许在 `.baton/policy.json` 中通过 `acceptanceTestPaths` 按项目配置 | R35.2、26.3、Property 122 |
| O-24 | 开发者文件系统沙箱未认证时的盲测行为 | **已解决（2026-12-02，决策 0023）：** 沙箱未通过 P0 实测认证前，直接不允许开启盲测（不采用“弱证据盲测”放行） | R35.6、26.5、Property 123 |
| O-25 | v0.8 外围特性取舍 | **已解决（2026-12-02，决策 0024）：** 讨论会话（R30）、按方案拆任务组（R27）与 Telegram 通知/回调（R14.5～14.10）先延后（deferred），主线聚焦可信交付门禁（M-A～M-C）与主交付闭环 | 22、24、26、roadmap |

### 新的未决事项

目前没有。

如果评审中发现需求本身有其他缺口，可以先回到需求阶段修改 requirements.md，再更新本设计。

<a id="design-42"></a>

## 任务 42 的入口、待办与快照设计

**[新增 · planned]**　[R36～R43](requirements.md#requirements-42) · [工作分解](tasks.md#task-42) · [原型索引](../../../prototypes/v3/README.md)。以下字段与接口为提案，实施前按现有协议做兼容性检查。复用任务 41 总图，保持 SQLite 单写、执行意图先落库、执行权到停写、按当前事实裁决。此图只说明体验顺序。

```mermaid
flowchart LR
  A["外部对话 / 站内目标 / 桌面输入"] --> B["Web 核对项目与委托"]
  B -->|完成| C["确认契约"]
  B -->|检查| D["选定并授权快照"]
  D --> E["隔离检查与只读报告"]
  E -->|请求修复| F["另建关联草稿"]
  B -->|修好| F
  F --> C
  C --> G["后台开发、检查、审查"]
  G -->|需要决定| H["原事项处理"]
  H -->|复核通过| G
  G --> I["等你验收"]
  I -->|退回| G
  I -->|显式入队| J["交付队列"]
  J -->|受阻| K["原条目处理"]
  K -->|复核通过| J
  J --> L["本地、远端与同步分列"]
```

### 42.1 合并状态与可恢复事实 · R36

- 改动集中在 `workflow/merge.ts`、`core/operations.ts`、`projects/projects.ts` 和 `server/needs-you.ts`。队首在没有在途操作时发现原 ref 缺失或身份不全，事务内写入条目附属阻塞记录。已提交操作先沿原 operation 对账，禁止将未知外部状态转成普通重试。保留原队列位置、目标和意图，不把任务改回 RUNNING。存在有效阻塞的 queued 不能显示“等待前项”。
- 按 `projectId + entryId` 唯一存活，阻塞含 `reason、generation、firstSeen、targetRef、expectedHead、operationId?`。同因不增代、不重复发通知。连同条目版本校验处理请求。变因、解除、移出使旧代失效，重新出现同因也须新代。两因同时存在按目标、身份顺序处理。检测失败另列“无法核实”，不可推断已恢复。
- 定时重查与“重新检查”走同一推进函数。当前条件满足时在事务中重读条目、当前调用权限、原入队决定、目标、候选、检查和策略。按 R10、R25 重放或要求更新授权。领取与解除阻塞原子化。并发重试或撤回只能有一个生效。取消不能删除正在对账的外部结果。
- 推送成功的回执绑定原条目、远端、ref 和提交。只处理本地同步，禁止重新领取推送。重新采样当前本地引用 L，L 等于已推提交 S 则对账，L 为 S 的祖先则复核检出归属、索引、改动及同名文件，以 **当前 L** 做比较并交换。读写间引用变化即停止并重读。分叉、不可确认、文件碰撞均保留现场。区分更新 ref 后检出未完成，重启继续同一同步意图，不覆盖用户工作。

#### r1.1 共享接口 · A1

本轮只发布类型、存储与[交接样例](../../../reports/p6/42/round-1.md)。B1 先复现再接事实，C1 和 D1 并行消费约定。I1 统一接入命令、权限、推进与恢复。以下是接入后的行为约定。

- v11 在 v10 上增加 `merge_entry_blocks`。条目 ID 全局唯一，项目归属和目标从 `merge_entries` 取得。每条目至多一行，解除时记 `cleared_at`，下次阻塞递增代次。时间为 UTC 毫秒。原因码为 `target_missing`、`identity_missing`、`verification_unavailable`。检测失败与确定缺失分开。同因保留初次时间和原预期提交，既有操作先对账。设置、解除限控制器事务。旧库迁移不回填推测的原因。
- [公共类型](../../../../apps/server/src/domain/types.ts)定义 `MergeBlock`、`MergeRecoveryBinding`、`MergeRecoveryView` 和 `MergeRecoveryRequest`。队列条目可带 `recovery`，缺字段沿用旧版展示，不能从缺字段推断新动作。新视图的 `binding` 绑定项目、条目、不透明版本、活动阻塞代次和原操作号。版本由服务端对条目及其阻塞与操作状态计算，时间戳不能单独作版本。操作归属限定为本条目。版本仅用于判旧，每次写仍须核对当前权限与交付条件。
- `recovery.receipt` 由原条目的远端、目标分支、压缩提交、推送回执与本地同步状态结合 operations 对账得到。远端不确定为 `unknown`，不得从超时推断 `failed`。只在明确拒推时允许 `retry_push`。已推而本地待同步只可能开放 `sync_local`。对账期间不发新写操作。保留旧 `pushStatus`、`execution` 与取消字段，不再存一套结果。
- 同一 `MergeBlock` 投影到待办的 `mergeBlock`，`kind=merge_blocked`，`itemId=merge:<entryId>:<generation>`，`createdAt=firstSeen`。链接定位 `project/view=merge/entry/itemId/generation`，新类型必须核齐原项目、任务、条目及代次。通知只传定位与脱敏摘要，无授权能力。旧卡失效不代跳。待办不携带允许动作，打开队列重读权限。
- 新的 `merge_recover` 仅接收 Web 用户的 `{...binding, action}`，不从客户端接收目标、身份、远端或推送开关。按现有权限体系复核，通过后按动作进入原推进、撤回或对账路径。返回 `{entryId, accepted: true}` 只表示受理，随后重读原条目。身份或渠道不符拒绝，失效绑定返回 409。阻塞后的旧式 `merge_process_next`、`merge_cancel` 不得绕过原代次校验，旧客户端可读、需升级后处理新动作。活动执行的取消与未领取的撤回分开。任何失败不得降级为无绑定重试。

### 42.2 入口与返回 · R37

屏 01 的对话卡使用单独的只读工具 `baton_draft_card`。仅项目级用户 MCP 可把有效回执的 `projectId, taskId, revision` 交给服务重新校验权限、草稿状态和版本。白名单只返回原定位、项目名、标题和验收文本。禁止传入正文、勾选、短号或 URL 作为查找依据。提案与状态查询保持精简，旧端不依赖卡片。MCP Apps 资源只含静态模板，工具结果提供结构化快照。聊天端可用同一模板对已获准的快照本地生成内嵌卡。两条路径分开验证。核对进度以完整定位和本版条目序号保存在视图，恢复时先比对定位。页面不直连服务，不写回任务。链接始终走原有本机 Web 会话及版本校验。

| 来源 | 传递内容与责任 | 无法继续时 |
| --- | --- | --- |
| MCP | 在 `workflow/propose.ts` 保留 inputId 去重、draftRef 及字段保护。由 `server/app.ts` 在权限过滤后补充可选的 `handoff {projectId, taskId, state, revision, shortId, path}`。桥接层仅在已验证的本机服务地址上拼站内路径。重试优先读当前状态，不根据历史 DRAFT 回执判断可启动。 | 无合法来源只给短号与菜单入口。短号冲突在有权项目中列出选择，禁止猜测。旧客户端忽略新增字段。 |
| macOS | Swift 外壳只采集用户输入。复用本机 `/exchange` 一次性兑换，扩展为可携带短时、仅内存的预填意图，绑定本机会话、项目、意图与输入 ID。通过请求体传输，在 Web 兑换成功后由有权 Web 会话按输入 ID 形成草稿或选择快照。 | 未消费意图过期释放。超时查询原输入，无法确认时保留编辑并提示，禁止自动重投。快捷键注册失败可重设。协议不匹配退回菜单状态页。 |
| 通知与查询 | `needTarget/resolveNeed` 从授权投影重建链接。阻塞绑定 itemId、请求、决定或 generation。验收绑定候选与报告版本。项目、任务、请求和版本必须同时匹配。 | 过期仅展示失效及返回列表，不追随替换请求。Web 会话失效须用原有本机登录流程，普通 MCP 链接不具备兑换能力。 |

原文、凭据、认证文件、用户路径和临时兑换材料不得进入普通链接、通知、日志或持久化浏览历史。按权限过滤摘要与标题，限长、去敏，不能接受任意跳转地址。快捷输入只做传递，CLI 与菜单均无业务写权限。

#### 跨客户端对话卡 · planned

共用上面的屏 01 组件与回执。先判定调用者可读范围，再按本次连接选择呈现方式。客户端名称和版本只用于记录证据。客户端声称支持界面不会增加权限。

| 用户请求 | 只读数据来源 | 失效与找回 |
| --- | --- | --- |
| 核对草稿 | 沿用 `baton_draft_card` 的项目、任务和修订。按本版验收项序号恢复勾选，重复文本各自独立 | 过期后用完整任务号或原提案输入查询。显示旧卡的过期提示，不沿用勾选，不重提 |
| 查看进度 | 沿用 `baton_task_status` 按项目与完整任务号或原输入查回。以当前状态、`needsYou` 和可核实的阶段为准，注明快照时间 | 区分查询中、查无回执、不可用和已完成。离开草稿不再返回草稿清单。交付、验收及推送结论分别取证 |
| 查看待办 | 复用 R39 的 `handleNeedsYouList` 和原事项解析，按项目及任务权限先过滤再分页。仅投影必要标题、脱敏原因、下一步及服务端生成的定位，不向模型透传整行或操作参数 | 任务级事项校验 `taskId`，项目级事项不虚构任务号。按类型再绑 `itemId`、请求、候选或代次。点击时 Web 重读权限及原目标，失效回列表，不消耗待办 |

1. **内嵌卡**　每次 MCP `initialize` 独立读取 `capabilities.extensions["io.modelcontextprotocol/ui"]` 和支持的 MIME 类型。匹配 `text/html;profile=mcp-app` 时，展示工具通过 `_meta.ui.resourceUri` 关联静态 `ui://` 资源，数据走 `structuredContent`，并返回有意义的文字 `content`。只给展示工具附界面，避免提案和查询重复弹卡。组件再按 `ui/initialize` 的宿主能力决定如何打开链接。聊天端按授权快照自行生成的卡与直接加载 MCP 资源分开记录。
2. **终端表单**　只在用户明确要求核对、无可用内嵌卡且协商的协议支持表单时，在本次工具调用内发起 `elicitation/create`。只传非敏感核对项。请求 ID 关联当前连接、原调用及同版定位，等待期间仍能读取回复及取消。仅接收本版有效选项，返回前复核权限和版本。表单提交仅回显核对数，拒绝、取消、超时、断线及迟到回复均不写业务状态，不重复弹窗。普通查询不弹表单。
3. **文字与兼容**　保留原提案及查询回执的机器可读格式。展示工具另给可单独阅读的摘要。无握手声明、格式不兼容、沙箱或打开链接受限时，仍可用项目、短号与菜单栏找回。重号核对完整编号。通用 ACP 只采用实际前端可呈现的能力，未确认时给文字。不得把执行者的资格当作读取用户卡片的权限。
4. **状态边界**　展开状态留在本地。宿主允许时，仅回传定位及核对项编号，不向宿主状态写入原讨论、凭据或路径。分开记录卡内变化、宿主保存、聊天可见回传与 Baton 业务记录。卡片不直连用户库。远端不得把客户端的回环地址当作服务地址，无法确认授权和可达性时不生成跨机链接。

### 42.3 草稿与预检 · R38

`draft_get` 在现有字段上返回 `revision、summary、readiness[]`。摘要每一行引用原字段和来源，模型生成描述须标明且可追溯。版本覆盖有效字段、阻断问题、默认选择、开发偏好、策略哈希、检查集合与目标。表单保存和确认分开提交，发送预期版本及幂等键。旧版本拒绝后展示差异，保留编辑，不覆盖已确认内容。

预检与实际命令共享 `startGates`、`startAvailability` 和路由事实。在无副作用的快照上按意图检查可行角色组合，排除作者、同源与指纹过期，区分未知、缺配置、需授权、暂时忙碌和合格。开发者有多个选择时保留至少一个满足独立性的组合。没有可行组合提示处置，容量仅影响排队。预览不锁额度。启动事务、实际派单和最终验收均重查；运行时模型族仍需真实回执。界面不得缓存预检为许可。

对话提案分别保存开发与修复预算 `developerAttemptMs`、正式审查预算 `reviewAttemptMs`，拆分草稿继承。既有默认开发预算的未启动聊天草稿在本人首次授权时补齐缺省审查时限。其余未设置的角色预算回落到 `phaseMs`。正式审查须绑定审查阶段、审查角色与候选。每次取角色预算、30 分钟和任务剩余总预算的最小值。尝试、启动请求与原生作业共用绝对截止时间，重启或重投不重置。探针和 QA 保持原时限。超时先确认停写才允许重试。按当前候选的失败记录和已启动尝试统计重试，旧记录需以原生作业的同版本候选绑定和超时分类佐证。缺失证据时不猜测原因。

审查超时是 FAILED 的专用恢复例外。仅本地指挥台所有者通过 `task_review_retry` 提交当前版本。读入口与事务内都核对停写、超时记录、候选归档和检查门禁，提交时复核工作树与基线。仅允许缺少本轮审查及后续验收的任务。记录操作者与原失败尝试，将任务恢复为 QUEUED / REVIEW。保留已消耗时间、次数和失败历史，不补发自动重试额度。旧默认对话任务本次上限为 30 分钟，显式短预算仍有效。常规恢复接口继续拒绝终态。

#### r2.1 共享接口 · A2

- [领域类型](../../../../apps/server/src/domain/types.ts)定义起草意图、开工事实、来源摘要和预检结果。[服务端类型](../../../../apps/server/src/server/types.ts)定义交接、查询、快速输入与写入绑定。只支持 `complete`，`inspect`、`repair` 明确拒绝。能力协商沿用服务协议 2，快速输入另检查版本 1。旧服务未声明时客户端不得发送输入。
- `baton_propose_task` 追加当前状态回执，`baton_task_status` 在有权项目内按任务或原输入查回。项目与任务过滤先于回执拼装。短号是项目和任务 ID 的 SHA-256 前四个大写十六进制字符，`draft_lookup` 只返回授权范围内的匹配草稿。短号无唯一性保证。普通地址只含 project、handoff 和 revision。Web 用 `draft_resolve` 核对原版本，失效后返回列表，不能代开当前版本。查回进度时可以另取当前链接。
- `/health` 声明预填版本和可用意图。`/exchange` 仅接收本机用户 Bearer 的独立预填信封。原文和主动选择的纯文本附件只存进程内存。一次性打开码只关联随机引用，兑换后转绑同一用户的新 Web 会话。普通重定向只含项目与 prefill 标记。Web 通过 `draft_prefill_take` 一次性取出并预览，确认后才用原 inputId 调用 `tasks_submit` 起草。兑换、取出和断线均不发业务写入。超时先查原输入。登录撤销、登出、超时或进程退出后丢弃未消费内容。
- `draft_get`、回执和写入核对复用同一版本算法。绑定契约、来源、问题与决定、设置、策略、检查和当前目标。预检和启动都接收同一结构的实时事实。角色与容量由 B2 复用实际路由判定。保存、回答与启动分别带 projectId、taskId、expectedRevision、idempotencyKey。按用户、项目、任务和键记录命令摘要，事务内先判同键冲突和成功重试，再核对版本与实际操作资格，提交后重读。不能用预检缓存执行授权。接入顺序与兼容期见[第二轮交接](../../../reports/p6/42/round-2.md)。

### 42.4 首页与结果投影 · R39

任务详情共用标题、状态与四个标签。阶段条和概览中的动作可以直达执行记录、证据或任务信息中的对应分组。切换标签保留正在确认的操作，任务、请求或候选变化时重新核对资格。停止未确认、连接异常和新阻断不能折进历史。运行与报告使用同一套编号、核对方式和带文字的状态标记，窄屏按阅读顺序单列显示。验收标题和编号占左栏，状态与箭头独立居中。验证与审查按规则分行，保留回执入口。任务分支与目标分支用同一图标和等宽名称。派工摘要用已有 Agent 标识，详情按阶段显示，诊断与换人依据按需展开。所有展开和收起动作遵守减少动态效果设置。

`tasks_get` 的 `journal` 只投影已记录的执行事实，按阶段、时间、契约版本和候选区分，稳定标识用于刷新去重。工具动作须有可展示的来源，不展示私有推理或原始会话。当前 `verification` 与基线分开，按契约和候选匹配检查及逐条验收依据，旧响应缺字段时保留未知。授权阻断的 `authorizationCheck` 仅供核对，刷新不写授权也不恢复任务。

首次读取期间显示当前首页的输入区，列表用骨架占位。只在成功收到缺少分区投影的兼容响应后使用旧布局，不能从请求未完成或失败推断格式。加载完成时保留输入内容和焦点。

`today_get` 兼容保留旧字段。新增按权限裁剪的分区、分页游标与同一快照计数。复用 `needs_you_list` 的原始阻塞，结合 `task_report_get`、队列和只读结果，服务端按下表首个命中分配位置，禁止仅取未终态任务。不得为展示列表对每行重跑外部检查。

| 顺序 | 命中条件 | 展示 / 离开条件 |
| --- | --- | --- |
| 1 | 阻断请求、必须人工门禁、交付异常、抽检或缺少必要恢复事实 | 需要你决定。按工作对象聚合，保留每个 request。铃铛数字按未决事项计，卡上标多请求数。 |
| 2 | 无阻塞，DONE 候选尚无活动或成功合并、未退回、未暂存，或只读报告未标已阅 | 等你验收。失效须显示原因，禁止入队。检查报告带独立类型。打开、关闭、系统送达均不消费。 |
| 3 | 自动运行、排队、检查中、活动合并或已受理停写 | 正在处理。共用服务端只读进度摘要，按当前任务版本、候选、尝试、检查记录和审查轮次区分阶段内步骤。展示实际处理项数、纠正原因、开始和截止时间。未知、待停写、等待用户与异常优先。仅输出本地化文案和时间，不回传命令、原始报告或内部标识。保留进度与实际允许动作。未确认停止不能展示完成。 |
| 4 | 无阻断的 DRAFT，或已有处理结论 | 输入下继续草稿，其他进入历史。暂存按人、项目、任务与候选版本记录。新版本重新浮现。 |

新建可撤销的用户视图记录，键为用户、项目、对象类型、对象 ID 和版本，值为稍后顺序、暂存或报告已阅，不写交付决定。拒绝与接受按显式业务事件独立记账。跨页按稳定键去重。事件游标失效就重读快照，变更权限则清掉对应缓存。通知按相同对象、版本与原因去重。用户关掉通知不影响站内。页面写入沿用 `requireReportAction`，分别核对入队与返工。预览文本来自服务器，不能将 DONE 直接映射为可合并。

#### r3.1 共享接口 · A3

- [共享类型](../../../../apps/server/src/server/types.ts)在 TodayView 上增加 projection，保留原 tasks、requests、summary、mergeQueue。首次按当前项目读取全部分区的首屏，翻页只返回指定分区。分区为 decisions、acceptance、processing、drafts、saved。saved 用于历史中恢复。服务端先按当前权限过滤，再按优先级归位。每个项目的任务或只读检查用同一稳定键跨分区去重。项目级待办以事项自身为键。决定卡保留全部原始事项，决策计数按去重后的事项数，验收按候选和未读检查报告数。菜单和铃铛对同一账户内可见的活动项目求和，离线或无权取数时显示未知。
- [分页与视图操作](../../../../apps/server/src/server/today-shared.ts)使用同一已排序投影生成计数与游标。游标绑定主体、授权代次、权限范围、项目、列表内容及分区。翻页时重新核对，过期返回 409 并重新取首屏。SSE 游标与分页游标独立。请求级稍后只改变顺序，不能移走阻塞。用户视图写入要求 Web 会话与当前对象版本，事务内重读可见投影、核对原动作及视图修订号。重复请求只确认上次写入。v12 的 [today_views](../../../../apps/server/src/store/today-views.ts) 单独保存每个人的排序、暂存和已阅，撤销后保留修订号，避免旧写入复活。不保存正文，不改变交付记录。
- [结果与动作](../../../../apps/server/src/domain/types.ts)分开绑定。resultVersion 标识任务、候选、契约及最近撤回，暂存只对这一版生效。reportVersion 还绑定本次证据、门禁与交付设置。通知与首次打开核对原结果和报告，失效时禁止跟随新版。入队和退回仍以 requireReportAction 事务复核为准，预览入口不授予操作权。明确接受、实际入队、退回、本地同步和远端推送各取自己的事实，未知值不推断。检查报告仅支持已阅，不能进入合并流程。
- [第三轮交接](../../../reports/p6/42/round-3.md)约定 B3 为首页与报告投影的唯一提供者，C3、D3 通过同一份类型化样例并行开发。A3 固定接口，I3 接入真实查询和命令。I3 之前客户端不能把缺少 projection 当成零待办。

### 42.5 处理原事项 · R40

`resolveAction` 使用原请求、阻塞代次、派工决定、角色、指纹、候选、契约与项目确定动作。复验仅从有权 Web 发起。选择“复验通过后继续”时记录一次性续接意图，复验回执与原意图相符才用现有重试派工事务消费。失败、版本过期、取消、请求替换或已解决均失效，不能自动扩大委托。登录、额度、资格、排队和停写分开处理。设置页通过原事项标识返回。新依赖只授权所展示的版本和构建范围，拒绝后不构建。过期操作刷新，超时先查原操作。危险动作始终由服务端核权。

#### 原事项协议 · r4.1

`resolve_action_get` 从 I3 可见待办按项目、任务、事项和请求四项定位。设置只带这四项和 `returnId` 回来。返回标识绑定账户代次、请求代次及原决定，允许资格改变。写入版本另含任务、候选、契约、输入、策略、证据及当前可选项。两者都不能授予权限。重读只返回当前仍有效的原事项。资格复验、重试派工、同意或拒绝本次依赖构建是互斥的写命令。单角色复验预告一次认证流程，可能消耗模型额度，不追加协调者认证。不能从浏览器指定任意工具、角色、调用参数或构建计划。

`resolve_action_set` 在当前 Web 用户、项目和任务范围内重建选项，按身份代次和幂等键记录原操作摘要。复验尝试号和意图在同一事务落库，提交后才启动探测。是否接续必须显式给出。消费意图时另核对原用户权限、原决定、角色指纹与该次复验的新证据，事务内最多重新排队一次。只重新排队不证明已派工。依赖决定绑定实际版本差异、锁文件、网络和脚本范围，决定与构建回执分开。超时按原键用 `resolve_receipt_get` 回读，不替换目标。

`task_stop_get` 与 `task_stop_request` 使用任务、执行尝试、操作和版本绑定。取消受理后继续读取原操作。仍有执行权、未决操作或停写证据不明时不宣称停写，不提前交还工作区。队列沿用独立的合并取消、保护期和代次检查。

工作区准备或后台推进抛出未处理异常时，记录阶段与安全诊断，沿原停写协议暂停，归入「正在处理」，不生成答复事项。仅当旧版审查派工前的固定内部错误是唯一请求，且原候选、契约和停写状态一致时，作废该系统占位并暂停。通过原任务继续命令重试，不自动启动或授予批准。审查副本对已验证的仓内文件链接使用不可跟随的内容表示，参照副本同规则，越界或无法验证时拒绝。

审查规模超限只认当前候选的 `gate1.review_size` 失败回执，读取错误与其他阻断单独处理。旧的 answered 请求在阻断未消除时仍投影为待办。Web 预览为每条原验收条件选择所属小任务或全部共用，至少两组且各有独立目标。确认绑定项目、原任务、请求、候选、版本、门禁和分组。停写确认后在同一事务中按原范围和约束生成关联草稿、记录拆分、将原任务从 WAITING_INPUT 转入 PAUSED。原答复和改动保留，不复制大补丁，不授予启动或交付权限。重复提交回读原结果，方案冲突或绑定过期拒绝。原超限候选不得直接恢复。

### 42.6 外部改动的检查与修复 · R41

**分两次交付**　先做可复现的本地提交之间的只读检查。再加工作区选区与修复。服务端新建独立检查记录及产物引用，不伪造可合并的 Task、Candidate、MergeEntry 或历史签收。存储升级用增量迁移，旧记录无关联即为空。检查状态沿“待确认 → 排队 → 运行 → 已出报告 / 失败 / 已取消”推进。停止中、来源已变、证据已清理单独投影。持久化、执行权与回执复用现有 DB → Q → A/C → R，不增加后台写者。

1. 选择器只接受已登记项目。规范化基线与源到固定 Git 对象，核对仓库共同目录、对象类型、相对路径和大小预算。展示完整差异与排除摘要。首版不执行源仓库钩子或任意外来命令。拒绝越界符号链接、子模块展开、无法安全物化或缺对象的输入。不得以读取用户密钥补齐依赖。
2. 工作区版按路径选择工作树版本或暂存版本，混合时显式选择，禁止把同一文件两种内容叠加。未跟踪文件须逐项选入并筛除敏感内容，忽略文件不纳入。记录模式、删除、重命名两端及内容摘要。二进制不能评审须列未覆盖，不能安全处理就拒绝。复制前后、用户确认前后核对变化。仅在服务私有、隔离目录合成，不改源目录或借用其索引。
3. `inspectionId` 绑定项目、基线树、源提交或选区清单摘要、快照树、作者证据、确认的检查集合、策略版本、发起人、操作幂等键和产物引用。重新取样产生新版本。对执行副本使用已确认的离线检查与认证只读审查者，前后复核树和写入边界。外部作者缺证只能出具受限报告。源后来变化只标原报告时效，不篡改旧回执。
4. 取消、崩溃和迟到回执按 operation 归属对账。未停写不得释放。清理按项目保留期及删除策略处理快照、报告、派生索引与通知。已清理时禁止复用，历史明示缺证。所有写操作拒绝检查 ID，禁止从只读报告直接合并。只读授权不含修改源码或提交权。
5. 修复使用 `sourceInspectionId + snapshotDigest + inputId` 幂等生成关联 DRAFT，展示完整引入差异、额外路径和原始失败。直接提交失败证据亦须走快照选择与来源核对。目标或源变化须重新选取和确认。新授权在隔离区基于明确基线带入差异，保留外部作者排除名单，原改动加修复的完整差异通过新候选、新检查及独立审查。无法证明归属或缺少可用基线不提供直接修复启动。

#### 固定提交接口 · r5.1

- 仅项目所有者的本地 Web 会话可选本地分支短名。服务端从登记仓库解析两端提交和树，绑定仓库身份、差异、排除项、作者证据、确认的离线检查集合、审查范围及策略。准备只保存待确认记录。确认按原记录、版本、快照摘要和发起人复算。超时按操作键回读，重选产生新记录。打开报告和标记已阅都不会启动执行。
- v13 的独立记录用 `inspection:` 前缀。沿用 `operations` 的活动所有者和资源唯一约束，每条操作只引用一个任务或一个检查。确认、入队与命令回执同一事务。既有控制器按归属分流，检查执行者只拿本次操作、尝试及快照。取消与执行状态未知时保留占用，只有未被领取的排队操作或匹配且已停写的回执可释放。已清理记录保留缺证标识。
- 报告只读，按检查、快照和回执定版。来源时效另查。独立性、作者及实际覆盖不足时仅展示受限结论，不能借交付动作写入。今天页使用 `taskId=null` 和原报告版本。选区与关联修复不在此版本中开放。

#### 工作区和关联修复接口 · r6.1

- 选区以登记工作区当前具名 HEAD 为基线。菜单只给路径、可选版本和不透明摘要，选中的每个路径只取一个版本。按固定基线树加所选内容合成源树，来源提交字段仍指向 HEAD。只把选定清单、模式、删除、重命名、内容摘要与合成树写入预览，确认、领取及物化前后重验。没有能绑定合成树的作者证明时只做受限离线检查。
- 修复入口只消费可复验的固定提交。核对项目目标、作者证据、外部排除集、报告版本或单独提交的失败说明。另建 DRAFT，保留原记录，冻结带入范围和额外路径，启动时再核对草稿修订与关联摘要。禁止默认启动、跨意图复用或转移旧检查资格。只在新授权后将完整差异带到从目标基线创建的隔离工作树，沿用交付的冻结、全量差异门禁和独立审查。选区未独立证明来源与同一摘要前只读。

### 42.7 首次使用与 42.8 验证 · R42、R43

添加项目直接复用仓库选择与项目设置。用户选择「仅添加项目」时用原向导的幂等请求依次跳过设置、Agent 和知识，在最后一步确认后进入项目。中断后按已持久化的步骤恢复。配置路径保留各项独立确认。首页不读取或创建首次目标，提交直接起草。带 wizardProject 的旧链接只在已有记录时恢复目标，空记录沿用项目向导。

验证沿用 41.5 口径。新增观察只记匿名目标、入口、意图、版本、操作类别、主动切换或巡检次数与触发原因，人工确认耗时另记，缺失为未知。试验资料与产品指标隔离。任务 42 的独立演练不回填 41。按[任务分解](tasks.md#task-42)核对入口、角色、重启与旧链接反例。

### 42 · 执行预算

首次授权时保存分账标记。按任务尝试记录与工作流故障凭据计算常规消耗，按阶段和候选限制自动重试。常规额度耗尽后仅允许已修复候选使用一份独立复审额度。追加凭据绑定任务、版本、输入、阶段、策略、候选与检查，事务内重验停写、授权、剩余时间和工作树，记录干预并只入队。总时间、修复轮数、基础设施重试上限和熔断互相独立。
