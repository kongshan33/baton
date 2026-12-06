# Baton

本地优先的 coding agent 协调器。已完成 P0～P4：通过持久化工作流自动推进开发、候选检查、独立审查、有限修复与最终验收。多 Agent 协同：内置 Codex、Claude Code、DSH 适配器承担已验证的开发任务，并支持注册兼容 ACP 协议的 Agent（如 Antigravity、Devin 等），经能力认证后承担相应角色；当前独立 reviewer 为经过只读与报告契约认证的 Claude。现已提供统一 Web/CLI/MCP 入口、消息归属与记忆管理；P5 试运行已部分完成，正在收尾，状态见 [PROJECT.md](PROJECT.md)。

## 仓库结构

| 目录 | 内容 |
| --- | --- |
| `apps/server/` | 服务、CLI 与协调内核（`@baton/server`），测试在 `tests/unit/`，真实集成脚本在 `tests/live/` |
| `apps/web/` | Web 指挥台（`@baton/web`，React + Vite） |
| `packages/harness/` | Python 监管代码，环境准备见 [SETUP.md](packages/harness/SETUP.md) |
| `docs/` | 架构、产品规格、技术设计与任务规格（`docs/internals/specs/`）、决策、阶段报告与原型，索引见 [docs/README.md](docs/README.md) |

## 日常使用

macOS 菜单栏应用已提供本机构建入口，完整运行依赖 P7a 服务接线。见 [构建与集成说明](apps/macos/README.md)。

先用 `npm run live:certify -- --state <state-dir>` 注册并认证 Integration（会调用模型，见 [P3 使用说明](docs/reports/p3/README.md)），按 [P4 使用说明](docs/reports/p4/README.md) 执行 `npm run ui -- init <state-dir> <config.json>`，然后执行 `npm run build` 与 `npm link -w @baton/server` 安装全局 `baton` 命令（也可在仓库内用 `npm run baton -- <命令>`）：

| 命令 | 作用 |
| --- | --- |
| `baton`、`baton open [--no-menubar]` | 启动或连接后台服务（若已构建匹配的 macOS 菜单栏应用则同时在后台拉起），在浏览器中打开已登录的 Web 指挥台 |
| `baton start [--no-menubar]` | 只启动后台服务（若已构建匹配的 macOS 菜单栏应用则同时在后台拉起）；关闭浏览器或终端后继续运行 |
| `baton status [--json]` | 服务状态、未结束任务、待答问题与执行中数量；不启动服务 |
| `baton stop [--cancel-running]` | 停止服务；有执行中的任务时默认拒绝，加选项则先取消并等待停写确认 |
| `baton logs [--follow]` | 脱敏后的服务日志 |
| `baton doctor [--json]` | 检查 Node、Git、监管 Python、配置与服务记录；不调用模型 |
| `baton serve [--no-menubar]` | 前台运行（同时拉起匹配的 macOS 菜单栏应用），Ctrl-C 与 `baton stop` 规则相同 |
| `baton memory delete <id>` | 删除一条知识（服务运行中）；先打印备份保留说明 |
| `baton project purge <project>` | 暂停项目执行，确认停写后清除该项目的知识、索引、快照、证据与消息正文 |
| `baton data cleanup` | 立即按保留期限清理过期数据（默认每 24 小时自动运行） |
| `baton migrate rollback --backup <file> [--prepare] [--confirm <digest>] [--ticket <ticket>]` | 运行中用 `--prepare` 取得 10 分钟一次性票据并停服，停服后凭票据撤销 v4→v5 迁移，见 [P6.1 说明](docs/reports/p6/README.md) |

在指挥台顶栏选择 **Agent** 查看舰队。要接入新的 ACP 工具，选择 **添加 ACP Agent**，填写启动命令并勾选角色。环境变量只填名称。保存后会在本机执行连接检查与角色认证，认证可能消耗模型额度。卡片会显示认证结果和失败步骤，可在原卡片重试。

状态目录依次取 `--state`、`BATON_STATE_DIR`、当前 Git 主工作树根目录下的 `.baton`。未初始化时命令只提示配置步骤，不会自动授权或调用模型。任务的起草、回答、审查与验收在 Web 中完成。设计与验证范围见决策 [0015](docs/decisions/0015-web-first-cli.md)；真实浏览器一次性链接登录与关闭终端后存活已实测（见 [31.5 报告](docs/reports/p6/cli-live.md)），真实 harness 执行中的取消停止仍待演练。

