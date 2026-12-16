<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/baton-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/baton-logo.svg" />
  <img alt="Baton" src="docs/assets/baton-logo.svg" width="248" />
</picture>

<h3>Local-First Multi-Agent Coding Coordinator with Programmatic Delivery Gates</h3>

<p>
  Hand development tasks to multiple coding agents in isolated Git worktrees — and deliver only with verified evidence.
</p>

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1A1A1A.svg?style=flat-square" /></a>
  <img alt="Node.js >=24.15.0 <25" src="https://img.shields.io/badge/node-%3E%3D24.15%20%3C25-1A1A1A.svg?style=flat-square" />
  <img alt="Local-First" src="https://img.shields.io/badge/architecture-local--first-1A1A1A.svg?style=flat-square" />
  <img alt="ACP Compatible" src="https://img.shields.io/badge/protocol-ACP%20%2B%20MCP-1A1A1A.svg?style=flat-square" />
</p>

<p>
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

</div>

---

## Why Baton?

Running one coding agent in a terminal is easy. Trusting autonomous code changes across multiple agents—without silent scope creep, self-graded reviews, or broken commits—is hard.

**Baton** is a local-first coordinator that sits on top of your existing coding agents (**Claude Code**, **Codex**, and any **ACP-compatible** agent such as Antigravity or Devin). Instead of trusting agent self-reports or prompt-only guardrails, Baton enforces business state, permissions, checks, and acceptance gates programmatically on a persistent SQLite control kernel.

---

## Key Features

- **Contract-First Orchestration** — Draft structured task contracts (goal, `scope_paths`, acceptance criteria, invariants, and risk level) via a read-only coordinator, or import discussions via MCP push (`baton_propose_task`) or paste before any write begins. From Today, enter a goal and choose **Hand to Baton** to open the draft. The draft shows the investigation result or the reason a coordinator is unavailable.
- **Multi-Agent Fleet & ACP Onboarding** — Built-in adapters for Claude Code and Codex, plus generic ACP agent registration with fingerprint-bound capability certification and explicit role qualification. In **Agent Fleet**, open the agent’s card and select **Certify QA Author** to verify test-file write scope. For Codex QA, set project `acceptanceTestPaths` to exact files or a directory subtree such as `tests/acceptance/**`. New and resumed QA threads use the same task-specific native sandbox. Codex reads its provider configuration from `<service-state>/native/role-homes/by-integration/<id>/qa_author/.codex/`. Claude QA uses the same configured provider as regular Claude runs, including Magpie. If role sign-in is required, authorize the displayed QA HOME and select **Retry QA Author**.
- **Three-Stage Anti-Minefield Gates** — Programmatic Gate 1/2/3 verification covering diff scope boundaries, required host checks, tamper recovery, hunk-bound waivers, optional `snapshot_replay` / `sql_explain` plugins, and high-risk red-test locking (`AUTHOR_TESTS`) with host blind-check support (gated behind sandbox certification).
- **Independent Cross-Harness Review** — Excludes the author's harness from reviewing its own candidate (`L0`–`L3` independence), enforces read-only boundaries and structured review contracts, triggers second-repair reassignment, and stops runaway loops with a three-strike circuit breaker.
- **System pauses** — If workspace setup or background execution fails, open the paused task under **Today → In progress**. After resolving the fault, choose **Retry** or **Retry review**. No written response is required.
- **Review limits and Gate upgrades** — High-risk delivery requires two distinct runtime model families. For changes exceeding 400 changed lines or 65,536 patch bytes, the local project owner can open **Today → Review split**, group requirements and mark shared criteria. Confirming pauses the original task and preserves its work. Each linked draft requires a separate start. Project owners can list affected completions and append a versioned assessment. [Operations and calibration results](docs/reports/p6/review-calibration-20261211.md)
- **Evidence Chain & Offline Verification** — Anchors repo policies to `base` `.baton/policy.json`, builds a SHA-256 evidence chain, writes structured Git commit trailers, and verifies commits offline with `baton verify <commit>` (no daemon required).
- **Safe Delivery Loop** — Isolates every attempt in a Git worktree, supports turn checkpoints and rollback, serializes merges through a dry-run merge queue, formats Conventional Commits, runs Git hooks without bypassing them, supports non-interactive GPG signing (`gpg-nopin`), and pushes fast-forward only.
- **Unified Local Command Center** — React Web Command Center (resumable onboarding, Agent Fleet, Policy & Checks settings, live SSE task stream, and Merge Queue), operational CLI (`baton`), MCP gateway, and a native Swift macOS Menu Bar app with desktop notifications. Open **All Tasks → Statistics and CSV export** to view or download the current project’s results for the last 7, 30, or 90 days.

