<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/baton-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/baton-logo.svg" />
  <img alt="Baton" src="docs/assets/baton-logo.svg" width="248" />
</picture>

<h3>本地优先、程序化门禁驱动的多 Coding Agent 协调器</h3>

<p>
  在隔离的 Git worktree 中把开发任务交给多个 coding agent，只在有可验证证据时交付。
</p>

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1A1A1A.svg?style=flat-square" /></a>
  <img alt="Node.js >=24.15.0 <25" src="https://img.shields.io/badge/node-%3E%3D24.15%20%3C25-1A1A1A.svg?style=flat-square" />
  <img alt="Local-First" src="https://img.shields.io/badge/architecture-local--first-1A1A1A.svg?style=flat-square" />
  <img alt="ACP Compatible" src="https://img.shields.io/badge/protocol-ACP%20%2B%20MCP-1A1A1A.svg?style=flat-square" />
</p>

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

</div>

---

## 为什么做 Baton？

在终端里跑一个 coding agent 很容易；但当你要把真实仓库的开发任务交给多个 Agent 自主推进，同时防止越界改动、自写自审、静默降级或破坏性提交时，仅靠提示词和 Agent 自评远远不够。

**Baton** 是一个本地优先的多 Agent 协调器，运行在你现有的 coding agent 之上（内置 **Claude Code**、**Codex** 适配器，并支持接入任意兼容 **ACP 协议** 的 Agent，如 Antigravity、Devin 等）。Baton 基于持久化 SQLite 控制内核，用确定性程序控制业务状态、权限边界、必需检查与验收门禁，而不是把判断交给提示词。

---

## 核心特性

- **契约先行的任务编排** — 通过只读协调者起草结构化任务契约（目标、`scope_paths` 修改范围、验收条件、不变量与风险级别），也支持通过 MCP 推送（`baton_propose_task`）或粘贴导入讨论，确认后再进入写操作。在「今天」点加号可手工填写契约。也可输入目标，或在支持本机听写的浏览器中点麦克风口述目标。检查文字后选择「交给 Baton」即可打开草稿，查看调查结果或协调者不可用的原因。
- **多 Agent 舰队与 ACP 接入** — 内置 Claude Code、Codex 适配器，支持通过指挥台添加任意 ACP Agent，并按运行时指纹执行连接探测与角色能力认证。在「Agent 舰队」打开对应卡片，点「认证 QA 撰写者」可验证测试文件写入范围。Codex QA 支持把项目 `acceptanceTestPaths` 配成具体文件或目录子树（如 `tests/acceptance/**`），新建与恢复会话都使用该任务的原生沙箱权限。Codex 从 `<服务状态目录>/native/role-homes/by-integration/<id>/qa_author/.codex/` 读取该角色的供应商配置。Claude QA 沿用普通 Claude 的供应商配置，包括 Magpie。若会话明确要求角色登录，在详情抽屉显示的 QA HOME 授权后点「重试 QA 撰写者」。
- **三道程序化防雷门禁** — Gate 1/2/3 覆盖范围越界检测、必需检查、篡改恢复、hunk 级豁免（Waiver）、可选的 `snapshot_replay` 与 `sql_explain` 门禁插件，以及高危先红测试锁定（`AUTHOR_TESTS`）与宿主盲测支持（需先通过沙箱实测认证才可开启）。
- **独立跨 Harness 审查与熔断** — 审查派单自动排除作者所属 harness（`L0`–`L3` 独立性分级），强制只读边界与结构化审查契约；失败时自动分流，支持二修换人与三不过熔断三出口。
- **系统暂停** — 工作区准备或后台执行发生异常时，在「今天 → 正在处理」打开暂停的任务。故障排除后可重试。审查派工失败时点击「重试审查」，无需填写答复。
- **按需求拆分** — 改动超过 400 行或补丁超过 64 KiB 时，项目所有者可在本机「今天 → 核对拆分方案」调整分组。共用条件随每份保留。确认后原任务暂停，保留原改动。分别核对并启动新草稿。
- **证据链与离线验签** — 以 `base` 分支 `.baton/policy.json` 为策略信任根，构建 SHA-256 证据链并写入结构化 Git Commit Trailers，支持无守护进程的离线命令 `baton verify <commit>` 随时核验。
- **安全交付闭环** — 每次尝试运行在独立 Git worktree 中，支持回合检查点与可撤销回滚；合并队列提供只读预演、Conventional Commits 消息、不跳过 Git 钩子、无提示 GPG 签名（`gpg-nopin`）与只快进推送。
- **统一本地指挥台与 macOS 菜单栏** — 提供 React Web 指挥台（四步导入向导、Agent 舰队页、检查与策略设置、SSE 实时任务流、合并队列）、运维 CLI（`baton`）、MCP 网关，以及原生 Swift macOS 菜单栏外壳与系统通知。在「全部任务 → 统计与导出 CSV」查看或下载当前项目近 7、30 或 90 天的统计。

