<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/baton-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/baton-logo.svg" />
  <img alt="Baton" src="docs/assets/baton-logo.svg" width="248" />
</picture>

<p>
  把开发任务交给 Claude Code、Codex 与 ACP Agent，只在通过契约、离线检查与跨工具独立审查后交付到 Git。
</p>

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1A1A1A.svg?style=flat-square" /></a>
  <img alt="Node.js >=24.15.0 <25" src="https://img.shields.io/badge/node-%3E%3D24.15%20%3C25-1A1A1A.svg?style=flat-square" />
  <img alt="Local-First" src="https://img.shields.io/badge/architecture-local--first-1A1A1A.svg?style=flat-square" />
  <img alt="Protocol: ACP + MCP" src="https://img.shields.io/badge/protocol-ACP%20%2B%20MCP-1A1A1A.svg?style=flat-square" />
</p>

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

</div>

---

## 为什么做 Baton？

多数多 Agent 工具解决的是**如何同时多跑几个 coding agent**；真正困难的是**跑完之后，你敢不敢少操作、少操心地把改动合进仓库**。

**Baton** 本地运行在你现有的 coding agent 之上（内置 **Claude Code**、**Codex** 适配器，并支持通过通用 **ACP 协议** 接入 Antigravity 等任意兼容 Agent）。它不依赖提示词自律或模型自评，而是通过单写者 SQLite 控制内核，用确定性程序把关任务契约、角色认证、离线检查、跨工具独立审查与 Git 合并闭环（[决策 0001](docs/decisions/0001-trusted-delivery-layer.md) · [决策 0027](docs/decisions/0027-delivery-first.md)）。

| 关注点 | 常见多 Agent 工具 | Baton |
| --- | --- | --- |
| **验收裁决** | 靠提示词约定、模型总结或人工通读 diff | 程序化三道门禁（`G1`/`G2`/`G3`）强绑定当前候选树与契约版本（`spec_version`），改动即令旧证据作废 |
| **代码审查** | 人工审查，或靠提示词/技能做多 Agent 互审 | 强制跨 Harness / 异构模型族独立审查（`L2`/`L3`）与结构化 `file:line` 校验；无合格审查者直接阻塞，绝不降级自审 |
| **上岗资格** | 装好 CLI 即可直接派发任意任务 | 按角色（开发、独立审查、QA 撰写）在隔离环境实测探针认证，绑定工具版本与监管器指纹，升级即重验 |
| **停写与交接** | 超时/取消时后台仍可能写盘；切工具需人肉传话 | Python 进程树监管与 macOS 单层沙箱先确认彻底停写，再冻结候选、生成事实交接包自动改派或崩溃对账 |
| **合并与留证** | 跑完一键 Merge / 开 PR，主干前进后旧测试过期 | **任务 DONE / 接受 / 入队 / 本地合并 / 快进推送 / 本地同步**分账记实；目标分支前进自动重放重验，附 `baton verify <commit>` 离线可验签 Trailer |
| **权限与闭环** | 多渠道或 Agent 易越权操作；合并即结束 | 高风险确认收口到本机 Web 指挥台（[决策 0022](docs/decisions/0022-cli-ops-and-verify-only.md)）；合并后持续观测 CI 失败、revert 与热修复并去重生成修复草稿 |

---

## 系统架构