---

## How It Works

```mermaid
flowchart LR
    U["User (Web / CLI / MCP / Menu Bar)"] --> C["Contract & Scope Formation"]
    C --> K["SQLite Control Kernel & Scheduler"]
    K --> D["Developer Harness (Isolated Git Worktree)"]
    D --> G["Programmatic Gates (Scope · Checks · Plugins)"]
    G --> R["Independent Reviewer (Read-Only Cross-Harness)"]
    R --> E["Evidence Chain & Merge Queue"]
    E --> V["Git Commit Trailers + baton verify"]
```

1. **Form the Contract**: Define what changes are allowed (`scope_paths`) and how success is measured (acceptance criteria & required checks).
2. **Execute in Isolation**: A supervised Python worker runs the assigned agent in a dedicated Git worktree with process-tree tracking and verified stop quiescence. For a new development task, Baton gives the worktree and its local branch matching names such as `simplify-task-report` and `baton/simplify-task-report`. Duplicate names get a suffix such as `-2`. Repairs imported from existing changes keep a detached worktree to preserve the original refs.
3. **Verify & Independently Review**: Baton freezes the candidate, runs required checks, routes to an independent certified reviewer, and manages bounded repair or reassignment on failure.
4. **Deliver with Proof**: Only candidates that pass every programmatic gate enter the merge queue, carrying verifiable SHA-256 evidence trailers.

---

## Quick Start

### Prerequisites

- **Node.js** `>=24.15.0 <25`
- **Git** (with standard local configuration)
- **Python 3** (for supervised harness workers; see [packages/harness/SETUP.md](packages/harness/SETUP.md))
- **macOS** (recommended; required for Seatbelt sandboxing and the native Menu Bar app)
- At least one locally authenticated coding agent CLI (e.g., Claude Code, Codex, or an ACP-compatible agent)

### Install & Build

```bash
git clone https://github.com/kongshan33/baton.git
cd baton

# Install dependencies without running lifecycle scripts
npm ci --ignore-scripts

# Build the server, CLI, and Web Command Center
npm run build

# Optional: install the global `baton` command
npm link -w @baton/server
```

> You can also run CLI commands directly inside the repository with `npm run baton -- <command>`.

### Launch the Command Center

```bash
# Start (or connect to) the local background service and open the Web Command Center
baton
```

As the local owner, choose a Git repository or enter its path. Select **Add project only** to open **Today**. You can also configure the project now. Adding a project does not create a task.

When you are ready to configure the project, review the branch and commands before authorizing a trial. Check the results before confirming the required checks. Cache downloads, model certification, policy trust and project knowledge imports each require a separate decision.

**Today** shows the current project’s action items. The bell uses the same list and includes other projects when your account has access to all projects. Open **Merge Queue** for queued changes, **Agent Fleet** in the sidebar for connected agents, or **All tasks → Done** for completed reports.

As the local owner, open **Agent Fleet** to find installed Codex, Claude Code and Antigravity command-line tools. Discovery does not run the tools. Add Codex or Claude Code, then open its card to certify a role. For Antigravity, review the prefilled ACP command and roles before saving. Certification can consume model quota.