---

## 工作流程

```mermaid
flowchart LR
    U["用户 (Web / CLI / MCP / 菜单栏)"] --> C["契约与范围形成"]
    C --> K["SQLite 控制内核与调度器"]
    K --> D["开发 Harness (独立 Git Worktree)"]
    D --> G["程序化门禁 (范围 · 检查 · 插件)"]
    G --> R["独立审查者 (跨 Harness 只读边界)"]
    R --> E["SHA-256 证据链与合并队列"]
    E --> V["Git Commit Trailers + baton verify"]
```

1. **形成契约**：明确允许修改的路径（`scope_paths`）、验收标准与必需检查。
2. **隔离执行**：受监管的 Python worker 在独立 Git worktree 中启动指定 Agent，全程跟踪进程树并在结束或取消时确认停写。新开发任务首次派工时会创建同名的工作树和本地分支，例如 `simplify-task-report` 和 `baton/simplify-task-report`。重名时在两处同步追加 `-2`、`-3`。导入已有改动的修复任务保留分离 HEAD，来源分支不变。
3. **检查与独立审查**：冻结候选版本，执行必需检查并派给经过认证的独立审查者；失败时在有限轮次内修复、换人或触发熔断。
4. **凭证据交付**：仅通过全部程序化门禁的候选可进入合并队列，最终提交附带可离线核验的证据 Trailer。

---

## 快速开始

### 环境要求

