# Baton 竞品对照与差异化（COMPETITIVE）

> 2026 年 11 月 18 日整理，用于确定 Baton 不被同类产品完全覆盖的方向。需求落点见 [product-spec.md](product-spec.md)，决策落点见 [architecture.md](architecture.md) 的「已决事项」，实现方案见[技术设计](../../.kiro/specs/coordinator-command-center/design.md)。
> 竞品资料来自各产品公开 README、官网与第三方介绍，查阅日期为 2026-11-18。未实际运行这些产品，表中只描述公开宣称的能力；“公开资料未见”不等于产品没有该能力。内容经过改写以符合许可要求（Content was rephrased for compliance with licensing restrictions）。

## 同类产品

| 产品 | 定位 | 主要能力（公开资料） |
| --- | --- | --- |
| [herdr](https://github.com/ogulcancelik/herdr/blob/master/README.md)（现由 herdrdev 维护） | 终端内的 coding agent 多路复用器，Rust 单二进制 | 后台服务保持终端会话，断开重连后 agent 继续运行；每个窗格标记 working/blocked/idle；多机器合并为一个 agent 列表；agent 可通过 CLI/socket API 创建窗格、互相发消息、等待另一个 agent 阻塞；插件。官方[对比页](https://acrogenesis.com/herdr/compare/)明确把 worktree 与差异审查交给 Conductor 等工具 |
| [T3 Code](https://github.com/pingdotgg/t3code)（Ping Labs） | 开源的 coding agent 控制面，MIT | 一个 Node 服务驱动 Claude Code、Codex、Cursor、OpenCode 等及任意 ACP agent，Web/桌面/手机共用同一线程；线程中途换模型，Claude 可把任务交给 Codex；每线程独立 worktree，一键提交、推送并开 PR（见[官网](https://t3.codes/)）；支持通过 MCP 接入外部 agent；远程访问 |
| [Orca](https://github.com/stablyai/orca/blob/main/README.md)（Stably AI） | Agent Development Environment，MIT | 多 agent 并行、每个独立 worktree；一个 agent 拆分大任务并启动 worker agent 汇总结果；逐行审查差异并把意见发回 agent；把失败检查和 PR 评论回派给 agent 修复；GitHub/Linear 集成；远程服务器与云 VM；手机提醒；额度用量与重置时间；定时自动化；支持 DeepSeek Harness、Kiro 等数十个 CLI agent |
| [Multica](https://github.com/multica-ai/multica/blob/main/README.md) | 托管 agent 平台，把 agent 当作可分配的队友，可自托管 | 看板上把 issue 分配给 agent，agent 汇报进度与阻塞并交回审查；Squads 由 leader 路由；Skills 把已解决问题沉淀为可复用手册；执行日志回放、运行中插话、按 agent/issue 统计花费；审查门禁（进入 review 而非 main）、失败重试与超时；团队角色权限；Slack、飞书、钉钉、Telegram 等渠道 |
| [Paseo](https://github.com/getpaseo/paseo/blob/main/README.md) | 开源 agentic 开发环境，Apache-2.0 | 本地 daemon 管理 agent，桌面/手机/Web/CLI 客户端；每 agent 独立 worktree；agent 之间可跨 provider 创建 worktree、启动和对话；`/paseo-handoff`（规划与实现交接）、`/paseo-advisor`、`/paseo-committee` 技能；编辑器、终端、差异、PR、浏览器；端到端加密中继；无遥测；TypeScript SDK 与插件 |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban)（补充） | 看板式 agent 任务管理 | 看板规划任务、在隔离工作区运行 agent、审查差异与开 PR。原公司已于 2026 年 4 月关停，项目转由社区维护（[来源](https://www.tomrochette.com/agents/vibe-kanban/)） |

## 能力重叠矩阵

图例：● 公开资料明确具备；◐ 部分具备或依赖提示词/技能/人工；○ 公开资料未见。Baton 一列：✔ 已验证，△ 部分验证，◇ 仅为设计。

| 能力 | herdr | T3 Code | Orca | Multica | Paseo | Baton |
| --- | --- | --- | --- | --- | --- | --- |
| 多 harness 统一入口 | ● | ● | ● | ● | ● | ✔（3 个 + ACP） |
| 后台运行、断开重连 | ● | ● | ● | ● | ● | ✔ |
| 每任务独立 worktree | ○ | ● | ● | ◐ | ● | ✔ |
| agent 状态一览（工作/阻塞/空闲） | ● | ◐ | ● | ● | ● | ◇（舰队视图） |
| 差异审查、开 PR | ○ | ● | ● | ● | ● | ○（只到候选，不做 PR） |
| 手机端、远程、多机 | ● | ● | ● | ● | ● | ○（只限本机） |
| 内置编辑器、终端、浏览器 | ● | ◐ | ● | ○ | ● | ○ |
| agent 之间交接或互相调用 | ● | ● | ● | ● | ● | ✔（程序生成交接包） |
| 失败检查回派修复 | ○ | ○ | ◐（人工发起） | ◐（重试） | ◐ | ✔（自动、有轮数上限） |
| 人工审查门禁（不直接进 main） | ○ | ◐ | ◐ | ● | ◐ | ✔ |
| 跨 harness 自动独立审查并禁止自审 | ○ | ○ | ○ | ○ | ◐（committee 技能） | ✔ |
| DONE 绑定当前候选与 spec_version 的证据门禁 | ○ | ○ | ○ | ○ | ○ | ✔ |
| harness 能力实测认证后才派单 | ○ | ○ | ○ | ○ | ○ | ✔ |
| 输入投递/消费状态与崩溃对账、单写入者 | ○ | ○ | ○ | ◐（重试/超时） | ○ | ✔ |
| 确认旧执行停止后再改派 | ○ | ○ | ○ | ○ | ○ | △（规则已验证，自动改派为设计） |
| 任务契约、阻断问题与决策追溯 | ○ | ○ | ○ | ◐（issue 文本） | ○ | ◇ |
| 项目知识的来源、失效与删除 | ○ | ○ | ○ | ◐（Skills） | ◐（用户 skills） | ✔ |
| 用量与额度显示 | ○ | ○ | ● | ● | ○ | ○（多为 unknown） |
| 由事实生成、偏差优先的完成汇报 | ○ | ○ | ○ | ◐（执行日志） | ○ | ◇ |
| 合并预演与合并队列（重放后证据失效） | ○ | ○ | ○ | ○ | ○ | ◇ |
| 团队协作、IM 渠道 | ○ | ○ | ○ | ● | ○ | ◇（仅 Telegram 通知） |

## 桌面形态与技术栈

2026-11-19 查阅各仓库 main 分支的 `package.json`、`Package.swift` 与 README，用于 D-03（桌面版形态，见 [architecture.md](architecture.md)「已决事项」）。只记录仓库中可见的依赖与说明，未实际安装运行。OpenClaw 不是同类产品，作为“Node 常驻服务 + 原生菜单栏”的参考列入。

| 产品 | 服务端 | 桌面端 | 依据 |
| --- | --- | --- | --- |
| T3 Code | Node（`apps/server`） | Electron 44，electron-builder 打包，electron-updater 自动更新；另有 Web 与手机应用 | [apps/desktop/package.json](https://github.com/pingdotgg/t3code/blob/main/apps/desktop/package.json) |
| Paseo | Node daemon（`packages/server`） | Electron 44，描述为 “Electron wrapper”，直接依赖 server 与 cli 包；有 daemon 生命周期端到端测试 | [packages/desktop/package.json](https://github.com/getpaseo/paseo/blob/main/packages/desktop/package.json) |
| Orca | Node/TypeScript | Electron 43 + electron-vite，内置 xterm 终端与 Monaco 编辑器 | [package.json](https://github.com/stablyai/orca/blob/main/package.json) |
| Multica | Go + PostgreSQL，另有本地 agent daemon | Electron，与 Web 共用 UI 包；手机端为 Expo | [README 架构表](https://github.com/multica-ai/multica/blob/main/README.md) |
| OpenClaw（参考） | Node gateway daemon | 原生 Swift 菜单栏应用，Sparkle 自动更新，要求 macOS 26.2 以上；Android、iOS、Linux 各有单独应用 | [apps/macos/Package.swift](https://github.com/openclaw/openclaw/blob/main/apps/macos/Package.swift) |
| Vibe Kanban | Rust 后端 + Web 前端 | 主要通过 `npx vibe-kanban` 启动后在浏览器使用；README 提到 “local desktop app”，技术未核实；项目已宣布停止维护 | [README](https://github.com/BloopAI/vibe-kanban/blob/main/README.md) |
| herdr | Rust 单二进制 | 仅终端 | 见上表 |

结论：有完整桌面窗口的竞品都用 Electron，原因是界面重（终端、编辑器、差异、浏览器），且服务端多为 Node，可直接打包进 Electron。Baton 的主界面是 Web 指挥台，不做内置终端和编辑器，更接近 OpenClaw 的做法，因此选择原生菜单栏外壳托管 Node 服务（D-03 方案 A）。

## 已被竞品覆盖的能力

以下能力在至少三个竞品中已经成熟，Baton 单独做这些不构成选择理由，只按基础能力实现或直接放弃：

- 多 harness 统一入口、后台运行、每任务 worktree、agent 状态一览：五个产品都具备。
- 差异审查与一键 PR、内置终端/编辑器/浏览器：T3 Code、Orca、Paseo 做得更完整。
- 手机端、远程访问、多机：五个产品都具备，Baton 当前明确不在范围内。
- 通知与 IM 渠道：Multica 覆盖更多渠道；Orca 已有手机提醒。
- agent 之间相互调用与交接：T3 Code、Paseo、Orca、herdr 都支持，但多由 agent 自己或技能完成，没有停写确认与事实重建。
- 用量与额度显示：Orca、Multica 已有。

## 差异化方向

竞品解决“同时运行和观看很多 agent”；最终判断结果是否可信、在 agent 之间传话、确认是否真的停止写入，仍由用户完成。Baton 的位置是“可信交付层”：用户只给目标和回答关键问题，由程序保证结果有证据、可追溯，核心指标是每个 DONE 任务的人工介入次数。具体聚焦：

1. **证据绑定的 DONE 门禁**：检查、独立审查、人工验收绑定同一候选和 spec_version，摘要和旧证据不能放行。竞品的“审查门禁”是人工看差异。
2. **程序化的独立审查**：自动选不同 harness、新会话、白名单上下文，没有合格审查者就阻塞，不降级为自审。
3. **能力实测认证与可解释路由**：declared/verified/unknown 分开，只有实测通过的角色参与派单，每次选择留下 RoutingDecision。
4. **停写确认后的无传话交接**：额度、认证失败或会话丢失后，确认旧执行停止，再用事实生成的交接包改派。
5. **持久化事实与可靠投递**：崩溃、重复事件、迟到回调不会造成重复写入或错误完成。
6. **任务契约形成与决策追溯**：目标、范围、验收带来源，阻断问题一次一个，导入内容按数据处理。
7. **带来源、可失效、可删除的项目知识**。
8. **由事实生成的分层汇报与合并队列**：10 秒内做决定；主干前进后旧证据失效。

## 产品边界

- Baton 提供自己完整的入口（指挥台、CLI 与 MCP），不以与竞品产品对接为目标；MCP 只面向用户自己的协调 Agent 与 CLI 客户端。
- 不做：终端多路复用、内置编辑器、交互式终端与浏览器、手机 App、远程与多机、插件市场、自动合并、一键 PR、团队账号体系、与竞品产品对接、紧急撤销通道（D-02 方案 B）。
- 讨论会话（2026-11-22，决策 0018）：Baton 承载开放式讨论，但只提供对话、只读文件与差异预览、命令输出和记忆来源；修改与手动运行转到用户自己的编辑器和终端。差异放在讨论会话能查到的项目记忆与任务事实，以及结论直接落成契约，不放在编辑环境上。
- 高风险操作只能在本地最高权限渠道（指挥台或本机 CLI）确认，见 PRODUCT_SPEC 的「权限渠道」。

## 风险

风险：竞品发展很快，Orca 已能回派失败检查，Multica 已有审查门禁与重试，Paseo 有 committee 技能。Baton 的差异只能依靠“由程序强制、有证据可复核”的不变量，而不是功能清单；如果只停留在提示词层面，很快会被覆盖。P5 暴露的审查契约不稳定和单一审查者问题直接削弱核心差异，必须优先解决。

## 复查

竞品迭代快，本文在每个阶段出口复查一次；矩阵中的 ● 需要附上来源链接，Baton 一列只按阶段报告中的实测证据标记 ✔。
