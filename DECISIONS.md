# 决策索引

| 决策 | 状态 | 内容 |
| --- | --- | --- |
| [0001：可信交付层](docs/decisions/0001-trusted-delivery-layer.md) | accepted | 差异化定位，不与竞品对接 |
| [0002：顺序依赖](docs/decisions/0002-sequential-base-after-merge.md) | accepted | D-01 方案 A，B 基于 A 合并后的代码 |
| [0003：撤销合并](docs/decisions/0003-revert-as-task.md) | accepted | D-02 方案 A，程序生成 revert 任务 |
| [0004：macOS 菜单栏版](docs/decisions/0004-macos-menubar.md) | accepted | D-03，P7；排期见 0019 |
| [0005：权限渠道](docs/decisions/0005-permission-channels.md) | accepted | 指挥台与本机 CLI 为最高权限 |
| [0006：审查契约与度量](docs/decisions/0006-review-contract-and-metrics.md) | accepted | 2 次纠正、CP 区间、同源审查默认关闭 |
| [0007：安全边界](docs/decisions/0007-security-boundary.md) | accepted | 不防御以用户权限运行的恶意代码 |
| [0008：知识状态与回滚](docs/decisions/0008-knowledge-states-and-rollback.md) | accepted | retired 状态、整库回滚 |
| [0009：有改动的工作目录](docs/decisions/0009-dirty-worktree.md) | accepted | waiting_clean_worktree，不动用户改动 |
| [0010：修改契约](docs/decisions/0010-revise-stop-then-apply.md) | accepted | 先停写、后应用 |
| [0011：必需检查](docs/decisions/0011-required-checks-offline.md) | accepted | 程序识别、断网运行、依赖缓存 |
| [0012：多项目与提交推送](docs/decisions/0012-multi-project-commit-push.md) | accepted | 压缩提交、签名、只快进推送 |
| [0013：协调者](docs/decisions/0013-coordinator-readonly-cli.md) | accepted（部分由 0018 替代） | 只读 CLI 调查、导入方案、回合检查点；“不做开放式讨论”已由 0018 替代 |
| [0014：终端 TUI](docs/decisions/0014-terminal-ui.md) | superseded | 用户暂缓 TUI，由 0015 替代 |
| [0015：Web 优先 CLI](docs/decisions/0015-web-first-cli.md) | accepted | `baton` 打开 Web；CLI 管理服务与诊断；TUI deferred，命令待实现 |
| [0016：React 前端技术栈](docs/decisions/0016-react-frontend-stack.md) | accepted | Vite + React 19 + TypeScript + CSS Modules；「今天」页已迁移，路由、控件库、国际化暂缓 |
| [0017：仓库布局](docs/decisions/0017-monorepo-layout.md) | accepted | `apps/server`、`apps/web`、`packages/harness` 的 npm workspaces；文档统一到 `docs/`；harness 需重新认证 |
| [0018：讨论会话](docs/decisions/0018-discussion-session.md) | accepted | 讨论会话在临时 worktree 中以全部能力运行；R6.3 收窄为不产生可交付写入；只做只读预览，不做交互式终端与编辑器 |
| [0019：阶段调整](docs/decisions/0019-phase-adjustments.md) | accepted | P5 出口收窄（P5-02、P5-03 移到 P6 出口）；P6 拆为 P6.1～P6.5；P7 拆为 P7a（P6.1 后）与 P7b（P6.3 后） |
| [0021：起草页选择开发模型](docs/decisions/0021-draft-developer-model.md) | accepted | 默认自动分配，起草页按需先选已认证开发工具再选模型；仅作用于开发/修复、不重测能力认证；不可用或故障时允许自动改派并清模型覆盖、记偏差 |

新增记录使用 `docs/decisions/NNNN-short-title.md`，写明背景、选择、影响、验证与状态
（proposed / accepted / superseded）。替代旧决策时保留原因并链接新记录；不把未决定的方案写成现状。
决策的完整推导在 ARCHITECTURE「已决事项」与 design.md「未决事项 · 已决定」，这里只保留结论与链接。
