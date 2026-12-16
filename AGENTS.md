# Baton development

Baton 是本地优先的 coding agent 协调器。以下规则适用于本仓库。

## 开始工作

- 先检查 `git status --short`，保留已有的未提交修改；不要重置、清理或覆盖与当前任务无关的文件。
- 先读 `PROJECT.md`（当前事实）、`TASK.md`（活跃任务）与 `docs/README.md`（文档职责），再按任务查阅 `DECISIONS.md` 与相关决策记录。
- 继续主线或只收到“执行 41.2”“执行 41.2.4”这类编号时，先在仓库根运行 `node tools/task-41.mjs`（默认当前阶段）或在末尾加指定编号。主线语境的“第 N 步”对应 41.N，明确点名历史计划的按该计划。读取决策 0027、`docs/internals/architecture.md`「总体架构」及主规格对应条目。核对本轮目标、涉及节点、必须保留的条件、反例和已有证据。
- 默认连续开发、阶段末统一验收。“执行 41.2”覆盖该阶段全部未完成子项。按依赖顺序连续推进到阶段验收，不在子项之间停下等确认。遇到阻塞先继续能独立推进的工作，保留未验收项。只简报关键进展、实际阻塞和最终结果。
- “执行 41.2.4”只处理指定子项及必要依赖。同一阶段分多次下达或跨会话接续时，复用已有工作和有效证据。子项完成只交接进度，全部子项完成或用户明确要求“验收 41.2”时统一验收。用户另有明确要求时优先执行。
- 明确点名任务 42 的并行指令（如“执行 42 B1”）时，先运行 `node tools/task-42.mjs B1` 读取[分工和交接规则](docs/internals/parallel-42.md)，按实际操作码替换 B1。B/C/D 在各自工作区写入和交付前加 `--ready` 核对当轮基线。切换会话、压缩上下文后重读同一卡和最新交接。只执行点名范围，A 独占共享接口、接入、阶段验收及 TASK.md。代码和用例一起交付，支线默认不运行测试，必要的定向运行按手册登记。开发轮次与支线交接不触发全量回归。41 的断点独立保留。
- 实现前读取 `docs/internals/specs/coordinator-command-center/` 中相关的 `requirements.md`、`design.md`、`tasks.md` 条目，以及对应源码、测试和阶段报告。不要求每次读取全部规格与历史报告。
- 产品规则见 `docs/internals/product-spec.md`，架构见 `docs/internals/architecture.md`，阶段依赖见 `docs/internals/roadmap.md`。UI 工作还需查阅 `docs/internals/design-system.md`（交互与行为）、`docs/internals/visual-spec.md`（视觉令牌与组件外观）与 `docs/prototypes/v2/`。
- `docs/history/design-v0.6.md` 是 v0.6 历史基线，不再作为当前实现依据或更新对象。文档统一放在 `docs/`（见 `docs/README.md`）。

## 事实与实现边界

- 用户当前明确要求优先。已接受决策与规格约束预期行为，代码和实际运行结果证明实现状态；遇到冲突应说明差异，不通过修改文档掩盖缺陷。
- 分开记录 planned、implemented、verified。协议声明、模拟测试、真实 harness 集成与实际用户效果不能互相替代。
- 当前阶段以 `PROJECT.md` 和 `TASK.md` 为准，不因规格完整就宣称功能已实现，不因历史测试通过就宣称当前改动已验证。
- 推理、取消、恢复或其他必需验收被额度、认证、权限等阻塞时，记录 blocked 或未运行；不得将 P0 或相关阶段出口标为通过。
- 能力验证须绑定 harness 版本、配置、环境和证据；升级后复验相关能力。未完成只读边界与报告契约认证的集成不得作为合格审查者。

## 工程与运行约束

- Python 监管代码在 `packages/harness/`；修改 `packages/harness/runtime/worker.py`、`packages/harness/supervisor.py`、`packages/harness/adapters.py` 会改变 Integration 指纹，须重新认证（见 `packages/harness/README.md`）。
- Web 指挥台在顶层 `apps/web/`（React + TypeScript + CSS Modules，决策 0016）；只允许对 `apps/server/src/domain/types.ts` 与 `apps/server/src/server/types.ts` 做 `import type`（`apps/server/tests/unit/web-boundary.test.ts` 检查）。旧原生 JS 工作台已移除（决策 0025）。
- `apps/server/src/` 按职责分目录，依赖只能指向下层（见 `docs/internals/architecture.md`「代码布局」，`apps/server/tests/unit/layers.test.ts` 检查）；新模块放入对应职责目录，不按阶段建目录。
- 在现有 TypeScript、Node.js、SQLite 控制内核上增量实现；业务状态、权限和验收门禁由程序控制，不能仅依赖 Agent 自评或提示词。
- 保留持久化副作用、恢复对账、候选与契约版本绑定，以及停止确认。无法确认执行者停写时，不释放工作区或冻结候选。
- harness 能力探测与真实实验只在 `work/p0/` 的隔离仓库运行，操作方法见 `packages/harness/SETUP.md`。保留总超时、进程归属检查与后代进程清理，不终止无关进程。
- 不修改其他项目或全局 Agent 配置，不自动升级全局工具。各 harness 自行管理登录；不打印、复制或提交凭据、认证文件、完整环境变量或原始会话日志。
- worktree 不等于安全沙箱；只声明已验证的权限边界。不使用广泛权限绕过，不跳过 Git 钩子，不自动合并或部署。