- 文档入口：[当前状态](PROJECT.md) · [当前任务](TASK.md) · [决策索引](DECISIONS.md) · [交付顺序](docs/internals/roadmap.md) · [文档职责](docs/README.md)；需求与任务规格在 [docs/internals/specs/coordinator-command-center/](docs/internals/specs/coordinator-command-center/tasks.md)，产品与架构见 [PRODUCT_SPEC](docs/internals/product-spec.md)、[ARCHITECTURE](docs/internals/architecture.md)、[技术设计](docs/internals/specs/coordinator-command-center/design.md)。
- [docs/history/design-v0.6.md](docs/history/design-v0.6.md)：历史设计基线 v0.6（已由 v0.7 规格替代），包含四层记忆、跨 Agent 交接、持久化投递、SuperAgent 借鉴与 P0–P5 验收。
- [P4 使用说明](docs/reports/p4/README.md)、[验收报告](docs/reports/p4/report.md) 与 [证据索引](docs/reports/p4/evidence.json)。
- [P3 使用说明](docs/reports/p3/README.md)、[验收报告](docs/reports/p3/report.md) 与 [证据索引](docs/reports/p3/evidence.json)。
- [P2 使用说明](docs/reports/p2/README.md)、[验收报告](docs/reports/p2/report.md) 与 [证据索引](docs/reports/p2/evidence.json)。
- `packages/harness/probe.py`：受进程监管的接入实验入口；原生中断、后代清理与停止确认见 `packages/harness/supervisor.py`。
- `docs/reports/p0/`：验收报告、结构化能力矩阵、证据索引与历史失败记录。
- `work/p0/`：被 Git 忽略的运行数据、工具安装和隔离测试仓库。

初始设计源：https://chatgpt.com/space/page_b11b112bc1808191b0ad51b18b119830 。后续实现以本地设计文档为准；v0.6 本地更新尚未同步回初始 Page。

原生登录由各 harness 管理；不要将密钥、认证文件或完整环境变量提交到项目。

P0 状态：PASS（限定本机固定版本与实验配置）。三工具真实修改、宿主检查、历史语义恢复及取消通过；Claude 原生取消、强制停止和主进程崩溃均通过延迟写入回归，详见 [P0 报告](docs/reports/p0/report.md)。

复现依赖、权限边界及运行命令见 [packages/harness/SETUP.md](packages/harness/SETUP.md)。P1 的 37 项回归保留，P2 后共 48 项自动测试通过；另有 4 条真实开发接入、3 条跨工具交接及真实 Claude 控制器崩溃取消回归。P2 限定当前版本与本机配置，详见报告中的支持边界。

P1 工程：`apps/server/src/`、`apps/web/`、`apps/server/tests/` 和根目录 npm 锁文件。使用 Node 24.15.0，执行 `npm ci --ignore-scripts`、`npm run check`、`npm test`；P1 模拟内核的调试 CLI 为 `npm run fake -- <state-directory> <command>`。

P2 入口：`npm run native -- <state-directory> <integration-id> <command>`，注册配置使用 `npm run native -- <state-directory> register <config.json>`。原生执行由独立 supervisor 监管，业务状态推进仍需调用 step；尚无常驻调度器、Web 或 MCP 服务。

P3 入口：`npm run workflow -- <state-directory> configure <task-id> <workflow.json>`，随后 `npm run workflow -- <state-directory> run <task-id>` 自动推进。60 项自动测试通过；正常、检查失败修复、遗漏需求审查修复三个真实样本通过。`show` 查看候选与问题，`approve` 处理配置要求的人工验收；不会自动合并或发布。

P4 入口：`npm run ui -- init <state-directory> <config.json>` 注册项目与本地身份，`npm run serve -- <state-directory> --open` 启动工作台并在浏览器中直接登录（服务已运行时用 `npm run ui -- open <state-directory>`）。CLI 与 MCP 共用该服务。74 项自动测试通过；真实 Web 后台闭环、跨入口答复、游标重连与知识维护已验收。详见 P4 使用说明中的本地身份、固定协议版本与删除边界。

用 `--open` 直接登录（或打开服务地址并输入本地令牌）后，默认进入「今天」。输入目标，补充修改范围与验收条件，点击「确认并启动」。首页随事件更新当前项目的待办和任务进度。「稍后」调整本页卡片顺序；「查看任务」打开详情，「全部任务」进入原工作台（`/workspace`）。
