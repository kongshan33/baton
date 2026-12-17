<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/baton-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/baton-logo.svg" />
  <img alt="Baton" src="docs/assets/baton-logo.svg" width="248" />
</picture>

<p>
  Delegate tasks to Claude Code, Codex, and ACP agents — and land to Git only with contract-bound checks, independent review, and verifiable proof.
</p>

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-1A1A1A.svg?style=flat-square" /></a>
  <img alt="Node.js >=24.15.0 <25" src="https://img.shields.io/badge/node-%3E%3D24.15%20%3C25-1A1A1A.svg?style=flat-square" />
  <img alt="Local-First" src="https://img.shields.io/badge/architecture-local--first-1A1A1A.svg?style=flat-square" />
  <img alt="Protocol: ACP + MCP" src="https://img.shields.io/badge/protocol-ACP%20%2B%20MCP-1A1A1A.svg?style=flat-square" />
</p>

<p>
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

</div>

---

## Why Baton?

Most multi-agent tools focus on **running more coding agents in parallel**. What remains hard is **trusting their output enough to merge without reading every line or babysitting every run**.

**Baton** runs locally on top of your existing coding agents (**Claude Code**, **Codex**, and any **ACP-compatible** agent such as Antigravity). Instead of relying on prompt discipline or model self-reports, Baton enforces contracts, role qualification, offline checks, cross-harness review, and Git delivery on a single-writer SQLite control kernel ([Decision 0001](docs/decisions/0001-trusted-delivery-layer.md) · [Decision 0027](docs/decisions/0027-delivery-first.md)).

| Concern | Typical Multi-Agent Runners | Baton |
| --- | --- | --- |
| **Acceptance verdict** | Prompt rules, agent summaries, or manual diff reading | Programmatic gates (`G1`/`G2`/`G3`) bound to the exact candidate tree and `spec_version`; any edit invalidates old evidence |
| **Code review** | Manual review or prompt-based committee skills | Forced cross-harness / cross-family independent review (`L2`/`L3`) with structured `file:line` schemas; blocks rather than falling back to self-review |
| **Agent readiness** | Assume any installed CLI can run any task | Real probe certification per role (`Developer`, `Independent Reviewer`, `QA Author`) bound to tool version and supervisor fingerprint |
| **Stop, handoff & crash** | Background processes may keep writing; humans relay context | Python process-tree guard & single-layer macOS sandbox confirm stop-write before freezing, reassigning, or reconciling after restart |
| **Landing to Git** | One-click merge or PR directly from a finished run | Separate accounting for **DONE**, **Accept**, **Enqueue**, **Local Merge**, **FF Push**, and **Local Sync**; replays & rechecks on target drift with offline-verifiable `baton verify <commit>` trailers |
| **Control & after-merge** | Any channel or agent can trigger actions; ends at merge | High-risk approvals stay strictly in the local Web Command Center ([Decision 0022](docs/decisions/0022-cli-ops-and-verify-only.md)); post-merge CI failures, reverts, and hotfixes feed back into deduplicated repair drafts |

---

## System Architecture