- **Node.js** `>=24.15.0 <25`
- **Git**（本机常规配置）
- **Python 3**（用于受监管的 harness worker；环境配置见 [packages/harness/SETUP.md](packages/harness/SETUP.md)）
- **macOS**（推荐；Seatbelt 沙箱与原生菜单栏应用依赖 macOS）
- 至少一个已在本机完成登录认证的 coding agent CLI（Claude Code、Codex 或任意 ACP Agent）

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
# 启动或连接本地后台服务，并在浏览器中打开 Web 指挥台
baton
```

本机所有者在 **添加项目** 里选择 Git 仓库或粘贴路径，点 **仅添加项目** 即可进入 **今天**。添加项目无需填写任务目标，也不会创建任务。

可以当场配置项目，也可以稍后再配。试跑前核对分支和命令，试跑后再确认必需检查集合。下载依赖缓存、认证模型、信任策略和导入知识都需另行确认。

本机所有者打开 **Agent 舰队** 后，页面自动查找 Codex、Claude Code 和 Antigravity 命令行工具。检测时不会启动它们。添加 Codex 或 Claude Code 后，在卡片里选择角色认证。Antigravity 会预填 ACP 命令，核对命令和角色后再保存。认证会消耗模型额度。

如果上次试跑缺少依赖，先在 **设置 → 检查与提议** 查看当前缓存状态。缺失时按提示前往构建，已就绪时直接返回检查页。首次试跑覆盖全部候选命令，包括未设为必需的检查。再次试跑默认只跑仍需核对的项。只差一项时，点击对应的单项试跑按钮。超时的检查可以先调整时限（10～1800 秒），重试时仍会执行完整命令。要重跑所有项，请选「重新试跑全部」。页面自动更新进度，可以离开再回来。完成后核对每项结果，再确认检查集合。

已在对话里谈妥方案时，可从「导入讨论 → 在 Agent 里推送」复制提示语。已有草稿可直接说“展示这份 Baton 草稿的核对清单，不要启动”。连接项目级用户 MCP 后，聊天端可用当前草稿回执中的 `projectId`、`taskId` 和 `revision` 调用 `baton_draft_card`。支持卡片时，点「查看草稿」原地展开，逐项勾选或撤销，收起后保留进度。勾选只表示已读。需要核对最新契约或决定是否启动时，点「在 Web 核对」。

从对话新建的任务总预算为 60 分钟。每次开发、修复或正式审查最多 30 分钟，任务剩余时间更短时以剩余时间为准。重启服务不会重新计时。

新授权的对话任务默认有 6 次常规执行，另留 1 次修复后复审。已确认的超时和基础设施故障单独计数，仍占总用时。已启动任务保持原额度。如果仅因次数不足而停止，本地所有者可在任务详情或汇报中点「追加执行次数」查看余时。点「确认追加 1 次并继续」才会从当前阶段排队，可能产生模型用量。

「今天」和「全部任务」显示当前步骤。打开任务详情可以查看本次执行的开始和截止时间，以及「最近进展」中的检查结果、审查报告补充和修复记录。

审查超时且自动重试用尽时，本地所有者可在任务详情或汇报中点击「重新审查」。Baton 会核对原改动，复用有效检查，每次点击仅追加一次审查，仍受剩余预算限制。

聊天端拦截跳转时，点「复制链接」并在本机浏览器中打开。若无法写入剪贴板，手动复制选中的地址。只显示文字时使用原回执链接。登录过期可从菜单栏打开 Baton，在原项目的「全部任务 → 按短号找回草稿」输入四位短号。重号时核对完整任务编号。提交结果不明时，先用原项目和输入编号调用 `baton_task_status` 查询，避免重复提交。

排队时打开任务可查看占用原因、范围重叠的任务和路径。资源释放后会自动继续。遇到角色缺失或额度受限，在 **需要你** 中点 **去处理**，从 **派工受阻** 卡片进入 **Agent 舰队** 查看各 Agent 的排除原因。补齐认证或恢复额度后，点 **返回任务 → 重试派工**。等待审查的候选和检查结果会保留。

如需接入新的 ACP Agent，在侧栏选择 **Agent 舰队** → **添加 ACP Agent**，填写启动命令与需要透传的环境变量名（不填值），选择开发、独立审查、QA 撰写者中的一个或多个角色。保存后在本机检查连接并认证所选角色。

无界面初始化与真实 harness 认证流程请参见 [packages/harness/SETUP.md](packages/harness/SETUP.md)、[P3 使用说明](docs/reports/p3/README.md) 与 [P4 使用说明](docs/reports/p4/README.md)。

---

## CLI 命令参考

状态目录按以下顺序解析：`--state` → `BATON_STATE_DIR` → 当前 Git 主工作树根目录下的 `.baton`。

| 命令 | 说明 |
| --- | --- |
| `baton`、`baton open [--no-menubar]` | 启动或连接后台服务（如已构建匹配的 macOS 菜单栏应用则一并拉起），并在浏览器打开 Web 指挥台 |
| `baton start [--no-menubar]` | 仅启动后台服务，关闭终端或浏览器后继续运行 |
| `baton status [--json]` | 查看服务健康状态、未结束任务、待答问题与执行中数量（不启动服务） |
| `baton stop [--cancel-running]` | 停止服务；有执行中任务时默认拒绝，加 `--cancel-running` 后取消并等待停写确认再关闭 |
| `baton logs [--follow]` | 查看脱敏后的服务日志 |
| `baton doctor [--json]` | 检查 Node、Git、监管 Python、配置与服务记录（不调用模型） |
| `baton serve [--no-menubar]` | 前台运行服务，`Ctrl-C` 遵循与 `baton stop` 相同的安全停服规则 |
| `baton verify <commit>` | 无守护进程离线核验提交的 Baton Evidence Trailers 与证据链 |
| `baton memory delete <id>` | 在服务运行时删除一条知识条目 |
| `baton project purge <project>` | 暂停项目执行，确认停写后清除该项目的知识、索引、快照与证据 |
| `baton data cleanup` | 立即按保留策略清理过期数据 |
| `baton migrate rollback --backup <file>` | 两阶段带票据的离线数据库迁移回滚（详见 [P6.1 说明](docs/reports/p6/README.md)） |

---

## 仓库结构

| 目录 | 说明 |
| --- | --- |
| [`apps/server/`](apps/server/) | 控制内核、SQLite 存储、防雷门禁引擎、Git 交付闭环、HTTP/SSE/MCP 服务与 `baton` CLI（`@baton/server`） |
| [`apps/web/`](apps/web/) | React + TypeScript + CSS Modules Web 指挥台（`@baton/web`） |
| [`apps/macos/`](apps/macos/) | 原生 Swift macOS 菜单栏应用与系统通知集成（[说明](apps/macos/README.md)） |
| [`packages/harness/`](packages/harness/) | Python 进程树监管器、harness 适配器、ACP 运行时、Seatbelt 沙箱与探测脚本（[说明](packages/harness/README.md)） |
| [`docs/`](docs/) | 产品规格、架构文档、技术设计、决策记录、原型与各阶段验收报告（[文档索引](docs/README.md)） |

---

## 安全与信任边界

在任务草稿展开「维护项与兼容性授权」，为具体文件声明维护项，或批准门禁指出的公开接口、schema 和配置键变更。在交付保证度卡中可逐处查看改动归属。更新依赖时，宿主操作者须为冻结锁文件采集漏洞与许可证快照。[支持格式和采集命令](docs/reports/p6/change-attribution-20261211.md)

Baton 明确区分「已程序化强制的边界」与「不宣称的保证」：

- **不存储模型凭据**：各 harness 自行管理登录态；Baton 不保存模型 API Key、不复制认证文件，并对日志与通知中的敏感信息做脱敏处理。
- **worktree 不等于安全沙箱**：Git worktree 只做文件与分支隔离，不构成操作系统级权限隔离；Baton 不防御以本机用户权限运行的恶意代码。
- **合并与推送**　任务到达 DONE 后，由你在指挥台加入合并队列。目标分支前进时，Baton 在新候选上重新运行全部必需检查。冲突解决后要独立审查并重新入队。开启自动推送且配置了远程时，入队也授权快进推送。如果本地有队列以外的未推送提交，Baton 仅在本地合并，显示 `local_unpushed_commits`。请先自行处理这些提交，再重试推送。
- **写入保护**　Baton 不强制推送，不跳过 Git 钩子。无法确认执行者停写时，拒绝冻结候选或释放工作区。
- **已验证与真实环境限制透明记录**：自动化测试覆盖、真实 harness 认证状态以及剩余真实环境受限项（如 macOS Seatbelt 沙箱实测认证与桌面通知交互演练）均如实记录在 [PROJECT.md](PROJECT.md) 与 [`docs/reports/`](docs/reports/)。

安全漏洞报告请见 [SECURITY.md](SECURITY.md)。

---

## 开发与测试

```bash
# 全量 TypeScript 类型检查 + Prettier 格式检查
npm run check