Baton 采用本地单服务架构（`Node.js + TypeScript + SQLite`），搭配跨进程 Python 监管器与独立的检查/Git 执行器，严格分开**决策**、**外部执行**与**只读展示**（[总体架构与代码映射](docs/internals/architecture.md#总体架构)）。

```mermaid
flowchart TD
    UI["Web 指挥台 · MCP · macOS"] --> API["应用接口与权限校验"]
    API --> CMD["任务命令处理"]
    CMD --> CORE["任务状态机"]

    CORE --> S["统一调度与资格判断"]
    CORE --> G["统一验收裁决"]
    CORE --> M["合并状态机"]

    S --> DB[("SQLite 事实与证据")]
    G --> DB
    M --> DB
    CORE --> DB

    DB --> Q["持久化执行队列"]
    Q --> A["Agent 执行器"]
    Q --> C["检查执行器"]
    Q --> W["Git 操作执行器"]

    A --> R["执行回执与恢复对账"]
    C --> R
    W --> R
    R --> CORE

    DB --> V["任务、待办与交付报告"]
    V --> UI
```

### 四道核心架构边界

1. **`UI → API → CMD → CORE`**：Web、MCP 与 macOS 菜单栏按身份和渠道分级授权；只有经授权的本地用户在 Web 指挥台确认高风险业务操作（契约启动、策略信任、豁免签发、合并入队）。CLI 仅保留服务运维与离线验签（`baton verify`）。
2. **`CORE → S / G / M → DB`**：控制内核单写 SQLite，统一管理角色与容量调度（`S`）、程序化验收裁决（`G`）以及按项目串行的合并状态机（`M`）。
3. **`DB → Q → A / C / W → R → CORE`**：先持久化执行意图，再由三类外部执行器运行 Agent（`Effect` / `Attempt`）、离线检查与 Git 合并操作（`operations`）。回执必须经过版本校验与停写确认对账（`R`）后才能推进状态，重启不盲重放。
4. **`DB → V → UI`**：首页待办、任务详情、合并队列与交付报告均从 SQLite 事实只读投影；模型自评与前端状态均无裁决权，缺失证据明确标示。

### 端到端交付闭环

![Baton 端到端可信交付流程](docs/assets/delivery-flow-zh.svg)

---

## 主要流程一览

### 1. 统一指挥台（今天）

在「今天」输入一句话目标（支持本机听写）、从外部 Agent 通过 MCP 推送方案（`baton_propose_task`）或粘贴讨论、通过 macOS 菜单栏快捷键（`Option+B`）随时录入，或切换到「帮我检查」对已有改动执行只读检查。界面将**需要你决定**、**等你验收**、**正在处理**与**继续草稿**清晰分区，右上角铃铛汇总全部有权项目的待办。

![今天指挥台](docs/assets/screenshots/zh/01-today.png)

### 2. 对话内发起任务与草稿核对卡（Codex + MCP）

在 Codex 等支持 MCP 的对话客户端中，可以直接用自然语言通过 `baton_propose_task` 发起任务草稿，并调用 `baton_draft_card` 在原处渲染交互式 **Baton 草稿快照**卡片。你可以直接在聊天里展开并逐项勾选核对验收条件（勾选仅表示已读，绝不自动启动执行），确认无误后点击「在 Web 核对」直达同版本草稿页完成最终授权。

![在 Codex 对话中发起 Baton 草稿并调起核对卡](docs/assets/screenshots/zh/07-codex-draft-card.png)

### 3. 契约先行与启动前核对（任务草稿）

在创建 worktree 或发生任何文件写入前，明确锁定修改范围（`scope_paths`）、不变量、逐项验收条件及其验证方式（命令检查 / 独立审查）、风险级别、执行预算，并实时预检开发与 `L2`/`L3` 独立审查组合。保存编辑与确认启动分开绑定草稿版本。

![任务草稿与启动前核对](docs/assets/screenshots/zh/02-draft-contract.png)

### 4. 隔离执行与实时进展（任务详情）

每次开发尝试都在独立的 Git worktree 与可读本地分支（`baton/<短名>`）中运行，由 Python 进程树监管器（`packages/harness/`）全程监控并在结束或取消时确认停写。任务详情展示当前流水线阶段、本次执行截止时间、最新进展、按阶段分组的执行记录与回合检查点。

![运行中的任务详情](docs/assets/screenshots/zh/03-task-detail.png)

### 5. 三道程序化门禁与独立审查（交付汇报）

确认执行者停写后，Baton 冻结候选并执行三道程序化检查——**G1 边界与防作弊**（范围路径、改动块归属、AST 规则）、**G2 语义与契约**（基线策略信任根、可选 `snapshot_replay` / `sql_explain` 插件）、**G3 沙箱测试**（离线必需检查），再派发给经过认证的**独立跨 Harness / 异构模型族审查者**（`L2`/`L3`，强制排除作者 harness 与同族模型），结合候选专属 JSON Schema 与四条红线逐项核验。

![证据驱动的交付汇报](docs/assets/screenshots/zh/04-delivery-report.png)

### 6. 串行合并队列与分账交付回执（合并队列）

任务到达 `DONE` 不会自动改写目标分支。由用户在指挥台显式加入合并队列后，若目标分支前进则自动重放差异并重跑全部必需检查，冲突解决必须重新经过独立审查；支持不跳过 Git 钩子、无提示 GPG 签名（`gpg-nopin`）与只快进推送，并分别记录**已入队**、**已生成合并提交**、**远端已收到**与**本地已同步**，提交附带可由 `baton verify <commit>` 离线核验的 SHA-256 证据 Trailer。

![合并队列与交付回执](docs/assets/screenshots/zh/05-merge-queue.png)

### 7. 多 Agent 舰队与指纹绑定认证（Agent 舰队）

内置 **Claude Code** 与 **Codex** 适配器，并支持接入任意兼容 **ACP 协议** 的 Agent（如 Antigravity）。本机工具发现与按运行时指纹绑定的角色实测认证（开发、独立审查、QA 撰写者）严格分开；工具版本或监管脚本变化时自动使旧认证失效并提示重测。

![多 Agent 舰队](docs/assets/screenshots/zh/06-agent-fleet.png)

---

## 核心特性

- **多入口日常委托**：支持 Web 指挥台、MCP 网关（`baton_propose_task` 提议草稿、`baton_draft_card` 对话内只读验收清单卡、`baton_task_status` 查询状态）以及原生 Swift macOS 菜单栏外壳与系统通知（[`apps/macos/README.md`](apps/macos/README.md)）。
- **已有改动只读检查与关联修复**：本地项目所有者可选择两个本地分支的固定提交，或基于当前 HEAD 逐路径勾选暂存区/工作树/未跟踪文件，在私有副本中运行离线检查。只读报告无合并权限；核实来源与作者链的固定提交失败后，可另立并显式授权关联修复草稿，按原差异与修复的完整范围重新验证与独立审查。
- **有限修复、熔断与按需求拆分**：内置自动修复轮数上限、二修换人与三不过熔断三出口；审查超时后支持复用原候选与有效检查手动「重新审查」；预算耗尽时可由本机所有者确认追加执行次数；冻结改动超限时支持在原任务交互式调整需求拆分方案。
- **异步防阻塞与 macOS 单层沙箱**：慢检查与 Git 操作移出主事件循环，通过 SQLite `operations` 跨进程执行并在重启后按尝试与版本对账。在 macOS 上严格遵循**单层 Seatbelt** 架构约束（[决策 0029](docs/decisions/0029-single-seatbelt.md)），防止嵌套沙箱冲突并保留断网与停写确认。
- **证据链与离线验签**：以 `base` 分支 `.baton/policy.json` 为策略信任根，支持有时效且绑定具体 hunk 的豁免（Waiver），构建 SHA-256 证据链写入 Git Commit Trailers，支持无守护进程的 `baton verify <commit>` 随时离线核验。

---

## 快速开始

### 环境要求

- **Node.js** `>=24.15.0 <25`
- **Git**（本机常规配置）
- **Python 3**（用于受监管的 harness worker；环境配置见 [packages/harness/SETUP.md](packages/harness/SETUP.md)）
- **macOS**（推荐；Seatbelt 沙箱与原生菜单栏应用依赖 macOS）
- 至少一个已在本机完成登录认证的 coding agent CLI（**Claude Code**、**Codex** 或任意 **ACP** 兼容 Agent）

### 安装与构建

```bash
git clone https://github.com/kongshan33/baton.git
cd baton

# 安装依赖（不执行生命周期脚本）
npm ci --ignore-scripts

# 构建服务端、CLI 与 Web 指挥台
npm run build

# 可选：安装全局 `baton` 命令
npm link -w @baton/server
```

> 也可以直接在仓库内通过 `npm run baton -- <命令>` 运行 CLI。

### 启动指挥台

```bash
# 启动或连接本地后台服务，并通过一次性链接在浏览器中打开 Web 指挥台
baton
```

1. **添加项目**：选择本地 Git 仓库或粘贴路径；可点「仅添加项目」直接进入「今天」，也可当场完成分支与检查配置。
2. **认证 Agent 舰队**：在侧栏「Agent 舰队」中发现本机 CLI 或添加 ACP Agent，分别完成开发、独立审查或 QA 撰写者角色认证。
3. **确认必需检查**：在「设置 → 检查」中离线试跑候选检查命令（按需调整单项时限或构建 npm / uv 依赖缓存），核对结果后确认必需检查集合。
4. **发起任务或检查改动**：在「今天」提交目标、通过 MCP 导入外部 Agent 讨论，或切换到「帮我检查」对已有代码做只读检查。

无界面初始化与真实 harness 认证流程详见 [packages/harness/SETUP.md](packages/harness/SETUP.md)。

---

## CLI 命令参考

状态目录按以下顺序解析：`--state` → `BATON_STATE_DIR` → 当前 Git 主工作树根目录下的 `.baton`。

| 命令 | 说明 |
| --- | --- |
| `baton`、`baton open [--no-menubar]` | 启动或连接后台服务（若已构建匹配的 macOS 菜单栏应用则一并拉起），并在浏览器打开 Web 指挥台 |
| `baton start [--no-menubar]` | 仅启动后台服务，关闭终端或浏览器后继续运行 |
| `baton status [--json]` | 查看服务健康状态、托管方式（CLI 或 LaunchAgent）、未结束任务与运行中数量（不启动服务） |
| `baton stop [--cancel-running]` | 停止服务；有活动执行时默认拒绝，加 `--cancel-running` 后取消并等待停写确认再关闭 |
| `baton logs [--follow]` | 查看脱敏后的服务日志 |
| `baton doctor [--json]` | 检查 Node、Git、监管 Python、配置与服务状态（不调用模型） |
| `baton serve [--no-menubar]` | 前台运行服务，`Ctrl-C` 遵循与 `baton stop` 相同的安全停服规则 |
| `baton verify <commit>` | 无守护进程离线核验提交的 Baton Evidence Trailers、策略哈希与 Gate 1 规则 |
| `baton webhook <project> <repo-id> ...` | 接收带签名校验的 GitHub `workflow_run` 与 `push` webhook，用于合并后交付观测 |
| `baton observe <project> <event\|heartbeat\|replay>` | 导入带序号的可信 GitHub 交付事件、心跳或重放待确认 outbox |
| `baton memory delete <id>` | 在服务运行时删除一条项目知识条目 |
| `baton project purge <project>` | 暂停项目执行，确认停写后清除该项目的知识、快照与证据 |
| `baton data cleanup` | 立即按保留策略清理过期数据 |
| `baton migrate rollback --backup <file>` | 两阶段带票据的离线数据库迁移回滚 |

---

### 记录合并后的交付结果

Baton 可持续观测合并后的逃逸缺陷信号——目标分支上的 CI 失败、标准 Git revert 以及带 `Baton-Hotfix-For: <原压缩提交完整 SHA>` Trailer 的紧急修复——并在「全部任务 → 统计」中计算区间指标，同时将同一合并交付的信号去重关联到修复草稿。

#### 方式一：签名 GitHub Webhook 监听器

在 GitHub 仓库 `Settings → Webhooks` 订阅 `Workflow runs` 和 `Pushes`（`application/json`，开启 TLS 校验），将公网 HTTPS 的 `/github` 转发至本机回环监听器，并把独立随机密钥保存在仅所有者可读的文件中：

```bash
baton webhook <project-id> <numeric-repository-id> --state <state-dir> \
  --secret-file <owner-only-secret-file> --port 54976 \
  --hook-id <numeric-hook-id>
```

监听器校验原始请求的 HMAC 签名，持久化精简归因信息后返回 `202`，Baton 暂时离线时自动补投；传入 `--hook-id` 时可结合本机 `gh` CLI 定期发原生 ping 并请求重发缺件。

#### 方式二：带序号的本地转发器（`baton observe`）

将已验签的 `workflow_run` / `push` 事件按连续递增序号提交，并每分钟发送心跳以检测断流与缺号：

```bash
baton observe <project-id> workflow_run 1 < workflow-run.json
baton observe <project-id> push 2 < push.json
baton observe <project-id> heartbeat < heartbeat.json
baton observe <project-id> replay
```

带序号的投递先落盘于 `<状态目录>/delivery-outbox/`，缺号或心跳超过 3 分钟未更新会进入「需要你」（详见[交付后观测验收记录](docs/reports/p6/delivery-closure-20261211.md)）。

---

## 仓库结构

| 目录 | 说明 |
| --- | --- |
| [`apps/server/`](apps/server/) | 控制内核、SQLite 存储与迁移、防雷门禁引擎、Git 交付闭环、HTTP/SSE/MCP 服务与 `baton` CLI（`@baton/server`） |
| [`apps/web/`](apps/web/) | React 19 + TypeScript + CSS Modules Web 指挥台（`@baton/web`） |
| [`apps/macos/`](apps/macos/) | 原生 Swift macOS 菜单栏应用、快捷输入（`Option+B`）与系统通知（[说明](apps/macos/README.md)） |
| [`packages/harness/`](packages/harness/) | Python 进程树监管器、harness 适配器、ACP 运行时、Seatbelt 沙箱与探测脚本（[说明](packages/harness/README.md)） |
| [`docs/`](docs/) | 产品规格、架构文档、技术设计、决策记录、原型与各阶段验收报告（[文档索引](docs/README.md)） |

---

## 安全边界与验证口径

Baton 明确区分「已程序化强制的边界」与「不宣称的保证 / 当前真实环境限制」：

- **不存储模型凭据**：各 harness 自行管理登录态；Baton 不保存模型 API Key、不复制认证文件，并对日志与通知中的敏感信息脱敏。
- **worktree 不等于安全沙箱**：Git worktree 只做文件与分支隔离，不构成操作系统级权限隔离；Baton 不防御以本机用户权限运行的恶意代码（[决策 0007](docs/decisions/0007-security-boundary.md)）。
- **写入与推送保护**：Baton 不强制推送、不跳过 Git 钩子、不在任务 `DONE` 时自动合并；无法确认执行者停写时拒绝冻结候选或释放工作区。本地存在队列外的未推送提交时，仅在本地合并并报告 `local_unpushed_commits`。
- **如实区分 planned / implemented / verified**：自动化测试、模拟驱动、真实 harness 认证与尚未签收的真实环境边界（如生产宿主盲测门禁与日常真人采样）均透明记录在 [PROJECT.md](PROJECT.md)、[TASK.md](TASK.md) 与 [`docs/reports/`](docs/reports/)。

安全漏洞报告请见 [SECURITY.md](SECURITY.md)。

---

## 开发与测试

```bash
# 全量 TypeScript 类型检查 + Prettier 格式检查
npm run check

# 预览或运行受相对 HEAD 的未提交改动影响的定向测试
npm run test:changed -- --list
npm run test:changed

# 固定冒烟测试或两组 Chrome 端到端测试
npm run test:fast
npm run test:e2e

# 全量回归：前端构建 + 服务端单测/验收测试 + Chrome 端到端 + Web Vitest
npm test

# Python harness 监管器与沙箱单元测试
npm run test:harness

# 前端开发监听构建
npm run dev:web
```

> **提示**：以 `live:*` 开头的脚本会调用真实模型并消耗额度，请仅在 `work/p0/` 隔离仓库中按 [packages/harness/SETUP.md](packages/harness/SETUP.md) 说明串行运行。用 Baton 检查本仓库时，请在「设置 → 依赖缓存」核对 npm 与 uv 两份缓存；macOS 离线浏览器测试可使用本机已安装的 Chrome Headless Shell。

---

## 文档与参与贡献

- **项目现状与决策**：[PROJECT.md](PROJECT.md) · [TASK.md](TASK.md) · [决策索引](DECISIONS.md) · [路线图](docs/internals/roadmap.md)
- **规格与架构**：[系统架构](docs/internals/architecture.md) · [产品规格](docs/internals/product-spec.md) · [竞品对照与定位](docs/internals/competitive.md) · [技术设计](docs/internals/specs/coordinator-command-center/design.md)
- **参与贡献**：提交 PR 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [AGENTS.md](AGENTS.md)。

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
