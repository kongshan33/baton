# 当前任务

完整任务清单与依赖在 [tasks.md](.kiro/specs/coordinator-command-center/tasks.md)，
需求与设计在同目录的 requirements.md、design.md。本文件只列当前阶段的活跃队列。
阶段顺序见 [DEVELOPMENT_ROADMAP](docs/internals/roadmap.md)，已实现状态见 [PROJECT](PROJECT.md)。

## v0.7 规格（2026-11-20）

- [x] 需求 R1～R31、技术设计 1～25 节（Property 1～113）、实施任务清单（2026-11-23 补：草稿页选择开发模型 R3.9、R6.14～18、Property 113、决策 0021；2026-11-22 补：macOS 菜单栏版 R31 与任务 33、34；三个任务入口与推送合并、任务上下文续接、背景要点、讨论会话 R30、导入向导直接扫描、三类操作只在指挥台）。
- [x] 竞品对照、产品规则与架构文档同步到 `docs/`。
- [x] v2 原型 00～09（`docs/prototypes/v2/`，2026-11-22 补齐与需求对照的缺口：通知面板、任务组、回合检查点、改派、知识管理、连接状态、统计等；只用中性灰，Agent 用品牌图标）。
- [ ] 待确认：协调者重建上下文的 144 KiB 分配（契约 32、决定 48、消息 40、git 8、背景要点 16，design 第 21.3 节），以及续接会话“上下文超过 60% 就重建”的阈值。
- [ ] 待确认：任务组采用根任务加子任务的结构（design 第 22 节）。

## P5 收尾（当前阶段）

- [x] 1 测试基础与迁移框架：`PRAGMA user_version` 逐级迁移，迁移前 `VACUUM INTO` 备份（2026-11-20，模拟测试，
  `apps/server/tests/unit/migrations.test.ts`）；知识状态迁移、墓碑与 `migrated_ids` 已在任务 9.5 补上。
- [x] 2～9（2026-11-21，模拟测试，见 [P5 说明](docs/reports/p5/README.md)）：能力观测追加、审查契约与纠正、CP 指标、
  门禁纯函数、unknown 去重、改派与交接、人工介入度量、知识状态与保留清除、离线迁移回滚。
- [ ] 10 真实探测与样本（2026-11-21 已运行，[证据](docs/reports/p5/live-2026-11-21.json)）：DSH 获审查角色，结构化输出与同会话
  纠正探测通过，17 个真实任务 16 DONE。缺：真实跨 harness 改派样本（未发生额度/认证失败）、Codex 审查只读探测。
- [x] 11.3 候选冻结排除未跟踪工具缓存，逐路径记录在候选上。隔离 Git 仓库回归复现样本 11 的字节码生成，并验证已跟踪缓存仍进入候选（`apps/server/tests/unit/workspace-handoff.test.ts`）。
- [ ] 11 检查点：P5-04 已于 2026-11-23 在重组后的代码上通过[本地演练](docs/reports/p5/retention-drill-2026-11-23.json)，界面保留提示随 P6-f。P5-05 已通过，P5-01 仍缺一次真实跨 harness 恢复。
验收条件（2026-11-22 起，决策 0019）：P5-01、P5-04、P5-05 与 11.3。P5-02、P5-03 不再是 P5 出口，改到 P6.1 之后的日常使用中收集，
作为 P6 出口的前置条件。真实样本只在 `work/p0` 隔离仓库运行，与模拟测试分开记录；被额度、认证或系统权限阻塞的项记为
`blocked` 或 `未运行`，不记为通过。