If an offline trial lacked dependencies, check the current cache under **Settings**. Build it only if needed, then return to checks. The first trial covers all candidate commands, including optional checks. Retry runs only checks that still need a result. To repeat every check, choose **Rerun All Checks**. For a timed-out check, you can change its limit to 10–1800 seconds before retrying the full command. Progress updates automatically. You can leave the page and return later. Review the results before confirming the check set.

On **Today**, select **+** to enter a contract manually, or enter a goal and select **Hand to Baton** for a repository investigation. The microphone fills in the goal using on-device speech recognition when supported. Review the text before submitting. Save the contract fields, review the start conditions, then select **Confirm & Start**.

To inspect changes, open **Today → Check changes** in the local browser as the project owner. Compare two local branches at fixed commits, or select changes against the current HEAD. Choose one staged or working tree version per path and include untracked files individually. Review the snapshot, exclusions and confirmed checks under **Preview changes**, then select **Confirm and start inspection**. The service runs offline checks in a private copy. Native model review remains disabled. Reopen the report from **Today**. If the source changes, select **Reselect changes** and preview again.

Workspace selections stay read-only. For a fixed commit with verified authors and a matching target, you can use a failed report or describe a failure from the preview. Review the original changes and any extra files, enter the goal and acceptance criteria, then select **Save repair draft**. Only **Confirm and start repair** authorizes work in a separate workspace. The entire candidate needs fresh checks and review. The inspection grants no merge or push permissions.

From an MCP conversation, use the **View draft** link returned by `baton_propose_task`. If the session has expired, open Baton from the menu, choose the original project, then enter the four-character code under **All tasks → Find a draft by short ID**. When several drafts match, check the full task ID. After an uncertain submission, use `baton_task_status` with the original project and input ID before deciding what to do.

New chat proposals have a 60-minute task budget. Each development, repair or formal review attempt gets up to 30 minutes or the time left on the task, whichever is shorter. A service restart keeps the original deadline.

Newly authorized chat tasks default to six regular attempts and one reserved review after a repair. Confirmed timeouts and infrastructure failures count separately but still use task time. Tasks already started keep their existing limits. If a task stops only because it ran out of attempts, the local owner can choose **Add an attempt** in the task or report to see the remaining time. Confirming queues the current phase again and may incur model usage.

Today and All Tasks show the current step. Open a task to see the current attempt’s start time and deadline. Recent activity shows check results, review report corrections and repairs.

If the first review times out and exhausts automatic retries, the local owner can choose **Retry review** in the task or report. Baton checks the original changes and reuses valid checks. Each click authorizes one review within the remaining budget.

To review a saved draft in chat, ask “Show the checklist for this Baton draft without starting it.” With a project user connection, the client can call `baton_draft_card` using the exact `projectId`, `taskId` and `revision` from the current DRAFT receipt. In a client that renders the card, **查看草稿** expands it in place. Ticking an item marks it as read for this version only. You can undo a tick or collapse the card without losing your place. Use **在 Web 核对** for the current contract and any decision to start. If your client only shows text, use the original link or short code.

If the chat client blocks the local Web link, choose **复制链接** on the card and open it in a browser on this Mac. If clipboard access is blocked, copy the selected address manually.

On macOS, use **Quick Input** in the menu or press **Option+B**. Choose the project, add a goal and optionally select plain text files. Review what will be sent in the browser. You can change or disable the shortcut in the menu. [Desktop instructions](apps/macos/README.md)

Saving and starting are separate decisions. If the draft has changed, compare it with your edits before saving again. A missing independent reviewer prevents a start. When all qualifications are met but slots are busy, the task can queue.

If a task is queued, open it to see what is busy and which tasks hold overlapping paths. Baton retries automatically when capacity opens up. For a missing role or exhausted quota, open **Needs You → Dispatch blocked → Open Agent Fleet**. Check the exclusions for that task, restore quota or certify an eligible agent, then choose **Return to task → Retry dispatch**. An independent review resumes with the same candidate and check results.

To add an ACP agent, open **Agent Fleet** in the sidebar → **Add ACP Agent**, enter the launch command and any environment variable names (never values), then select one or more roles (Developer, Independent Reviewer, QA Author). Saving starts the local connection check and certification for the selected roles.