### macOS 单层沙箱（硬约束，决策 [0029](docs/decisions/0029-single-seatbelt.md)）

- 禁止设计依赖嵌套 Seatbelt 的进程链。修改执行器、Agent、角色认证或探针时，检查从控制器到最终工具的完整进程链，包含第三方内部启动的隔离。逐个确认谁施加系统限制、谁拥有写权限、谁负责清理。
- 统一通过 TypeScript 的 `seatbeltCommand` 和 Python 监管器的受控入口构造、预检与路由。业务代码不得直接拼装系统沙箱、调用原生沙箱探针或自行选择外部隔离。受限进程只能走已授权的同级路径，无法证明兼容时在启动前阻断。
- 遇到 `sandbox_apply` 的 EPERM 或退出码 71，优先排查嵌套并记录失败环节。禁止盲目重试、关闭隔离、放宽权限、跳过测试或用宿主通过替代离线验收。保留断网、写入上限、只读依赖、超时、进程回收和停写确认。
- 变更相关链路须补架构门禁与真实离线入口的定向正反例，覆盖第三方探针、错误授权与没有同级通道时的拒绝。未实测的组合单独标明。

## 验证与交付

- Node.js 版本遵循 `package.json`（当前为 `>=24.15.0 <25`）；安装依赖使用 `npm ci --ignore-scripts`。
- 开发中只为复现问题、验证关键改动或排查失败运行必要的定向用例。阶段验证清单按阶段汇总，禁止每个子项、每次回复或每次切换会话都重复跑全量。用户明确要求不测试时跳过并如实注明。
- 日常可用 `npm run test:fast` 做固定冒烟验证，用 `npm run test:e2e` 跑两组 Chrome 测试。先用 `npm run test:changed -- --list` 预览相对 HEAD 的未提交改动影响范围，再决定是否执行 `npm run test:changed`。公共模块和未知依赖可能触发全量，这些入口不能替代阶段末回归。
- 阶段末统一运行一次 `npm run check` 和一次 `npm test`。独立任务在最终交付时执行一次。失败修复后只复测失败项和受影响范围，补跑因中断未执行的检查。记录全量原结果和定向复测结果，不把单项复测写成全量通过。仅在已有结果因改动失效且无法缩小验证范围，或用户明确要求时重跑全量。
- CLI 与 Web 使用 `apps/server/dist/` 与 `apps/web/dist/` 产物（`apps/server/dist/cli` 来自 `apps/server/src/`，`apps/web/dist` 来自 `apps/web/`），直接运行前先执行 `npm run build`；测试编译到 `apps/server/build/`。`npm test` 同时运行前端构建、服务端测试、浏览器端到端（需要本机 Chrome，缺失时跳过）与 Vitest。
- P0 自动测试：`npm run test:harness`；环境准备见 `packages/harness/SETUP.md`。
- 真实集成按相关阶段说明运行，记录版本、命令、结果和限制，与模拟测试分开。真实调用会产生模型用量，不把 live 脚本作为普通单测随手运行；P0 真实用例保持串行。
- 交付时说明改动、验证结果及未验证项；测试失败或未运行须如实报告。
- 主线每轮结束前更新 `TASK.md`，写明子项编号、已验证事实、阻塞与下一步。41.2 起在阶段报告里按子项编号列出证据。核对正常入口正反例、默认回归和真实验收，附报告后才能勾选和切换阶段。必需证据缺失时保留当前阶段。目标架构改变按决策 0027 留痕，同时核对 Mermaid、SVG 与相关测试，不通过放宽验收结项。

## 文档维护

- 按 `docs/README.md` 只同步受影响的文档职责：能力变化更新 `PROJECT.md`，活跃队列变化更新 `TASK.md`，使用方法变化更新 `README.md`。
- 需求或设计变化先改 `docs/internals/specs/coordinator-command-center/`，再同步产品与架构文档。技术设计只保留规格 `design.md` 一份，其他文档链接它，不另建副本。
- 长期决策写入 `docs/decisions/NNNN-short-title.md` 并更新 `DECISIONS.md`；保留被替代决策的原因与新记录链接。
- 阶段验收报告与证据放在 `docs/reports/pN/`；验收勾选须附证据，不将原型或设计中的功能当成产品现状。

## Git commit messages

- 提交前检查 contribution guide、适用的 `AGENTS.md`、Git 提交配置与最近的提交标题，遵循显式仓库或用户约定。
- 提交前必须审阅 `git diff --cached --stat` 与 `git diff --cached`，仅提交当前任务的相关改动。
- 无其他显式约定时使用 `<type>(<scope>): <summary>` 或 `<type>: <summary>`；type 为 `feat`、`fix`、`docs`、`refactor`、`perf`、`test`、`build`、`ci`、`chore` 或 `revert`，scope 仅在有助于识别范围时使用。
- summary 使用英文、小写字母开头的祈使句，准确描述暂存改动；首行不超过 72 个字符，末尾不加句号，避免泛泛的描述或仅写工单号。
- 钩子拒绝提交时修正原因并重试，禁止绕过钩子。