## 工程结构与终端入口（2026-11-21，进行中）
- [x] 仓库改为 `apps/server`、`apps/web`、`packages/harness` 的 npm workspaces，文档统一到 `docs/`（决策 0017，2026-11-22；Linux 沙箱中测试结果与迁移前一致；[macOS 本机复跑通过，2026-11-23](docs/reports/p5/report.md#2026-11-23-目录重组后复跑-p5-04)）。
- [ ] 目录重组后重新认证 harness（`npm run live:certify`，本机 `.baton` 与 `work/p0/p5-live/state`），并验证 CI。
- [x] 开源基础文件、MIT 许可证、CI（未在 GitHub 上运行）。
- [x] `apps/server/src/` 按职责重组，依赖方向由 `apps/server/tests/unit/layers.test.ts` 检查；`scripts/` 拆为 `packages/harness/`；`npm run build` 只编译 `apps/server/src/`。
- [x] tasks 31.1 发现文件、默认端口 4870、协议版本与兑换码（模拟测试 `apps/server/tests/unit/service.test.ts`，未用真实浏览器演练）。
- [x] 命令体验重设计（决策 0015）：Web 为主界面；TUI 暂缓。
- [x] tasks 31.2～31.4 统一入口、状态目录、后台生命周期与受控停止、status/doctor/logs（2026-11-21，模拟测试 `apps/server/tests/unit/baton-cli.test.ts`）。
- [x] 本机 `.baton` 初始化为 Libitu 项目，三个 harness 重新认证（2026-11-21，`npm run live:certify`）。
- [ ] tasks 31.5 真实演练。已验本机 Chrome 兑换一次性链接、PTY 挂断后同一 daemon PID 存活。剩余真实 harness 活动执行拒停、`stop --cancel-running` 与停写确认。见 [CLI 实测](docs/reports/p6/cli-live.md)。
- [x] 「今天」页迁移到 React（决策 0016，2026-11-21）：Vite + React 19 + TypeScript + CSS Modules + TanStack Query；旧 `apps/server/src/web/today.*` 已删除。路由、控件库、国际化暂缓，见决策表。
- [ ] 其余视图（tasks 29.2～29.10）与旧工作台 `/workspace` 迁移；迁完后删除 `apps/server/src/web/`。
- [x] 已修：`agents_list` 对每个 Integration 重新哈希整个二进制（Codex 287 MB、Claude 190 MB），一次调用 12～17 秒且阻塞整个服务。现在文件摘要按 `dev:ino:size:mtime:ctime`（纳秒）缓存，服务启动后后台异步预热：`agents_list` 首次 279 毫秒、之后约 10 毫秒，预热期间 `/health` 保持 10 毫秒级响应，已注册指纹不变，无需重新认证（2026-11-21，`apps/server/tests/unit/file-hash.test.ts`）。
- TUI（原 31.3）移出当前队列；Rust 重写与 React 改造不作为本轮入口工作的前提，未来另行决策。
## P6.1 地基（Wave 1 已完成实现与实测，部分跨波次出口项待后续切片闭环）

阶段拆分与理由见 [roadmap](docs/internals/roadmap.md)「P6 里程碑」，Wave 1 验证结论与证据索引见 [P6.1 报告](docs/reports/p6/report.md) 与 [evidence.json](docs/reports/p6/evidence.json)。P6.1 只动服务层与界面骨架，现有流程照常可用。

- [x] 12 v6 迁移与事件解码（5 个子任务，`migrations-v6.test.ts`）
- [x] 13 身份与权限渠道：identity 加 channel，`requireHighRisk` 单点检查、本机凭据与兑换码（7 个子任务，`prop-21/42/43.test.ts`、[cli-live](docs/reports/p6/cli-live.md)）
- [x] 14 同源审查设置与迁移回滚票据（3 个子任务，`p6-same-source.test.ts`）
- [x] 15 项目注册表与切换，按项目分区、仓库可用性与移除项目（7 个子任务，`prop-68/70/71.test.ts`）
- [x] 16 必需检查识别、断网沙箱与依赖缓存（25 个子任务）：识别、试跑、集合确认与授权绑定已接通并通过 `prop-53～59/63～67`、`p6-detect-golden`、`p6-checks`、`p6-sandbox`；16.25 macOS 15.8.1 断网/构建探针与隔离仓库缓存构建 + 三项试跑完成，`npm:test` `baseline_fail` 根因已核清并修复 `$TMPDIR` 外层 `.git` 泄漏与 `batonRoot` 解析，见 [P6.1 报告](docs/reports/p6/report.md)。
- [x] 29.1 React 页面骨架：中性灰令牌（Today 页 8 张视觉基准已在 `work/p0/web-shots-wave1/` 重拍）、五区域切换、通知面板、连接横幅（含 410 全量重同步）、项目切换器、`ActionButton` 30 秒超时保留输入（`apps/web/src/Shell.test.tsx`、`web-e2e.test.ts`）
出口：P6-14、30、34、35 已通过；P6-13（旧设置面板仍留“退出登录”，待 29.7）、P6-28（待 28.1 CLI 子命令、18.1 答复与 28.4 Telegram）、P6-31（待 18.6 契约修订、21 合并队列与 28.1 CLI）保持开放。

P6.1 之后是 P7a（tasks 33：菜单栏外壳、LaunchAgent 托管与自愈、单实例、停止确认、开机自启），再进入 P6.2。

- [ ] P7a 集成验收：2A 原生外壳、状态汇总与专项测试已交付。接入 HTTP/SSE、CLI 托管发现和 macOS CI 后，执行 33.8 和 31.5 剩余真实演练。见 [交接说明](apps/macos/README.md)。

P6 启动前要确认：P5-02（知识 A/B）与 P5-03（真实运行中的重复通知、错误归属等）需要大量真实任务样本，靠隔离仓库很难攒够。建议 P5 只以 P5-01、P5-04、P5-05 和候选冻结修复为出口，P5-02、P5-03 在 P6.1 之后的日常真实使用中收集，作为 P6 出口的前置条件。这会改变 P5 的出口定义，需要你决定。