For headless initialization and live harness certification workflows, see [packages/harness/SETUP.md](packages/harness/SETUP.md), [P3 Guide](docs/reports/p3/README.md), and [P4 Guide](docs/reports/p4/README.md).

---

## CLI Reference

State directory resolution order: `--state` → `BATON_STATE_DIR` → `.baton` at the current Git main worktree root.

| Command | Description |
| --- | --- |
| `baton`, `baton open [--no-menubar]` | Start or attach to the background service and open the Web Command Center in your browser |
| `baton start [--no-menubar]` | Start the background service without opening a browser; keeps running after terminal exit |
| `baton status [--json]` | Show service health, manager (CLI or macOS LaunchAgent), active tasks, pending inputs, and running count |
| `baton stop [--cancel-running]` | Gracefully stop the service; refuses while tasks are running unless `--cancel-running` drains and confirms write quiescence |
| `baton logs [--follow]` | View redacted service logs |
| `baton doctor [--json]` | Check Node, Git, supervisor Python, configuration, and service state without calling any model |
| `baton serve [--no-menubar]` | Run in the foreground with the same graceful shutdown guarantees on `Ctrl-C` |
| `baton verify <commit>` | Offline verification of Baton Git commit trailers and evidence chain (no daemon required) |
| `baton memory delete <id>` | Delete a knowledge entry while the service is running |
| `baton project purge <project>` | Pause project execution, confirm quiescence, and purge project knowledge, snapshots, and evidence |
| `baton data cleanup` | Immediately purge expired records according to retention policy |
| `baton migrate rollback --backup <file>` | Two-step ticketed offline schema rollback (see [P6.1 Guide](docs/reports/p6/README.md)) |

---

## Repository Structure

| Path | Description |
| --- | --- |
| [`apps/server/`](apps/server/) | Control kernel, SQLite store, gate engine, Git delivery loop, HTTP/SSE/MCP server, and `baton` CLI (`@baton/server`) |
| [`apps/web/`](apps/web/) | React + TypeScript + CSS Modules Web Command Center (`@baton/web`) |
| [`apps/macos/`](apps/macos/) | Native Swift macOS Menu Bar app and desktop notification integration ([README](apps/macos/README.md)) |
| [`packages/harness/`](packages/harness/) | Python process-tree supervisor, harness adapters, ACP runtime, Seatbelt sandbox, and lab probes ([README](packages/harness/README.md)) |
| [`docs/`](docs/) | Product spec, architecture, technical design, ADRs, prototypes, and phase verification reports ([Index](docs/README.md)) |

---

## Security & Trust Boundaries

In the task draft, use **Maintenance and compatibility authorizations** to bind a maintenance item to a file or approve a specific public API, schema, or configuration change. The delivery report lists each changed hunk and its reviewed target. For dependency updates, the host operator collects an OSV and registry snapshot for the frozen lockfile. [Supported formats and collection command](docs/reports/p6/change-attribution-20261211.md)

Baton is explicit about what it enforces and what it does not claim:

- **No Stored Model Credentials**: Each harness manages its own authentication. Baton never stores model API keys, never copies credential files, and redacts sensitive output from logs and notifications.
- **Worktrees Are Not Security Sandboxes**: Git worktrees isolate files and branches, not OS privileges. Baton does not defend against malicious code executing under your local user account.
- **Merging and pushing**. After DONE, enqueue the candidate in the console. If the target has advanced, Baton reruns all required checks on a new candidate. Conflict resolution requires independent review and another explicit enqueue. With automatic push enabled and a remote configured, enqueueing also authorizes a fast-forward push. If the local branch has unpublished commits outside the queue, Baton merges locally and reports `local_unpushed_commits`. Handle those commits separately before retrying the push.
- **Write protection**. Baton never force-pushes or skips Git hooks. It waits for confirmation that writers have stopped before freezing a candidate or releasing a workspace.
- **Verified vs. Live-Blocked Capabilities**: Automated test coverage, live harness certifications, and remaining live-environment boundaries (such as macOS Seatbelt sandbox certification and desktop notification drills) are tracked transparently in [PROJECT.md](PROJECT.md) and [`docs/reports/`](docs/reports/).

