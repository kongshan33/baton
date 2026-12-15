# 决策索引

| 决策 | 状态 | 内容 |
| --- | --- | --- |
| [0001：可信交付层](docs/decisions/0001-trusted-delivery-layer.md) | accepted | 差异化定位，不与竞品对接 |
| [0002：顺序依赖](docs/decisions/0002-sequential-base-after-merge.md) | accepted | D-01 方案 A，B 基于 A 合并后的代码 |
| [0003：撤销合并](docs/decisions/0003-revert-as-task.md) | accepted | D-02 方案 A，程序生成 revert 任务 |
| [0004：macOS 菜单栏版](docs/decisions/0004-macos-menubar.md) | accepted | D-03，P7；排期见 0019 |
| [0005：权限渠道](docs/decisions/0005-permission-channels.md) | accepted（部分由 0022 替代） | `identity + channel` 判定；业务高风险已由 0022 收敛到仅指挥台 |
| [0006：审查契约与度量](docs/decisions/0006-review-contract-and-metrics.md) | accepted | 2 次纠正、CP 区间、同源审查默认关闭 |
| [0007：安全边界](docs/decisions/0007-security-boundary.md) | accepted | 不防御以用户权限运行的恶意代码 |
| [0008：知识状态与回滚](docs/decisions/0008-knowledge-states-and-rollback.md) | accepted | retired 状态、整库回滚 |
| [0009：有改动的工作目录](docs/decisions/0009-dirty-worktree.md) | accepted | waiting_clean_worktree，不动用户改动 |
| [0010：修改契约](docs/decisions/0010-revise-stop-then-apply.md) | accepted | 先停写、后应用 |
| [0011：必需检查](docs/decisions/0011-required-checks-offline.md) | accepted | 程序识别、断网运行、依赖缓存 |
| [0012：多项目与提交推送](docs/decisions/0012-multi-project-commit-push.md) | accepted | 压缩提交、签名、只快进推送 |
| [0013：协调者](docs/decisions/0013-coordinator-readonly-cli.md) | accepted（部分由 0018 替代） | 只读 CLI 调查、导入方案、回合检查点；“不做开放式讨论”已由 0018 替代 |
| [0014：终端 TUI](docs/decisions/0014-terminal-ui.md) | superseded | 用户暂缓 TUI，由 0015 替代 |
| [0015：Web 优先 CLI](docs/decisions/0015-web-first-cli.md) | accepted（由 0022 收窄） | `baton` 打开 Web；CLI 管理服务、诊断与只读验签；TUI deferred |
| [0016：React 前端技术栈](docs/decisions/0016-react-frontend-stack.md) | accepted | Vite + React 19 + TypeScript + CSS Modules；「今天」页已迁移，路由、控件库、国际化暂缓 |
| [0017：仓库布局](docs/decisions/0017-monorepo-layout.md) | accepted | `apps/server`、`apps/web`、`packages/harness` 的 npm workspaces；文档统一到 `docs/`；harness 需重新认证 |
| [0018：讨论会话](docs/decisions/0018-discussion-session.md) | superseded（由 0025 移出范围） | 原设计为临时 worktree 全能力讨论会话；已由 0025 正式移出范围 |
| [0019：阶段调整](docs/decisions/0019-phase-adjustments.md) | accepted（由 0024 更新） | P5 出口收窄；P6 与 P7 穿插排期，v0.8 并入 M-A～M-D 并延后外围项 |
| [0020：跨 Agent 项目记忆](docs/decisions/0020-cross-agent-memory.md) | planned | 跨 Agent 项目记忆系统规划（不在 P6/v0.8 范围） |
| [0021：起草页选择开发模型](docs/decisions/0021-draft-developer-model.md) | accepted | 默认自动分配，起草页按需先选已认证开发工具再选模型；仅作用于开发/修复、不重测能力认证；不可用或故障时允许自动改派并清模型覆盖、记偏差 |
| [0022：CLI 运维与只读验签](docs/decisions/0022-cli-ops-and-verify-only.md) | accepted | CLI 仅保留 `open/start/stop/status/logs/doctor/serve` + `verify`；业务与高风险确认全部收敛到 Web 指挥台 |
| [0023：v0.8 可信门禁与策略](docs/decisions/0023-v08-trusted-gates-and-policy.md) | accepted | 三道确定性防雷门禁 + 异构审查（默认 L2）、base 策略信任根、修复熔断追加顺延预算、QA `acceptanceTestPaths`、盲测需沙箱认证 |
| [0024：v0.8 范围聚焦与延后](docs/decisions/0024-v08-scope-focus-and-deferrals.md) | accepted（由 0025 进一步收敛） | 优先补齐 Codex 与 Antigravity 认证，重排 M-A～M-D 里程碑；讨论会话与 Telegram 已由 0025 正式移出，方案拆任务组保持延后 |
| [0025：首批范围瘦身](docs/decisions/0025-scope-trim-batch1.md) | accepted | 正式移出讨论会话（R30）、Telegram 通知/答复、本机会话文件解析、旧工作台残余与内置 DSH 支持；保留 Claude Code、Codex 与通用 ACP |
| [0026：v0.9 架构与性能/冗余计算门禁边界](docs/decisions/0026-v09-architecture-and-performance-gates.md) | proposed（planned） | 确立“运行期测量发现、审查者解释分诊”原则，补充 preload 探针与观测覆盖率、审查轮拆分+覆盖回执、`advisory` 证据门槛与不可解决边界，归入 v0.9 分四期推进 |
| [0027：先验证日常交付，再扩大编排能力](docs/decisions/0027-delivery-first.md) | accepted | 优先保证最终写入与派工可信，按真实任务的人工成本和交付质量决定后续投入，任务 41 分阶段验收 |
| [0028：从日常对话和桌面委托开发工作](docs/decisions/0028-everyday-handoff.md) | proposed | 任务 42 规划快捷委托、原事项处理、已有改动只读检查与独立授权修复，保留 Web 决策边界 |
| [0029：macOS 单层沙箱](docs/decisions/0029-single-seatbelt.md) | accepted | 全进程链只施加一层 Seatbelt，受控同级执行、第三方原生探针预检与离线回归 |

新增记录使用 `docs/decisions/NNNN-short-title.md`，写明背景、选择、影响、验证与状态
（proposed / accepted / superseded）。替代旧决策时保留原因并链接新记录；不把未决定的方案写成现状。
决策的完整推导在 ARCHITECTURE「已决事项」与 design.md「未决事项 · 已决定」，这里只保留结论与链接。