# 全量测试：前端构建 + 服务端单元测试 + Chrome 端到端测试 + Web Vitest
npm test

# Python harness 监管器与沙箱单元测试
npm run test:harness

# 前端开发监听构建
npm run dev:web
```

Baton 自测需要 npm 与 uv 两份依赖缓存。用 Baton 检查这个仓库时，在「设置 → 依赖缓存」核对两个锁文件的缓存状态。`test:harness` 使用 `VIRTUAL_ENV`，未设置时使用 `work/p0/venv`。macOS 离线检查可以使用本机已有的 Chrome Headless Shell。Codex QA 离线自测使用本机隔离测试服务，由 Baton 提供单层沙箱。常规认证仍使用 Codex 原生沙箱，详见 [F06 和 F07](docs/reports/p6/42-human-flow-0c52.md)。

> **提示**：以 `live:*` 开头的脚本会调用真实模型并消耗额度，请仅在 `work/p0/` 隔离仓库中按 [packages/harness/SETUP.md](packages/harness/SETUP.md) 说明运行。

---

## 文档与参与贡献

- **项目现状与路线图**：[PROJECT.md](PROJECT.md) · [TASK.md](TASK.md) · [交付顺序](docs/internals/roadmap.md) · [决策索引](DECISIONS.md)
- **规格与架构**：[产品规格](docs/internals/product-spec.md) · [系统架构](docs/internals/architecture.md) · [技术设计](docs/internals/specs/coordinator-command-center/design.md)
- **参与贡献**：提交 PR 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [AGENTS.md](AGENTS.md)。

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