For vulnerability reporting, see [SECURITY.md](SECURITY.md).

---

## Development & Testing

```bash
# Typecheck all workspaces + Prettier formatting check
npm run check

# Preview the tests affected by staged, unstaged and untracked changes
npm run test:changed -- --list
npm run test:changed

# Run a fixed smoke suite or the two Chrome suites
npm run test:fast
npm run test:e2e

# Full test suite: Web build + server unit tests + Chrome E2E + Web Vitest
npm test

# Python harness supervisor & sandbox unit tests
npm run test:harness

# Watch and rebuild the Web UI during development
npm run dev:web
```

The three focused commands build the artifacts they need. Add `-- --list` to preview files without building or running them. `test:changed` follows imports from local changes relative to HEAD. It expands to a workspace or the full suite for unmapped files and shared infrastructure. Root Markdown and `docs/` changes alone select no tests. Static imports cannot capture every runtime dependency, so keep `npm test` as the full regression check. Chrome tests require a local Chrome installation.

When Baton checks its own repository, verify both npm and uv caches in Settings → Dependency Cache. The harness test script uses `VIRTUAL_ENV` when set and falls back to `work/p0/venv`. Offline browser tests on macOS can use a locally installed Chrome Headless Shell. During offline self-checks, Baton runs Codex QA in one sandbox with an isolated local test provider. Ordinary certification uses Codex's native sandbox. See [F06 and F07](docs/reports/p6/42-human-flow-0c52.md).

> **Note**: Scripts prefixed with `live:*` invoke real models and consume quota. Run them only inside isolated `work/p0/` repositories as documented in [packages/harness/SETUP.md](packages/harness/SETUP.md).

---

## Documentation & Contributing

- **Project Status & Roadmap**: [PROJECT.md](PROJECT.md) · [TASK.md](TASK.md) · [Roadmap](docs/internals/roadmap.md) · [Decisions](DECISIONS.md)
- **Specs & Architecture**: [Product Spec](docs/internals/product-spec.md) · [Architecture](docs/internals/architecture.md) · [Technical Design](docs/internals/specs/coordinator-command-center/design.md)
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

---

## License

Released under the [MIT License](LICENSE).

### 记录合并后的交付结果

在 GitHub 仓库 Settings → Webhooks 订阅 `Workflow runs` 和 `Pushes`，内容类型选 `application/json`，启用 TLS 校验。公网 HTTPS 的 `/github` 应转到专用监听器的回环端口。为这个 hook 单独生成随机密钥，同时保存在 GitHub 和宿主上仅所有者可读的文件中。用数值仓库 ID 将其绑定到一个 Baton 项目。

```sh
baton webhook <project-id> <numeric-repository-id> --state <state-dir> \
  --secret-file <owner-only-secret-file> --port 54976 \
  --hook-id <numeric-hook-id>
```

启动时该项目须已注册。每个项目使用一个序号来源，切换前排空旧转发器。监听器验证原始请求的 HMAC，持久化精简事件后返回 202，Baton 暂时离线时自动补投。带 `--hook-id` 时，本机的 GitHub CLI 身份须可读写该仓库的 hooks；监测器每分钟请求 GitHub 发原生 ping，核对 GitHub 保留的投递清单并请求原生重发缺件。相同 GUID 沿用原序号。省略该参数时，应由可信运维端定期触发原生 ping，缺件可在 GitHub 的 Recent Deliveries 中重投。监听器只向 Baton 上报经过验签的最近收件时间。[GitHub 签名验证](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) · [GitHub 原生重投](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks)

把已验证来源的 GitHub `workflow_run` 和 `push` 事件交给运行 Baton 的本地转发器。转发器按仓库映射到固定的 Baton 项目，用本地用户身份调用以下命令。输入是事件 JSON，可重放。