Baton runs as a single local service (`Node.js + TypeScript + SQLite`) with out-of-process Python supervision and check/Git workers. Decision making, external execution, and read-only UI presentation are strictly separated ([Architecture & Code Map](docs/internals/architecture.md#总体架构)).

```mermaid
flowchart TD
    UI["Web Command Center · MCP · macOS"] --> API["App API & Permission Checks"]
    API --> CMD["Task Command Handling"]
    CMD --> CORE["Task State Machine"]

    CORE --> S["Unified Scheduler & Eligibility"]
    CORE --> G["Unified Gate Verdict"]
    CORE --> M["Merge State Machine"]

    S --> DB[("SQLite Facts & Evidence")]
    G --> DB
    M --> DB
    CORE --> DB

    DB --> Q["Persistent Execution Queue"]
    Q --> A["Agent Executor"]
    Q --> C["Check Executor"]
    Q --> W["Git Operations Executor"]

    A --> R["Execution Receipts & Recovery Reconciliation"]
    C --> R
    W --> R
    R --> CORE

    DB --> V["Tasks, Inbox & Delivery Reports"]
    V --> UI
```

### Four Core Architectural Boundaries

1. **`UI → API → CMD → CORE`**: Web, MCP, and macOS Menu Bar carry distinct channel permissions. Only an authorized user in the Web Command Center confirms high-risk business actions (contract start, policy trust, waivers, merge enqueue). The CLI is reserved for service operations and offline verification (`baton verify`).
2. **`CORE → S / G / M → DB`**: A single-writer SQLite control kernel owns all task facts and evidence, unifying role/capacity scheduling (`S`), programmatic gate verdicts (`G`), and serialized merge transitions (`M`).
3. **`DB → Q → A / C / W → R → CORE`**: Execution intent is persisted before any external side effect runs. Agent launches (`Effect` / `Attempt`), offline checks, and Git merge operations (`operations`) execute out-of-process and must reconcile receipts, versions, and stop-write quiescence (`R`) before advancing state.
4. **`DB → V → UI`**: Today's inbox, task details, merge queue, and delivery reports are read-only projections from SQLite facts. Model self-evaluations and frontend state hold no approval authority; missing evidence is surfaced explicitly.

### End-to-End Delivery Loop

![Baton End-to-End Trusted Delivery Flow](docs/assets/delivery-flow-en.svg)

---

## Main Flows

### 1. Unified Command Center (`Today`)

Start from a plain goal, import a discussion via MCP (`baton_propose_task`) or paste, trigger macOS **Quick Input** (`Option+B`), or switch to **Check changes** for read-only inspection of existing commits and workspace selections. **Today** separates items requiring your decision, completed results waiting for acceptance, in-progress runs, and drafts — while the top-right bell aggregates across authorized projects.

![Today Command Center](docs/assets/screenshots/en/01-today.png)

### 2. Chat-Native Task Delegation & Draft Card (`Codex` + MCP)

Propose a task directly from your coding agent chat over MCP (`baton_propose_task`) and render the interactive **Baton Draft Snapshot** card inline (`baton_draft_card`). You can expand and check off acceptance criteria as read right inside Codex without triggering execution, then click **Review in Web** to open the exact same draft revision in the Web Command Center for final confirmation.

![Proposing a Baton Draft and Opening the Checklist Card in Codex](docs/assets/screenshots/en/07-codex-draft-card.png)

### 3. Contract-First Authorization (`Task Draft`)

Before any worktree is created or any file is modified, Baton locks in `scope_paths`, invariants, acceptance criteria with explicit verification bindings (`Command` or `Independent review`), risk level, attempt budget, and L2/L3 role preflight readiness. Saving edits and confirming execution are separate, revision-bound decisions.

![Draft Contract Confirmation](docs/assets/screenshots/en/02-draft-contract.png)

### 4. Isolated Execution & Live Progress (`Task Details`)

Each development attempt runs in an isolated Git worktree with a readable local branch (`baton/<slug>`), supervised by a Python process-tree guard (`packages/harness/`) with verified stop-write quiescence. Task Details displays the live pipeline stage, attempt deadline, recent activity, execution journal, and turn checkpoints.

![Running Task Details](docs/assets/screenshots/en/03-task-detail.png)

### 5. Programmatic Gates & Independent Review (`Delivery Report`)

Once the developer confirms stop-write, Baton freezes the candidate and evaluates three programmatic gates — **G1** Scope & Integrity (path boundaries, hunk attribution, AST rules), **G2** Semantics & Contract (policy trust root, optional `snapshot_replay` / `sql_explain` plugins), and **G3** Offline Sandbox Tests — then routes to a certified **independent cross-harness reviewer** (`L2`/`L3`, excluding the author's harness/model family) with candidate-bound structured JSON schemas and four redline checks.

![Evidence-Backed Delivery Report](docs/assets/screenshots/en/04-delivery-report.png)

### 6. Serialized Merge Queue & Verifiable Receipts (`Merge Queue`)

Reaching `DONE` never mutates your target branch automatically. When you explicitly enqueue a candidate, Baton replays changes if the target branch moved, reruns all required checks, demands independent review for any conflict resolution, executes Git hooks without bypassing them, supports non-interactive GPG signing (`gpg-nopin`), pushes fast-forward only, and records **Enqueued**, **Merge Commit**, **Remote Push**, and **Local Sync** separately — with SHA-256 commit trailers verifiable offline via `baton verify <commit>`.

![Merge Queue and Delivery Receipt](docs/assets/screenshots/en/05-merge-queue.png)

### 7. Certified Multi-Agent Fleet (`Agent Fleet`)

Built-in adapters for **Claude Code** and **Codex**, plus generic **ACP** onboarding (such as Antigravity). Local CLI discovery is strictly separated from runtime fingerprint-bound role certification (`Developer`, `Independent Reviewer`, `QA Author`). Changing supervisor scripts or tool versions invalidates stale certifications automatically.

![Multi-Agent Fleet](docs/assets/screenshots/en/06-agent-fleet.png)

---

## Key Capabilities

- **Everyday Multi-Entry Delegation**: Draft from the Web Command Center (with optional on-device dictation), push structured proposals from external agents over MCP (`baton_propose_task`), inspect read-only draft checklists in chat (`baton_draft_card`), or capture quick tasks via the native Swift macOS Menu Bar app ([`apps/macos/README.md`](apps/macos/README.md)).
- **Read-Only Inspection & Linked Repair**: Inspect two fixed local branch commits or specific staged/working-tree file selections in a private copy with offline checks. Read-only inspections never grant merge permissions; verified failures on fixed commits can be turned into a separately authorized repair draft that re-validates the full combined diff.
- **Bounded Recovery & Split Workflows**: Automatic repair loops with second-repair reassignment and a three-strike circuit breaker; manual **Retry review** after review timeouts reusing valid checks; explicit owner-approved attempt extensions; and interactive **Review split** when frozen changes exceed review size limits.
- **Crash-Safe Operations & Single-Layer Sandboxing**: Long checks and Git steps run out-of-process via SQLite `operations` with restart reconciliation across unclaimed, running, and uncommitted windows. On macOS, Baton enforces a strict **single-layer Seatbelt** architecture ([Decision 0029](docs/decisions/0029-single-seatbelt.md)) to prevent nested sandbox failures while preserving offline isolation and stop-write verification.
- **Evidence Chain & Offline Verification**: Anchors repository rules to `base` `.baton/policy.json`, supports time-bounded hunk-bound waivers, builds a SHA-256 evidence chain into Git commit trailers, and verifies delivered commits offline with `baton verify <commit>` (no running daemon required).

---

## Quick Start

### Prerequisites

- **Node.js** `>=24.15.0 <25`
- **Git** (standard local configuration)
- **Python 3** (for supervised harness workers; see [packages/harness/SETUP.md](packages/harness/SETUP.md))
- **macOS** (recommended; required for Seatbelt sandboxing and the native Menu Bar app)
- At least one locally authenticated coding agent CLI (**Claude Code**, **Codex**, or an **ACP-compatible** agent)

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

> You can also run CLI commands directly from the repository with `npm run baton -- <command>`.

### Launch the Command Center

```bash
# Start (or connect to) the local background service and open the Web Command Center
baton
```

1. **Add a project**: Select a local Git repository (or paste its path). Choose **Add project only** to jump straight into **Today**, or configure branch, checks, and caches immediately.
2. **Certify your fleet**: Open **Agent Fleet** to discover installed CLIs or add an ACP agent, then run per-role certification (Developer, Independent Reviewer, QA Author).
3. **Confirm required checks**: Under **Settings → Checks**, run offline trials on candidate check commands (adjusting per-check timeouts or building npm/uv dependency caches as needed) and confirm the required check set.
4. **Delegate or inspect**: From **Today**, submit a goal, import a discussion from your agent via MCP, or switch to **Check changes** to run an isolated read-only inspection.

For headless setup and live harness certification workflows, see [packages/harness/SETUP.md](packages/harness/SETUP.md).

---

## CLI Reference

State directory resolution order: `--state` → `BATON_STATE_DIR` → `.baton` at the current Git main worktree root.

| Command | Description |
| --- | --- |
| `baton`, `baton open [--no-menubar]` | Start or attach to the background service and open the Web Command Center via a one-time link |
| `baton start [--no-menubar]` | Start the background service without opening a browser; continues running after terminal exit |
| `baton status [--json]` | Show service health, manager (CLI or LaunchAgent), active tasks, pending inputs, and running count |
| `baton stop [--cancel-running]` | Gracefully stop the service; refuses while executions are active unless `--cancel-running` drains and confirms stop-write |
| `baton logs [--follow]` | View redacted service logs |
| `baton doctor [--json]` | Check Node, Git, supervisor Python, configuration, and service state without calling any model |
| `baton serve [--no-menubar]` | Run in the foreground with the same graceful shutdown guarantees on `Ctrl-C` |
| `baton verify <commit>` | Offline read-only verification of Baton Git commit trailers, policy hash, and Gate 1 rules (no daemon required) |
| `baton webhook <project> <repo-id> ...` | Receive signed GitHub `workflow_run` and `push` webhooks for post-merge delivery observation |
| `baton observe <project> <event\|heartbeat\|replay>` | Import trusted GitHub delivery events or heartbeats with sequence tracking and outbox replay |
| `baton memory delete <id>` | Delete a project knowledge entry while the service is running |
| `baton project purge <project>` | Pause project execution, confirm stop-write, and purge project knowledge, snapshots, and evidence |
| `baton data cleanup` | Immediately purge expired records according to retention policy |
| `baton migrate rollback --backup <file>` | Two-step ticketed offline database schema rollback |

---

<a id="记录合并后的交付结果"></a>

## Post-Merge Delivery Observation

Baton can track post-merge signals — failed CI runs on the target branch, standard Git reverts, and emergency hotfixes carrying the commit trailer `Baton-Hotfix-For: <full-squash-commit-sha>` — and attribute them back to merged deliveries in **All Tasks → Statistics** and deduplicated repair drafts.

### Option 1: Signed GitHub Webhook Listener

Subscribe to `Workflow runs` and `Pushes` (`application/json`, TLS verification enabled) in your GitHub repository settings, forward public HTTPS `/github` to the local loopback listener, and store the shared webhook secret in an owner-only file:

```bash
baton webhook <project-id> <numeric-repository-id> --state <state-dir> \
  --secret-file <owner-only-secret-file> --port 54976 \
  --hook-id <numeric-hook-id>
```

The listener verifies GitHub's HMAC signature, persists minimal attribution payloads, returns `202`, and replays automatically if Baton is temporarily offline. Passing `--hook-id` enables periodic native ping monitoring and missing-delivery redelivery via the local `gh` CLI.

### Option 2: Sequenced Local Forwarder (`baton observe`)

Feed verified `workflow_run` and `push` JSON payloads with monotonically increasing sequence numbers (plus 1-minute heartbeats to detect stream gaps or silence):

```bash
baton observe <project-id> workflow_run 1 < workflow-run.json
baton observe <project-id> push 2 < push.json
baton observe <project-id> heartbeat < heartbeat.json
baton observe <project-id> replay
```

Sequenced deliveries buffer in `<state-dir>/delivery-outbox/` and surface sequence gaps or 3-minute heartbeat stalls under **Needs You** ([Delivery Closure Report](docs/reports/p6/delivery-closure-20261211.md)).

---

## Repository Structure

| Path | Description |
| --- | --- |
| [`apps/server/`](apps/server/) | Control kernel, SQLite store & migrations, gate engine, Git delivery loop, HTTP/SSE/MCP server, and `baton` CLI (`@baton/server`) |
| [`apps/web/`](apps/web/) | React 19 + TypeScript + CSS Modules Web Command Center (`@baton/web`) |
| [`apps/macos/`](apps/macos/) | Native Swift macOS Menu Bar app, Quick Input (`Option+B`), and desktop notifications ([README](apps/macos/README.md)) |
| [`packages/harness/`](packages/harness/) | Python process-tree supervisor, harness adapters, ACP runtime, Seatbelt sandbox, and probes ([README](packages/harness/README.md)) |
| [`docs/`](docs/) | Product spec, architecture, technical design, ADRs, prototypes, and phase verification reports ([Index](docs/README.md)) |

---

## Security, Trust Boundaries & Verification Status

Baton separates **programmatically enforced invariants** from **non-goals and current live-environment limits**:

- **No Stored Model Credentials**: Each agent harness manages its own login. Baton never stores model API keys, never copies credential files, and redacts sensitive output from logs and notifications.
- **Worktrees Are Not Security Sandboxes**: Git worktrees isolate files and branches, not OS user privileges. Baton does not defend against malicious code running under your local user account ([Decision 0007](docs/decisions/0007-security-boundary.md)).
- **Write & Push Safety**: Baton never force-pushes, never skips Git hooks, never merges automatically on `DONE`, and refuses to freeze a candidate or release a workspace until stop-write quiescence is confirmed. If a local branch contains unpushed commits outside the merge queue, Baton merges locally and reports `local_unpushed_commits`.
- **Transparent Verification Tracking**: Planned designs, implemented code, automated tests, live harness certifications, and unverified boundaries (such as production host blind-check enablement and longitudinal human-time sampling) are tracked separately in [PROJECT.md](PROJECT.md), [TASK.md](TASK.md), and [`docs/reports/`](docs/reports/).

For vulnerability reporting, see [SECURITY.md](SECURITY.md).

---

## Development & Testing

```bash
# Typecheck all workspaces + Prettier formatting check
npm run check

# Preview or run tests impacted by uncommitted changes relative to HEAD
npm run test:changed -- --list
npm run test:changed

# Fixed smoke suite or Chrome E2E suites
npm run test:fast
npm run test:e2e

# Full regression: Web build + server unit/acceptance tests + Chrome E2E + Web Vitest
npm test

# Python harness supervisor & sandbox unit tests
npm run test:harness

# Watch and rebuild the Web UI during development
npm run dev:web
```

> **Note**: Scripts prefixed with `live:*` invoke real models and consume quota. Run them serially only inside isolated `work/p0/` repositories as documented in [packages/harness/SETUP.md](packages/harness/SETUP.md). When running Baton against its own repository, verify both npm and uv caches under **Settings → Dependency Cache**; offline macOS Chrome tests can use a locally installed Chrome Headless Shell.

---

## Documentation & Contributing

- **Status & Decisions**: [PROJECT.md](PROJECT.md) · [TASK.md](TASK.md) · [Decisions Index](DECISIONS.md) · [Roadmap](docs/internals/roadmap.md)
- **Specs & Architecture**: [Architecture](docs/internals/architecture.md) · [Product Spec](docs/internals/product-spec.md) · [Positioning & Competitive Analysis](docs/internals/competitive.md) · [Technical Design](docs/internals/specs/coordinator-command-center/design.md)
- **Contributing**: Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

---

## License

Released under the [MIT License](LICENSE).
