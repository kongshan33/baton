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

**Baton** is a local-first coordinator that sits on top of your existing coding agents (**Claude Code**, **Codex**, **DSH**, and any **ACP-compatible** agent such as Antigravity or Devin). Instead of trusting agent self-reports or prompt-only guardrails, Baton enforces business state, permissions, checks, and acceptance gates programmatically on a persistent SQLite control kernel.

---

## Key Features

- **Contract-First Orchestration** — Draft structured task contracts (goal, `scope_paths`, acceptance criteria, invariants, and risk level) via a read-only coordinator, or import discussions from existing local agent sessions before any write begins.
- **Multi-Agent Fleet & ACP Onboarding** — Built-in adapters for Claude Code, Codex, and DSH, plus generic ACP agent registration with fingerprint-bound capability certification and explicit role qualification.
- **Three-Stage Anti-Minefield Gates** — Programmatic Gate 1/2/3 verification covering diff scope boundaries, required host checks, tamper recovery, hunk-bound waivers, optional `snapshot_replay` / `sql_explain` plugins, and high-risk red-test locking (`AUTHOR_TESTS`) with host blind-check support (gated behind sandbox certification).
- **Independent Cross-Harness Review** — Excludes the author's harness from reviewing its own candidate (`L0`–`L3` independence), enforces read-only boundaries and structured review contracts, triggers second-repair reassignment, and stops runaway loops with a three-strike circuit breaker.
- **Evidence Chain & Offline Verification** — Anchors repo policies to `base` `.baton/policy.json`, builds a SHA-256 evidence chain, writes structured Git commit trailers, and verifies commits offline with `baton verify <commit>` (no daemon required).
- **Safe Delivery Loop** — Isolates every attempt in a Git worktree, supports turn checkpoints and rollback, serializes merges through a dry-run merge queue, formats Conventional Commits, runs Git hooks without bypassing them, supports non-interactive GPG signing (`gpg-nopin`), and pushes fast-forward only.
- **Unified Local Command Center** — React Web Command Center (4-step onboarding wizard, Agent Fleet, Policy & Checks settings, live SSE task stream, and Merge Queue), operational CLI (`baton`), MCP gateway, and a native Swift macOS Menu Bar app with desktop notifications.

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
2. **Execute in Isolation**: A supervised Python worker runs the assigned agent in a dedicated Git worktree with process-tree tracking and verified stop quiescence.
3. **Verify & Independently Review**: Baton freezes the candidate, runs required checks, routes to an independent certified reviewer, and manages bounded repair or reassignment on failure.
4. **Deliver with Proof**: Only candidates that pass every programmatic gate enter the merge queue, carrying verifiable SHA-256 evidence trailers.

---

## Quick Start

### Prerequisites

- **Node.js** `>=24.15.0 <25`
- **Git** (with standard local configuration)
- **Python 3** (for supervised harness workers; see [packages/harness/SETUP.md](packages/harness/SETUP.md))
- **macOS** (recommended; required for Seatbelt sandboxing and the native Menu Bar app)
- At least one locally authenticated coding agent CLI (e.g., Claude Code, Codex, DSH, or an ACP-compatible agent)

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

On first launch, follow the 4-step **Onboarding Wizard** in the browser to:
1. Pick a local Git repository.
2. Detect and trial-run required checks (with optional dependency cache setup).
3. Review detected commit rules and optional project knowledge.
4. Confirm and open the Command Center.

To add an ACP agent, open **Agent** in the top bar → **Add ACP Agent**, provide the launch command and environment variable names (never values), and run local connection & role certification.

For headless initialization and live harness certification workflows, see [packages/harness/SETUP.md](packages/harness/SETUP.md), [P3 Guide](docs/reports/p3/README.md), and [P4 Guide](docs/reports/p4/README.md).

---

## CLI Reference

State directory resolution order: `--state` → `BATON_STATE_DIR` → `.baton` at the current Git main worktree root.

| Command | Description |
| --- | --- |
| `baton`, `baton open [--no-menubar]` | Start or attach to the background service and open the Web Command Center in your browser |
| `baton start [--no-menubar]` | Start the background service without opening a browser; keeps running after terminal exit |
| `baton status [--json]` | Show service health, active tasks, pending user inputs, and running count (does not start the service) |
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

Baton is explicit about what it enforces and what it does not claim:

- **No Stored Model Credentials**: Each harness manages its own authentication. Baton never stores model API keys, never copies credential files, and redacts sensitive output from logs and notifications.
- **Worktrees Are Not Security Sandboxes**: Git worktrees isolate files and branches, not OS privileges. Baton does not defend against malicious code executing under your local user account.
- **Fail-Closed Delivery**: Baton never auto-merges to remote branches, never force-pushes, never skips Git hooks, and refuses to freeze candidates or release worktrees until write quiescence is confirmed.
- **Verified vs. Live-Blocked Capabilities**: Automated test coverage, live harness certifications, and remaining live-environment boundaries (such as macOS Seatbelt sandbox certification and desktop notification drills) are tracked transparently in [PROJECT.md](PROJECT.md) and [`docs/reports/`](docs/reports/).

For vulnerability reporting, see [SECURITY.md](SECURITY.md).

---

## Development & Testing

```bash
# Typecheck all workspaces + Prettier formatting check
npm run check

# Full test suite: Web build + server unit tests + Chrome E2E + Web Vitest
npm test

# Python harness supervisor & sandbox unit tests
npm run test:harness

# Watch and rebuild the Web UI during development
npm run dev:web
```

> **Note**: Scripts prefixed with `live:*` invoke real models and consume quota. Run them only inside isolated `work/p0/` repositories as documented in [packages/harness/SETUP.md](packages/harness/SETUP.md).

---

## Documentation & Contributing

- **Project Status & Roadmap**: [PROJECT.md](PROJECT.md) · [TASK.md](TASK.md) · [Roadmap](docs/internals/roadmap.md) · [Decisions](DECISIONS.md)
- **Specs & Architecture**: [Product Spec](docs/internals/product-spec.md) · [Architecture](docs/internals/architecture.md) · [Technical Design](docs/internals/specs/coordinator-command-center/design.md)
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

---

## License

Released under the [MIT License](LICENSE).