```sh
baton observe <project-id> workflow_run < workflow-run.json
baton observe <project-id> push < push.json
```

仅目标分支上由 push 触发、结论为 failure 的已完成 CI 运行可归因到对应压缩提交。标准 Git revert 消息指向原提交，紧急修复在提交消息末尾使用独立 trailer `Baton-Hotfix-For: <原压缩提交完整 SHA>`。指挥台显示项目累计已观测逃逸缺陷率，`stats_export` 按合并时间选取区间。分子是有任一信号的不同合并交付数，分母是该项目区间内的合并交付数。多个失败或修复可以指向同一次交付。空分母显示无样本。未转发的事件、无法归因的修复、非 Baton 合并不在观测范围内。

要监测断流，每个项目使用一个有持久序号的可信转发器，序号从 1 连续分配，重试沿用原号。转发器每分钟提交一次心跳 JSON，`highest` 是源端已产生的最高序号，`sentAt` 是生成该心跳的 Unix 毫秒时间。没有业务事件时继续发送相同水位的新心跳。

```sh
baton observe <project-id> workflow_run 1 < workflow-run.json
baton observe <project-id> push 2 < push.json
baton observe <project-id> heartbeat < heartbeat.json
baton observe <project-id> replay
```

带序号的投递先在本机状态目录的 `delivery-outbox/` 保存精简归因信息。连接失败时返回非零，服务恢复后用 `replay` 重发。接收端按连续水位确认，缺号或心跳达到三分钟未更新会进入“需要你”。未匹配的信号等待后续投递或心跳重新归因。匹配同一合并的信号关联一个修复草稿。DONE 卡可查看失败基线、实际执行平台、质量分母和抽检结论。[第 6 项验收](docs/reports/p6/delivery-closure-20261211.md)

“今天”显示当前项目需要你决定的事项、等你验收的结果、正在处理的任务和可继续的草稿。同一任务有多个问题时逐项处理。“稍后”只改变顺序。打开报告不会接受结果。选择“暂存到历史”后，可从全部任务恢复。

铃铛和菜单栏分别显示有权查看的待办条数和待验收数。通知定位到原请求或原版报告，过期时从列表重新核对。派工受阻时可前往舰队核对资格与额度，恢复后回到原任务重试。

打开任务详情，先看标题下方的当前进度或待处理事项。右上角“更多操作”提供当前任务可用的操作。等待停写时请先核对停止状态。

- “概览”显示最近三组进展和本阶段要核对的内容。展开一条进展时，新记录会提示你查看，当前行保持原位。
- “执行记录”按日期和阶段列出实际动作，展开可看时间、执行者和来源。有记录的阶段可以直接从进度条进入。
- “证据”用于核对检查、审查和候选依据。验收条件分别标出编号、核对方式和结果。展开 G1、G2、G3 可查看边界与防作弊、语义与契约、沙箱测试的具体规则。
- “任务信息”用于回查契约、范围和任务版本等信息。项目历史仅供参考。

任务进入人工验收时，先核对待验收项及其对应改动，再确认当前候选。执行检查通过后，仍需分别核对审查结论和交付状态。

完成卡会分别提示能否加入合并队列和退回修复。若操作已过期，请刷新后核对当前候选、证据与队列状态。

入队后若目标分支消失或缺少 Git 提交身份，从“需要你”打开合并受阻的事项。恢复原分支或补齐本仓库的提交身份后，可点“重新检查”。放弃这次交付时可在尚未写入且允许移出的条目上选“移出队列”，核对目标后确认。原因变更时请打开最新事项。

远端已收到提交而本地待同步时，先保留好自己的改动，消除文件冲突后点“重新检查本地”。推送结果未知时等待系统核实。只有明确拒推且原授权仍有效时才可重试原推送。

首次升级到数据库 v8 时，既有 `merged` 条目沿用最后更新时间归入区间。升级前已撤销且缺少合并时间的条目计入累计值，区间导出无法为它们归期。
