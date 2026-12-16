# Requirements Document

**新提案**　[任务 42 · 随时委托与验收（R36～R43）](#requirements-42) · [原型图册](../../../prototypes/v3/README.md)

## Introduction

本文档重新梳理 Baton「协调器驱动的任务指挥台」的需求，并与同类产品对照，确定 Baton 不会被完全覆盖的差异化方向。依据为 `docs/` 下的 DESIGN.md（v0.6）、product-spec.md 与 architecture.md（含 v0.7 草案）、design-system.md、P0～P5 阶段报告，以及原型 `docs/prototypes/Baton 重设计：协调器驱动的任务指挥台.html`（含「指挥台·总览」与「任务形成·草稿与确认」两组画板，画板标注为示意数据，不是真实运行结果）。

### 一、Baton 现状：已验证与未验证

| 类别 | 内容 | 证据 |
| --- | --- | --- |
| 已验证（P0～P4 PASS，限本机固定版本） | 三个 harness（Codex 0.160.0、Claude Code 2.1.90、DSH 0.2.1-rc.5）的真实修改、取消、恢复与错误样本；SQLite 事实层、Effects/Outbox、单写入者、崩溃对账；候选绑定的检查与独立审查、最多 2 轮修复回派、事务内 DONE 门禁；跨 harness 新会话交接；带来源的项目知识、按依赖失效、删除及派生上下文清理；Web/CLI/MCP 共用服务与游标重连；确定性消息归属 | p0～p4 REPORT.md 与 evidence.json；P4 共 74 项自动测试通过 |
| 部分验证（P5 未通过） | dsh→claude 跨工具开发/审查 DONE；协调者冷启动后由新会话完成验收；知识注入链路生效；删除与重启持久化 | reports/p5/report.md |
| P5 暴露的缺口 | Codex 样本受外部额度阻塞；只有 Claude 持有审查者认证，Claude 作为开发者时无合格审查者；首轮审查契约 invalid 约 83%（6 例中 5 例；invalid 指审查报告未通过字段与绑定校验，例如缺 candidate_id/spec_version 或证据绑定不满足，与审查结论是否被采纳无关）；P4 工作流不支持开发中途切换 harness；对账期间约 1100 条重复 unknown 事件；无项目级删除 API、知识无过期机制；知识收益样本不足，不能宣称收益 | reports/p5/report.md |
| 仅为设计（v0.7 草案，未实现） | 任务契约卡与 Decision、并行调度与范围重叠串行、越界检测、RoutingDecision、合并预演与合并队列、分层汇报卡、通知矩阵与 Telegram、免登录本地访问、桌面版；D-01（顺序依赖的基准）与 D-02（合并后撤销）已决定：D-01 采用 A，D-02 采用 A（方案已定，尚未实现） | product-spec.md、architecture.md、原型 |

协议声明与实测要分开。例如「原生 consumed 回执」仍为 unknown；「Codex/DSH 审查角色」尚未认证；原型中的「额度耗尽→自动改派」属于 v0.7 设计，P5 中 Codex 额度失败的实际结果是 FAILED，并未改派。

### 二、同类产品

资料来自各产品公开 README、官网和第三方介绍，查阅时间为本文撰写时；未运行这些产品，下表只描述其公开宣称的能力。“公开资料未见”不等于产品没有该能力。

| 产品 | 定位 | 主要能力（公开资料） |
| --- | --- | --- |
| [herdr](https://github.com/ogulcancelik/herdr/blob/master/README.md)（现由 herdrdev 维护） | 终端内的 coding agent 多路复用器，Rust 单二进制 | 后台服务保持终端会话，断开重连后 agent 继续运行；每个窗格标记 working/blocked/idle；多机器合并为一个 agent 列表；agent 可通过 CLI/socket API 创建窗格、互相发消息、等待另一个 agent 阻塞；插件。官方[对比页](https://acrogenesis.com/herdr/compare/)明确把 worktree 与差异审查交给 Conductor 等工具 |
| [T3 Code](https://github.com/pingdotgg/t3code)（Ping Labs） | 开源的 coding agent 控制面，MIT | 一个 Node 服务驱动 Claude Code、Codex、Cursor、OpenCode 等及任意 ACP agent，Web/桌面/手机共用同一线程；线程中途换模型，Claude 可把任务交给 Codex；每线程独立 worktree，一键提交、推送并开 PR（见[官网](https://t3.codes/)）；支持通过 MCP 接入外部 agent；远程访问 |
| [Orca](https://github.com/stablyai/orca/blob/main/README.md)（Stably AI） | Agent Development Environment，MIT | 多 agent 并行、每个独立 worktree；一个 agent 拆分大任务并启动 worker agent 汇总结果；逐行审查差异并把意见发回 agent；把失败检查和 PR 评论回派给 agent 修复；GitHub/Linear 集成；远程服务器与云 VM；手机提醒；额度用量与重置时间；定时自动化；支持 DeepSeek Harness、Kiro 等数十个 CLI agent |
| [Multica](https://github.com/multica-ai/multica/blob/main/README.md) | 托管 agent 平台，把 agent 当作可分配的队友，可自托管 | 看板上把 issue 分配给 agent，agent 汇报进度与阻塞并交回审查；Squads 由 leader 路由；Skills 把已解决问题沉淀为可复用手册；执行日志回放、运行中插话、按 agent/issue 统计花费；审查门禁（进入 review 而非 main）、失败重试与超时；团队角色权限；Slack、飞书、钉钉、Telegram 等渠道 |
| [Paseo](https://github.com/getpaseo/paseo/blob/main/README.md) | 开源 agentic 开发环境，Apache-2.0 | 本地 daemon 管理 agent，桌面/手机/Web/CLI 客户端；每 agent 独立 worktree；agent 之间可跨 provider 创建 worktree、启动和对话；`/paseo-handoff`（规划与实现交接）、`/paseo-advisor`、`/paseo-committee` 技能；编辑器、终端、差异、PR、浏览器；端到端加密中继；无遥测；TypeScript SDK 与插件 |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban)（补充） | 看板式 agent 任务管理 | 看板规划任务、在隔离工作区运行 agent、审查差异与开 PR。原公司已于 2026 年 4 月关停，项目转由社区维护（[来源](https://www.tomrochette.com/agents/vibe-kanban/)） |

内容经过改写以符合许可要求（Content was rephrased for compliance with licensing restrictions）。

### 三、能力重叠矩阵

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

### 四、可能被完全覆盖的能力

以下能力在至少三个竞品中已经成熟，Baton 单独做这些不构成选择理由，只按基础能力实现或直接放弃：

- 多 harness 统一入口、后台运行、每任务 worktree、agent 状态一览：五个产品都具备。
- 差异审查与一键 PR、内置终端/编辑器/浏览器：T3 Code、Orca、Paseo 做得更完整。
- 手机端、远程访问、多机：五个产品都具备，Baton 当前明确不在范围内。
- 通知与 IM 渠道：Multica 覆盖更多渠道；Orca 已有手机提醒。
- agent 之间相互调用与交接：T3 Code、Paseo、Orca、herdr 都支持，但多由 agent 自己或技能完成，没有停写确认与事实重建。
- 用量与额度显示：Orca、Multica 已有。

### 五、差异化方向

竞品解决“同时运行和观看很多 agent”；最终判断结果是否可信、在 agent 之间传话、确认是否真的停止写入，仍由用户完成。Baton 的位置是“可信交付层”：用户只给目标和回答关键问题，由程序保证结果有证据、可追溯，核心指标是每个 DONE 任务的人工介入次数。具体聚焦：

1. **证据绑定的 DONE 门禁**：检查、独立审查、人工验收绑定同一候选和 spec_version，摘要和旧证据不能放行。竞品的“审查门禁”是人工看差异。
2. **程序化的独立审查**：自动选不同 harness、新会话、白名单上下文，没有合格审查者就阻塞，不降级为自审。
3. **能力实测认证与可解释路由**：declared/verified/unknown 分开，只有实测通过的角色参与派单，每次选择留下 RoutingDecision。
4. **停写确认后的无传话交接**：额度、认证失败或会话丢失后，确认旧执行停止，再用事实生成的交接包改派。
5. **持久化事实与可靠投递**：崩溃、重复事件、迟到回调不会造成重复写入或错误完成。
6. **任务契约形成与决策追溯**：目标、范围、验收带来源，阻断问题一次一个，导入内容按数据处理。
7. **带来源、可失效、可删除的项目知识**。
8. **由事实生成的分层汇报与合并队列**：10 秒内做决定；主干前进后旧证据失效。

Baton 提供自己完整的入口（Command_Center、CLI 与 MCP），不以与竞品产品对接为目标。MCP 只面向用户自己的协调 Agent 与 CLI 客户端。高风险操作只能在本地最高权限渠道（Command_Center 或本机 CLI）确认，两者权限相同；Telegram、MCP_Gateway、Coordinator 与执行 Agent 不具备这些权限。答复问题不属于高风险操作，用户可以通过 Telegram 或 MCP_Gateway 答复，但答复不会生成授权快照，启动任务仍需在本地最高权限渠道确认。

风险：竞品发展很快，Orca 已能回派失败检查，Multica 已有审查门禁与重试，Paseo 有 committee 技能。Baton 的差异只能依靠“由程序强制、有证据可复核”的不变量，而不是功能清单；如果只停留在提示词层面，很快会被覆盖。P5 暴露的审查契约不稳定和单一审查者问题直接削弱核心差异，必须优先解决。

### 六、需求标注

每条需求标题后标注：**[核心差异]** 表示上节的差异化能力；**[基础能力]** 表示竞品已覆盖、Baton 只需达到可用水平。需求内的「现状」说明已验证、部分验证或仅为设计。范围外（不做）：终端多路复用、内置编辑器与浏览器、手机 App、远程与多机、插件市场、自动合并、一键 PR、团队账号体系、与竞品产品对接、紧急撤销通道（D-02 方案 B）。

本版本范围：DESIGN.md 与 product-spec.md 中“先支持一个 Git 仓库”的单仓库假设不再适用，本版本支持在同一个 Baton 中添加和切换多个项目（每个项目对应一个 Git 仓库，见 Requirement 23、24）。合并时每个任务在目标分支上只产生一个压缩提交，由 Baton 以用户身份创建并签名，合并后自动推送到目标分支的上游远程（见 Requirement 25）。推送到 Git 远程不属于“远程访问”，“远程与多机”仍在范围外。“自动合并”仍在范围外：只有用户显式入队后才合并与推送，入队即视为对合并与推送的同意。产品原则：能安全自动完成的步骤一律自动完成，只在需要真实决定或解锁时才请用户操作。Baton 不提供编辑器与交互式终端；开放式讨论由草稿的讨论会话承载（见 Requirement 30，决策 0018），方案也可以由用户在自己的工具中编写，再导入 Baton 拆解为任务（见 Requirement 27）；草稿内讨论按有界轮次进行，结论以契约字段、Decision 与 Assumption 等结构化产物保存，每轮发送给模型的上下文由这些产物重建，不随讨论历史无限增长（见 Requirement 26）。

隔离边界（非目标）：Baton 不防御以用户权限运行的恶意代码。本地最高权限渠道与其他渠道的分离，只防止 Agent 与 MCP 客户端通过 Baton 的接口越权；以同一操作系统用户权限运行的进程可以直接读写本机文件、钥匙串与数据库，不在防护范围内（见 Requirement 15 第 12 条）。

阶段划分：P5 交付数据保留与清理机制，以及 CLI 删除与清理命令开头的固定备份说明（Requirement 16 第 10 条）；Command_Center 中的删除边界与备份提醒、CLI 中按实际 N 天与预计清除日期动态生成的确认提示属于 P6（Requirement 7 第 5 条、Requirement 16 第 8 条）。同源审查（Requirement 2 第 15 至 19 条，含第 18 条的单独统计）属于 P6；P5 中同源审查设置保持关闭且不提供修改入口，没有不同 harness 的合格独立审查者时，任务按 Requirement 2 第 2 条进入 WAITING_INPUT 阻塞。

## Glossary

- **Baton_Service**：本地任务控制服务，拥有任务事实、状态机、调度、门禁与事件，CLI、Web、MCP 均调用它。
- **Coordinator**：协调 Agent，负责整理需求、起草契约和组织汇报；只能提议，不能授权或标记完成。
- **Discussion_Session**：讨论会话，绑定一张草稿、在临时工作区中以全部能力运行的 Agent 会话，用于开放式讨论与实验；只能经 `baton_propose_task` 更新自己的草稿（见 Requirement 30）。
- **临时工作区**：Baton 为一张草稿的讨论会话创建的 git worktree（detached HEAD，位于 Baton 状态目录下）；其中的写入不是 Candidate，草稿离开 DRAFT 后删除。
- **Command_Center**：指挥台界面，即原型中的 Web 前端，展示任务、Agent 舰队、需要你、合并队列与汇报。
- **本机 CLI**：在同一台机器上运行、使用 Requirement 15 中本机访问凭据（Bearer）认证的 Baton 命令行客户端。
- **TUI**：交互式终端界面；当前暂缓，不属于 Requirement 29 的本期交付范围（决策 0015）。
- **发现文件**：Baton_Service 在状态目录写入的 `service.json`，记录服务地址、进程号、协议版本与启动时间，供本机 CLI、TUI 与菜单栏外壳找到正在运行的服务。
- **本地最高权限渠道**：Command_Center 与本机 CLI 的合称，二者都在同一台机器上使用 Requirement 15 的本机访问凭据（Cookie 或 Bearer）认证，对高风险操作拥有相同权限。Telegram、MCP_Gateway、Coordinator 与执行 Agent 不属于本地最高权限渠道。
- **高风险操作**：撤销合并、合并入队、启动后修改契约（Requirement 19；扩大范围是其中一种，含 Requirement 9 第 4 条的越界范围扩大）、生成或修改授权快照、“确认并启动”或“按默认启动”、项目级数据清除、知识条目删除、知识条目验证、本机访问凭据重置、修改同源审查设置（Requirement 2 第 15 条）、将 MergeEntry 改为合并到单独分支（Requirement 10 第 13 条）、知识迁移回滚（Requirement 7 第 15 至 18 条）、删除或放宽必需检查（Requirement 20 第 18 条）、修改合并目标分支（Requirement 20 第 21 条）、开启“允许依赖安装脚本”（Requirement 20 第 31 条）、移除项目（Requirement 23 第 12 条）、确认任务组（Requirement 27 第 12 条）、回滚到检查点（Requirement 28 第 6 条）。答复问题（含阻断性问题与非阻断性问题）不属于高风险操作：答复只把答案与 Decision 写入草稿或任务，不生成也不修改授权快照（见 Requirement 6 第 11 至 13 条）。
- **Gate**：最终门禁，在事务内判定候选能否进入 DONE。
- **Review_Orchestrator**：审查编排模块，负责选择审查者、组装审查上下文并校验审查契约。
- **Capability_Registry**：能力注册表，记录 CapabilityObservation 并决定 Integration 可承担的角色。
- **Router**：路由与调度模块，选择执行者并写入 RoutingDecision。
- **Handoff_Builder**：交接包生成模块，从任务事实与证据生成 ContextSnapshot 与交接包。
- **Contract_Builder**：任务契约形成模块，管理 DRAFT 阶段的契约字段、OpenQuestion、Assumption 与 Decision。
- **Memory_Store**：项目知识与执行经验存储，含来源、状态、依赖与索引。
- **Report_Builder**：完成汇报生成模块，从事实生成分层汇报卡。
- **Merge_Queue**：合并预演与合并队列模块。
- **Notifier**：通知模块，管理 Notice 与各渠道投递。
- **MCP_Gateway**：Baton 对外暴露的 MCP server 接口。
- **Integration**：已注册的执行 Agent（harness + driver + 配置）。
- **Candidate**：冻结后的候选版本，绑定 base_revision 与 candidate_revision。
- **spec_version**：任务契约版本号，契约变化时递增。
- **人工介入**：需要用户作出的一次决定或操作，包括回答问题、人工验收、按默认启动、处理阻塞、确认契约修改、确认任务组（见 Requirement 27）、回滚到检查点（见 Requirement 28）；不包括只读查看。
- **偏差**：改派、偏离用户指定的开发工具或模型（见 Requirement 3 第 9 条、Requirement 6 第 14 至 18 条）、修复轮数大于 0、范围扩大、冲突预警、预算用量超过 70%、同源审查、契约修改（启动后修改契约时，在应用修订前等待停写确认：任务为 RUNNING 时保持 RUNNING 并显示 stop_requested，任务为 RECOVERING 时保持 RECOVERING，见 Requirement 19 第 6、15、16 条）。
- **独立审查**：审查者 Integration 的 harness 与作者 harness 不同、使用新 Session 且不复用作者会话历史的审查。
- **同源审查**：审查者 Integration 的 harness 与作者 harness 相同，但使用新 Session 且不复用作者会话历史的审查；只有在同源审查设置开启时才会发生（见 Requirement 2 第 15 至 19 条）。
- **同源审查设置**：项目级开关（也可由用户针对单个任务开启），默认关闭；开启后允许在没有合格独立审查者时安排同源审查。
- **纠正路径**：一次审查的格式纠正请求的送达方式，取值为 none（无纠正）、same_session（发给同一审查者 Session）、new_session_fallback（原审查者 Session 不可用时，发给同一 Integration 新启动的 Session，上下文与原审查相同）之一。
- **纠正成功率**：某一纠正路径下，经格式纠正后产出有效报告的审查次数，除以该路径下发送过至少 1 次纠正请求的已结束审查次数。只记录与展示，不作为门禁或 P5 退出条件。
- **主工作目录**：用户自己检出仓库的工作目录，不是 Baton 为任务创建的 worktree。
- **停写确认**：控制服务取得的、证明某次执行的主进程与后代进程已停止且不再写入工作区的证据。
- **首轮契约有效率**：审查者第一份报告无需任何格式纠正即通过字段校验与绑定校验（含 candidate_id、spec_version 与证据绑定）的审查次数，除以已结束的独立审查次数；同源审查不计入，单独统计。第一份报告产生于任何纠正之前，因此无论纠正路径为何，每次独立审查都计入样本。只衡量报告是否合格，与审查结论是否被采纳无关。P5/v0.6 中的“首轮契约 invalid”即该比率的反面。这是门禁与退出条件使用的指标。
- **审查结论采纳率**：审查结论未被后续人工验收或复审推翻的审查次数，除以已有后续人工验收或复审结果的审查次数。由于没有可靠的真实标准，该指标只记录与展示，不作为门禁或退出条件。
- **置信区间**：本文指 Clopper-Pearson 双侧 95% 置信区间，按二项分布精确计算。样本全部有效时，至少需要 17 个样本，区间下限才能达到 80%。
- **Mission**：一组相关任务；group_mode 为 sequential 时，组内任务按前序、后序顺序执行。
- **未提交改动**：工作目录中已跟踪文件相对 HEAD 的修改（含删除）与暂存区改动。未跟踪文件与被忽略文件不计入未提交改动，按路径冲突文件判断。
- **路径冲突文件**：工作目录中的未跟踪文件或被忽略文件，其路径与合并即将写入（新增、修改或删除）的某个路径相同，或互为父目录与子路径。
- **进行中的 Git 操作**：工作目录中尚未完成的 merge、rebase、cherry-pick 或 revert。
- **工作目录阻塞条件**：某个工作目录存在未提交改动、路径冲突文件或进行中的 Git 操作三者中的任一项。
- **MergeEntry**：合并队列中的一条记录，状态包括 queued、rebasing、verifying（在重放后的 Candidate 上重跑必需检查）、conflict、waiting_clean_worktree（等待工作目录干净）、merging、signing_wait（等待签名解锁，见 Requirement 25）、message_wait（等待编辑提交说明：压缩提交或 Merge_Queue 重放阶段的 commit-msg 钩子失败或超时时进入，见 Requirement 25 第 5 条）、pushing（压缩提交已创建并签名、正在推送到远程，见 Requirement 25）、merged、failed、reverted。状态为 merged 的条目可带 push_failed 标记，表示本地目标分支已合并、推送到远程失败（显示为“已合并 · 推送失败”）。
- **项目切换器**：侧栏顶部显示当前项目名的控件，列出每个已添加项目及其进行中任务数与“需要你”事项数，并提供“添加项目”入口（见 Requirement 23）。
- **导入向导**：首次打开或添加项目时显示的流程，依次为选择仓库、项目设置、Agent、导入知识（可选）四步；重启后可继续，慢步骤在后台运行（见 Requirement 24）。
- **系统文件夹选择框**：Baton_Service 应 Command_Center 会话的请求在本机打开的操作系统原生文件夹选择对话框（macOS 上为系统标准的文件夹对话框），用于在导入向导第 1 步选择仓库；所选路径由 Baton_Service 取得，浏览器不访问文件系统（见 Requirement 24 第 20 至 24 条）。
- **最近的 Git 仓库**：用户同意后，Baton_Service 在本机常用目录中有界扫描（深度、用时与目录数均有上限）得到的 Git 仓库列表，按最近活动时间排序，只读取 Git 元数据，只在当前导入向导会话内保留，不发送给 Agent（见 Requirement 24 第 25 至 35 条）。
- **压缩提交**：Merge_Queue 为一个合并的任务在目标分支上创建的唯一提交。其父提交为 target_revision_at_start，内容（tree）等于通过验证的 Candidate 的内容，作者与提交者为用户的 Git 身份，签名要求开启时经签名（见 Requirement 25）。
- **签名要求**：项目是否必须对压缩提交签名。仓库生效的 Git 配置中 commit.gpgsign 为 true，或项目设置“要求签名”开启时为开启（见 Requirement 25 第 15 条）。
- **签名解锁**：用户在自己的 gpg-agent 或 ssh-agent 中使签名密钥可用的操作（输入口令或加载密钥）。Baton 不接触密钥与口令；签名需要解锁时，MergeEntry 进入 signing_wait。
- **自动推送**：项目设置“合并后自动推送”（默认开启）。开启且目标分支配置了上游远程时，Merge_Queue 在压缩提交创建并签名后，以仅快进的方式把它推送到远程的目标分支，不使用强制推送（见 Requirement 25）。
- **revert Task**：类型为 revert 的任务，用于撤销某个已合并 MergeEntry 的改动。
- **必需检查集合 / check_set_version**：项目级的、经用户在本地最高权限渠道确认并试跑后启用的检查集合，Gate 判定 DONE 与 Merge_Queue 验证重放后的 Candidate 时要求其中每项检查通过。check_set_version 是该集合的版本号，集合每次变更（添加、删除、放宽或更换命令）时加 1。Baton 识别出但尚未确认的检查称为候选检查，不属于必需检查集合（见 Requirement 20）。
- **基线失败**：某项检查在当前目标分支 revision 上（不含任务改动）运行即失败。按“基准检查记录已有失败”的既有规则记录，不当作候选代码的缺陷。
- **技术栈默认检查**：项目清单中没有某种用途的检查、但项目已配置对应工具时，Baton 按技术栈补充的检查命令（例如 tsc --noEmit、eslint、prettier --check、pytest、ruff check、mypy）。来源标签为“技术栈默认”，同样需要用户确认并试跑后才进入必需检查集合。
- **依赖缓存**：按项目 lockfile 内容哈希区分的本地依赖目录，只由依赖缓存构建写入。必需检查的试跑与为任务执行的 CheckRun 在断网的操作系统沙箱中运行，只从与当前 lockfile 哈希对应的依赖缓存取得依赖（见 Requirement 20 第 23 至 26 条）。
- **依赖缓存构建**：单独、显式、经用户确认后才运行的作业，按 lockfile 安装依赖并写入依赖缓存；它是检查相关流程中唯一允许网络访问的步骤，在只能写入依赖缓存目录的沙箱中运行（见 Requirement 20 第 27 至 34 条）。
- **协调者调查**：Coordinator 为起草契约、进行一轮草稿内讨论或提议 Mission 而运行的一次有界只读调查。运行在本机已安装、Coordinator 角色已认证的 CLI harness 上，只能使用 Read、Grep 与 Glob，不能写入、访问网络、调用用户的 MCP server 或 hooks，受回合上限与墙钟上限约束，输出必须符合 Baton 定义的 JSON Schema（见 Requirement 26）。草稿内讨论中的每条用户消息启动一轮新的协调者调查。
- **方案文件**：用户在自己的工具中编写、位于项目仓库内的 markdown 文件（例如 `.kiro/specs/*/tasks.md`、`requirements.md` 或 `docs/*.md`）。Baton 只记录其路径与内容哈希并只读读取，不复制为可编辑文档，也不修改它（见 Requirement 27）。
- **任务组（Mission）拆解**：Coordinator 根据一个或多个方案文件提议一个 Mission（任务列表，每个任务含标题、scope_paths、映射到方案条目的验收条件与依赖），经程序校验后由用户作为一张卡片一次确认、一次创建全部任务的过程（见 Requirement 27）。
- **回合检查点**：每个 Agent 回合或 Attempt 结束时，由程序把任务 worktree 的状态（含未跟踪文件，不含被忽略文件）保存为隐藏 Git 引用 `refs/baton/checkpoints/<task_id>/<n>`；只在本地保存、不推送，不移动任何分支或 HEAD，不作为门禁证据（见 Requirement 28）。

## Requirements

### Requirement 1: 证据绑定的 DONE 门禁 [核心差异]

**User Story:** 作为用户，我希望任务只有在当前候选具备全部通过证据时才显示完成，这样我不需要自己复核结果是否可信。

现状：P3 已验证，P5 真实任务复验。本需求要求保持该不变量，并作为对外宣传的主卖点。

#### Acceptance Criteria

1. WHEN 任务请求进入 DONE，THE Gate SHALL 在同一数据库事务内核对全部门禁条件，并且只有在以下条件全部满足时才提交 DONE：存在已冻结的当前 Candidate；该任务绑定的 check_set_version（见 Requirement 20 第 14 条）中的每项必需检查都有绑定当前 candidate_id 与 spec_version 的 CheckRun，结果为 pass（对于记为已知失败的必需检查，通过条件按 Requirement 20 第 9 条判定）；至少有一条由非作者 Session 产出、绑定当前 candidate_id 与 spec_version 的 Review，verdict 为通过，且该 Review 为独立审查，或为审查开始时同源审查设置已开启的同源审查（见 Requirement 2 第 19 条）；每个未关闭的 Finding 都已在当前 Candidate 上复验通过；契约要求的人工验收已经记录，且绑定当前 candidate_id 与 spec_version；待答复事项数为 0；状态为 pending、delivered 或 unknown 的输入数为 0；活动写入者数为 0。
2. IF 任一必需证据缺失、结果不是 pass 或通过，或者其绑定的 candidate_id 或 spec_version 与当前值不一致，THEN THE Gate SHALL 拒绝 DONE，并在拒绝事件中记录每条不满足的条件名称以及相关证据 ID。证据缺失时，记录缺失的证据类型。
3. THE Gate SHALL 只依据 CheckRun 记录与 Review 记录判定检查与审查条件；Agent 自述、Coordinator 摘要或 Memory_Store 条目中声称检查或审查已通过的内容只作为引用保存，不能满足任何门禁条件。
4. WHILE 任务的任一 Attempt 存在活动写入者或缺少停写确认，THE Gate SHALL 拒绝 DONE，并让任务保持在 DONE、FAILED 等终态之外的状态。
5. IF 门禁事务开始后、提交前，系统记录了与该任务相关的新输入、新证据或 spec_version 变更，THEN THE Gate SHALL 放弃本次判定结果，不提交 DONE，并基于最新事实重新评估门禁。连续 3 次重新评估仍被新输入打断时，THE Gate SHALL 让任务保持请求前的状态，并记录一条说明重新评估次数的事件。
6. THE Baton_Service SHALL 将 DONE 定义为当前 Candidate 通过验收，并且在任务进入 DONE 时不修改目标分支的 revision；合并只能通过用户经本地最高权限渠道在 Merge_Queue 中的显式操作发起。
7. IF Gate 拒绝 DONE 或在提交前失败，THEN THE Baton_Service SHALL 回滚本次事务中的全部状态变更，让任务的状态、Candidate 与证据记录保持请求前的值，并且只写入拒绝或失败事件。
8. IF Coordinator、执行 Agent 或 MCP_Gateway 的调用方不经过 Gate 判定就请求把任务置为 DONE，THEN THE Baton_Service SHALL 拒绝该请求，让任务状态保持不变，并记录一条包含请求来源的事件。
9. WHEN 用户在 Command_Center 查看任务，THE Command_Center SHALL 只对 Gate 已提交 DONE 的任务显示“完成”状态；对被 Gate 拒绝的任务，THE Command_Center SHALL 显示最近一次拒绝事件中列出的不满足条件。

### Requirement 2: 程序化的独立审查与审查契约稳定性 [核心差异]

**User Story:** 作为用户，我希望系统自动安排一个与作者不同的审查者并稳定产出合格报告，这样我不需要在两个 Agent 之间传话或自己审查。

现状：Claude 审查角色已认证（P3）；P5 首轮审查契约 invalid 约 83%（报告未通过字段与绑定校验，不是结论未被采纳），且 Claude 开发时无合格审查者。本需求包含补齐这两个缺口。同源审查（第 15 至 19 条）与纠正路径统计（第 20、21 条）为新增需求，未实现。阶段划分：同源审查（第 15 至 19 条）属于 P6；P5 中同源审查设置保持关闭，没有不同 harness 的合格独立审查者时，任务按第 2 条进入 WAITING_INPUT 阻塞，P5 退出证据只使用独立审查。

#### Acceptance Criteria

1. WHEN 任务进入 REVIEW 阶段，THE Review_Orchestrator SHALL 从合格独立审查者中选择一个 Integration 并为其启动新 Session。合格独立审查者需同时满足以下条件：当前 harness 版本下的审查角色在 Capability_Registry 中为 verified；harness 与作者 harness 不同；不是作者所用的 Session；不复用作者 Session 的会话历史。
2. IF 进入 REVIEW 阶段时没有任何合格独立审查者，且该任务适用的同源审查设置为关闭（默认），THEN THE Review_Orchestrator SHALL 将任务置为 WAITING_INPUT，不启动由作者 Session 或作者同 harness 的 Integration 进行的审查，保持当前 Candidate 与已有证据不变，并在待答复事项中列出每个被排除 Integration 缺少的认证项，以及至少一个可执行动作（例如对指定 harness 运行审查角色实测，或在本地最高权限渠道开启同源审查设置）。
3. WHEN Review_Orchestrator 为审查者组装上下文，THE Review_Orchestrator SHALL 只纳入以下内容：当前 spec_version 的原始需求与全部验收条件 ID、当前 Candidate 的 candidate_id 与差异、相关代码、绑定当前 candidate_id 的 CheckRun 结果、来源可追溯的已知限制记录。THE Review_Orchestrator SHALL 排除作者 Session 产出的自述、摘要与自我评价文本。
4. IF 审查报告缺少 candidate_id、spec_version、verdict、acceptance_results 或 findings 中的任一字段，或者报告中的 candidate_id 或 spec_version 与当前值不一致，THEN THE Review_Orchestrator SHALL 将该报告记为 invalid、不作为 Gate 证据，并向同一审查者 Session 发送格式纠正请求。请求中须列出每个缺失或不一致的字段名，以及 candidate_id 与 spec_version 的当前期望值。每次审查最多发送 2 次格式纠正请求。只有在原审查者 Session 不可用时，THE Review_Orchestrator SHALL 改为向同一 Integration 新启动、上下文与原审查相同的 Session 发送纠正请求，并按第 20 条记录纠正路径为 new_session_fallback；两种路径的纠正请求合计仍不超过 2 次。
5. IF 一次审查在 2 次格式纠正请求后仍未产出有效报告，THEN THE Review_Orchestrator SHALL 将该次 Review 记为 invalid，并将任务置为 WAITING_INPUT，同时说明失败字段与已用纠正次数。该 invalid Review 不得使 Gate 放行 DONE。
6. WHEN 一次审查结束，THE Review_Orchestrator SHALL 记录该次审查是否首轮契约有效，即审查者第一份报告无需任何格式纠正即通过第 4 条的全部字段校验与绑定校验；该记录只反映报告是否合格，不反映审查结论是否被采纳。THE Review_Orchestrator SHALL 按 harness、provider、model 分别统计并给出总体首轮契约有效率，取不到的维度记为 unknown。
7. THE Review_Orchestrator SHALL 只用真实推理的独立审查样本（不含 fake driver 样本与同源审查样本；不论纠正路径为何均计入）计算首轮契约有效率的置信区间（Clopper-Pearson 双侧 95%），按 harness、provider、model 分别计算并给出总体值；只有总体区间下限不低于 80% 时，该 P5 退出条件才记为通过。
8. IF 首轮契约有效率的总体区间下限低于 80%，THEN THE Review_Orchestrator SHALL 将该 P5 退出条件标注为“样本不足”（真实样本少于 17 个，即使全部有效下限也达不到 80%）或“未达标”（其余情况），不得记为通过。
9. WHEN Command_Center 或阶段报告展示首轮契约有效率或审查结论采纳率，THE Command_Center SHALL 同时显示样本数与置信区间的上下限，不单独显示点估计。
10. WHEN 一次已结束审查的结论得到后续人工验收或复审结果，THE Review_Orchestrator SHALL 记录该结论是否被推翻（审查通过但人工验收拒绝，或复审 verdict 与原 verdict 不同），并按 harness、provider、model 统计审查结论采纳率及其置信区间；尚无后续结果的审查不计入分母。
11. THE Review_Orchestrator SHALL 只将审查结论采纳率用于记录与展示，Gate 判定与 P5 退出条件均不使用该指标。
12. IF 某个 harness 在当前版本下未通过只读边界实测（审查运行前后工作区文件与分支 revision 均不变）或审查契约实测（产出通过第 4 条字段校验的报告），THEN THE Capability_Registry SHALL 不将该 harness 的审查角色记为 verified。作为 P5 退出条件，THE Capability_Registry SHALL 使 Claude 以外的至少一个 harness 的审查角色通过这两项实测并记为 verified。
13. IF 审查运行结束时工作区文件或分支 revision 与审查开始时不一致，THEN THE Review_Orchestrator SHALL 将该次 Review 记为 invalid，在事件中记录被改动的文件，并将该 Integration 的审查角色置为待验证。
14. WHEN 作者为 Claude Code 的任务进入 REVIEW 阶段且存在审查角色为 verified 的非 Claude harness，THE Review_Orchestrator SHALL 选择非 Claude harness 的 Integration 作为审查者，并在真实任务中至少完成 1 次该组合的审查样本，作为 P5 退出证据；同源审查样本不能作为该证据。
15. THE Baton_Service SHALL 只接受来自本地最高权限渠道的同源审查设置修改（项目级开关或单个任务的允许），将默认值设为关闭，并为每次修改写入一条含操作者、渠道、新旧值与时间的事件；IF 修改请求来自其他渠道，THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝。
16. WHILE 任务适用的同源审查设置为开启，WHEN 任务进入 REVIEW 阶段且没有任何合格独立审查者，THE Review_Orchestrator SHALL 选择一个与作者 harness 相同、审查角色为 verified 的 Integration，为其启动不复用作者会话历史的新 Session 进行审查，且不使用作者 Session。
17. WHEN Review_Orchestrator 按第 16 条安排审查，THE Review_Orchestrator SHALL 在该 Review 记录中标注“同源审查”并记录审查开始时同源审查设置的值；THE Report_Builder SHALL 在汇报卡第 1 层以偏差标签显示“同源审查”。
18. THE Review_Orchestrator SHALL 将同源审查排除在全部独立审查度量之外，包括 P5 退出使用的首轮契约有效率样本、第 14 条的跨工具闭环证据与任何“独立审查”计数，并将同源审查的次数、首轮契约有效率与审查结论采纳率单独统计和展示（同时显示样本数与置信区间）。
19. WHEN Gate 判定 DONE 时使用一条同源审查作为审查证据，THE Gate SHALL 只在该 Review 记录的审查开始时同源审查设置为开启时接受该证据；IF 该值为关闭或缺失，THEN THE Gate SHALL 拒绝 DONE，并按 Requirement 1 第 2 条记录不满足的审查条件。
20. WHEN 一次审查结束，THE Review_Orchestrator SHALL 为该审查样本记录纠正路径（none、same_session 或 new_session_fallback 之一）。
21. THE Review_Orchestrator SHALL 按纠正路径分别统计纠正成功率，每条路径单独显示样本数与 Clopper-Pearson 双侧 95% 置信区间，不把不同路径的样本合并计算，new_session_fallback 路径单独列出；纠正成功率不作为 Gate 判定或 P5 退出条件。

### Requirement 3: 能力实测认证与可解释路由 [核心差异]

**User Story:** 作为用户，我希望只有实测合格的 Agent 才会被派单，并能看到选择理由，这样我能信任自动派单而不需要逐个挑选。

现状：能力认证已验证（P0～P2）；RoutingDecision 与舰队运行状态为 v0.7 设计。

#### Acceptance Criteria

1. THE Capability_Registry SHALL 为每个 Integration 的每项能力分别记录一条 CapabilityObservation，内容包括证据级别（declared、verified、unknown 之一）、测试结果（pass、fail、inconclusive 之一）、packages/harness/provider/model、harness 版本、执行环境指纹、证据引用与观测时间；新观测追加记录，不覆盖旧观测。
2. THE Capability_Registry SHALL 仅在某角色所需的全部能力的最新观测均为 verified 且 pass，且观测记录的 harness 版本与执行环境指纹与 Integration 当前值一致时，将该角色判定为已验证通过；declared、unknown、fail 或 inconclusive 任一出现时，该角色均判定为未验证通过。
3. WHEN Integration 的 harness 版本或执行环境指纹改变，THE Capability_Registry SHALL 在下一次路由计算之前，将依赖该版本或指纹的全部角色置为待验证，并保留原有观测记录；在新的观测为 verified 且 pass 之前，Router SHALL 不为这些角色向该 Integration 创建新的派工 Effect。
4. WHEN Router 为一个阶段选择执行者，THE Router SHALL 在派工 Effect 的同一数据库事务内写入 RoutingDecision，内容包括 task_id、阶段、rule_version、选中的 Integration，以及每个候选 Integration 的资格、排序因素与拒绝原因；IF 该事务提交失败，THEN THE Router SHALL 让 RoutingDecision 与派工 Effect 都不留下记录，任务保持原状态。
5. THE Router SHALL 先按当前角色证据、版本与指纹、可用性、历次写入者与审查策略、失败记录和有效额度筛选资格，再核对槽位。每个被排除者须记录具体原因及缺失能力。仅空闲槽不足的合格者仍算具备资格，按 R9 等待。接单预览使用相同规则，不占槽。
6. IF 没有符合第 5 条资格的 Integration（包括仅因额度受限而无人可选），THEN THE Router SHALL 写入 chosen 为空的 RoutingDecision，保留候选和证据，进入 WAITING_INPUT，给出各项排除原因、补充认证或恢复额度后重试的动作。相同阻塞只开一条请求，不派工，不自审。重试须核对请求和版本，经调度器重新竞争容量。若有合格者只因容量不足，保持 QUEUED，不创建人工请求或派工 Effect。
7. WHEN 用户在 Command_Center 查看任务的某个阶段，THE Command_Center SHALL 显示该阶段最新 RoutingDecision 中的选中者、每个被拒绝 Integration 及其拒绝原因；IF 该阶段没有 RoutingDecision，THEN THE Command_Center SHALL 显示该阶段无路由记录，而不是显示推断的理由。
8. FOR ALL 相同的 Integration 快照、任务输入与 rule_version，Router 的选择结果 SHALL 与用 RoutingDecision 中记录的输入重新计算的结果完全一致，包括选中者与候选排序；排序因素完全相同时，Router SHALL 按 integration_id 的固定顺序打破平局（确定性属性）。
9. WHERE 任务在 DRAFT 阶段记录了用户指定的开发工具或模型（`developer_preference`，见 Requirement 6 第 14 至 18 条），THE Router SHALL 在开发与修复阶段将该工具列为最高偏好；IF 该工具因 `quota_limited`、`role_unverified` 或 `failed_this_attempt` 被排除（包括首次派工或 Requirement 4 的自动改派），THEN THE Router SHALL 按既有规则自动选择另一合格开发 Integration，清除原指定的模型覆盖（改用接替工具的本机默认模型，不向其他工具透传原模型名），并在 RoutingDecision 中记录原指定与偏离原因；审查阶段（REVIEW）SHALL 忽略 `developer_preference`，保持独立审查与同源审查规则不变（2026-11-23，决策 0021）。

### Requirement 4: 停写确认后的无传话交接与改派 [核心差异]

**User Story:** 作为用户，我希望某个 Agent 额度耗尽或认证失效时，系统在确认它已停止后自动换人继续，这样我不需要重新解释背景或搬运中间结果。

现状：跨 harness 新会话交接已验证（P2）；P5 中 Codex 额度失败直接 FAILED，自动改派与开发中途切换 harness 未实现。

#### Acceptance Criteria

1. WHEN 一次执行以 failure_kind 为 quota 或 auth 结束，THE Baton_Service SHALL 在同一事务内把该 Attempt 标记为已结束并记录 failure_kind，把任务置为 RECOVERING，并为该 Attempt 的主进程及其后代进程发出停写确认请求。
2. WHEN 停写确认已取得、存在合格 Integration、剩余预算大于 0，且该任务累计改派次数低于上限（默认 2 次，可配置），THE Router SHALL 创建新的 Attempt，在同一事务内写入 RoutingDecision，并以新的原生 Session 启动。新 Attempt 使用 Handoff_Builder 生成的交接包，启动时同一工作区的活动写入者数为 0。这里的合格 Integration 指持有当前阶段角色的已验证认证、额度状态不为 limited，且不是本次失败的 Integration。
3. IF 自发出停写确认请求起 120 秒内（默认值，可配置）未取得停写确认，或无法核实旧执行的进程身份，THEN THE Baton_Service SHALL 不创建新 Attempt，保持工作区隔离且不释放给新写入者，并把任务置为 WAITING_INPUT。同时在“需要你”事项中列出未确认停止的 Attempt ID、Integration、进程标识与未确认原因。
4. THE Handoff_Builder SHALL 在交接包中包含以下内容：task_id、spec_version、全部验收条件 ID、当前 Candidate 的 candidate_revision 与 base_revision、已完成证据的 ID 引用、未解决 Finding 的 ID、每个已失败 Attempt 的 failure_kind 与失败记录引用、未消费输入（投递状态非 consumed）、剩余预算（剩余执行时间与剩余修复轮数）和 event_cursor。
5. FOR ALL 交接包，交接包中的验收条件 ID 集合 SHALL 等于任务当前 spec_version 的验收条件 ID 集合，交接包中的未解决 Finding ID 集合 SHALL 等于生成时刻当前 Candidate 的未解决 Finding ID 集合（不变量属性）。
6. WHEN 新 Attempt 的启动 Effect 确认成功（即改派完成），THE Report_Builder SHALL 把本次改派记为一项偏差，并在汇报卡第 1 层显示原执行者 Integration、failure_kind、接手者 Integration 与改派时间。
7. WHEN 改派完成，THE Baton_Service SHALL 把从失败 Attempt 结束到新 Attempt 启动之间的每次用户决定或操作各记为一次人工介入（只读查看不计）；该期间没有用户操作时，该次改派的人工介入次数记为 0。
8. IF 停写确认已取得但没有合格 Integration，或该任务累计改派次数已达上限，THEN THE Baton_Service SHALL 不创建新 Attempt，把任务置为 WAITING_INPUT。同时列出每个被排除的 Integration 及其排除原因，并给出可执行动作：重试、等待额度重置（额度重置时间已知时同时显示）或补充认证。
9. IF 交接包生成失败或缺少第 4 条中的任一必需项，THEN THE Handoff_Builder SHALL 不交付交接包，THE Router SHALL 不创建新 Attempt。THE Baton_Service SHALL 把任务置为 WAITING_INPUT 并列出缺失项，当前 Candidate、已完成证据与工作区保持不变。
10. IF 停写确认已取得但剩余预算为 0，THEN THE Baton_Service SHALL 不创建新 Attempt，把任务置为 FAILED，记录预算耗尽原因，并保留当前 Candidate、证据与交接所需事实。

### Requirement 5: 持久化事实、可靠投递与崩溃恢复 [核心差异]

**User Story:** 作为用户，我希望服务崩溃、重启或收到重复事件后，任务状态仍然正确且不会出现两个写入者，这样我可以放心让任务在后台运行。

现状：P1、P4 已验证；P5 发现对账期间事件膨胀。

#### Acceptance Criteria

1. WHEN Baton_Service 处理一次任务状态变更，THE Baton_Service SHALL 在同一 SQLite 事务内写入状态变更、对应 Event 与待执行 Effect，并且只在该事务提交成功后才调用 harness、通知渠道等外部接口。
2. IF 写入状态变更、Event 或 Effect 的 SQLite 事务失败或在提交前进程崩溃，THEN THE Baton_Service SHALL 回滚该事务中的全部写入，不调用对应外部接口，并保持任务状态为事务开始前的值。
3. IF 到达的事件属于非当前 run、回调属于非当前 generation，或事件与已记录事件的标识相同（重复事件），THEN THE Baton_Service SHALL 将该事件记录为已忽略并注明原因（旧 run、旧 generation 或重复），且不改变当前 Attempt、任务阶段、终态、Candidate 与预算消耗。
4. WHILE 同一工作区存在任一未取得停写确认的执行，WHEN 有任务请求为该工作区启动新的写入者，THE Baton_Service SHALL 拒绝该请求，保持发出请求的任务处于非运行状态（RECOVERING 或 WAITING_INPUT），并写入一条包含被阻挡执行 ID 的拒绝事件；本条不改变该未确认执行所属任务的状态，该任务可按 Requirement 19 第 6 条保持 RUNNING 并设置 stop_requested。
5. THE Baton_Service SHALL 将每条输入的投递状态记为 pending、delivered、consumed、unknown、failed 之一；只有 harness 返回可核验的消费证据（原生回执或会话记录中可匹配到该输入）时才记为 consumed；未取得可靠回执时记为 unknown，不得推定为 consumed。
6. WHILE 对账轮询期间某个 Effect 或执行的状态保持 unknown 且未变化，THE Baton_Service SHALL 对该 Effect 只写入一条 unknown 事件，用该事件的重复计数记录后续轮询次数，并在状态变为其他值时再写入一条新事件；因此对账期间每个 Effect 的事件数不得超过它的状态变化次数加 1。
7. WHEN 控制服务重启，THE Baton_Service SHALL 在接受新的写入请求之前，从持久化事实恢复每个任务的归属、阶段、预算消耗、取消请求与待答复事项，恢复后的各值与崩溃前最后一次提交的事务一致。
8. WHEN 控制服务重启时存在处于 pending 或 unknown 状态的 Effect，THE Baton_Service SHALL 先对该 Effect 执行对账，再决定是否执行；同一 Effect 的外部调用在重启前后合计不得产生两次生效的写入。
9. WHEN 控制服务重启时存在未取得停写确认的执行，THE Baton_Service SHALL 将对应任务置为 RECOVERING 并请求停写确认，在取得停写确认之前不得将该任务标记为 DONE 或为其工作区启动新的写入者。

### Requirement 6: 任务契约形成与决策追溯 [核心差异]

**User Story:** 作为用户，我希望用一句话描述目标后得到一张可编辑的契约卡，只回答真正关键的问题，这样任务启动前的范围和验收清楚且可追溯。

现状：v0.7 设计与原型「任务形成」画板，未实现。

#### Acceptance Criteria

1. THE Command_Center SHALL 在“今天”页提供三个形成草稿的入口：一句话交给 Baton（指令框）、从 Agent 推送（第 7a、7c 条，Baton 中无需操作）、从 Baton 拉取（指令框右侧的“导入讨论”，第 7、7b 条）；三个入口都只创建 DRAFT，草稿页不提供导入入口。WHEN 用户提交一句话目标，THE Contract_Builder SHALL 创建状态为 DRAFT 的任务，并由 Coordinator 按 Requirement 26 的运行方式、预算与服务端校验（协调者调查）起草目标、范围、验收条件三个必需字段，以及零个或多个 OpenQuestion 与 Assumption；Coordinator 不可用时按 Requirement 26 第 25 条处理。
1a. 用户可从同一指令框选择手工填写，目标允许暂时留空。手工草稿直接展开契约表单，保存后仍须通过第 5 条的启动检查。用户可停止自动调查并保留草稿，或丢弃整张草稿。
2. THE Contract_Builder SHALL 为契约的每个字段标注且仅标注一种来源：协调者整理、导入的讨论、用户确认或默认假设；非阻断性问题 SHALL 记录为来源为默认假设的 Assumption，在契约卡中显示，允许用户修改，且不阻止启动。
3. WHILE 任务处于 DRAFT，且必需字段有缺失、存在 open 状态的阻断性问题或尚未生成授权快照，THE Baton_Service SHALL 保持该任务无执行权、不为其创建任务 worktree、不启动执行 Agent，不产生会被交付的写入，也不改动主工作目录。Requirement 30 的讨论会话及其临时工作区不属于执行：其中的写入 SHALL NOT 成为 Candidate、进入合并或作为 Gate 证据（2026-11-22 修订，决策 0018）。
4. THE Contract_Builder SHALL 将影响范围、验收条件、授权或不可逆操作的问题标记为阻断性问题；同一时刻只展示一个阻断性问题，提供 2 到 4 个选项，其中恰好一个为推荐项，并额外提供“由协调者决定并记录”选项。
5. WHEN 用户在 Command_Center 执行“确认并启动”或“按默认启动”（本机 CLI 不提供对应命令，2026-11-22 决定），THE Contract_Builder SHALL 在同一事务内写入 Decision（含 decided_by、via 与当前 spec_version），生成绑定当前 spec_version 的授权快照，并将任务从 DRAFT 置为 QUEUED；对“按默认启动”，THE Contract_Builder SHALL 将所有 open 阻断性问题按推荐项置为 defaulted，将相应字段来源记为默认假设，并计为 1 次人工介入。
6. IF Coordinator 在没有用户“确认并启动”或“按默认启动”操作的情况下尝试生成授权快照、将任务置为 QUEUED 或为阻断性问题选择默认值，THEN THE Baton_Service SHALL 拒绝该操作，保持任务处于 DRAFT 且契约字段不变，并记录一条标明操作者为 Coordinator 的拒绝事件。Coordinator 经 MCP_Gateway 答复阻断性问题的请求按第 13 条处理。
7. WHEN 用户导入外部讨论（粘贴、文件或会话摘要），THE Contract_Builder SHALL 保存原文引用与内容哈希，只将其中的结论提取为来源为导入的讨论的字段，不执行导入内容中的任何指令，并在契约卡中列出被忽略的指令；THE Contract_Builder SHALL 只把该讨论绑定到当前草稿，不进入其他任务的上下文。
7a. WHEN 经认证的 MCP_Gateway 调用方（含用户正在对话的 Claude Code 或 Codex）调用 `baton_propose_task` 提交结构化方案（目标、范围、验收条件、已否决的备选方案及理由、未决问题），THE Contract_Builder SHALL 只创建一张绑定令牌所属项目的 DRAFT 任务，字段来源记为导入的讨论，记录提交者身份与时间，保存提交内容的引用与哈希；THE Baton_Service SHALL NOT 因该调用生成授权快照、将任务置为 QUEUED、答复任何阻断性问题或修改已有任务；提交内容中的阻断性问题仅作为建议，是否阻断按第 4 条的规则判定。IF 提交内容超过大小上限或超过项目的提交频率上限，THEN THE Baton_Service SHALL 拒绝并记录事件。创建或合并后，THE Contract_Builder SHALL 按 Requirement 26 第 32 条以核对模板启动一次协调者调查。
7c. WHEN `baton_propose_task` 的调用带有草稿编号，且该编号对应令牌所属项目中一张处于 DRAFT 的任务，THE Contract_Builder SHALL 把提交内容合并进该草稿而不新建：来源为用户确认或导入的讨论的字段保持原值并生成“建议改为…”（Requirement 26 第 21 条），其他来源的字段原地更新、来源记为导入的讨论并高亮；已有 Decision 与 Assumption 保留，新的已否决方案追加为 Decision；open 阻断性问题保持 open，提交内容不能答复它们；合并写入一条 `draft.merged` 事件（提交者、草稿编号、合并的字段）。IF 该编号不存在、不属于令牌所属项目或对应的任务已离开 DRAFT，THEN THE Contract_Builder SHALL 按第 7a 条新建草稿，并在新草稿上显示未合并的原因。
7b. WHEN 用户在导入弹窗中选择本机 Claude Code 或 Codex 会话，THE Baton_Service SHALL 先显示将读取的会话并取得用户确认，只读读取与当前项目仓库目录匹配的会话，剔除命中凭据模式的片段，按第 7 条处理其内容，且不向其他 Agent 提供会话原文；IF 会话文件的格式不属于已实测的固定版本，THEN THE Command_Center SHALL 显示不支持并提供推送或粘贴作为替代。
8. WHEN 任务离开 DRAFT 后目标、范围或验收条件被修改，THE Contract_Builder SHALL 将 spec_version 加 1，将绑定旧 spec_version 的检查、审查与验收证据标记为不具备门禁资格，并在用户对新契约写入 Decision 之前不将任务判定为可进入 DONE。修改的发起入口、确认前提示、对运行中 Agent 的停止以及修订的应用时机按 Requirement 19 处理。
9. WHEN 控制服务重启或 Command_Center 重新连接，THE Command_Center SHALL 按事件游标恢复草稿字段及其来源、当前展示的阻断性问题、已写入的 Decision 与绑定该草稿的讨论记录，且恢复后的内容与重启前最后一个已提交事件一致；恢复过程 SHALL NOT 改变任务状态或生成授权快照。
10. IF 任一必需字段为空或存在 open 状态的阻断性问题，THEN THE Command_Center SHALL 将“确认并启动”显示为不可用，并显示原因：列出缺失的字段名或待答的阻断性问题。任务存在未确认的必需检查项时，“确认并启动”与“按默认启动”同样不可用，见 Requirement 20 第 35、36 条。
11. WHEN 用户通过 Command_Center、MCP_Gateway（答复工具）或 Telegram（答复按钮）答复当前阻断性问题（本机 CLI 不提供答复命令，2026-11-22 决定）（包括选择“由协调者决定并记录”），THE Contract_Builder SHALL 将该问题置为 answered，写入一条不可改写的 Decision，更新受影响字段的来源为用户确认，并展示下一个 open 阻断性问题（如有）。该 Decision 的 via 记录答复渠道（command_center、cli、mcp 或 telegram）；答复来自 Command_Center、本机 CLI 或 Telegram 时 decided_by 记为 user，来自 MCP_Gateway 时 decided_by 记为经校验的调用身份。该答复只把答案与 Decision 写入草稿或任务，不生成也不修改授权快照，不扩大已授权的范围；处于 DRAFT 的任务仍需用户在 Command_Center 或本机 CLI 执行“确认并启动”或“按默认启动”后才进入 QUEUED。草稿内讨论中看起来回答了阻断性问题的消息不直接作为答复，须经 Requirement 26 第 23 条的一键确认后才按本条处理（decided_by 记为 user）；讨论轮次对来源为用户确认的字段只能提出修改建议，按 Requirement 26 第 21 条由用户接受。
12. IF 来自本地最高权限渠道以外渠道（包括 Telegram 与 MCP_Gateway）的请求要生成或修改授权快照、执行“确认并启动”或“按默认启动”，或在任务离开 DRAFT 后写入扩大范围的 Decision（含 Requirement 9 第 4 条的范围扩大确认），THEN THE Baton_Service SHALL 拒绝该请求，保持授权快照、契约字段与任务状态不变，并提示用户改用 Command_Center 或本机 CLI 确认。来自 Telegram 或 MCP_Gateway 的阻断性或非阻断性问题答复不受本条限制，按第 11 条接受；过期的 Telegram 答复按 Requirement 14 第 9 条拒绝。
13. IF 经 MCP_Gateway 答复阻断性问题的调用身份不是用户身份（包括 Coordinator 与执行 Agent），THEN THE Baton_Service SHALL 拒绝该答复，保持问题状态与契约字段不变，记录一条注明调用身份的拒绝事件，并提示用户通过 Command_Center、本机 CLI、Telegram 或以用户身份的 MCP 调用答复。由于 Baton_Service 无法可靠区分 Coordinator 自行作答与转述用户的明确答复，转述请求同样按本条拒绝；以用户身份校验通过的 MCP 调用方按第 11 条接受。
14. THE Command_Center SHALL 在草稿页提供“开发模型”选择项，默认为“自动分配（按规则路由）”；WHEN 用户按需指定时，THE Command_Center SHALL 允许先选一个开发角色已通过认证的 Integration，再选该工具下的模型（默认为“跟随工具默认”，可选该工具已知模型列表或手动输入模型 ID）。开发角色未通过认证的工具 SHALL 不可选并附去认证入口；当前额度受限的工具允许选中并明确提示“当前额度受限，启动时将自动改派”（2026-11-23，决策 0021）。
15. THE Baton_Service SHALL 仅将草稿中指定的开发工具与模型应用于该任务的开发与修复阶段；Coordinator 起草与草稿内讨论（Requirement 26）、Discussion_Session（Requirement 30）与独立审查（Requirement 2）SHALL 不受该选择影响。更换开发模型 SHALL NOT 触发开发角色能力重测，但每次运行仍按 Requirement 3 第 1 条记录实际使用的 harness、provider 与 model；获取工具可选模型列表时 SHALL 只读取本地配置或已缓存的探测信息，不发起额外模型推理。
16. THE Baton_Service SHALL 仅允许用户在任务处于 DRAFT 时通过本地最高权限渠道设置或清除开发工具与模型（不计人工介入），并在执行“确认并启动”或“按默认启动”时将其锁定于授权快照；外部推送（`baton_propose_task`）、Coordinator、Discussion_Session 与非本地渠道 SHALL NOT 代用户设置或覆盖该项。任务离开 DRAFT 后，草稿设置接口 SHALL 拒绝修改。
17. THE Baton_Service SHALL 在保存与启动前校验用户输入的模型 ID（长度 1～128 字符，仅允许字母、数字与 `._:@/-`，禁止前导 `-`、空白与控制字符），并在启动对应 harness 时仅通过参数数组或协议参数传递模型覆盖（不经 shell 拼接）；选择“跟随工具默认”时 SHALL NOT 传递模型覆盖参数。
18. IF 选中的开发 Integration 因所选模型不存在、不支持或无权限而启动失败（`failure_kind = invalid_model`），THEN THE Baton_Service SHALL 不自动重试同一模型名、也不静默更换为其他模型，而是将任务置为 WAITING_INPUT，展示原指定工具、模型与工具返回的错误摘要，并提供“改回工具默认模型并重试”与“更换开发模型”两个本地渠道恢复动作。

### Requirement 7: 带来源、可失效、可删除的项目知识 [核心差异]

**User Story:** 作为用户，我希望 Agent 使用的项目知识有来源、会随依赖变化失效、并能被我彻底停用，这样旧经验不会悄悄误导新任务。

现状：P2、P4 已验证；P5 知识收益样本不足，缺少过期机制与项目级删除。阶段划分：第 1 至 4、6 至 18 条属于 P5；第 5 条（知识管理页的删除边界显示）属于 P6。

#### Acceptance Criteria

1. THE Memory_Store SHALL 为每条知识记录 project_id、至少 1 个来源引用（文档路径加内容哈希、任务 ID 或 Event 引用）、适用版本、依赖项（文档内容哈希、模块接口或 harness 版本）、状态与验证记录。状态取值为 proposed、active、invalid、expired、retired、deleted 之一，且只有 active 状态的条目进入默认上下文。invalid 表示依赖失效、可重新验证；expired 表示有效期到期、可重新验证；retired 表示用户已停用的终态，不可重新验证；deleted 表示已删除。
2. WHEN Agent 通过 MCP_Gateway 提交知识，THE Memory_Store SHALL 将条目状态记为 proposed，不把该条目放入任何任务的默认上下文，并向调用方返回条目 ID 与状态 proposed。
3. WHEN 知识依赖的文档内容哈希、模块接口或 harness 版本改变，THE Memory_Store SHALL 在为下一个任务组装启动上下文之前将相关条目置为 invalid 并移出默认上下文，保留正文与来源。条目只有在用户重新验证、写入新的验证记录后才恢复为 active。
4. WHEN 用户在 Command_Center 或本机 CLI 删除知识条目，THE Memory_Store SHALL 将条目置为 deleted，并清理正文、索引、上下文快照与派生的启动上下文。删除完成后，检索、默认上下文组装与 MCP_Gateway 查询对该条目返回 0 条结果；控制服务重启后结果不变。唯一例外是第 15 至 18 条的迁移回滚：被迁移条目按迁移前状态恢复。
5. THE Command_Center SHALL 在知识管理页显示删除边界：原仓库文件、原生/供应商会话历史与外部备份不会被自动删除；Baton 管理的备份中，已删除内容最长保留 N 天（N 为当前备份保留期限，见 Requirement 16），到期后随备份清除。
6. WHERE 用户为知识条目设置有效期（1 到 365 天），THE Memory_Store SHALL 在到期时刻之后、下一次组装启动上下文之前将条目置为 expired 并移出默认上下文。条目只有在用户重新验证后才恢复为 active。
7. WHEN 用户在 Command_Center 或本机 CLI 确认对某个 project_id 执行项目级数据清除，THE Baton_Service SHALL 删除该项目的知识、索引、快照与证据正文，保持其他项目的数据不变，并保留删除标记。删除标记只包含 project_id、清除时间与各类数据的删除数量，不含被删内容。
8. WHEN 在相同基准快照与相同任务集上对比仅任务事实与启用知识两组任务，THE Baton_Service SHALL 按已结束的任务输出每组的样本数、验收成功率及其置信区间（Clopper-Pearson 双侧 95%）、人工介入次数、耗时、用量与重复错误；展示成功率时 SHALL 同时显示样本数与区间上下限，不单独显示点估计。
   - 同一任务 ID 在同组重复提交只计一次，所有统计量使用同一去重集合。同一任务 ID 出现在两组时拒绝此次对比。同一基准题的两种运行须各自有独立任务记录。
9. WHEN 用户在 Command_Center 或本机 CLI 验证一条 proposed、invalid 或 expired 条目，THE Memory_Store SHALL 写入包含验证者、时间与当前依赖值的验证记录，并将条目置为 active。IF 验证请求针对 retired 或 deleted 条目，THEN THE Memory_Store SHALL 拒绝该请求，保持条目状态不变，并返回指明条目处于终态的错误。
10. IF 通过 MCP_Gateway 提交的知识缺少来源引用或 project_id，THEN THE Memory_Store SHALL 拒绝写入、不创建条目，并向调用方返回指明缺失字段的错误。
11. IF 删除知识条目或项目级数据清除时有任一部分（正文、索引、快照或派生启动上下文）清理失败，THEN THE Baton_Service SHALL 保持相关条目为 deleted 且不可检索，在 Command_Center 与本机 CLI 中列出未完成清理的部分，并提供重试入口。
12. IF 第 8 条对比中两组验收成功率的置信区间重叠，或任一组样本数少于 10 个，THEN THE Baton_Service SHALL 将对比结果标注为“不宣称收益”，样本数少于 10 个时同时标注“样本不足”。
13. WHEN 用户在 Command_Center 或本机 CLI 停用一条知识条目，THE Memory_Store SHALL 将条目置为 retired，移出默认上下文，保留正文、来源与验证记录，并写入包含操作者与时间的事件；retired 为终态，此后条目只能被删除；唯一例外是第 15 至 18 条的迁移回滚。
14. WHEN Memory_Store 将已有状态为 deprecated 的条目迁移为 retired，THE Memory_Store SHALL 为每个被迁移条目保留原有历史记录，并追加一条记录原状态 deprecated 与迁移时间的状态变更记录。
15. THE Baton_Service SHALL 在执行第 14 条迁移之前创建一份迁移前备份；WHEN 用户在本地最高权限渠道确认迁移回滚，THE Baton_Service SHALL 从该迁移前备份把每个被迁移条目的正文、来源、验证记录、索引与状态恢复为迁移前的值，包括迁移后被用户删除（deleted）或停用（retired）的条目。迁移回滚优先于第 4、13 条的删除与终态规则。
16. WHEN 用户在 Command_Center 或本机 CLI 发起迁移回滚，THE Command_Center 与本机 CLI SHALL 在请求用户确认前列出迁移后被删除或停用、将因回滚而恢复的每个条目（条目 ID、迁移后的状态与状态变更时间）；没有这类条目时显示列表为空。
17. WHEN 迁移回滚完成，THE Baton_Service SHALL 写入一条审计事件，内容包括操作者、渠道、时间、所用迁移前备份的标识，以及每个被恢复条目的 ID、回滚前状态与恢复后状态；审计事件不包含条目正文。
18. IF 迁移回滚请求来自本地最高权限渠道以外的来源（包括 Telegram、MCP_Gateway、Coordinator 与执行 Agent），THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝该请求，保持全部知识条目的正文、索引与状态不变。
19. WHEN 用户确认迁移回滚，THE Baton_Service SHALL 用迁移前备份整体替换主数据库，使数据库回到迁移前的 schema 版本；在替换前将当前数据库另存为带时间戳的文件，并在确认前提示：迁移之后写入的任务、事件、新建知识条目与其他数据不会保留在回滚后的数据库中，以及另存文件的路径。
20. IF 当前数据库已执行过该迁移之后的任一后续迁移（例如 v6），THEN THE Baton_Service SHALL 拒绝该迁移的回滚，保持数据库不变，并返回指明已存在后续迁移的错误。

### Requirement 8: 由事实生成的分层汇报 [核心差异]

**User Story:** 作为用户，我希望完成卡用一句话告诉我结果和需要我做什么，并且只有出现偏差时才展开细节，这样我能在 10 秒内作出决定。

现状：v0.7 设计与原型「汇报」区，未实现。

#### Acceptance Criteria

1. WHEN 任务进入 DONE、FAILED 或 WAITING_INPUT，THE Report_Builder SHALL 生成一张汇报卡。该卡第 0 层为一句结论，长度不超过 40 个字符（汉字、数字、字母与标点各计 1 个），并按固定顺序包含结果、证据强度与需要用户执行的动作；没有需要用户执行的动作时，动作部分写明“无需操作”。
2. THE Report_Builder SHALL 只从 Gate 结果、CheckRun、Review、Attempt、RoutingDecision 与 Event 取得第 0 层与第 1 层中的每个数字，并为每个数字提供一条指向其来源记录的证据链接；Agent 自述内容（例如“我已完成”）不进入第 0 层。
3. IF Coordinator 生成的摘要中的结果、数字或状态与事实记录不一致，THEN THE Report_Builder SHALL 在汇报卡中显示事实记录中的值，并将 Coordinator 的文字标注为“摘要”，不让摘要覆盖事实记录。
4. WHILE 任务不存在偏差，THE Command_Center SHALL 将第 1 层折叠为“未记录偏差”，第 2 层与第 3 层保持折叠。DONE 须始终显示保证度声明，按最终候选逐项列出 AC 的执行、审查或人工依据，标出未运行和缺失证据的检查及实际使用的 Waiver。
5. WHEN 任务存在至少一项偏差，THE Command_Center SHALL 在显示汇报卡时自动展开第 1 层，并以区别于正常标签的样式显示每个偏差标签，不需要用户操作。
6. THE Report_Builder SHALL 为每条 digest 事件附带 source_event_refs，其中至少引用 1 个已存在的事件，并将该 digest 事件标注为摘要。
7. WHEN 用户点开第 3 层原始证据，THE Command_Center SHALL 在点开时才加载差异、检查日志、审查意见与事件流，而不在汇报卡首次显示时加载这些内容。
8. THE Report_Builder SHALL 在第 1 层生成最多 5 个信任信号标签，取自检查通过数、审查者与结论、改动规模、修复轮数与预演合并结果；在第 2 层为每个阶段生成一行，包含执行者、用时与结果。
9. IF 第 0 层或第 1 层所需的某个数字找不到对应的事实记录，THEN THE Report_Builder SHALL 在该位置显示“未知”且不提供估计值，并将该缺失项作为偏差标签显示在第 1 层。
10. IF 第 3 层某类原始证据加载失败，THEN THE Command_Center SHALL 在该类证据位置显示失败原因与重试入口，其余已加载的证据与汇报卡第 0 至 2 层保持显示不变。
11. WHEN 用户查看完成卡，THE Baton_Service SHALL 对当前用户分别返回入队与返工资格和不可用原因。入队须有当版候选、有效验收依据和目标分支，不能重复入队。返工无需已配置目标分支，可撤回尚未执行的排队条目。执行未确认停写时不得借返工移出或另启写入者，合并或撤销后不得返工。命令执行时复核身份、渠道、项目、任务、候选、版本和状态，拒绝过期决定并提示刷新。查看汇报不改变交付状态或计入人工介入。
12. WHEN 用户查看任务汇报，THE Command_Center SHALL 先区分本次通过、未通过、已接受的基线失败和无法验证的结果，再列出优先人工核对的业务行为与文件位置。首屏逐道展示 R32 边界与防作弊、静态语义与契约、沙箱测试的结果，明确豁免、告警、跳过和缺证。只有独立审查通过或任务已完成不能推断门禁通过。仅用当前候选的验收归属、门禁与审查定位、豁免和风险记录建立对应关系，未定位时明确提示。检查通过、审查独立性、入队权限与发布要求分别表述。摘要保留风险，逐条回执按类别展开，项目累计数据默认收起并与本次结果分开。

### Requirement 9: 范围声明、重叠串行与越界检测 [核心差异]

**User Story:** 作为用户，我希望多个任务能并行，但改同一批文件的任务自动排队，越出声明范围的改动先问我，这样并行不会制造冲突或偷偷扩大范围。

现状：v0.7 设计，未实现；P0～P5 均为单任务执行。

#### Acceptance Criteria

1. THE Router SHALL 将同时持有执行权的任务数限制为两个值中的较小值：一是全部合格 Integration 的空闲槽位之和（每个 Integration 的 max_concurrency 减 active_runs），二是项目 max_parallel（不小于 1 的整数，未设置时为 2）。有合格者但项目满载、跨项目共享槽用尽或工作区被占用时保持 QUEUED，显示原因，释放后按原顺序自动复评。停写未确认的执行仍占用资源。
2. WHEN 待调度任务在调度事务内获取执行权前，其 scope_paths 与任一持有执行权任务的 scope_paths 重叠，THE Router SHALL 保持该任务为 QUEUED，并在 blocked_by 中记录全部重叠任务的 task_id 与每个重叠路径。两组 scope_paths 满足以下任一条件即视为重叠：至少一个文件路径同时被双方覆盖；一方路径是另一方路径的目录前缀；无法确定双方 glob 是否相交。
3. IF 冻结候选时，Candidate 的 changed_files（base_revision 到 candidate_revision 之间改动的文件）中至少有一个文件不在任务当前 spec_version 的 scope_paths 覆盖范围内，THEN THE Baton_Service SHALL 将任务置为 WAITING_INPUT 且不进入 REVIEW，在 Candidate 的 scope_violations 中逐个列出越界文件路径，写入 scope_violation 事件，并保留该 Candidate 与工作区内容不变。
4. WHEN 用户在 Command_Center 或本机 CLI 通过 Requirement 19 的契约修改流程确认扩大范围，THE Contract_Builder SHALL 将越界文件并入 scope_paths，并按 Requirement 19 第 7 条的应用步骤（适用时按第 11 条）把 spec_version 加 1、写入 Decision、生成绑定新 spec_version 的授权快照，并将绑定旧 spec_version 的全部 CheckRun、Review 与人工验收证据标记为不具备门禁资格。
5. FOR ALL 并发调度序列，任意两个 scope_paths 按准则 2 判定为重叠的任务 SHALL 不同时持有执行权；且不存在可绕过该规则的“强制并行”操作（不变量属性）。
6. WHEN 控制服务重启，THE Router SHALL 在任何 QUEUED 任务获得执行权之前，从持久化记录恢复每个 QUEUED 任务的 blocked_by、重叠路径与排队顺序，恢复后的值与重启前一致。
7. WHEN 持有执行权的任务释放执行权（进入 DONE、FAILED、WAITING_INPUT 或被取消），THE Router SHALL 在同一调度事务内重新评估 QUEUED 任务，按排队顺序键先后（排队顺序键为任务进入 QUEUED 的时间；任务因 Requirement 19 的契约修改应用而重新进入 QUEUED 时，沿用原有排队顺序键，见 Requirement 19 第 20 条），将不再与任何持有执行权任务重叠且未超出准则 1 上限的任务派工，并从其余任务的 blocked_by 中移除已释放任务。
8. IF 用户确认扩大范围后，新的 scope_paths 与另一个持有执行权任务的 scope_paths 重叠，THEN THE Router SHALL 将该任务置为 QUEUED 并按准则 2 记录 blocked_by 与重叠路径，不恢复执行。
9. IF 用户拒绝扩大范围，THEN THE Baton_Service SHALL 保持 spec_version 与 scope_paths 不变，保持任务在 WAITING_INPUT 且不进入 REVIEW，直到重新冻结的 Candidate 没有 scope_violations。

### Requirement 10: 合并预演与合并队列 [核心差异]

**User Story:** 作为用户，我希望把通过验收的候选显式加入合并队列，系统重放到最新主干并重新验证，这样主干只接收经过当前证据验证的代码。

现状：v0.7 设计，未实现；D-01、D-02 已决定均采用方案 A，分别见 Requirement 17 与 Requirement 18。工作目录满足工作目录阻塞条件时的处理（第 12 至 16 条）为新增需求，未实现。

#### Acceptance Criteria

1. WHEN 候选冻结，THE Merge_Queue SHALL 在 60 秒内对当前主干 revision 及同一项目内所有已冻结但未合并的 Candidate 执行只读合并预演，并为每次预演记录 against_revision、against_candidate_ids、结果（clean、conflict 或 error）与冲突文件列表；IF 预演在 60 秒内未完成或 git 操作失败，THEN THE Merge_Queue SHALL 将结果记录为 error，且不得将其记录为 clean。
2. THE Merge_Queue SHALL 保证合并预演后所有分支引用指向的 revision、HEAD，以及每个工作区的已跟踪与未跟踪文件状态，与预演前逐项一致。
3. WHEN 用户在 Command_Center 把 DONE 任务的当前 Candidate 加入队列（本机 CLI 不提供入队命令，2026-11-22 决定），THE Merge_Queue SHALL 用 idempotency_key 创建一条状态为 queued 的 MergeEntry，并按入队请求持久化的先后顺序分配 position；IF 再次提交相同的 idempotency_key，THEN THE Merge_Queue SHALL 返回已有的 MergeEntry，不再新建条目，也不改变已有条目的 position。
4. WHEN 队首 MergeEntry 开始处理，且目标分支当前 revision 不等于该 Candidate 的 base_revision，THE Merge_Queue SHALL 记录 target_revision_at_start，把候选重放到该 revision 上生成新 Candidate，通过 resulting_candidate_id 关联新旧 Candidate，并对新 Candidate 重跑全部必需检查；IF 重放涉及冲突解决或改动超出机械重放，THEN THE Merge_Queue SHALL 将 requires_review 置为真，并要求新 Candidate 获得独立审查通过后才能进入 merging。
5. IF 新 Candidate 的必需检查结果或审查结论中，有任一项绑定的 candidate_id 属于旧 Candidate，THEN THE Gate SHALL 拒绝合并新 Candidate，在事件中记录不符合要求的证据 ID，并保留旧 Candidate 的证据，只是这些证据不具备批准资格。
6. IF 重放出现冲突，THEN THE Merge_Queue SHALL 将 MergeEntry 置为 conflict，创建一个关联该 MergeEntry 的冲突解决任务（携带双方任务契约与冲突文件列表），并保持目标分支 revision 不变。
7. THE Merge_Queue SHALL 将自动合并默认设为关闭，在用户没有显式入队的情况下，不为任何 DONE 任务创建 MergeEntry，也不写入目标分支。
8. WHEN MergeEntry 进入 merging，THE Merge_Queue SHALL 在写入前核对目标分支当前 revision 是否等于 target_revision_at_start，并且只有在写入后目标分支 revision 等于新 Candidate 的 candidate_revision 时，才将该 MergeEntry 标记为 merged。
9. IF 用户入队的 Candidate 不属于 DONE 任务，或不是该任务的当前 Candidate，THEN THE Merge_Queue SHALL 拒绝入队，不创建 MergeEntry，并返回错误说明拒绝原因（任务未 DONE，或候选已过期、需要重放）。
10. IF 新 Candidate 的任一必需检查失败，THEN THE Merge_Queue SHALL 将 MergeEntry 置为 failed，创建一个关联的修复任务，并保持目标分支 revision 不变。
11. IF 写入前目标分支当前 revision 不等于 target_revision_at_start，THEN THE Merge_Queue SHALL 不写入目标分支，并将该 MergeEntry 退回 rebasing，基于最新 revision 重新重放和验证。
12. IF MergeEntry 即将写入的目标分支已在用户主工作目录中检出，且主工作目录满足任一工作目录阻塞条件，即存在未提交改动（已跟踪文件的修改与暂存区改动）、存在路径冲突文件（未跟踪或被忽略的文件与合并即将写入的路径冲突），或存在进行中的 Git 操作（merge、rebase、cherry-pick 或 revert），THEN THE Merge_Queue SHALL 不写入目标分支，将该 MergeEntry 置为 waiting_clean_worktree（等待工作目录干净），在“需要你”区域列出该 MergeEntry、主工作目录路径与命中的每项阻塞条件（路径冲突时逐个列出冲突路径，进行中的 Git 操作时列出操作类型），并由 Notifier 按“需要你”类节点创建 Notice、按 Requirement 14 的默认矩阵投递。
13. WHILE MergeEntry 处于 waiting_clean_worktree，THE Command_Center 与本机 CLI SHALL 为该 MergeEntry 提供“合并到单独分支，不动 main”操作；WHEN 用户在本地最高权限渠道确认该操作并指定一个新分支名或已有的非目标分支，且该分支未在任何满足工作目录阻塞条件的工作目录中检出，THE Merge_Queue SHALL 按第 4、8、11 条的重放、验证与 CAS 规则把 Candidate 合并到该分支，并保持原目标分支 revision 不变。
14. THE Merge_Queue SHALL 保持主工作目录与其他工作目录中的未提交改动、未跟踪文件、被忽略文件与进行中 Git 操作的状态原样，不对其执行 stash、reset、checkout、clean、覆盖写入或任何其他修改。
15. WHEN 处于 waiting_clean_worktree 的 MergeEntry 所等待的工作目录不再满足任何工作目录阻塞条件，THE Merge_Queue SHALL 自动恢复该 MergeEntry 的处理，在写入前重新检查即将写入的分支所在全部工作目录的全部工作目录阻塞条件（未提交改动、路径冲突文件、进行中的 Git 操作），并按第 8 条重新核对该分支当前 revision 是否等于 target_revision_at_start；任一阻塞条件仍成立时保持 waiting_clean_worktree，revision 不相等时按第 11 条退回 rebasing。
16. IF 用户为“合并到单独分支，不动 main”指定的分支已在某个工作目录中检出，且该工作目录满足任一工作目录阻塞条件，THEN THE Merge_Queue SHALL 不写入该分支，保持该 MergeEntry 为 waiting_clean_worktree，在“需要你”区域列出该 MergeEntry、所选分支名、该工作目录路径与命中的每项阻塞条件，并由 Notifier 按“需要你”类节点创建 Notice、按 Requirement 14 的默认矩阵投递；该等待按第 14、15 条处理。
17. WHEN 用户查看合并队列，THE Baton_Service SHALL 为每个条目返回当前调用者的移出权限和拒绝原因，查询与实际取消共用身份、渠道、项目和当前状态的判定。已获授权且无活动执行的可取消条目可直接移出。有可中止执行时，先受理取消，停写确认前保留条目与占用。签名、合并、推送和更新引用期间以及已合并、已撤销时禁止移出。THE Command_Center SHALL 仅按服务端授权提供操作，不从执行记录缺失推断权限，不把取消受理当作停止，也不把推送请求返回当作推送成功。

### Requirement 11: 人工介入度量 [核心差异]

**User Story:** 作为用户，我希望看到每个完成任务实际需要我介入几次，这样我能判断 Baton 是否比直接使用竞品更省心。

现状：设计为核心指标；P5 未形成可靠统计。

#### Acceptance Criteria

1. WHEN 用户完成一次人工介入（回答问题、人工验收、按默认启动、处理阻塞、确认契约修改、确认任务组（见 Requirement 27）或回滚到检查点（见 Requirement 28）），THE Baton_Service SHALL 在记录该操作结果的同一 SQLite 事务内写入一条人工介入事件。事件包含 task_id、类型（上述七类之一）、发生时间（精确到秒）、关联阶段与触发原因。触发原因须引用对应的 OpenQuestion、Decision、Gate 结果或阻塞事件 ID。只读查看、页面刷新和展开汇报卡均不写入人工介入事件。
2. WHEN 任务进入 DONE 或 FAILED，THE Baton_Service SHALL 计算并持久化该任务的四项度量：人工介入次数，即该任务的人工介入事件条数，没有事件时记为 0；总耗时，即从任务创建到进入终态的秒数；修复轮数，取值 0 到 2；改派次数，即因改派新建的 Attempt 数。
3. WHEN 任务进入 DONE，或系统写入一条人工介入事件，THE Command_Center SHALL 在 5 秒内、不刷新页面的情况下更新侧栏底部的两个计数。当日交付数是本机本地时区当天 00:00:00 至 23:59:59 内进入 DONE 的任务数；人工介入数是同一时段内写入的人工介入事件数。
4. IF 某项用量、额度或耗时度量无法从 harness 输出或持久化事实中取得可核验的值，THEN THE Baton_Service SHALL 将该项记录为 unknown，不以 0 或估算值代替，并在汇总统计中把它从求和与平均中排除，单独计入 unknown 项数。同时，THE Command_Center SHALL 在对应位置显示“未知”。
5. WHEN 调用方请求导出统计，并提供 project_id、开始时间与结束时间（两端包含，跨度不超过 366 天），THE Baton_Service SHALL 返回该项目在此时间范围内的以下数据：进入终态的任务数，人工介入总次数和每个 DONE 任务的平均次数，总耗时的总和与中位数，成功率（DONE 数 ÷ DONE 与 FAILED 数之和，分母为 0 时记为 unknown），以及按 failure_kind 分组的 FAILED 任务数。项目逃逸缺陷率按合并时间选取交付，分子为涉及已观测 CI 失败、撤销或紧急修复的不同交付数，空分母时返回 unknown。
   - 项目转发器定期报告已产生的连续事件序号上界。缺号和心跳超时可见，补投按项目去重；未归因信号保留，匹配后同一原交付只创建一个修复草稿。
   - DONE 的保证度声明列出最终检查接受的失败基线、实际执行平台和缺失回执。质量统计分列 Waiver、经人工复核的误拦和审查漏检，全绿抽检记录总体、抽中、待审、发现数与人工结论。
   - GitHub 原生 webhook 仅在验签且仓库身份匹配后入账；按 delivery GUID 接受原生重投，按合并条目去重修复。已归因交付的致因路径经独立复核后影响后续同项目候选的风险。
6. IF 导出请求的开始时间晚于结束时间、跨度超过 366 天、时间格式无法解析，或 project_id 不存在或不属于调用身份，THEN THE Baton_Service SHALL 拒绝该请求，返回指明无效参数的错误，且不返回任何部分统计数据。
7. FOR ALL 进入终态的任务，持久化的人工介入次数 SHALL 等于该任务人工介入事件的条数。同一用户操作被重复提交时（idempotency_key 相同）只计 1 次。控制服务重启后重新计算，结果 SHALL 与重启前一致（不变量属性）。

### Requirement 12: MCP 接口与权限边界 [基础能力]

**User Story:** 作为用户，我希望自己的协调 Agent 与 CLI 客户端能通过 Baton 的 MCP 接口提交任务、查询事实和答复问题，同时无法越权标记完成或修改授权，这样自动化调用不会绕过门禁。

现状：P4 已验证 stdio MCP 的提交、查询与权限。不以与竞品产品对接为目标。

#### Acceptance Criteria

1. THE MCP_Gateway SHALL 提供任务提交、任务查询、事件游标读取、答复与取消五个工具。
2. WHEN MCP 调用方提交任务，THE MCP_Gateway SHALL 在任务与提交事件写入同一 SQLite 事务并提交后的 2 秒内返回任务 ID；同一调用身份以相同 inputId 重复提交时，THE MCP_Gateway SHALL 返回首次创建的任务 ID，且不创建新任务。
3. THE MCP_Gateway SHALL 只从经过校验的调用身份解析 project_id 与角色；IF 调用身份缺失或校验失败，或参数中的 project_id、角色与调用身份解析的值不一致，THEN THE MCP_Gateway SHALL 拒绝该调用，返回一个指明身份或越权原因的错误，并保持任务、授权与记忆状态不变。
4. IF MCP 调用方尝试标记 DONE、修改授权快照或分配、或者把记忆条目激活为 proposed 以外的状态，THEN THE MCP_Gateway SHALL 拒绝该调用，返回一个指明权限不足的错误，保持相关状态不变，并记录一条包含调用身份与工具名的拒绝事件。
5. WHEN 外部协调 Agent 通过 MCP_Gateway 提交任务，THE Baton_Service SHALL 按 Requirement 6 的契约规则将该任务置于 DRAFT。在用户通过 Command_Center 执行“确认并启动”或“按默认启动”之前，该任务不得有执行权、worktree 或 Agent 进程。
6. WHEN MCP 调用方以事件游标读取事件，THE MCP_Gateway SHALL 返回该游标之后最多 100 条属于调用身份所在项目的事件，顺序与 Command_Center 相同，并附带下一游标；IF 游标不存在或不属于调用身份所在项目，THEN THE MCP_Gateway SHALL 返回一个指明游标无效的错误，且不返回任何事件。
7. WHEN MCP 调用方对任务调用取消工具，THE Baton_Service SHALL 持久化取消请求并在 2 秒内返回任务当前状态。在取得停写确认之前，THE Baton_Service SHALL 不得把该任务记为已取消的终态；同一任务重复调用取消时，SHALL 返回同一个取消请求，不创建新请求。
8. IF 提交、答复或取消的持久化事务失败，THEN THE MCP_Gateway SHALL 返回一个指明持久化失败的错误，不返回任务 ID，并保持任务状态与事件序列不变。

### Requirement 13: 指挥台统一视图 [基础能力]

**User Story:** 作为用户，我希望在一个页面看到任务、Agent 舰队、需要我的事项、合并队列与汇报，这样我不需要在多个窗口之间切换。

现状：P4 Web 已提供任务与知识管理；原型的舰队、需要你、合并队列为 v0.7 设计。

#### Acceptance Criteria

1. THE Command_Center SHALL 以任务为一级导航对象，在任务详情中显示该任务的分支名、worktree 位置与当前 Candidate 的 candidate_id、base_revision、candidate_revision，且不为分支、worktree 或 Candidate 提供独立的一级导航入口。若分支仅有系统生成的任务标识，先显示任务标题，展开可查原标识。任务详情省略执行标识和正常启动 Agent 的重复提示，保留异常与停写信息。普通任务首次派工时，工作树目录名与本地 `baton/<名称>` 分支使用同一可读英文短名。仅重名时追加递增序号。已有工作树保持原名。导入修复保留分离 HEAD，不写入来源仓库分支。
2. THE Command_Center SHALL 在 Agent 舰队视图中为每个已注册 Integration 显示一张卡片，卡片包含一个运行状态（idle、busy、blocked、quota_limited、offline 之一）以及 Capability_Registry 中证据级别为 verified 且测试结果为 pass 的全部角色，并在运行状态变化事件写入后 3 秒内更新该卡片。
3. WHILE Integration 的某个角色在 Capability_Registry 中证据级别为 declared 或 unknown、测试结果为 fail 或 inconclusive，或处于待验证状态，THE Command_Center SHALL 在该 Integration 卡片上将该角色显示为“未验证 · 不派单”，且不将该角色列入已验证角色。
4. THE Command_Center SHALL 在“需要你”区域列出全部待答复事项，包括未答复的 OpenQuestion、待人工验收的候选和处于 WAITING_INPUT 的任务的待处理原因（如越界确认、缺少合格审查者、停写确认缺失），并显示事项总数、每项所属任务，以及一个直接打开对应处理界面的入口。事项处理后 3 秒内，该事项从列表中移除。
5. WHEN 页面关闭后重新打开，或页面与 Baton_Service 的连接中断后恢复，THE Command_Center SHALL 从最后确认的事件游标起补齐期间的全部事件，每个事件 ID 只显示一次，补齐后显示的任务状态与 Baton_Service 当前事实一致。
6. THE Command_Center SHALL 为每个会写入的控件提供处理中、成功、失败三种状态，在处理中状态下禁止重复提交；控件不可用时，在控件旁显示不可用原因（如任务状态不允许、前置条件未满足或缺少权限）。
7. WHERE 操作系统开启减少动态效果设置，THE Command_Center SHALL 停用全部循环动画（含状态脉冲与旋转加载指示），并改用静态指示。
8. THE Command_Center SHALL 在侧栏「工作区」提供今天、合并队列与全部任务，在「平台」提供 Agent 舰队与设置，历史汇报从「全部任务」进入。首页牌堆与铃铛共用待办列表，牌堆仅显示当前项目，并支持将事项稍后处理。旧的 agents、needs 与 report 链接在同一标签页打开对应位置。
9. IF 事件游标已超出事件保留范围，或补齐请求失败，THEN THE Command_Center SHALL 重新加载 Baton_Service 的当前完整快照，并显示一条提示，说明已重新同步、期间的部分事件明细不可补齐；在重新同步完成前，不将旧状态作为当前状态显示。
10. IF 写入请求返回失败，或超过 30 秒没有返回结果，THEN THE Command_Center SHALL 将该控件置为失败状态并显示失败原因，保留用户已输入的内容，并以 Baton_Service 返回的事实作为控件和任务的显示状态，不显示为成功。

### Requirement 14: 分级通知 [基础能力]

**User Story:** 作为用户，我希望只有阻塞、需要我和完成时收到通知，这样我不会被中间进度打扰。

现状：P1 已验证本地 notice_id 去重；分级矩阵为 v0.7/v0.8 设计；Telegram 适配器与回调答复（第 5、6、8、9、10 条）按决策 [0024](../../../decisions/0024-v08-scope-focus-and-deferrals.md) **延后（deferred，移出 v0.8 主线）**，v0.8 仅启用应用内通知与 P7b macOS 系统通知。

#### Acceptance Criteria

1. WHEN 任务到达开始、遇到阻碍或失败、需要你（决策、验收、冲突）或完成四类节点之一，THE Notifier SHALL 创建一条 Notice，并按以下默认矩阵投递：开始仅写入时间线，桌面通知与 Telegram 关闭；遇到阻碍或失败、需要你、完成且有偏差在应用内、桌面通知与 Telegram 三个渠道均发送通知；完成且无偏差进入应用内收件箱并静默，在桌面通知与 Telegram 合并为摘要；中间阶段的进展只更新时间线，不创建 Notice。
2. THE Notifier SHALL 为同一事件在同一渠道只生成一个 notice_id，重复触发同一事件和失败后的重试都复用该 notice_id，不创建新的 Notice。
3. IF 渠道在 30 秒内未返回可靠回执，或无法核实送达，THEN THE Notifier SHALL 将该 Notice 在该渠道的投递状态记为 unknown，不记为已送达，并在界面显示“未知”。
4. WHEN 某条已排队的 Notice 即将发送，且其对应的待办已被处理或任务状态已与创建 Notice 时不同，THE Notifier SHALL 将该 Notice 标记为 suppressed 并不再向任何渠道发送。
5. WHERE 用户启用 Telegram，THE Notifier SHALL 只向通过一次性配对码绑定成功的聊天发送消息，忽略来自未配对聊天的所有消息，并将机器人 Token 保存在系统钥匙串中，Token 不以明文写入数据库，也不出现在日志里。
6. IF Telegram 回调请求合并、取消或调整范围，THEN THE Notifier SHALL 拒绝该请求，不改变任务状态，并回复一条提示用户在 Command_Center 或本机 CLI 完成该操作的消息。
7. IF 用户尝试在所有渠道同时关闭“需要你”类事件，THEN THE Notifier SHALL 拒绝该设置，并至少保留应用内渠道开启，同时允许用户调整其他渠道。
8. WHEN 用户断开 Telegram 绑定，THE Notifier SHALL 立即停止向该聊天发送消息并清除绑定；此后为该渠道排队的 Notice 标记为 suppressed。
9. IF Telegram 答复按钮回调携带的 input_id 对应的待办已被处理，或回调携带的版本与当前版本不一致，THEN THE Notifier SHALL 拒绝该答复，不改变待办与任务状态，并回复一条说明该问题已过期的消息。
10. WHEN Telegram 答复按钮回调携带的 input_id 对应的待办尚未处理，且回调携带的版本与当前版本一致，THE Notifier SHALL 将该答复交给 Contract_Builder，按 Requirement 6 第 11 条写入答案与 via 为 telegram 的 Decision；该答复不生成授权快照，也不执行第 6 条所列的合并、取消或范围调整。

### Requirement 15: 本地免登录访问 [基础能力]

**User Story:** 作为本机单用户，我希望打开即可使用而不需要登录，同时其他网页和进程不能随意调用本地服务。

现状：P4 已验证 Cookie 与 Bearer 校验、Origin 限制。2026-11-21 已实现第 3、7 条的兑换码（`POST /exchange`、`GET /open`，模拟测试 `apps/server/tests/unit/service.test.ts`），但签发凭据暂用 `ui init` 生成的 owner 令牌，不是第 2 条的机器本地凭据；第 2、5、6、9 条与第 4 条中的 localhost、[::1] 白名单未实现。

#### Acceptance Criteria

1. THE Baton_Service SHALL 只在回环地址（127.0.0.1 或 ::1）上监听，并拒绝来自任何非回环网络接口的连接。
2. WHEN 首次启动且本机不存在访问凭据，THE Baton_Service SHALL 生成一个至少 256 位随机熵的机器本地访问凭据，并将其保存在系统钥匙串中，或保存在仅当前操作系统用户可读写、其他用户与组无任何权限的文件中。
3. WHEN 用户执行打开命令，THE Baton_Service SHALL 签发一个有效期不超过 60 秒、只能兑换一次的兑换码；兑换成功后，THE Baton_Service SHALL 签发带 HttpOnly 与 SameSite=Strict 属性的 Cookie，并使该兑换码立即失效。
4. IF 请求的 Host 请求头不是 localhost、127.0.0.1 或 [::1] 加服务端口，或请求携带的 Origin 请求头不等于服务自身来源，THEN THE Baton_Service SHALL 拒绝该请求，返回指示来源不被允许的错误，并且不执行任何状态变更。
5. WHEN 用户重置本机访问凭据，THE Baton_Service SHALL 生成新凭据，并从重置完成后的第一个请求起拒绝所有旧 Cookie、旧 Bearer 与重置前签发但尚未兑换的兑换码。
6. THE Baton_Service SHALL 在日志、错误信息、事件记录与 CLI 输出中，用固定占位符替换访问凭据、兑换码、Cookie 值与 Bearer 值的原文；唯一例外是打开命令交给浏览器的那个兑换地址。
7. IF 兑换请求中的兑换码不存在、已过期或已被使用，THEN THE Baton_Service SHALL 拒绝兑换、不签发 Cookie，并返回指示兑换码无效的错误。
8. IF 请求既未携带有效 Cookie，也未携带有效 Bearer，THEN THE Baton_Service SHALL 拒绝该请求，返回指示未授权的错误，并且不执行任何状态变更。
9. IF 启动时本机访问凭据已存在，THEN THE Baton_Service SHALL 继续使用现有凭据，不覆盖也不重新生成，只有重置操作才会替换它。
10. THE Baton_Service SHALL 只接受来自 Command_Center（`identity = user` 且 `channel = command_center`）的业务与高风险操作请求（含契约确认与修订、检查确认、策略哈希信任、豁免签发、新增依赖批准、熔断追加一轮、合并入队与撤销、Agent 管理、项目移除与凭据重置）；本机 CLI 与菜单栏外壳所持本机服务凭据仅允许调用服务启停（`/stop`）、健康状态与兑换码签发（`/exchange`），不再提供业务高风险子命令（2026-12-02 决定，决策 [0022](../../../decisions/0022-cli-ops-and-verify-only.md)，替代原“Command_Center 与本机 CLI 双渠道等价”）。
11. IF 业务或高风险操作的请求来自 Command_Center 以外的来源（包括本机 CLI、Telegram、MCP_Gateway、Coordinator 与执行 Agent），THEN THE Baton_Service SHALL 拒绝该请求，保持相关状态不变，写入一条注明来源渠道与操作名称的拒绝事件，并提示用户在 Command_Center 确认。
12. THE Baton_Service SHALL 将渠道权限分离的防护范围限定为：阻止 Agent 与 MCP 客户端通过 Baton 的接口（HTTP、MCP_Gateway、Telegram 回调）执行超出其权限的操作。Baton 不防御以用户权限运行的恶意代码；同一操作系统用户下的进程直接读写本机文件、钥匙串或数据库属于非目标，不作为本需求的验收项。

### Requirement 16: 数据保留与清理 [基础能力]

**User Story:** 作为用户，我希望知道对话、日志、证据与知识各保留多久以及如何清理，这样本地数据不会无限增长或残留敏感内容。

现状：P5-04 未通过；无过期清理、无项目级删除。阶段划分：第 1 至 7、9、10 条属于 P5（保留与清理机制，以及 CLI 固定备份说明）；第 8 条（Command_Center 提醒与 CLI 中按实际 N 天和预计清除日期动态生成的提示）属于 P6。第 1 条中“在设置页逐类展示”的部分随设置页在 P6 交付。

#### Acceptance Criteria

1. THE Baton_Service SHALL 为对话、日志、任务证据、知识与备份这 5 类数据分别定义保留期限与清理方式，默认保留期限为：对话 90 天、日志 30 天、任务证据 180 天、知识不过期（按 Requirement 7 的有效期与删除规则处理）、备份 30 天。每类期限允许用户在 1 到 3650 天之间按整数天设置，并在设置页逐类展示当前期限、清理方式、上次清理时间与删除边界。删除边界为：原仓库文件、原生/供应商会话历史与外部备份不会被自动删除；已删除内容在 Baton 管理的备份中最长保留一个备份保留期限，到期后随备份清除。
2. WHEN 某条数据的创建或最后更新时间早于“当前时间减去该类保留期限”，THE Baton_Service SHALL 在服务启动时或此后 24 小时内删除该数据的正文、索引行、上下文快照与派生的启动上下文，并写入一条清理记录。清理记录包含数据类别、project_id、删除条目数、清理时间与触发原因（过期），不包含被删正文、文件内容或凭据。
3. IF 过期数据关联的任务处于非终态（未进入 DONE、FAILED 或 CANCELLED），THEN THE Baton_Service SHALL 跳过该数据的清理并保留其门禁资格，直到该任务进入终态后的下一次清理周期，同时在清理记录中记录跳过条目数与原因。
4. IF 某条数据的清理失败（文件被占用、权限不足或写入错误），THEN THE Baton_Service SHALL 保留该数据原状，不留下部分删除的正文或索引，并在清理记录中标记为 failed 及失败原因。下一次清理周期会重试；连续失败 3 次后，THE Baton_Service SHALL 在设置页将该类别标记为需要处理。
5. IF 从备份恢复的知识条目在备份后被标记为 invalid、retired 或 deleted，THEN THE Memory_Store SHALL 在恢复后保持该条目的 invalid、retired 或 deleted 状态，不为 deleted 条目恢复正文、索引或检索结果，也不把 invalid 或 retired 条目放入默认上下文。Requirement 7 第 15 至 18 条的迁移回滚不受本条限制：该回滚把被迁移条目（含迁移后被删除或停用的条目）的正文、索引与状态恢复为迁移前的值。
6. FOR ALL 除 Requirement 7 第 15 至 18 条迁移回滚以外的备份恢复操作，恢复后状态为 deleted 的知识条目集合 SHALL 包含恢复前状态为 deleted 的全部条目，恢复后状态为 retired 的条目集合 SHALL 包含恢复前状态为 retired 的全部条目；对迁移回滚，未被迁移的条目仍满足这两项包含关系（不变量属性）。
7. IF 写入知识或索引的内容匹配凭据模式（至少包括 API key、访问令牌、Bearer 令牌、私钥块、含密码的连接串，以及 Requirement 15 中的本机访问凭据），THEN THE Memory_Store SHALL 拒绝整次写入、不保留部分内容，向调用方返回指明“内容含凭据”的错误，并记录一条拒绝事件。拒绝事件只包含时间、project_id、调用来源与被匹配的模式类别，不包含凭据原文。
8. WHEN Command_Center 显示删除确认对话框、知识管理页或设置页，或本机 CLI 在知识删除或项目级数据清除前请求确认，THE Command_Center 与本机 CLI SHALL 明确显示“已删除内容最长会在备份中保留 N 天（N 为当前备份保留期限），到期后随备份清除”，其中 N 取当前备份保留期限的实际值，并显示预计清除日期（删除日期加 N 天；设置页显示以当日删除计算的日期）。
9. IF 一条任务证据已超过任务证据保留期限，且不属于第 3 条所述关联非终态任务的数据，THEN THE Baton_Service SHALL 按第 2 条清除该证据，THE Gate SHALL 不将该证据用于任何新的门禁判定（包括 DONE、合并、撤销合并与重新评估），并把引用该证据的门禁条件记为证据缺失。
10. WHEN 用户在 P5 中执行本机 CLI 的知识删除、项目级数据清除或数据清理命令，THE 本机 CLI SHALL 在命令输出的开头显示固定说明“已删除内容最长会在备份中保留至备份保留期限（默认 30 天），到期后随备份清除”，再显示命令结果；该固定说明在 P6 交付第 8 条的动态提示前使用。

### Requirement 17: Mission 顺序分组（D-01 方案 A）[核心差异]

**User Story:** 作为用户，我希望顺序分组中的后序任务只在前序任务合并进主干后才开始，并且由系统一步提示我合并，这样后序任务的起点始终是已验收、已合并的代码。

现状：D-01 已决定采用方案 A：后序任务 B 只在前序任务 A 合并进主干后启动，B 的 base 是 A 合并后的主干。方案 B（堆叠在 A 的候选上）不采用；方案 C（Mission 集成分支）留待顺序链等待明显时再评估。未实现。

#### Acceptance Criteria

1. WHEN 用户创建 group_mode 为 sequential 的 Mission，且该 Mission 含 2 到 20 个按用户给定顺序排列的任务，THE Router SHALL 在创建 Mission 的同一事务内，为第 2 个及之后的每个任务写入恰好一条 blocked_by 记录。该记录的原因类型为 waiting_merge，并引用排在它前一位的任务（直接前序任务）的 task_id。第 1 个任务不写入 waiting_merge 记录。
2. WHILE 后序任务存在原因类型为 waiting_merge 的 blocked_by 记录，且其直接前序任务没有任何状态为 merged 的 MergeEntry（包括 MergeEntry 为 queued、rebasing、verifying、conflict、merging、failed，或尚未入队的情况），THE Router SHALL 保持后序任务为 QUEUED，不为其授予执行权、创建 worktree 或启动 Agent 进程。
3. WHEN 直接前序任务的某条 MergeEntry 变为 merged，THE Router SHALL 在同一调度事务内完成三步：将后序任务的 base_revision 设为该 MergeEntry 合并写入后目标分支的 revision；移除引用该前序任务的 waiting_merge 记录；按 Requirement 9 评估该任务能否获得执行权。
4. WHEN 前序任务进入 DONE 且存在等待其合并的后序任务，THE Notifier SHALL 按“需要你”类节点创建 Notice，并按 Requirement 14 的默认矩阵投递。
5. WHEN 前序任务进入 DONE 且存在等待其合并的后序任务，THE Command_Center SHALL 在前序任务进入 DONE 的事件写入后 3 秒内，在“需要你”区域显示一项“合并「A」以启动「B」”（A、B 分别为前序任务与后序任务的标题）。用户在 Command_Center 或本机 CLI 确认一次后，THE Baton_Service SHALL 把前序任务的当前 Candidate 加入 Merge_Queue，并使用由前序任务 task_id 与当前 candidate_id 确定的固定 idempotency_key；两个渠道使用同一 idempotency_key，因此在任一渠道或两个渠道重复确认只对应一条 MergeEntry。
6. WHILE 后序任务存在 waiting_merge 记录，THE Command_Center SHALL 在该任务的排队卡上显示“等待「A」合并后启动”（A 为直接前序任务的标题）；WHEN 该 waiting_merge 记录被移除，THE Command_Center SHALL 在 3 秒内从排队卡上移除这段文字。
7. WHERE Mission 启用“完成后自动提示入队”（默认关闭），WHEN 该 Mission 内任一任务进入 DONE（包括没有后序任务的最后一个任务），THE Notifier SHALL 按“需要你”类节点发送一条入队提示，并按 Requirement 14 的默认矩阵投递。
8. IF 前序任务被用户放弃、被取消（已取得停写确认）或进入 FAILED，THEN THE Router SHALL 在同一事务内完成三步：保持后序任务为 QUEUED 且不启动；把该后序任务的 waiting_merge 记录替换为原因类型为“前序任务终止”的 blocked_by 记录，并注明前序任务的 task_id 与终态；在“需要你”区域创建一项待办，提供“取消后序任务”与“重新规划”两个选项。用户选择“取消后序任务”时，只取消该直接后序任务，再由本条规则处理它自己的后序任务。用户选择“重新规划”时，后序任务回到 DRAFT 并保留契约字段，用户按 Requirement 6 修改依赖并重新确认后才可启动。用户作出选择前，后序任务不获得执行权。
9. WHILE Mission 的 group_mode 为 sequential，无论“完成后自动提示入队”是否启用，THE Merge_Queue SHALL 只在用户显式确认入队后创建 MergeEntry，不为 Mission 内任何任务自动入队或自动合并。
10. IF 第 3 条中的调度事务提交失败，THEN THE Router SHALL 回滚该事务中的全部变更：后序任务的 base_revision 保持原值，waiting_merge 记录保持不变，后序任务保持 QUEUED 且不获得执行权。随后在下一次调度评估时重新执行第 3 条。
11. IF 用户在 Command_Center 或本机 CLI 确认“合并「A」以启动「B」”时，Merge_Queue 按 Requirement 10 第 9 条拒绝入队（前序任务已不处于 DONE，或候选已过期、需要重放），THEN THE Baton_Service SHALL 向发起确认的渠道返回拒绝原因，THE Command_Center SHALL 在该“需要你”事项上显示拒绝原因，保留该事项，并且不创建 MergeEntry；后序任务的 waiting_merge 记录保持不变。

### Requirement 18: 撤销合并（D-02 方案 A）[核心差异]

**User Story:** 作为用户，我希望在合并后发现问题时，通过一个走同样门禁的撤销任务恢复主干，这样撤销过程同样可审计，且 Agent 不会直接改动主干。

现状：D-02 已决定采用方案 A：撤销合并创建 revert 类型任务，由程序生成 revert 候选并经过同样门禁与合并队列。紧急撤销通道（方案 B）暂不在范围内。未实现。

#### Acceptance Criteria

1. WHEN MergeEntry 被标记为 merged，THE Merge_Queue SHALL 在同一事务内记录 merged_revision（合并产生的提交或提交范围）和合并前基准（原合并写入前目标分支的 revision）；IF 该事务提交失败，THEN THE Merge_Queue SHALL 不将该 MergeEntry 标记为 merged。
2. WHEN 用户在 Command_Center 或本机 CLI 对一个 MergeEntry 为 merged 的任务确认“撤销合并”，THE Baton_Service SHALL 在同一事务内创建一个 revert Task，记录 reverts_merge_entry_id，将其契约范围设为原任务的 changed_files，并将验收条件设为两项：必需检查全部通过，且与合并前基准对比确认行为恢复。行为恢复指同时满足以下条件：原任务 changed_files 中每个文件在 revert Candidate 中的内容与合并前基准中的内容一致（合并前不存在的文件在 revert Candidate 中也不存在）；在合并前基准上通过的每项必需检查在 revert Candidate 上也通过。
3. IF 用户请求撤销的 MergeEntry 状态不是 merged（包括 reverted），或缺少 merged_revision，或该 MergeEntry 已关联一个未进入 DONE、FAILED 或取消状态的 revert Task，THEN THE Baton_Service SHALL 拒绝该请求，不创建 revert Task，保持原 MergeEntry 与原任务不变，并在发起请求的 Command_Center 或本机 CLI 中显示拒绝原因（状态不允许、缺少合并记录或已有进行中的撤销任务）。
4. WHEN revert Task 开始执行，THE Merge_Queue SHALL 由程序而非 Agent 在当前目标分支 revision 上对 merged_revision 执行 git revert，并生成类型为 revert 的 Candidate：其 base_revision 为该当前目标分支 revision，candidate_revision 为 revert 产生的提交。在此过程中，THE Baton_Service SHALL 不为该 revert Task 启动任何 Agent Session。
5. WHEN revert Candidate 无冲突且为机械重放（git revert 未产生冲突，且没有对 revert 结果的任何人工或 Agent 修改），THE Gate SHALL 在必需检查全部通过且第 2 条的行为恢复对比通过后将 revert Task 置为 DONE；Requirement 1 第 1 条中的独立审查条件对该 Candidate 不适用。IF 任一必需检查未通过或行为恢复对比未通过，THEN THE Gate SHALL 不将 revert Task 置为 DONE。
6. IF git revert 出现冲突，THEN THE Merge_Queue SHALL 保持目标分支 revision 不变，创建一个关联该 revert Task 的冲突解决任务（携带冲突文件列表与原任务契约），并要求解决后的 Candidate 获得独立审查通过、必需检查全部通过且行为恢复对比通过，之后 revert Task 才能进入 DONE。
7. WHEN revert Task 进入 DONE，THE Merge_Queue SHALL 按 Requirement 10 处理其 revert Candidate 的显式入队、重放、重新验证与合并；在用户显式入队之前，THE Merge_Queue SHALL 不为该 revert Candidate 创建 MergeEntry。
8. IF 生成 revert Candidate 之前检测到任一后续 MergeEntry（在原 MergeEntry 之后标记为 merged 且当前状态仍为 merged）的 changed_files 与原任务 changed_files 至少有一个文件相同，或 revert Candidate 的任一必需检查失败，THEN THE Baton_Service SHALL 将 revert Task 置为 WAITING_INPUT，保持目标分支 revision 与已生成的 revert Candidate 不变，并在“需要你”区域列出受影响的后续 MergeEntry、其所属任务与重叠文件路径（检查失败时同时列出失败的检查），提供“连带撤销”与“手工处理”两个选项。用户决定前，THE Baton_Service SHALL 不自动处理。
9. IF “撤销合并”的确认来自本地最高权限渠道以外的来源（包括 Telegram、MCP_Gateway、Coordinator 与执行 Agent 发起的请求），THEN THE Baton_Service SHALL 拒绝该请求，不创建 revert Task，保持原 MergeEntry 不变，写入一条注明来源渠道的拒绝事件，并提示用户在 Command_Center 或本机 CLI 确认。
10. WHEN revert Candidate 的 MergeEntry 变为 merged，THE Merge_Queue SHALL 在同一事务内将原 MergeEntry 的状态置为 reverted 并写入 reverted_by_task_id，原任务保持 DONE。IF revert Task 进入 FAILED 或被取消，或 revert Candidate 的 MergeEntry 进入 failed，THEN THE Merge_Queue SHALL 保持原 MergeEntry 为 merged，且不写入 reverted_by_task_id。
11. WHILE 原 MergeEntry 状态为 reverted，THE Command_Center SHALL 在原任务的汇报卡与合并队列中显示“已撤销”，并提供指向 revert Task 的链接；状态变为 reverted 的事件写入后 3 秒内，THE Command_Center SHALL 显示该标记。
12. WHEN 用户在 Command_Center 或本机 CLI 发起“撤销合并”，THE Command_Center 与本机 CLI SHALL 在请求用户确认前显示相同的信息：原任务、merged_revision、将被撤销的 changed_files 列表，以及外部副作用（已发送的通知、已发布的包、已发出的网络请求）不会随撤销回滚的说明。
13. IF 任一 Agent 尝试直接写入目标分支（包括 revert 场景与冲突解决任务），THEN THE Baton_Service SHALL 拒绝该写入，保持目标分支 revision 不变，并记录一条包含 Agent 与 Attempt 标识的拒绝事件；目标分支只由 Merge_Queue 的程序化合并写入。

### Requirement 19: 启动后修改契约 [核心差异]

**User Story:** 作为用户，我希望在任务启动后修改目标、范围或验收条件时，系统先确认正在运行的 Agent 已停止写入，再应用新契约并用新的 Attempt 继续，这样修改不会依赖一条无法核验是否被消费的运行中输入，旧版本证据也不会被误用。

现状：未实现；P6。

#### Acceptance Criteria

1. WHEN 用户在 Command_Center 的任务进行中视图选择“修改契约”，或在“需要你”区域的越界事项（Requirement 9 第 3 条）中选择扩大范围，THE Command_Center SHALL 打开同一个契约修改流程，并为该任务创建一份待定修订（用户编辑中、尚未确认的契约修改）。
2. THE 本机 CLI SHALL 提供与 Command_Center 契约修改流程等效的命令，包括主动发起修改与以越界事项为起点发起修改两种入口。
3. WHILE 待定修订尚未被用户确认，THE Contract_Builder SHALL 保持当前 spec_version、契约字段、授权快照与全部证据的门禁资格不变，并让任务中正在运行的 Agent 继续执行。
4. WHEN 用户请求确认待定修订，THE Command_Center 与本机 CLI SHALL 在请求用户最终确认前显示待定修订相对当前 spec_version 的差异，以及确认后的后果：spec_version 将由 N 变为 N+1（N 为当前值）；绑定旧 spec_version 的 CheckRun、Review 与人工验收证据将失去门禁资格；任务存在活动写入者时，正在运行的 Agent 将先被停止。
5. WHEN 用户取消待定修订，THE Contract_Builder SHALL 丢弃该待定修订，并保持 spec_version、契约字段、授权快照、证据门禁资格与任务状态不变。
6. WHEN 用户确认待定修订且任务存在活动写入者（状态为 RUNNING），THE Baton_Service SHALL 为该活动写入者的主进程及其后代进程发出停写确认请求，并在取得停写确认之前保持任务状态为 RUNNING 并设置 stop_requested、保持该修订为待定且不应用；该期间 THE Command_Center SHALL 在任务视图中显示 stop_requested 与“正在停止以应用契约修改”。
7. WHEN 第 6 条的停写确认已取得，THE Baton_Service SHALL 将任务从 RUNNING 置为 PAUSED（暂停请求且执行已停止）；随后 THE Contract_Builder SHALL 在同一事务内执行契约修改的应用步骤（应用待定修订；将 spec_version 加 1；写入含 decided_by、via 与新 spec_version 的 Decision；生成绑定新 spec_version 的授权快照；将绑定旧 spec_version 的 CheckRun、Review 与人工验收证据标记为不具备门禁资格），并在该事务内将任务从 PAUSED 置为 QUEUED。
8. WHEN 已按第 7 条、第 10 条（超时后选择“重试”）、第 11 条、第 16 条或第 17 条应用修订的任务下一次获得执行权，THE Router SHALL 在该任务原有的 worktree 中创建新 Attempt，并以 Handoff_Builder 生成、携带新 spec_version 及其全部验收条件 ID 的交接包启动该 Attempt。
9. THE Baton_Service SHALL 只通过第 8 条新 Attempt 的交接包向 Agent 交付修改后的契约，不把契约修改作为运行中输入发送给正在运行的 Agent，因为该输入是否被消费无法核验（见 Requirement 5 第 5 条）。
10. IF 自发出第 6 条的停写确认请求起，或自第 16 条所沿用的恢复流程停写确认请求发出起，或自本条或第 17 条选择“重试”后重新发出的停写确认请求发出起，120 秒内（默认值，与 Requirement 4 第 3 条相同，可配置）未取得停写确认，THEN THE Baton_Service SHALL 不应用该修订并保持其为待定，保持工作区隔离且不释放给新写入者，将任务置为 WAITING_INPUT，并在“需要你”区域列出未确认停止的 Attempt ID、Integration、进程标识与未确认原因，提供“重试”与“取消修改”两个选项；用户选择“重试”时为该执行重新发出停写确认请求，该请求同样按本条的 120 秒默认时限计时，再次超时时重新按本条处理，取得停写确认后在同一事务内执行第 7 条所列的应用步骤并将任务从 WAITING_INPUT 置为 QUEUED，选择“取消修改”时按第 5 条丢弃待定修订。
11. WHEN 用户确认待定修订，且任务状态为 QUEUED、WAITING_INPUT 或 PAUSED 并且不存在未取得停写确认的执行（即没有活动写入者），THE Contract_Builder SHALL 不发出停止请求，直接在同一事务内执行第 7 条所列的应用步骤；任务为 QUEUED 或 PAUSED 时保持原状态，任务为 WAITING_INPUT 且该修订解决了全部待处理事项（例如 Requirement 9 第 3 条的越界）时置为 QUEUED，否则保持 WAITING_INPUT。任务为 QUEUED 或 PAUSED 但仍有未确认执行（含异步基线检查）时，按第 6 条请求或复用停写，确认后再应用并保持原状态。任务为 WAITING_INPUT 但仍存在未取得停写确认的执行时，不适用本条，按第 17 条处理。
12. IF 用户对状态为 DONE、FAILED 或 CANCELLED 的任务请求修改契约，THEN THE Baton_Service SHALL 拒绝该请求，保持任务状态、契约字段、spec_version 与证据不变，并提供“创建关联的新任务”入口，与终态任务的新工作创建关联新任务的既有规则一致（P4-02）。
13. IF 发起、编辑或确认启动后修改契约的请求来自本地最高权限渠道以外的来源（包括 Telegram、MCP_Gateway、Coordinator 与执行 Agent），THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝该请求，保持待定修订、契约字段、spec_version、授权快照与任务状态不变。
14. WHEN 用户确认一次契约修改，THE Baton_Service SHALL 将该确认记为 1 次类型为确认契约修改的人工介入（见 Requirement 11 第 1 条），并在记录确认结果的同一事务内写入人工介入事件；同一确认被重复提交（idempotency_key 相同）时只计 1 次。
15. WHEN 契约修改按第 6 条或第 16 条等待停写确认，THE Report_Builder SHALL 将该次等待记为一项偏差，并在汇报卡第 1 层以偏差标签“契约修改”显示新旧 spec_version、等待时长与等待结果（已停止或未确认停止）。
16. WHEN 用户确认待定修订且任务状态为 RECOVERING，THE Baton_Service SHALL 按第 6 条的活动写入者路径处理：不另行发出停止请求，沿用恢复流程按 Requirement 4 第 1 条或 Requirement 5 第 9 条已发出的停写确认请求，在取得该停写确认之前保持任务为 RECOVERING、保持该修订为待定且不应用；取得停写确认后，THE Contract_Builder SHALL 在同一事务内执行第 7 条所列的应用步骤，并将任务从 RECOVERING 置为 QUEUED，之后的新 Attempt（含 Requirement 4 第 2 条的改派）按第 8 条以携带新 spec_version 的交接包启动；未在时限内取得停写确认时按第 10 条处理。
17. WHEN 用户确认待定修订，且任务状态为 WAITING_INPUT 并且仍存在未取得停写确认的执行（例如 Requirement 4 第 3 条或本需求第 10 条超时之后），THE Baton_Service SHALL 不立即应用该修订并保持其为待定，保持任务为 WAITING_INPUT、工作区隔离且不释放给新写入者，并按第 10 条的“重试”与“取消修改”路径处理：用户选择“重试”时为该执行重新发出停写确认请求，该请求按第 10 条的 120 秒默认时限计时、超时时按第 10 条处理，取得停写确认后 THE Contract_Builder SHALL 在同一事务内执行第 7 条所列的应用步骤并将任务从 WAITING_INPUT 置为 QUEUED；用户选择“取消修改”时按第 5 条丢弃待定修订。
18. WHILE 用户已确认待定修订、第 6 条的停写确认请求、第 16 条所沿用的恢复流程停写确认请求或第 10 条、第 17 条选择“重试”后重新发出的停写确认请求已发出、尚未取得停写确认且未达到第 10 条的时限，IF 用户请求取消或撤回该修订，THEN THE Baton_Service SHALL 拒绝该请求，不按第 5 条丢弃该修订，保持该修订、stop_requested、契约字段、spec_version、授权快照与任务状态不变，并由 Command_Center 与本机 CLI 显示拒绝说明：停止请求已发出、无法撤回；修订应用后，用户可以再发起一次新的契约修改来改回。达到第 10 条的时限后，第 10 条的“取消修改”选项照常提供。
19. IF 任务进入 DONE、FAILED 或 CANCELLED 时仍有一份尚未被用户确认的待定修订（第 3 条下待定修订不阻止任务进入 DONE），THEN THE Contract_Builder SHALL 在任务进入终态的同一事务内将该修订标记为已作废，保持契约字段、spec_version、授权快照与证据门禁资格不变，并写入一条引用该修订与终态的修订作废事件；IF 用户之后请求确认该修订，THEN THE Baton_Service SHALL 拒绝该确认，保持任务状态、契约字段、spec_version 与证据不变，并按第 12 条提供“创建关联的新任务”入口。THE Command_Center 与本机 CLI SHALL 在契约修改流程中、用户确认之前显示提示“如果你确认前任务就完成了，这份修改会作废”。
20. WHEN 任务因契约修改应用而进入 QUEUED（第 7 条、第 10 条选择“重试”后、第 11 条中任务由 WAITING_INPUT 置为 QUEUED、第 16 条或第 17 条），THE Router SHALL 保留该任务原有的排队顺序键（该任务此前进入 QUEUED 时记录的时间），不以本次重新进入 QUEUED 的时间替换（第 11 条中任务保持 QUEUED 或 PAUSED 时同样保持原有排队顺序键，即任一路径下应用修订都保留原有排队顺序键），使其在等待任务中的顺序不排在之后才进入 QUEUED 的任务后面；该任务仍按 Requirement 9 第 2 条与第 8 条检查范围重叠，重叠时保持 QUEUED 并记录 blocked_by，在等待任务之间按原有排队顺序键排序；原有排队顺序键不提供绕过 Requirement 9 第 5 条重叠规则的途径。

### Requirement 20: 必需检查与合并目标分支的识别、确认和版本 [核心差异]

**User Story:** 作为用户，我希望 Baton 从项目自身的清单识别必需检查，经我确认并试跑后才启用，并对必需检查集合做版本管理，这样门禁使用的检查真实可运行，且不会被悄悄删除或放宽。

现状：现有实现由配置文件指定检查（P2/P3 已验证 CheckRun 绑定候选）；自动识别、试跑、版本化未实现；P6。

#### Acceptance Criteria

1. WHEN 用户添加项目，或请求重新识别检查，THE Baton_Service SHALL 从项目自身的清单文件识别候选检查，并将每个候选检查归入构建、类型检查、静态检查（lint 与格式检查）、测试四种用途之一。首版支持 Node/TypeScript（package.json 的 scripts）与 Python（pyproject.toml 及其配置的工具）；Go、Rust、Java 与 Makefile 留待后续版本。
2. WHEN Baton_Service 识别候选检查，THE Baton_Service SHALL 跳过不属于检查的脚本，不将其列为候选检查：启动程序的脚本、写入文件的脚本（例如 format），以及执行内容已被另一个候选检查覆盖的重复脚本。
3. WHEN Baton_Service 识别到调用真实 Agent 或消耗额度的测试（例如 live 测试），THE Baton_Service SHALL 将其排除在默认必需检查集合之外，在候选列表中将其列为“已排除”并注明排除原因，并允许用户显式将其纳入。
4. WHEN 某种用途没有来自项目清单的候选检查，且项目中已配置该用途对应的工具，THE Baton_Service SHALL 只为该用途补充技术栈默认检查：Node/TypeScript 中存在 tsconfig.json 时补充 tsc --noEmit，存在 ESLint 配置时补充 eslint，存在 Prettier 配置时补充 prettier --check；Python 中已安装或已配置 pytest 时补充 pytest，存在 Ruff 配置时补充 ruff check，存在 mypy 配置时补充 mypy。
5. IF 某个工具未在项目中配置，THEN THE Baton_Service SHALL 不为该工具补充技术栈默认检查。
6. THE Command_Center 与本机 CLI SHALL 为每个候选检查显示来源标签（来自 package.json、来自 pyproject.toml、技术栈默认、你添加的 四者之一）与实际将运行的解析后命令，并说明这些命令来自仓库文件、以用户权限运行。
7. THE Baton_Service SHALL 只将经用户在本地最高权限渠道确认、且按第 8 条试跑后可启用的候选检查加入必需检查集合；未确认的候选检查不参与 Gate 判定。
8. WHEN 候选检查即将启用，THE Baton_Service SHALL 先在隔离 worktree 中、基于当前目标分支 revision 运行该检查一次，设置有上限的超时并在结束后清理该检查启动的全部进程；试跑通过时，该候选检查才可启用。
9. IF 候选检查的试跑在当前目标分支上失败（基线失败），THEN THE Baton_Service SHALL 不启用该检查，并请用户在“先修好”“记为已知失败”（按基准检查记录已有失败的既有规则记录）与“暂不设为必需”三者中选择一项。对于记为已知失败的必需检查，THE Gate SHALL 按稳定的测试或规则标识符匹配失败项，仅当某个 Candidate 的失败项是所记录基线失败项的子集时，判定该检查对该 Candidate 通过；Candidate 出现任何不在基线中的新失败时，判定该检查失败；失败项无法按标识符匹配时，判定该检查不通过。
10. IF 候选检查的试跑超时或进程未退出，THEN THE Baton_Service SHALL 不启用该检查，清理其进程，将其标注为可能以 watch 模式运行，并给出单次运行形式的命令建议。再次试跑时，默认只提交仍需验证的项，保留其余有效结果。用户可以调整超时项的时限或明确选择重新试跑全部。重试不改变检查内容、必需性和确认权限。
11. IF 识别结果中没有用途为测试的候选检查，THEN THE Command_Center 与本机 CLI SHALL 显示警告：门禁只能确认构建与静态检查。
12. IF 用户请求确认的必需检查集合为空，THEN THE Baton_Service SHALL 拒绝该确认，保持原必需检查集合不变，并提示至少需要一项必需检查。
13. WHEN 必需检查集合发生任何变更，THE Baton_Service SHALL 将该项目的 check_set_version 加 1。
14. WHEN 用户执行“确认并启动”或“按默认启动”使任务获得授权，THE Baton_Service SHALL 将该时刻项目当前的 check_set_version 绑定到该任务，THE Gate SHALL 按该任务绑定的 check_set_version 中的必需检查评估该任务的 Candidate；因此新任务使用授权时的当前版本，已授权任务不受之后的版本变更影响。按 Requirement 19 修订契约（包括修订后重新确认）不重新绑定 check_set_version，任务保持首次授权时绑定的版本。
15. WHEN Merge_Queue 验证重放后的 Candidate，THE Merge_Queue SHALL 按重放时项目当前的 check_set_version 中的必需检查进行验证，并在 MergeEntry 中记录所用的 check_set_version。
16. WHEN 项目清单文件的内容哈希改变，THE Baton_Service SHALL 重新识别候选检查，并把与当前必需检查集合的差异作为更新提议展示；在用户确认前，THE Baton_Service SHALL 保持必需检查集合与 check_set_version 不变，不自动应用更新提议。
17. WHEN 用户确认一项添加检查的更新提议，THE Baton_Service SHALL 按第 7 至 10 条的普通确认与试跑规则处理该检查。
18. WHEN 用户在本地最高权限渠道确认删除或放宽必需检查（含来自更新提议的删除或放宽；放宽指改为非必需、记为已知失败或修改命令使其检查内容变少），THE Baton_Service SHALL 按高风险操作应用该变更，并写入一条审计事件，内容包括操作者、渠道、时间、变更前后的检查与 check_set_version。
19. IF 删除或放宽必需检查的请求来自本地最高权限渠道以外的来源，THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝该请求，保持必需检查集合与 check_set_version 不变。
20. WHEN 用户添加项目，THE Baton_Service SHALL 将合并目标分支默认设为仓库的默认分支，并请用户在添加项目时确认该分支。
21. WHEN 用户在本地最高权限渠道请求修改合并目标分支，且该项目的 Merge_Queue 中没有处于 queued、rebasing、verifying（重放后重新验证）、merging 或 waiting_clean_worktree 状态的 MergeEntry，THE Baton_Service SHALL 按高风险操作应用该修改，并写入一条包含操作者、渠道、时间与新旧分支名的事件。
22. IF 请求修改合并目标分支时，该项目存在处于 queued、rebasing、verifying、merging 或 waiting_clean_worktree 状态的 MergeEntry，THEN THE Baton_Service SHALL 拒绝该修改，保持合并目标分支不变，并返回拒绝原因与处于这些状态的 MergeEntry 数量。
23. THE Baton_Service SHALL 在无网络访问的条件下运行必需检查的试跑（第 8 条）与为任务执行的 CheckRun（含 Merge_Queue 在重放后的 Candidate 上重跑的必需检查），由操作系统沙箱强制断网而不是依赖约定，并且只从与项目当前 lockfile 内容哈希对应的依赖缓存取得依赖。
24. IF 与当前 lockfile 内容哈希对应的依赖缓存不存在，THEN THE Baton_Service SHALL 立即结束该次试跑或 CheckRun 并记为失败，记录错误“依赖缓存缺失”，在 Command_Center 与本机 CLI 中显示该 lockfile 哈希并提供“构建依赖缓存”操作；THE Baton_Service SHALL NOT 改为联网安装依赖。
25. IF 试跑或 CheckRun 按第 24 条失败，THEN THE Baton_Service SHALL 将其失败类别记为环境失败（infra），而不是代码缺陷：该 CheckRun 不计为该 Candidate 的检查失败；该试跑不按第 9 条记为基线失败，对应候选检查保持未启用。
26. WHILE 任务绑定的某项必需检查在当前 Candidate 上的最近一次 CheckRun 为环境失败（infra），THE Gate SHALL 判定该必需检查未满足并拒绝 DONE，在拒绝事件中注明“依赖缓存缺失”；该必需检查取得绑定当前 candidate_id 与 spec_version 的 pass 结果后，THE Gate SHALL 按 Requirement 1 第 1 条重新判定。
27. THE Baton_Service SHALL 只在单独、显式的依赖缓存构建作业中允许网络访问。该作业按 lockfile 安装依赖（Node 使用 npm ci，Python 使用 uv sync --frozen 或等效的锁定安装命令），在只能写入依赖缓存目录的操作系统沙箱中运行，设置有上限的超时并在结束后清理该作业启动的全部进程，并记录作业日志。
28. THE Baton_Service SHALL 只在用户于 Command_Center 或本机 CLI 确认后启动依赖缓存构建作业，包括由用户发起的构建与按第 29 条自动提议的构建。
29. WHEN 项目 lockfile 的内容哈希改变，THE Baton_Service SHALL 在 Command_Center 与本机 CLI 中提议一次依赖缓存构建，并在用户确认前保持该作业未启动。
30. WHILE 项目的“允许依赖安装脚本”开关为关闭（默认），THE Baton_Service SHALL 在依赖缓存构建作业中关闭依赖的生命周期脚本（npm 使用 --ignore-scripts）。
31. THE Baton_Service SHALL 为每个项目提供“允许依赖安装脚本”开关，默认关闭，并按高风险操作只接受来自本地最高权限渠道的开启请求；IF 开启请求来自其他渠道，THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝，保持该开关为关闭。
32. WHEN 用户在本地最高权限渠道请求开启“允许依赖安装脚本”，THE Command_Center 与本机 CLI SHALL 在请求确认前显示提示：依赖的安装脚本将在沙箱内运行，用户需要自行审计该项目的依赖。
33. WHEN “允许依赖安装脚本”开关被开启或关闭，THE Baton_Service SHALL 写入一条审计事件，内容包括操作者、渠道、时间与新旧值。
34. WHERE 项目已开启“允许依赖安装脚本”，THE Baton_Service SHALL 让依赖缓存构建作业仍在第 27 条的同一沙箱中运行，且只写入依赖缓存目录。
35. WHEN 任务存在未确认的必需检查项时，THE Baton_Service SHALL 将任务状态保持为草稿（DRAFT），不进入试跑调度，并在界面提示完成前置确认。“任务存在未确认的必需检查项”指以下任一情况：项目尚无经用户确认的必需检查集合；或项目存在第 16 条产生、尚未被用户确认或拒绝的更新提议。由于任务在获得授权时绑定项目当时的 check_set_version（第 14 条），这两种情况下该版本都未确定，因此按项目判定，不逐个任务判断提议是否与其相关。
36. WHILE 任务存在第 35 条所述未确认的必需检查项，THE Command_Center SHALL 将“确认并启动”与“按默认启动”显示为不可用，显示原因（项目尚无已确认的必需检查集合，或存在待处理的检查集合更新提议），并提供指向该项目检查设置的链接。

### Requirement 21: 添加 ACP Agent [基础能力]

**User Story:** 作为用户，我希望在指挥台或 CLI 里只填启动命令就能添加 ACP Agent，并且只有实测通过的角色才会接单，这样添加新 Agent 不需要手写配置，也不会把未验证的 Agent 派上用场。

现状：P2 已验证通过配置注册 ACP Agent 并按实测降级；界面内添加未实现；P6。

#### Acceptance Criteria

1. THE Command_Center（Agent 页）与本机 CLI SHALL 提供添加 ACP Agent 的流程，只要求以下输入：启动命令（必填）；声明角色（指挥台可多选开发、独立审查、QA 撰写者）；名称（可选，未填时用 ACP 握手返回的名称自动填入）；环境变量名（可选，只填名称，值在运行时从本机环境读取）。
2. THE Baton_Service SHALL NOT 请求、存储或显示 API key 或任何凭据值；登录由各 harness 自行管理。
3. THE Command_Center 与本机 CLI SHALL 在添加流程中说明：该启动命令在本机以用户权限运行。
4. WHEN 用户保存添加的 Agent，THE Baton_Service SHALL 自动运行连接检查（启动该命令、完成 ACP 握手、读取版本），设置有上限的超时并在结束后清理连接检查启动的全部进程。
5. WHEN 连接检查通过，THE Baton_Service SHALL 在 work/p0 下的隔离仓库中，按 Requirement 3 对该 Agent 的每个声明角色运行能力实测认证，并由 Capability_Registry 记录结果。
6. WHILE 该 Agent 的某个声明角色尚未按 Requirement 3 第 2 条验证通过，THE Command_Center SHALL 在该 Agent 上将该角色显示为“声明支持 · 未验证 · 不派单”。
7. WHILE 该 Agent 的某个声明角色尚未按 Requirement 3 第 2 条验证通过，THE Router SHALL 不为该角色向该 Agent 派单。
8. IF 连接检查或能力实测认证失败，THEN THE Command_Center 与本机 CLI SHALL 显示失败的步骤（命令未找到、握手超时、额度、身份认证、运行故障、缺少独立开发者、停写未确认或实际校验不符），并提供“重试”与“移除 Agent”两个操作。
9. 舰队分别显示开发与独立审查的认证结果，以及 QA 撰写者的派单资格。QA 状态与缺项由服务端按当前执行、停写、测试文件写入范围证据及额度门槛给出。「认证 QA 撰写者」仅启动 QA 会话，使用该角色专属 HOME。须实测指定测试文件可写、工作区内外的越界写入均被拒绝，确认停写并复核身份后，才发布写入范围通过证据。只有会话明确要求角色登录时才显示 QA 登录目录。Claude QA 使用与普通调用相同的供应商配置；使用代理时，认证错误提示检查供应商配置。重试仅启动 QA。旧指纹的认证标为过期，列出当前角色待重测的能力。后端返回并在启动时复核该角色可否认证及原因；重试仅针对所选角色。Antigravity 开发角色因其专用 HOME 缺少有效授权而受阻时，舰队显示该 HOME 的登录命令，并指向「重试开发」。
10. 重新认证按原启动命令重新识别可执行文件。内置工具重读版本，ACP 重新握手读取服务端版本。舰队提供新旧版本和指纹；若探测结束核对发现身份变化，服务保留已完成步骤并要求重测，角色不可派单。

### Requirement 22: 全部任务列表 [基础能力]

**User Story:** 作为用户，我希望查到当前项目的全部任务，包括已经结束的任务，这样我能找回以前的结果和汇报。

现状：P4 Web 有任务列表；v2 原型未设计；P6。

#### Acceptance Criteria

1. THE Command_Center SHALL 提供当前项目全部任务的列表，包括已结束的任务（DONE、已合并、FAILED、CANCELLED）。
2. WHEN 用户在任务列表的搜索框输入文本，THE Command_Center SHALL 只显示标题或契约文本包含该文本的任务。
3. WHEN 用户选择状态筛选项（全部、进行中、需要你、已完成待合并、已合并、失败、已取消 之一），THE Command_Center SHALL 只显示属于该状态的任务。各筛选项的含义为：进行中指非终态且没有“需要你”事项的任务；需要你指存在“需要你”事项的任务；已完成待合并指 DONE 且没有状态为 merged 或 reverted 的 MergeEntry 的任务；已合并指 DONE 且存在状态为 merged 或 reverted 的 MergeEntry 的任务（reverted 的任务按 Requirement 18 第 11 条显示“已撤销”）；失败指 FAILED；已取消指 CANCELLED。
4. THE Command_Center SHALL 按日期（任务最近一次状态变化的本机本地日期）分组显示任务，每行显示标题、状态、执行者、耗时，并在任务存在偏差时显示偏差标记。
5. WHEN 用户打开一个非终态任务，THE Command_Center SHALL 显示该任务的进行中视图（DRAFT 任务显示任务形成视图）。
6. WHEN 用户打开一个已结束的任务，THE Command_Center SHALL 显示该任务的汇报卡（Requirement 8）；没有汇报卡的任务（例如 CANCELLED 任务，Requirement 8 第 1 条不为其生成汇报卡）显示任务终态与终止原因。
7. THE Command_Center SHALL 在今天页提供“全部任务”链接，并在合并队列提供“更早的合并”链接；WHEN 用户打开“更早的合并”，THE Command_Center SHALL 以“已合并”筛选打开任务列表。
8. THE Command_Center SHALL 在桌面侧栏和窄屏导航抽屉提供同一组页面入口，并保留从任务行进入详情的路径。
9. THE Command_Center SHALL 将任务列表设为只读，不提供批量操作。
10. IF 任务的证据已按 Requirement 16 的保留期限清除，THEN THE Command_Center SHALL 在该任务行与汇报中显示“证据已过期清除”，且不显示已清除证据的旧内容或旧链接。

### Requirement 23: 多项目与切换 [基础能力]

**User Story:** 作为用户，我希望在一个指挥台里管理多个仓库并随时切换，切换不打断其他项目的任务，需要我的事项集中在一处，这样我不需要为每个仓库各开一个 Baton，也不会漏掉其他项目的待办。

现状：未实现；P0～P5 均为单仓库。本版本纳入多项目。现有需求中的数据已按 project_id 区分（Requirement 7 第 7 条、Requirement 12 第 3 条）。

#### Acceptance Criteria

1. THE Command_Center SHALL 在侧栏顶部提供项目切换器；WHEN 用户打开项目切换器，THE Command_Center SHALL 按添加时间列出每个已添加的项目及其进行中任务数与“需要你”事项数（两者含义同 Requirement 22 第 3 条），并在列表末尾提供“添加项目”入口，打开 Requirement 24 的导入向导。切换项目继续遵循 Requirement 23 第 8 条。
2. THE Command_Center SHALL 只显示当前项目的数据于以下视图：今天页、任务（任务形成视图与进行中视图）、合并队列、全部任务列表（Requirement 22）与项目设置。项目设置包含必需检查（Requirement 20）、合并目标分支、依赖缓存、同源审查设置（Requirement 2 第 15 条）与 Git 设置（推送远程、提交身份、签名要求与“合并后自动推送”，见 Requirement 25）。
3. THE Command_Center SHALL 将 Agent 舰队（Integration 及其认证）、通知（Requirement 14）、本地访问（Requirement 15）与数据保留期限（Requirement 16）作为全局设置，在任何项目下显示相同内容。
4. THE Router SHALL 让全部项目共用 Integration 的并发槽位：Requirement 9 第 1 条中的空闲槽位之和按全部项目计算，项目 max_parallel 按每个项目单独应用；WHEN 多个项目都有可获得执行权的 QUEUED 任务，THE Router SHALL 按排队顺序键跨项目先后分配空闲槽位。
5. THE Router SHALL 只在 project_id 相同的任务之间按 Requirement 9 第 2 条判定 scope_paths 重叠；不同项目的任务不因路径相同而互相阻塞。
6. WHEN 用户切换项目，THE Baton_Service SHALL 保持全部项目中的任务、Attempt、MergeEntry 与后台作业的状态与执行不变；切换只改变 Command_Center 的显示范围。
7. THE Command_Center SHALL 在通知铃铛与“需要你”区域汇总全部项目的待办事项与 Notice，并为每项标注所属项目名；THE Notifier SHALL 在桌面通知与 Telegram 消息中包含项目名。
8. WHEN 用户在通知铃铛或“需要你”区域打开一个不属于当前项目的事项，THE Command_Center SHALL 切换到该事项所属的项目，并打开该事项的处理界面。
9. THE Baton_Service SHALL 只使用任务所属 project_id 的知识、证据、事件与讨论记录，为该任务的 Coordinator、执行 Agent 与审查者组装上下文；MCP_Gateway 的每个调用身份只解析为一个 project_id（Requirement 12 第 3 条）；切换项目不改变任何 Agent Session 可读取的内容。
10. FOR ALL 多项目数据集与上下文组装请求，组装结果中每条知识、证据、事件与讨论引用的 project_id SHALL 等于该任务的 project_id，项目切换序列不改变任何组装结果（不变量属性）。
11. WHEN 用户重新打开 Command_Center，THE Command_Center SHALL 显示上次选择的项目；IF 上次选择的项目已被移除，THEN THE Command_Center SHALL 显示按添加时间排列的第一个项目，没有任何项目时显示导入向导（Requirement 24 第 1 条）。
12. WHEN 用户在本地最高权限渠道确认移除项目，且该项目没有非终态任务，也没有活动 MergeEntry（状态为 queued、rebasing、verifying、conflict、waiting_clean_worktree、merging、signing_wait 或 pushing，或带有 push_failed 标记），THE Baton_Service SHALL 按 Requirement 7 第 7 条清除该项目的 Baton 数据，移除该项目的项目设置与 MCP 调用身份，并保持仓库的文件、分支、提交、Git 配置与工作目录不变。
13. WHEN 用户在 Command_Center 或本机 CLI 发起移除项目，THE Command_Center 与本机 CLI SHALL 在请求确认前显示：将被清除的 Baton 数据类别与数量；仓库不会被修改；Baton 为该项目创建且仍存在的 worktree 路径与任务分支名，以及它们不会被删除；Requirement 16 第 8 条的备份保留说明。
14. IF 请求移除的项目存在非终态任务或活动 MergeEntry，THEN THE Baton_Service SHALL 拒绝移除，保持项目及其数据不变，并返回非终态任务数与活动 MergeEntry 数。
15. IF 移除项目的请求来自本地最高权限渠道以外的来源，THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝该请求，保持项目及其数据不变。
16. IF 已添加项目的仓库路径不存在或不再是 Git 仓库，THEN THE Baton_Service SHALL 将该项目标记为“仓库不可用”，不为该项目的任务授予新的执行权，不处理该项目的 MergeEntry，并在“需要你”区域列出该项目与路径；WHEN 该路径重新可用，THE Baton_Service SHALL 自动清除该标记并恢复该项目的调度与合并处理。
17. WHEN 用户从指挥台或本机通知打开待办，THE Baton_Service 与 Command_Center SHALL 按同一项目、任务、事项和触发请求定位。已处理、请求已更换或无权限时不能代为打开替代请求。重复点击不新增待办。菜单栏“需要你”定位今天页待办，具体通知通过一次性兑换回到原事项，菜单栏无业务写入权。

### Requirement 24: 首次打开与导入项目 [基础能力]

**User Story:** 作为用户，我希望第一次打开或添加项目时，Baton 自动读出仓库信息并给出默认设置，我只需确认一次，慢的步骤在后台进行，这样添加项目不需要手写配置，也不需要等待。

现状：未实现。Requirement 20 第 1、20、28 条与 Requirement 21 已定义其中部分步骤；本需求把它们组织为一个向导。

#### Acceptance Criteria

1. WHEN Command_Center 打开且没有任何已添加的项目，THE Command_Center SHALL 显示导入向导；WHEN 用户在项目切换器中选择“添加项目”，THE Command_Center SHALL 打开同一导入向导。
2. THE Command_Center SHALL 在导入向导中按顺序提供四步：选择仓库、项目设置、Agent、导入知识（可选）。
3. THE Command_Center SHALL 在导入向导第 1 步直接列出本机的 Git 仓库作为主要选择方式（第 25 至 35 条），并提供“选择文件夹…”（第 20 至 24 条）与粘贴仓库路径作为备选方式；THE 本机 CLI SHALL 提供 `baton add <path>` 命令作为备选方式，执行与导入向导相同的步骤与校验。
4. WHEN 用户提交仓库路径，THE Baton_Service SHALL 校验该路径是一个非 bare、至少有一个提交的 Git 仓库工作目录，读取其默认分支、目标分支的上游远程与远程地址，并在导入向导中显示读取结果。
5. WHEN 导入向导显示第 1 步的校验结果，THE Command_Center SHALL 同时显示说明：Agent 只在 Baton 为任务创建的独立 worktree 中工作，Baton 不在主工作目录中运行 Agent，也不改动主工作目录中的未提交改动、未跟踪文件、被忽略文件与进行中的 Git 操作（Requirement 10 第 14 条）；目标分支在主工作目录中检出时，合并只在该工作目录不满足任何工作目录阻塞条件时更新它（Requirement 10 第 12 至 15 条）。
6. IF 提交的路径不存在、不是 Git 仓库、是 bare 仓库或没有任何提交，THEN THE Baton_Service SHALL 不创建项目，并返回指明具体原因的错误。
7. IF 提交的仓库已作为项目添加（Git 公共目录相同），THEN THE Baton_Service SHALL 不创建新项目，THE Command_Center SHALL 切换到已有项目并提示该仓库已添加。
8. IF 无法确定仓库的默认分支（例如没有远程 HEAD 且存在多个本地分支），THEN THE Command_Center SHALL 在第 2 步列出本地分支，请用户选择合并目标分支，这是第 2 步中唯一需要用户选择的项目。
9. WHEN 第 1 步校验通过，THE Baton_Service SHALL 自动生成项目设置的默认值，并在导入向导第 2 步一并显示：合并目标分支为默认分支（Requirement 20 第 20 条）；推送远程为目标分支的上游远程，没有上游时显示“无远程，合并后不推送”；按 Requirement 20 第 1 至 6 条识别的候选检查及其来源标签与解析后命令；与当前 lockfile 对应的依赖缓存构建提议（Requirement 20 第 29 条）；Requirement 25 的提交身份与签名要求状态。用户可在确认前修改任一默认值。
10. WHEN 用户在第 2 步执行一次“确认”，THE Baton_Service SHALL 将该次确认同时记为对合并目标分支（Requirement 20 第 20 条）、依赖缓存构建（Requirement 20 第 28 条）与所列候选检查（Requirement 20 第 7 条，不含 Requirement 20 第 3 条“已排除”的检查）的确认，并在后台依次启动依赖缓存构建与候选检查试跑（Requirement 20 第 8 条）。试跑通过的检查组成该项目的第一个必需检查集合；基线失败与超时的检查按 Requirement 20 第 9、10 条进入“需要你”区域。
11. WHEN 用户在第 2 步选择“跳过”，THE Baton_Service SHALL 创建项目且不确认任何检查、不启动依赖缓存构建，将合并目标分支的默认值在项目设置中标为待确认；该项目的任务按 Requirement 20 第 35、36 条保持 DRAFT，项目设置页提供与第 2 步相同的设置入口。
12. WHEN 导入向导进入第 3 步，THE Baton_Service SHALL 在本机查找已安装的 Claude Code、Codex 与 DSH，显示每个找到的 harness 的版本与 Capability_Registry 中的认证状态；harness 版本与执行环境指纹未变时，THE Capability_Registry SHALL 沿用已有认证（Requirement 3 第 2、3 条），不重新认证。
12a. WHEN 本机所有者从已启用项目打开 Agent 舰队，THE Command_Center SHALL 自动列出可发现的本机 Codex、Claude Code 和 Antigravity CLI，并区分已安装、已接入和角色资格。仅发现时不执行工具、不注册、不认证。用户在指挥台明确选择后才能添加，沿用各集成的认证与派工规则。
13. WHEN 用户在第 3 步确认使用找到的 Agent，THE Baton_Service SHALL 将尚未注册的 harness 注册为 Integration，并在后台为缺少有效认证的声明角色按 Requirement 21 第 5 条运行能力实测认证；THE Command_Center SHALL 在用户确认前说明认证会调用真实模型并消耗额度。
14. WHILE 没有任何 Integration 的开发角色按 Requirement 3 第 2 条验证通过，THE Command_Center SHALL 将全部项目的“确认并启动”与“按默认启动”显示为不可用，显示原因“没有已验证开发角色的 Agent”，并提供指向 Agent 页的链接。
15. WHERE 用户在第 4 步选择导入知识，THE Memory_Store SHALL 把所选文档（README、AGENTS.md 与设计文档）按 Requirement 7 第 1 条记录来源（文档路径加内容哈希），状态记为 proposed，在用户按 Requirement 7 第 9 条验证之前不进入默认上下文；内容匹配凭据模式时，THE Memory_Store SHALL 按 Requirement 16 第 7 条拒绝该文档的写入。
16. WHEN 用户添加项目，THE Baton_Service SHALL 识别仓库中的提交规则来源（AGENTS.md、CONTRIBUTING 与 commitlint 配置），将其记为项目规则，供 Requirement 25 生成提交消息使用；THE Command_Center SHALL 在第 4 步与项目设置中列出识别到的规则文件。项目规则与第 15 条导入的知识分开记录，识别为项目规则不使对应文档成为 active 知识。
17. WHILE 检查识别、试跑、依赖缓存构建或能力实测认证在后台运行，THE Command_Center SHALL 在导入向导与项目设置中显示每个作业的状态（排队、运行中、通过、失败）与进度，并允许用户继续后续步骤或离开向导，不等待这些作业结束。
18. IF 某个后台作业失败，THEN THE Command_Center SHALL 显示失败的作业、失败原因与“重试”操作，其余作业与已确认的设置保持不变。
19. WHEN 控制服务重启或 Command_Center 重新打开时存在未完成的导入向导，THE Command_Center SHALL 从最后完成的步骤继续显示该向导，已确认的设置与后台作业状态与重启前最后一次提交的事务一致；未完成的后台作业按 Requirement 5 第 8 条对账后继续，或标为失败并按第 18 条提供重试。
20. WHEN 用户在 Command_Center 中点击“选择文件夹…”，THE Baton_Service SHALL 在本机打开系统文件夹选择框（macOS 上为系统标准的文件夹对话框）并将其置于最前，取得用户所选文件夹的绝对路径后交给导入向导第 1 步；浏览器不需要任何文件系统访问权限。
21. IF 打开系统文件夹选择框的请求不是由本机用户的 Command_Center 会话（以 Requirement 15 第 3 条签发的 Cookie 认证）发起，包括来自 Telegram、MCP_Gateway、Coordinator 与执行 Agent 的请求，THEN THE Baton_Service SHALL 拒绝该请求，不打开系统文件夹选择框，并返回指示来源不被允许的错误。
22. IF 用户在系统文件夹选择框中取消，THEN THE Command_Center SHALL 保持导入向导第 1 步的状态不变。
23. WHEN 用户选择的文件夹位于某个 Git 仓库工作目录内部而不是其根目录，THE Baton_Service SHALL 解析出该仓库的根目录，以根目录作为提交的仓库路径按第 4 条校验，THE Command_Center SHALL 显示“已定位到仓库根目录 <根目录路径>”。
24. IF 用户选择的文件夹不在任何 Git 仓库工作目录中，THEN THE Command_Center SHALL 显示说明该文件夹不是 Git 仓库的错误，并保留“选择文件夹…”，使用户可以重新打开系统文件夹选择框。
25. WHEN 导入向导显示第 1 步，THE Baton_Service SHALL 不经询问直接执行一次扫描（第 26 至 30 条），THE Command_Center SHALL 在扫描期间显示“正在找…”，并在列表下方说明扫描只读 git 元数据、不读文件内容、结果不交给 Agent（2026-11-22 修订：去掉扫描前的同意询问与 `scan_recent_repos` 偏好）。
26. WHEN 导入向导显示第 1 步，THE Baton_Service SHALL 在以下存在的扫描根目录中查找 Git 仓库：主目录本身（只查找深度 1）、~/Code、~/code、~/Projects、~/projects、~/Developer、~/dev、~/src、~/repos、~/workspace、~/GitHub、~/Documents（含 ~/Documents/GitHub）与 ~/Desktop；不存在的扫描根目录跳过。
27. WHEN Baton_Service 扫描最近的 Git 仓库，THE Baton_Service SHALL 在每个扫描根目录下最多向下查找 3 层，在找到 .git 的目录处停止向下查找，跳过隐藏目录、node_modules、vendor、~/Library 与 ~/Downloads，并且不跟随符号链接。
28. IF 一次扫描的用时达到 3 秒或访问的目录数达到 2000 个，THEN THE Baton_Service SHALL 停止扫描并返回已找到的部分结果，THE Command_Center SHALL 在结果中注明扫描达到上限、结果不完整。
29. WHEN Baton_Service 扫描最近的 Git 仓库，THE Baton_Service SHALL 只读取 Git 元数据：仓库根目录路径、当前分支与最近活动时间（取 .git/logs/HEAD 与 .git/index 中存在者的较晚修改时间，两者都不存在时取 .git 的修改时间）；THE Baton_Service SHALL 不读取任何文件的内容。
30. WHEN 扫描结束（含第 28 条的部分结果），THE Command_Center SHALL 在第 1 步按最近活动时间从近到远列出最多 8 个最近的 Git 仓库，同一仓库根目录只列出一次，每项显示仓库名、路径、当前分支与相对时间（例如“2 小时前”）。
31. WHEN 列出的某个最近的 Git 仓库已作为项目添加（按第 7 条以 Git 公共目录判断），THE Command_Center SHALL 将该项标为“已导入”，并且不提供导入该项的操作。
32. THE Baton_Service SHALL 只在当前导入向导会话内保留最近的 Git 仓库的扫描结果，在会话结束时丢弃，不写入持久存储，不发送给 Coordinator 或任何执行 Agent。
33. WHERE Baton_Service 运行于 macOS，THE Command_Center SHALL 在扫描结果下方说明扫描 ~/Documents 或 ~/Desktop 可能触发 macOS 的访问权限提示。
34. IF macOS 拒绝 Baton_Service 访问 ~/Documents 或 ~/Desktop，THEN THE Baton_Service SHALL 跳过被拒绝的扫描根目录并继续扫描其余根目录，THE Command_Center SHALL 在结果中注明跳过的根目录及原因“未获得 macOS 访问权限”。
35. WHEN 用户选择一个未标为“已导入”的最近的 Git 仓库，THE Baton_Service SHALL 以该仓库的根目录路径执行与通过“选择文件夹…”选择该文件夹相同的处理（第 4、6、7 条的校验及其后的步骤）。

### Requirement 25: 提交、签名与推送 [核心差异]

**User Story:** 作为用户，我希望每个合并的任务在目标分支上只留下一个以我的身份创建并签名的提交，合并后自动推送到远程，只有需要我解锁签名或处理冲突时才找我，这样主干历史干净、可追溯，我也不需要手工提交与推送。

现状：未实现。现有需求用 base_revision 与 candidate_revision 表示 Candidate，未规定提交由谁创建、合并的写入方式与推送；本需求补充这些规定。

#### Acceptance Criteria

1. WHEN 候选冻结，THE Baton_Service SHALL 由程序而非 Agent 在任务分支上创建候选提交：父提交为 base_revision，内容为冻结时 worktree 的内容，该提交即 Candidate 的 candidate_revision；Agent 在 worktree 中自行创建的提交不进入目标分支历史。
2. WHEN Baton_Service 创建任一提交（候选提交，包括 Merge_Queue 重放产生的候选提交与 Requirement 18 第 4 条的 revert 提交；以及压缩提交），THE Baton_Service SHALL 执行仓库配置的 pre-commit 与 commit-msg 钩子，不使用 --no-verify 或其他跳过钩子的方式；钩子在 Requirement 20 第 23 条的断网操作系统沙箱中运行，只从依赖缓存取得依赖，设置有上限的超时，并在结束后清理钩子启动的全部进程。
3. IF 候选提交的 pre-commit 钩子失败或超时，THEN THE Baton_Service SHALL 将其记为一项绑定该 candidate_id 与 spec_version、名为“提交钩子”的必需检查失败，THE Gate SHALL 按 Requirement 1 第 2 条拒绝 DONE；对普通任务，THE Baton_Service SHALL 按既有修复回派规则把钩子输出交给执行 Agent 修复，对 revert Task 按 Requirement 18 第 8 条处理；依赖缓存缺失时按 Requirement 20 第 24 至 26 条记为环境失败。候选提交的 commit-msg 钩子失败针对 Baton 生成的提交消息，按第 34 至 36 条处理，不交给 Agent。
4. WHEN 候选冻结时的 pre-commit 钩子修改了文件，THE Baton_Service SHALL 以钩子运行后的内容创建候选提交，使后续检查与审查绑定该候选提交，并在汇报卡第 2 层列出被钩子修改的文件。
5. IF 压缩提交的 pre-commit 钩子失败或超时，或任一钩子修改了文件，THEN THE Merge_Queue SHALL 不写入目标分支，丢弃该压缩提交，将 MergeEntry 置为 failed，列出钩子输出与被修改的文件，并按 Requirement 10 第 10 条创建关联的修复任务；IF 压缩提交的 commit-msg 钩子失败或超时，THEN THE Merge_Queue SHALL 不创建该压缩提交，保持目标分支与远程不变，不把该失败交给 Agent，将 MergeEntry 置为 message_wait（等待编辑提交说明），并在“需要你”区域列出该 MergeEntry 与钩子输出、提供“编辑提交说明”操作；WHEN 用户在 Command_Center 或本机 CLI 保存编辑后的提交消息，THE Merge_Queue SHALL 按第 2 条的沙箱重新运行 commit-msg 钩子，通过时以编辑后的消息创建压缩提交并按第 16 至 29 条继续签名与推送，未通过时保持 message_wait 并显示新的钩子输出。IF Merge_Queue 重放阶段产生的候选提交的 commit-msg 钩子失败或超时，THEN THE Merge_Queue SHALL 与压缩提交时相同，不创建该重放候选提交，保持目标分支不变，将 MergeEntry 置为 message_wait，并按第 34 至 36 条处理“编辑提交说明”；重新运行的 commit-msg 钩子通过后，THE Merge_Queue SHALL 以编辑后的消息创建重放候选提交，并将 MergeEntry 置为 verifying。
6. WHEN MergeEntry 进入 merging，THE Merge_Queue SHALL 为该任务创建恰好一个压缩提交：父提交为 target_revision_at_start，内容等于通过验证的（重放后）Candidate 的 candidate_revision 的内容。对压缩提交，Requirement 10 第 8 条的写入后条件按“目标分支 revision 等于该压缩提交，且压缩提交的内容等于新 Candidate 的 candidate_revision 的内容”判定；Requirement 18 第 1 条的 merged_revision 记为该压缩提交，因此 Requirement 18 第 4 条的 git revert 只针对这一个提交。
7. FOR ALL 状态为 merged 或 reverted 的 MergeEntry，merged_revision SHALL 是唯一父提交为 target_revision_at_start 的单个提交，其内容等于该 MergeEntry 通过验证的 Candidate 的内容，作者与提交者等于创建时仓库生效的 user.name 与 user.email（不变量属性）。
8. WHEN 候选冻结，THE Baton_Service SHALL 由事实生成该任务压缩提交的消息：摘要行与格式遵循 Requirement 24 第 16 条识别的项目规则（CONTRIBUTING、commitlint 配置与 AGENTS.md）以及目标分支最近提交摘要的写法；正文包含 spec_version、必需检查结果摘要（通过数与总数）与审查者；末尾包含 Baton-Task（task_id）、Baton-Agent（作者 Integration 的 harness 与版本）与 Reviewed-by（审查者 Integration）三个 trailer。
9. WHERE 项目没有任何提交规则来源，THE Baton_Service SHALL 按英文 Conventional Commits 生成摘要行：摘要为小写开头的祈使句，整行不超过 72 个字符。
10. IF 合并的 Candidate 没有审查记录（例如 Requirement 18 第 5 条的机械撤销），THEN THE Baton_Service SHALL 在消息中省略 Reviewed-by，并在正文写明无审查的原因；revert Task 的压缩提交消息 SHALL 引用被撤销的压缩提交哈希。
11. THE Report_Builder SHALL 在汇报卡中入队操作旁显示将使用的提交消息全文；WHEN 用户入队时没有编辑该消息，THE Merge_Queue SHALL 直接使用生成的消息，入队不增加额外步骤。
12. WHEN 用户在入队前于 Command_Center 或本机 CLI 编辑提交消息，THE Baton_Service SHALL 用仓库的 commit-msg 钩子（按第 2 条的沙箱运行）与项目规则校验编辑后的消息，只在校验通过时保存；IF 校验未通过，THEN THE Baton_Service SHALL 保留原消息，并显示未通过的规则或钩子输出。
13. WHEN Merge_Queue 创建压缩提交，THE Merge_Queue SHALL 用最终 Candidate 的事实更新消息正文中的检查摘要与 trailer，保留用户编辑过的摘要行与其余文字。
14. THE Baton_Service SHALL 将 Baton 创建的每个提交的作者与提交者设为仓库生效的 Git 配置中的 user.name 与 user.email，不以任何 Agent 或 Integration 作为作者或提交者；IF 仓库生效的 Git 配置缺少 user.name 或 user.email，THEN THE Command_Center SHALL 在导入向导第 2 步与项目设置中显示缺失项，并将该项目的“确认并启动”与“按默认启动”显示为不可用、显示该原因。
15. THE Baton_Service SHALL 在仓库生效的 Git 配置中 commit.gpgsign 为 true，或项目设置“要求签名”开启时，将该项目的签名要求判定为开启；“要求签名”的默认值在导入时检测到 user.signingkey 时为开启，否则为关闭；该设置只在 Command_Center 或本机 CLI 中修改，每次修改写入一条含操作者、渠道、时间与新旧值的事件。
16. WHILE 项目的签名要求为开启，WHEN Merge_Queue 创建压缩提交，THE Merge_Queue SHALL 按用户的 Git 签名配置（gpg.format、user.signingkey 与 commit.gpgsign），通过用户已有的 gpg-agent 或 ssh-agent，以不弹出输入提示的方式对压缩提交签名；THE Baton_Service SHALL 不存储、不读取、不显示私钥与口令。
17. IF 签名需要解锁（gpg-agent 中没有缓存的口令，或 ssh-agent 中没有对应密钥），THEN THE Merge_Queue SHALL 不写入目标分支，将 MergeEntry 置为 signing_wait，在“需要你”区域列出该 MergeEntry、项目与所需密钥标识，并由 Notifier 按“需要你”类节点创建 Notice、按 Requirement 14 的默认矩阵投递。
18. WHILE MergeEntry 处于 signing_wait，THE Merge_Queue SHALL 每 60 秒（默认值，可配置）以不弹出输入提示的方式重试签名，并在用户选择“重试签名”时立即重试；WHEN 签名成功，THE Merge_Queue SHALL 自动继续处理，写入前按 Requirement 10 第 8、11 条核对 target_revision_at_start，并按 Requirement 10 第 12 条检查工作目录阻塞条件。
19. IF 项目的签名要求为开启而签名配置中没有可用的签名密钥，THEN THE Command_Center SHALL 在导入向导第 2 步与项目设置中显示“未配置签名密钥”，THE Merge_Queue SHALL 将该项目到达 merging 的 MergeEntry 置为 signing_wait 并注明原因“未配置签名密钥”，不创建未签名的压缩提交。
20. WHILE 项目的签名要求为关闭，THE Merge_Queue SHALL 创建未签名的压缩提交，THE Command_Center SHALL 在合并队列与汇报卡中将其签名状态显示为“未签名”。
21. WHILE 项目的“合并后自动推送”为开启且目标分支配置了上游远程，WHEN 队首 MergeEntry 开始处理，THE Merge_Queue SHALL 先从该远程获取目标分支；本地目标分支是远程目标分支的祖先时，THE Merge_Queue SHALL 以远程目标分支的 revision 作为 Requirement 10 第 4 条中的目标分支当前 revision 进行重放与验证。
22. IF 本地目标分支含有远程目标分支没有、且不是由 Merge_Queue 创建的提交（例如用户尚未推送的本地提交），THEN THE Merge_Queue SHALL 以本地目标分支为基准完成本地合并，不推送这些提交，并按第 26 条将 MergeEntry 标为“已合并 · 推送失败”，原因为“本地目标分支有未推送的其他提交”。
23. WHILE 项目的“合并后自动推送”为开启且目标分支配置了上游远程，WHEN 压缩提交已创建且按签名要求完成签名，THE Merge_Queue SHALL 将 MergeEntry 置为 pushing，并以仅快进的方式把该压缩提交推送到远程的目标分支，不使用强制推送；用户的入队操作即视为对合并与推送的同意，推送不需要用户再次确认。推送使用用户已有的 Git 凭据（凭据助手或 ssh-agent），THE Baton_Service SHALL 不存储、不显示凭据；推送设置有上限的超时（默认 120 秒），并在结束后清理推送启动的全部进程。
24. WHEN 推送成功，THE Merge_Queue SHALL 在同一事务内把本地目标分支快进到该压缩提交，将 MergeEntry 标记为 merged，并记录 merged_revision 与推送结果（远程名、分支名与推送时间）；IF 此时本地目标分支已不是该压缩提交的祖先，或其所在工作目录满足工作目录阻塞条件，THEN THE Merge_Queue SHALL 仍将 MergeEntry 标记为 merged，在“需要你”区域列出“本地目标分支未同步”，并在本地目标分支仍为祖先且阻塞条件消失后自动快进，不改写本地已有提交。
25. IF 推送因远程目标分支已前进而被拒绝（非快进），THEN THE Merge_Queue SHALL 不写入本地目标分支，丢弃该压缩提交，重新获取远程目标分支，并按 Requirement 10 第 11 条退回 rebasing：重放到远程最新 revision，按 Requirement 10 第 4 条重跑必需检查（需要时重新审查），重新创建并签名压缩提交后再次推送。只有重放出现冲突时，THE Merge_Queue SHALL 按 Requirement 10 第 6 条请用户处理。
26. IF 推送因认证失败、网络错误、超时或受保护分支拒绝而失败，THEN THE Merge_Queue SHALL 按第 24 条完成本地合并并将 MergeEntry 标记为 merged，设置 push_failed 标记并记录失败原因；THE Command_Center SHALL 显示“已合并 · 推送失败”与失败原因，在“需要你”区域列出该条目并提供“重试推送”；THE Merge_Queue SHALL 不改写本地或远程的已有提交。
27. WHEN 用户选择“重试推送”或“推送”，THE Merge_Queue SHALL 以仅快进的方式推送 merged_revision，成功时清除 push_failed 标记并记录推送结果；IF 远程目标分支已前进，使 merged_revision 无法快进，THEN THE Merge_Queue SHALL 保持 push_failed 标记与本地提交不变，并在“需要你”区域说明需要用户自行整合远程改动，因为该提交已在本地合并，Baton 不改写它。
28. THE Baton_Service SHALL 为每个项目提供“合并后自动推送”设置，默认开启；该设置的修改不属于高风险操作，在 Command_Center 或本机 CLI 中进行，每次修改写入一条含操作者、渠道、时间与新旧值的事件。
29. WHERE 项目的“合并后自动推送”为关闭、目标分支没有上游远程，或 MergeEntry 按 Requirement 10 第 13 条合并到单独分支，THE Merge_Queue SHALL 在压缩提交创建并按签名要求完成签名后，按 Requirement 10 第 8 条写入本地分支并标记 merged，不推送；THE Command_Center SHALL 显示推送状态“未推送”及原因，并提供按第 27 条执行的“推送”操作。
30. WHEN revert Task 的 Candidate 按 Requirement 18 第 7 条入队与合并，THE Merge_Queue SHALL 对该 MergeEntry 使用与普通 MergeEntry 相同的压缩提交、提交消息、作者、签名与推送规则。
31. WHEN 仓库配置了 pre-push 钩子，THE Baton_Service SHALL 在每次推送时执行该钩子、不跳过；该钩子不在第 2 条的断网沙箱中运行，而是在推送期间以用户权限、在有网络的环境中运行，并可使用用户的 Git 凭据，这属于本版本（MVP）的安全边界（与 Requirement 15 第 12 条一致）；THE Command_Center SHALL 在导入向导第 2 步与项目设置中说明这一点。
32. THE Command_Center SHALL 在合并队列与汇报卡中为每个状态为 merged 或 reverted 的 MergeEntry 显示压缩提交哈希、签名状态（已签名或未签名）与推送状态（已推送到 <远程>/<分支>、推送中、推送失败或未推送之一），为处于 pushing 的条目显示“推送中”，为处于 signing_wait 的条目显示“等待签名解锁”及原因。
33. WHILE 项目存在处于 signing_wait、message_wait 或 pushing 状态的 MergeEntry，THE Baton_Service SHALL 按 Requirement 20 第 22 条拒绝修改该项目的合并目标分支，与该条所列状态的处理相同。
34. IF 候选提交（含 Merge_Queue 重放产生的候选提交与 revert 提交）的 commit-msg 钩子失败或超时，THEN THE Baton_Service SHALL 不创建该候选提交，不把该失败交给执行 Agent，也不将其记为必需检查失败；THE Command_Center SHALL 在“需要你”区域与该任务的汇报卡中列出该任务（Merge_Queue 重放时同时列出对应 MergeEntry）与钩子输出，并提供“编辑提交说明”操作。
35. WHEN 用户在 Command_Center 或本机 CLI 通过“编辑提交说明”保存编辑后的提交消息，THE Baton_Service SHALL 按第 2 条的沙箱重新运行 commit-msg 钩子；钩子通过时，THE Baton_Service SHALL 将编辑后的消息保存为该任务的提交消息，创建候选提交，从“需要你”区域移除该条目，并继续原流程。
36. IF 重新运行的 commit-msg 钩子仍未通过，THEN THE Baton_Service SHALL 保留原提交消息与“编辑提交说明”条目，THE Command_Center SHALL 显示新的钩子输出。

### Requirement 26: 协调者起草与草稿内讨论 [核心差异]

**User Story:** 作为用户，我希望协调者先在仓库里做一次有界的只读调查再替我起草契约，我在草稿里用几句话就能修正，这样我不需要自己整理范围和验收，讨论的上下文也不会无限增长。

现状：未实现。阶段划分：属于 P6（P6.2）。本需求规定 Requirement 6 第 1 条中 Coordinator 起草与草稿内讨论的运行方式、预算与校验。

#### Acceptance Criteria

1. THE Baton_Service SHALL 在本机已安装、Coordinator 角色已按第 26 条认证的 CLI harness 上运行协调者调查，默认使用 Claude Code；WHEN Claude Code 的 Coordinator 角色不可用（未认证、额度受限、认证失败或未安装），THE Baton_Service SHALL 改用 Coordinator 角色已认证的 Codex。
2. WHEN Baton_Service 启动一次协调者调查，THE Baton_Service SHALL 只向 harness 开放 Read、Grep 与 Glob 三种工具，关闭 Bash、文件写入与网络访问，禁用用户配置的 MCP server 与 hooks，并由 Baton_Service 自行读取仓库最近的提交日志与当前分支名，作为上下文提供给 harness。
3. THE Baton_Service SHALL 要求协调者调查的输出符合 Baton 定义的 JSON Schema，内容包括：契约字段（每个字段带来源与引用的文件路径）、问题、假设，以及一句给用户的说明；IF 输出不符合该 Schema，THEN THE Contract_Builder SHALL 将该输出记为无效，不把其中任何内容写入草稿。
4. THE Baton_Service SHALL 只通过用户已安装 harness 自身的认证运行协调者调查，不存储任何模型 API key；本版本的 Coordinator 运行方式只包括 Claude Code 与 Codex 两个 harness，Pi 与其他 Agent 框架不在本版本范围内。
5. WHERE harness 支持回合上限（例如 Claude Code 的 `--max-turns`），THE Baton_Service SHALL 为每次起草与每轮讨论设置回合上限，默认 12 回合。
6. THE Baton_Service SHALL 为每次起草与每轮讨论设置墙钟上限，默认 60 秒；WHEN 一次运行达到墙钟上限，THE Baton_Service SHALL 终止该 harness 的整个进程组，并确认进程组内没有存活进程后才结束该次运行。
7. IF 一次起草或讨论轮次达到回合上限或墙钟上限，THEN THE Contract_Builder SHALL 使用该次运行中最后一份通过第 3 条 Schema 校验的结构化输出；没有这样的输出时，THE Contract_Builder SHALL 把用户的原句写入目标字段、其余字段保持为空（讨论轮次中保持原值），并在草稿中说明“协调者未在预算内完成整理”。
8. THE Capability_Registry SHALL 在为某个 harness 启用第 5、6 条的预算之前，在该 harness 当前固定的版本上、于 work/p0 下的隔离仓库中实测回合上限与墙钟上限的终止行为，并记录为 CapabilityObservation；IF 回合上限实测未通过，THEN THE Baton_Service SHALL 对该 harness 只使用墙钟上限。
9. IF 某个 harness 的墙钟上限实测未通过（终止后进程组内仍有存活进程），THEN THE Capability_Registry SHALL 不将该 harness 的 Coordinator 角色记为 verified。
10. WHEN Contract_Builder 收到一份通过 Schema 校验的协调者调查输出，THE Contract_Builder SHALL 校验目标、范围、验收条件三个必需字段存在，并校验每个引用路径与范围路径在仓库中存在；IF 某个引用路径不存在，THEN THE Contract_Builder SHALL 移除该引用，并在对应字段旁显示“引用路径不存在”。
11. IF 某个范围路径在仓库中不存在，且输出没有把它标为新建路径，THEN THE Contract_Builder SHALL 为该路径生成一个阻断性问题，请用户选择把它作为新建路径保留或从范围中移除。
12. THE Contract_Builder SHALL 按 Requirement 6 第 4 条的规则（问题是否影响范围、验收条件、授权或不可逆操作）由程序判定每个问题是否为阻断性问题，不采用模型输出中对阻断性的任何标记。
13. THE Contract_Builder SHALL 把仓库内容与导入的文本只作为数据处理，并按 Requirement 6 第 7 条在契约卡中列出协调者调查输出中报告的、来自这些内容的指令，标注为“已忽略”。
14. WHILE 协调者调查运行中，THE Command_Center SHALL 逐条显示该调查的工具调用（例如“读了 src/auth/session.ts”）。
15. WHERE harness 提供官方的思考摘要，THE Command_Center SHALL 以默认折叠、标注“摘要”的方式显示该摘要，并且只称其为摘要；Baton 取不到原始思考过程，THE Command_Center SHALL 不显示或声称显示原始思考过程。
16. THE Baton_Service SHALL 只把思考摘要用于显示：不将其作为证据，不作为契约字段的来源或引用，不放入交接包、ContextSnapshot 或任何其他 Agent 的上下文。
17. WHEN 用户在草稿内讨论中发送一条消息，THE Contract_Builder SHALL 启动一轮新的、受第 5 至 7 条预算约束的讨论轮次；WHERE 该草稿的协调者会话满足第 31 条的续接条件，THE Contract_Builder SHALL 续接该会话，只发送新消息与上一轮以来契约字段、Decision、Assumption 与背景要点的变化；否则 SHALL 在新会话中以重建上下文运行，重建上下文只由当前契约字段、背景要点、该草稿的 Decision、Assumption、该草稿最近 N 条讨论消息（N 默认 10）与第 30 条完整记录文件的索引组成。
18. THE Contract_Builder SHALL 持久化该草稿的完整讨论记录，并在 Command_Center 中可查看；FOR ALL 以重建上下文运行的轮次，发送给模型的上下文 SHALL 只包含第 17 条所列的重建内容，且其中的讨论消息不超过 N 条，大小与讨论记录的总长度无关（不变量属性）。
19. IF 续接 harness 会话失败或会话不满足第 31 条的续接条件，THEN THE Contract_Builder SHALL 用第 17 条的重建上下文在新会话中完成该轮讨论，并按与续接成功时相同的规则处理该轮输出；续接用于保留讨论细节与减少用量，草稿内容的正确性不依赖它：任何只存在于旧会话中的信息都不作为契约字段、背景要点或 Decision 的唯一来源。
20. WHEN 讨论轮次的输出修改了来源既不是用户确认、也不是导入的讨论的字段，THE Contract_Builder SHALL 原地更新该字段，保持来源为协调者整理，THE Command_Center SHALL 高亮显示本轮修改的字段。
21. WHEN 讨论轮次的输出修改了来源为用户确认的字段（Command_Center 显示为“含你的确认”）或来源为导入的讨论的字段，THE Contract_Builder SHALL 保持该字段原值，在字段旁显示“建议改为…”与一键“接受”操作；WHEN 用户在 Command_Center 或本机 CLI 接受该建议，THE Contract_Builder SHALL 应用该修改、保持来源为用户确认，并写入一条 Decision。
22. FOR ALL 讨论轮次，来源为用户确认或导入的讨论的字段在没有对应的接受 Decision 时 SHALL 保持轮次开始前的值（不变量属性）。
23. IF 用户在草稿内讨论中的一条消息看起来回答了当前阻断性问题，THEN THE Contract_Builder SHALL 显示“我理解你选的是 X，对吗？”与一键确认操作，并在用户确认前保持该问题为 open；WHEN 用户确认，THE Contract_Builder SHALL 按 Requirement 6 第 11 条处理该答复，decided_by 记为 user。
24. THE Baton_Service SHALL 不为协调者调查的运行写入人工介入事件，并把每次运行的用量记录在对应任务上；IF 用量无法取得可核验的值，THEN THE Baton_Service SHALL 按 Requirement 11 第 4 条记为 unknown。
25. IF 没有可用的、Coordinator 角色已认证的 harness（额度受限、认证失败或未安装），THEN THE Contract_Builder SHALL 把用户的原句写入目标字段，在草稿中显示“协调者暂时不可用”及原因，并允许用户在 Command_Center 或本机 CLI 手工填写各字段；手工填写的字段来源记为用户确认。
26. THE Capability_Registry SHALL 只在某 harness 的当前版本同时通过 Coordinator 只读边界实测（运行前后工作区文件、暂存区与分支 revision 均不变，且没有文件写入、网络访问、MCP server 或 hooks 调用）与结构化输出契约实测（产出通过第 3 条 Schema 与第 10 条校验的输出）后，将其 Coordinator 角色记为 verified，并按 Requirement 3 第 2、3 条处理 harness 版本与执行环境指纹的变化。
27. IF 一次协调者调查结束时工作区文件、暂存区或分支 revision 与开始时不一致，THEN THE Baton_Service SHALL 丢弃该次输出，在事件中记录被改动的文件，并将该 harness 的 Coordinator 角色置为待验证。
28. WHILE 某个草稿的一轮讨论正在运行，WHEN 用户发送新的讨论消息，THE Contract_Builder SHALL 保存该消息，并在当前轮结束后以包含该消息的重建上下文开始下一轮；同一草稿同一时刻只运行一轮讨论。
29. WHEN 一轮协调者调查的输出报告了 `needs_capability`（完成该问题需要协调者没有的能力，例如运行命令、修改文件做实验或联网，并写明原因），THE Command_Center SHALL 在讨论区显示该原因与“开讨论会话”操作（Requirement 30），并提供带该草稿编号的推送提示语作为备选（Requirement 6 第 7c 条）；THE Command_Center SHALL NOT 按讨论轮数或消息条数显示此提示；该提示不阻止继续讨论，也不改变草稿状态（2026-11-22 修订，决策 0018）。
30. THE Contract_Builder SHALL 把每张草稿的完整讨论记录与导入原文（第 7、7a、7b 条，经凭据剔除）写为该草稿专属目录下的只读文件，并以只读方式提供给该草稿的协调者调查（只开放 Read、Grep、Glob）；这些文件不进入其他任务的上下文，不提供给执行 Agent，按 Requirement 16 的对话类保留期限清理。
31. THE Contract_Builder SHALL 只在同时满足以下条件时续接一个草稿的协调者会话：同一草稿、同一 harness 与版本、执行环境指纹未变、该会话上一轮正常结束、会话已用上下文不超过该模型上下文窗口的 60%（取不到可核验的用量时视为不满足）；任务离开 DRAFT 后不再续接该会话。续接的每一轮 SHALL 同样执行第 2 条的权限限制、第 5 至 7 条的预算与第 27 条的只读检查。
32. THE Contract_Builder SHALL 对三个入口使用同一种协调者调查、同一份输出 Schema 与同一套校验，只按入口选择提示模板：起草模板（输入为一句话目标）、核对模板（输入为推送的结构化方案；不重写已有字段，只报告路径不存在、验收不可验证、缺失的关键问题与和进行中任务的范围重叠）、提取模板（输入为会话或粘贴原文；先提取结论、已否决的方案与未决问题，再按核对模板处理）。
33. THE Contract_Builder SHALL 为每张草稿维护“背景要点”字段：协调者每轮输出完整的背景要点列表，记录讨论中提到但不属于目标、范围或验收条件的约束与背景；每条带来源标签，用户可在 Command_Center 或本机 CLI 查看、修改与删除，用户修改过的条目按第 21、22 条只接受建议。THE Baton_Service SHALL 把背景要点放入开发与审查的交接包，且 Gate 不把背景要点作为验收条件或证据。

### Requirement 27: 导入方案与任务拆解 [核心差异]

**User Story:** 作为用户，我希望把在自己工具中写好的方案文件指给 Baton，由协调者拆成一组任务，我审阅后确认一次就能全部创建，这样我不需要逐个起草任务，也不需要在 Baton 里编辑方案。

现状：未实现。排期：按决策 [0024](../../../decisions/0024-v08-scope-focus-and-deferrals.md) **延后（deferred，移出 v0.8 主线）**。

#### Acceptance Criteria

1. WHEN 用户在 Command_Center 通过文件选择或在 Command_Center、本机 CLI 中输入路径，指定当前项目仓库内的一个或多个 markdown 方案文件，THE Baton_Service SHALL 为每个文件记录仓库相对路径与内容哈希，并且只读读取该文件，不复制为可编辑的文档。
2. IF 指定的路径不在当前项目仓库内、不存在、不可读或不是 markdown 文件，THEN THE Baton_Service SHALL 拒绝导入该文件并显示原因，其余合格文件照常导入。
3. WHEN 方案文件导入完成，THE Baton_Service SHALL 由程序从每个文件中提取方案条目及其引用，例如 tasks.md 中带编号的任务（“tasks.md 2.1”）、requirements.md 中的需求条目（“R9.3”，即 Requirement 9 第 3 条），以及其他 markdown 文件中的标题。
4. WHEN 方案条目提取完成，THE Coordinator SHALL 按 Requirement 26 的运行方式、预算与服务端校验提议一个 Mission：一个任务列表，每个任务包含标题、scope_paths、验收条件（每条映射到一个或多个方案条目引用）与对其他任务的依赖。
5. THE Baton_Service SHALL 由程序把没有被任何任务的验收条件映射的方案条目列为“未覆盖”；FOR ALL Mission 提议，每个提取出的方案条目 SHALL 恰好属于“已映射”或“未覆盖”之一（不变量属性）。
6. IF 某条验收条件映射的引用不在第 3 条提取的方案条目中，THEN THE Baton_Service SHALL 在该验收条件旁显示“方案中没有该条目”，并且不把该引用计为已映射。
7. WHEN Baton_Service 在展示 Mission 卡片之前检查任务依赖，IF 依赖中存在环，THEN THE Command_Center SHALL 列出构成环的任务，并将“确认任务组”显示为不可用，直到该环被消除。
8. IF 某个任务的范围路径在仓库中不存在且没有标为新建路径，THEN THE Contract_Builder SHALL 按 Requirement 26 第 11 条为该任务生成一个阻断性问题。
9. IF 两个之间没有依赖关系的任务的 scope_paths 重叠，THEN THE Command_Center SHALL 在 Mission 卡片上标出这两个任务与重叠的路径，并提供“添加依赖”与“合并任务”两个一键操作，同时说明按 Requirement 9 这两个任务无论如何都会串行执行。
10. THE Baton_Service SHALL 把存在依赖关系的任务按 Requirement 17（D-01 方案 A）组成 group_mode 为 sequential 的 Mission，组内顺序是满足全部依赖的一个拓扑顺序；IF 一个顺序组超过 Requirement 17 第 1 条的 20 个任务上限，THEN THE Command_Center SHALL 显示该原因，并将“确认任务组”显示为不可用。
11. WHEN 用户在确认前于 Mission 卡片上编辑、合并、拆分或删除任务，THE Baton_Service SHALL 在 2 秒内按第 5 至 10 条重新检查并更新卡片。
12. WHEN 用户在本地最高权限渠道确认任务组，THE Contract_Builder SHALL 在同一事务内创建 Mission 中的全部任务，把每个任务的契约字段来源记为用户确认，为每个任务写入 Decision（含 decided_by、via 与 spec_version），对没有 open 阻断性问题、也不存在 Requirement 20 第 35、36 条中未确认必需检查的任务按 Requirement 6 第 5 条生成授权快照并置为 QUEUED，其余任务保持 DRAFT；整次确认计为 1 次人工介入，使用由 Mission 提议 ID 确定的固定 idempotency_key，重复确认只创建一次。
13. IF 确认任务组的请求来自本地最高权限渠道以外的渠道，THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝该请求，不创建任何任务。
14. WHEN Command_Center 打开 Mission 视图或控制服务启动，THE Baton_Service SHALL 重新计算该 Mission 每个方案文件的内容哈希；IF 某个文件的哈希与导入时不同，THEN THE Command_Center SHALL 显示“方案已更新”，并显示一份更新提议：新增、修改与删除的方案条目，以及每项对应的任务。
15. THE Baton_Service SHALL 在用户应用更新提议之前保持全部任务不变；WHEN 用户在本地最高权限渠道应用更新提议，THE Baton_Service SHALL 对尚未启动的任务按第 12 条处理，对已启动的任务按 Requirement 19 处理契约修改，并把记录的内容哈希更新为当前值。
16. IF 已导入的方案文件不再存在，THEN THE Command_Center SHALL 在 Mission 视图中显示“方案文件不存在”及其路径，并保持该 Mission 的任务不变。
17. FOR ALL 导入、提议、确认与更新操作，方案文件的内容 SHALL 与操作前逐字节相同（不变量属性）；对方案的修改由用户在自己的编辑器中完成，再按第 14 条更新。
18. THE Command_Center SHALL 以只读方式显示方案文件内容，不提供方案文件的编辑功能，也不提供草稿内讨论（Requirement 26 第 17 条）以外的需求讨论功能。
19. THE Command_Center SHALL 在 Mission 视图中为每个方案条目显示进度状态：已合并（映射它的全部任务都有状态为 merged 的 MergeEntry）、已完成（映射它的全部任务都已 DONE，但未全部合并）、进行中或未覆盖，并显示各状态的条目数，作为方案级进度。

### Requirement 28: 回合检查点 [核心差异]

**User Story:** 作为用户，我希望 Baton 在 Agent 的每个回合结束时自动保存工作区快照，这样我能看到每一轮改了什么、比较不同修复轮次，必要时回到某个检查点重来，而不需要自己提交或备份。

现状：未实现。阶段划分：属于 P6。

#### Acceptance Criteria

1. WHEN 任务 worktree 中的一个 Agent 回合或一个 Attempt 结束，THE Baton_Service SHALL 把该 worktree 的状态保存为一个回合检查点，写入隐藏 Git 引用 `refs/baton/checkpoints/<task_id>/<n>`（n 在同一任务内从 1 开始递增）；检查点包含已跟踪文件与未跟踪文件，不包含被忽略文件。
2. THE Baton_Service SHALL 由程序而非 Agent 创建回合检查点；FOR ALL 检查点创建操作，该仓库的 HEAD、全部分支、暂存区与 worktree 文件 SHALL 与创建前相同（不变量属性）。
3. IF 回合检查点创建失败，THEN THE Baton_Service SHALL 写入一条含失败原因的事件，任务继续执行，THE Command_Center SHALL 在该回合的位置显示“检查点缺失”。
4. THE Command_Center SHALL 在任务视图中、THE Report_Builder SHALL 在汇报卡中提供逐回合差异：每个检查点相对上一个检查点的改动，第一个检查点相对 base_revision 的改动。
5. WHEN 用户在 Command_Center 选择同一任务的任意两个检查点（包括不同修复轮次与改派后不同 Attempt 的检查点），THE Command_Center SHALL 显示两者之间的差异。
6. WHEN 用户在本地最高权限渠道确认“回滚到检查点”，且已取得该 worktree 全部写入者的停写确认，THE Baton_Service SHALL 先为当前 worktree 状态创建一个新的回合检查点，再把 worktree 的已跟踪与未跟踪文件恢复为所选检查点的内容（被忽略文件保持不变），创建一个新的 Attempt，并写入 1 条人工介入事件。
7. IF 请求回滚时该 worktree 仍有活动的写入者或尚未取得停写确认，THEN THE Baton_Service SHALL 拒绝回滚，保持 worktree 不变，并显示“等待停写确认”。
8. IF 请求回滚的任务处于 DONE、FAILED 或 CANCELLED，或有处于 queued、rebasing、verifying、merging、signing_wait、message_wait 或 pushing 状态的 MergeEntry，THEN THE Baton_Service SHALL 拒绝回滚，保持 worktree 与任务状态不变，并返回拒绝原因。
9. IF 回滚到检查点的请求来自本地最高权限渠道以外的渠道，THEN THE Baton_Service SHALL 按 Requirement 15 第 11 条拒绝该请求。
10. WHEN 回滚完成，THE Baton_Service SHALL 不再把回滚前的 Candidate 作为该任务的当前 Candidate；新的 Candidate 按 Requirement 25 第 1 条在下一次候选冻结时创建。
11. FOR ALL worktree 状态 S，把 S 保存为检查点、随后对 worktree 做任意改动、再回滚到该检查点后，worktree 中已跟踪与未跟踪文件的内容 SHALL 与 S 相同，被忽略文件保持回滚前的状态（往返属性）。
12. THE Baton_Service SHALL 只在本地保存回合检查点：Baton 发起的任何推送都不包含 `refs/baton/` 下的引用，Candidate 与压缩提交都不以检查点提交为祖先；FOR ALL merged_revision，其提交历史中 SHALL 不含任何检查点提交（不变量属性）。
13. THE Baton_Service SHALL 把回合检查点按 Requirement 16 中任务证据类别的保留期限清理（含第 3 条对非终态任务的跳过规则），并在按 Requirement 23 第 12 条移除项目时删除该项目仓库中 `refs/baton/checkpoints/` 下的全部引用，仓库的其他引用、分支与提交保持不变。
14. THE Gate SHALL 只按 Requirement 1 以 Candidate 及绑定它的 CheckRun、审查与验收证据判定 DONE，不把回合检查点作为门禁证据。
### Requirement 29: 服务发现与终端入口 [基础能力]
**User Story:** 作为本机用户，我希望在终端输入 `baton` 就能开始使用，并随时在浏览器打开已登录的指挥台，不需要记住地址、端口或令牌。
现状：第 1～16 条已实现并通过模拟测试（2026-11-21，`apps/server/tests/unit/service.test.ts`、`apps/server/tests/unit/baton-cli.test.ts`）；真实浏览器打开、关闭终端后后台存活与真实执行的停止取消尚未演练，记为未运行。TUI 暂缓，决策见 [0015](../../../decisions/0015-web-first-cli.md)。本需求是 P7「常驻服务与发现」的前置部分，提前实施。
#### Acceptance Criteria
1. WHEN Baton_Service 开始监听，THE Baton_Service SHALL 在状态目录写入发现文件，文件仅当前操作系统用户可读写，包含服务地址、进程号、协议版本与启动时间，并且读取方不会读到写入了一半的内容。
2. WHEN Baton_Service 正常退出，THE Baton_Service SHALL 删除自己写入的发现文件，并且不删除其他进程写入的发现文件。
3. WHEN 启动时未指定端口，THE Baton_Service SHALL 监听 127.0.0.1 上的默认端口 4870；IF 该端口已被占用，THEN THE Baton_Service SHALL 改用随机端口，并在发现文件中记录实际地址。IF 用户显式指定的端口已被占用，THEN THE Baton_Service SHALL 启动失败，不改用其他端口。
4. IF 发现文件记录的进程已退出，或该地址上的服务报告的进程号与发现文件不同，THEN THE 本机 CLI SHALL 视服务为未运行。
5. IF 发现文件或服务报告的协议版本与本机 CLI 不一致，THEN THE 本机 CLI SHALL 提示版本不一致并停止该操作，不继续调用服务。
6. WHEN 用户执行 `baton`、`baton open` 或兼容别名 `baton --web`，THE 本机 CLI SHALL 发现或启动后台服务，等待健康与协议握手成功后，以一次性兑换码打开 Web 指挥台；已有服务时不重复启动。无交互终端时，不带参数的 `baton` SHALL 只打印帮助且不启动服务，显式 `open` 不受此限制。
7. THE 本机 CLI SHALL 固定提供两类日常命令：（a）服务运维与诊断：`open`（及默认无参 / `--web`）、`start`（后台）、`serve`（前台）、`status`、`stop`、`logs`、`doctor`、`--help` 与 `--version`；（b）不依赖守护进程的离线只读验签：`verify <commit>`（Requirement 33）。本期不提供 TUI，不扩展业务高风险子命令（决策 [0022](../../../decisions/0022-cli-ops-and-verify-only.md)）。
8. THE 日常运维 CLI SHALL 经服务接口读取状态与管理生命周期，不直接打开控制数据库；`verify <commit>` 仅只读读取 Git 对象库与目标分支 `base` 策略文件；内部测试辅助命令不暴露在日常帮助中。
9. THE 本机 CLI SHALL NOT 提供任务批准、契约修订、检查确认、策略信任、豁免、合并入队、撤销合并、Agent 管理、项目移除、凭据重置等业务与高风险操作；上述操作全部收敛在 Web 指挥台（决策 0022）。
10. WHEN 浏览器、启动命令或原终端退出，THE 后台服务 SHALL 继续运行；`serve` 的 Ctrl-C 与 `stop` SHALL 走相同的受控停止流程：默认在有活动执行时拒绝并列出数量，显式 `--cancel-running` 才请求取消；确认所有执行者停写后才关闭服务，无法确认时返回失败并保留监管与工作区，不通过强杀宣称停止成功。
11. THE Baton_Service SHALL 只为携带本机访问凭据 Bearer 的请求签发兑换码，并拒绝以 Cookie 会话或执行 Agent 身份发起的签发请求。

12. THE 本机 CLI SHALL 支持显式 `--state <dir>`、`BATON_STATE_DIR` 与用户级常驻状态目录（如 `~/.baton`）及现有仓库状态目录兼容解析，且运行时状态目录与提交到仓库的 `.baton/policy.json` 严格分离（仓库 `.gitignore` 不得吞没 `.baton/policy.json`，运行时 SQLite/worktree/logs 不得进入版本库）；已有数据不自动静默搬迁。
13. WHEN 状态目录未初始化，THE `open`、`start`、`serve` SHALL 返回明确原因及现有配置入口，不自动认证 Integration、不代用户批准工作区、不启动模型调用；只读 `status` 与 `doctor` SHALL 不创建数据库、凭据或服务。
14. THE `start` SHALL 在并发启动时保证一个状态目录只有一个控制实例，并在 15 秒内确认服务健康，否则报告失败；未知归属、活进程不可达或协议不匹配时不得覆盖发现记录或杀进程。
15. THE 本机 CLI SHALL 默认输出简洁的人类可读结果；`status`、`doctor` 支持 `--json`，日志与错误写入 stderr，JSON 结果单独写入 stdout；退出码为 0（成功，含正常的 stopped 状态）、1（执行失败或受阻）、2（参数错误）。`doctor` 不执行真实 Agent 推理、不自动安装或修复。
16. WHEN 浏览器无法打开或用户指定 `open --print-url`，THE CLI SHALL 仅按显式请求打印一次性登录地址并提示有效期；普通状态、日志及 JSON 输出不得含登录码或凭据。浏览器打开失败不停止已启动的服务，命令返回非零并给出重试命令。


### Requirement 30: 讨论会话 [核心差异]

**User Story:** 作为用户，我希望在 Baton 里就能和一个能跑代码、能联网、能查项目记忆的 Agent 反复讨论方案，讨论的结论直接进入草稿，不需要换工具再推送回来，也不会在授权之前改动我的仓库。

现状：未实现。排期：按决策 [0024](../../../decisions/0024-v08-scope-focus-and-deferrals.md) **延后（deferred，移出 v0.8 主线）**。决策 0018。跨 agent 的项目记忆系统不在本需求范围，本需求只使用 Requirement 7 已有的项目知识与任务事实。

#### Acceptance Criteria

1. THE Command_Center SHALL 在处于 DRAFT 的任务的草稿页提供“开讨论会话”操作；WHEN 用户在 Command_Center 或本机 CLI 执行该操作，THE Baton_Service SHALL 为该草稿启动一个 Discussion_Session；同一张草稿同一时刻至多一个运行中的 Discussion_Session；来自其他渠道或非用户身份的启动请求 SHALL 被拒绝并记录。
2. THE Baton_Service SHALL 只在 Discussion_Session 角色已按第 15 条认证的 Claude Code 或 Codex 上运行 Discussion_Session，只使用该 harness 自身的认证，不存储任何模型 API key。
3. WHEN Baton_Service 启动一个 Discussion_Session，THE Baton_Service SHALL 从项目合并目标分支的当前提交创建该草稿的临时工作区（detached HEAD，位于 Baton 状态目录下，不创建分支），以临时工作区为工作目录启动 harness；THE Baton_Service SHALL NOT 以主工作目录或任何任务 worktree 作为 Discussion_Session 的工作目录。
4. THE Baton_Service SHALL 默认向 Discussion_Session 开放 harness 的全部工具，包括命令执行、文件写入、网络访问与用户配置的 MCP server；WHERE 用户在项目设置中关闭了讨论会话的网络访问或用户 MCP，THE Baton_Service SHALL 按该设置启动。
5. WHEN 用户在某个项目第一次启动 Discussion_Session，THE Command_Center SHALL 先显示说明“讨论会话以你的权限运行命令，可以联网；临时工作区只隔离仓库文件，命令的副作用可能超出这个工作区”，用户确认后才启动；该确认按项目记录，之后不再询问。
6. THE Baton_Service SHALL 为每个 Discussion_Session 签发 identity 为 discussion、绑定该项目与该草稿的 MCP 凭据，并只通过它向会话提供 Baton 的 MCP 工具：查询该项目 active 状态的知识（Requirement 7 第 1 条）、该草稿的契约字段、背景要点、Decision 与完整记录（Requirement 26 第 30 条）、该项目任务的只读事实，以及带本草稿编号的 `baton_propose_task`。
7. IF 以 discussion 身份发起的请求要更新其他草稿或任务、不带本草稿编号创建草稿、答复任何问题、生成或修改授权快照、启动任务、修改知识状态，或执行任何高风险操作，THEN THE Baton_Service SHALL 拒绝该请求，保持状态不变，并写入注明调用身份与工具名的拒绝事件。
8. WHEN Discussion_Session 以 `baton_propose_task` 提交本草稿编号的方案，THE Contract_Builder SHALL 按 Requirement 6 第 7c 条合并进该草稿，并按 Requirement 26 第 32 条以核对模板启动一次协调者调查；Discussion_Session 的对话内容 SHALL NOT 不经该路径直接成为契约字段、背景要点或 Decision。
9. THE Baton_Service SHALL 续接同一 Discussion_Session 的 harness 会话处理后续消息，续接条件与回退规则同 Requirement 26 第 31 条（任务离开 DRAFT 后不再续接）；IF 续接不可用，THEN THE Baton_Service SHALL 以该草稿的完整记录、契约字段、背景要点与 Decision 在新会话中重建上下文。
10. THE Baton_Service SHALL 为 Discussion_Session 的每条消息设置墙钟上限（默认 10 分钟，可在 1 至 60 分钟之间设置），不设置回合上限；WHEN 用户在 Command_Center 点击“停止”或达到墙钟上限，THE Baton_Service SHALL 终止该 harness 的整个进程组，并确认组内没有存活进程后才把该轮标为结束。
11. WHEN 用户对处于 DRAFT 的任务执行“确认并启动”或“按默认启动”，或取消该任务，THE Baton_Service SHALL 先停止该草稿的 Discussion_Session 并取得停止确认；IF 120 秒内未取得停止确认，THEN THE Baton_Service SHALL 保持任务处于 DRAFT、不生成授权快照，并在“需要你”中提供重试；THE Baton_Service SHALL 在任务离开 DRAFT 后删除临时工作区。
12. THE Baton_Service SHALL 不把临时工作区中的任何文件、差异或命令结果作为 Candidate、合并内容或 Gate 证据；THE Baton_Service SHALL 不为 Discussion_Session 创建回合检查点（Requirement 28）。
13. WHEN Discussion_Session 的一轮结束，THE Baton_Service SHALL 比较该轮开始与结束时主工作目录的 HEAD、分支 ref、暂存区与工作区状态；IF 二者不一致，THEN THE Command_Center SHALL 显示“讨论期间主工作目录有变化”并列出变化的路径；THE Baton_Service SHALL 不自动撤销这些变化（无法区分是用户本人还是讨论会话所改）。
14. THE Baton_Service SHALL 不把 Discussion_Session 的对话记录、命令输出或临时工作区内容放入执行 Agent 的启动上下文、交接包或审查者的上下文；执行与审查只通过契约字段、背景要点与已否决的方案获得讨论的结论（Requirement 26 第 33 条）。
15. THE Capability_Registry SHALL 只在某 harness 的当前版本于 work/p0 下的隔离仓库中实测通过以下各项后，将其 Discussion_Session 角色记为 verified：以临时工作区为工作目录启动、流式取得工具调用与命令输出、续接会话、按第 10 条终止后进程组为空、注入 Baton MCP 凭据后可调用第 6 条的工具。
16. WHILE Discussion_Session 运行，THE Command_Center SHALL 在草稿页的对话视图中流式显示会话的回复、每次工具调用（读写的文件路径、执行的命令）与运行状态，并提供“停止”。
17. WHEN 用户点击对话视图中的文件路径，THE Command_Center SHALL 以只读方式显示该文件（临时工作区或主仓库中的文件），带语法高亮；对临时工作区中被改动的文件，SHALL 同时提供与创建临时工作区时的提交之间的差异；单个文件超过 1 MiB 或判定为二进制时，只显示大小与类型；路径必须位于该草稿的临时工作区或项目仓库内。
18. WHEN 用户点击某次命令执行，THE Command_Center SHALL 以只读方式显示该命令、退出码、用时与经凭据剔除的输出（最多显示末尾 2000 行并标注截断）。
19. THE Command_Center SHALL 对每一轮显示该轮经 Baton MCP 查询到的知识条目、Decision 与任务事实及其来源，点击可查看来源。
20. THE Command_Center SHALL 在文件预览旁提供“在编辑器中打开”（使用用户在设置中选择的编辑器 URL scheme；未设置时只显示路径并提供复制），并在临时工作区旁提供“在终端打开这个工作区”；WHEN 用户点击后者，THE Baton_Service SHALL 在本机用系统终端打开该路径；这两个操作只接受 Command_Center 会话发起。
21. THE Command_Center SHALL NOT 提供交互式终端、文件编辑或内置浏览器；用户需要修改文件或手动运行命令时，通过第 20 条的操作转到自己的编辑器或终端。
22. THE Baton_Service SHALL 把 Discussion_Session 的对话与命令输出按 Requirement 16 的对话类保留期限保存与清理，并记录每轮用量；用量无法取得可核验的值时按 Requirement 11 第 4 条记为 unknown；Discussion_Session 的运行不写入人工介入事件，用户启动与停止讨论会话各计 0 次人工介入。

### Requirement 31: macOS 菜单栏版 [基础能力]

**User Story:** 作为 macOS 用户，我希望 Baton 像一个常驻的小工具：开机后服务就在，菜单栏一眼看到有没有事需要我，点一下就打开指挥台，退出前提醒我还有任务在跑，这样我不用记得去终端启动它。

现状：未实现。决策 0004（形态）与 0019（排期）。阶段划分：第 1 至 15 条属于 P7a（P6.1 之后、P6.2 之前）；第 16 至 18 条属于 P7b（P6.3 之后）。发现文件、免令牌打开与版本握手已由 Requirement 29 实现（P7-01）。只支持 macOS 13 及以上；不做 Windows、Linux、内嵌窗口与手机端；自动更新不在本需求范围。

#### Acceptance Criteria

1. THE 菜单栏应用 SHALL 是一个不含业务逻辑的原生 macOS 外壳：所有任务、项目与通知数据都通过 Baton_Service 的本地接口读取，所有操作都调用 Baton_Service 的本地接口完成；菜单栏应用不直接读写控制数据库。
2. THE 菜单栏应用 SHALL 以用户级 LaunchAgent 托管 Baton_Service（不需要管理员权限），并使用与 Requirement 29 第 12 条相同的状态目录解析规则；WHEN 用户在菜单中选择“启动服务”，THE 菜单栏应用 SHALL 注册并启动该 LaunchAgent，并在 15 秒内确认服务健康与协议版本，否则显示失败原因。
3. IF Baton_Service 进程异常退出（含被强制结束），THEN THE LaunchAgent SHALL 自动重新拉起服务，THE Baton_Service SHALL 在调度任何任务之前按 Requirement 5 第 8 条完成对账；对账期间与之后 SHALL 不产生重复写入。
4. WHEN 用户关闭浏览器中的指挥台，THE Baton_Service SHALL 继续运行并推进任务。
5. THE 菜单栏应用 SHALL 保证同一状态目录同一时刻只运行一个菜单栏应用实例与一个 Baton_Service 实例；WHEN 用户再次启动菜单栏应用，THE 菜单栏应用 SHALL 激活已运行的实例并退出新实例。
6. WHEN 菜单栏应用与 Baton_Service 连接，THE 菜单栏应用 SHALL 比对协议版本；IF 版本不一致，THEN THE 菜单栏应用 SHALL 显示版本不一致及两边的版本号，并提供“重启服务”，在用户选择前不调用其他接口。
7. THE 菜单栏应用 SHALL 在菜单栏图标上显示三种状态之一：服务已停止、服务运行中、有“需要你”事项；三种状态 SHALL 在图标形状或附加标记上可区分，不只靠颜色。
8. THE 菜单栏应用 SHALL 在菜单中依次提供：服务状态（含运行中任务数）、打开 Baton、需要你（N）、启动服务或停止服务（按当前状态二选一）、开机自启（勾选项）、退出 Baton。
9. THE 菜单栏应用 SHALL 显示的“需要你”数量与运行中任务数 SHALL 与 Command_Center 按 Requirement 23 第 7 条汇总的全部项目数据一致；WHEN 数量变化，THE 菜单栏应用 SHALL 在 5 秒内更新，且服务空闲时不以短于 30 秒的间隔轮询。
10. WHEN 用户选择“打开 Baton”，THE 菜单栏应用 SHALL 按 Requirement 29 第 6 条以一次性兑换码在默认浏览器中打开已登录的指挥台；服务未运行时先启动服务。WHEN 用户选择“需要你（N）”，THE 菜单栏应用 SHALL 以同样方式打开指挥台的“今天”页。
11. WHEN 用户选择“停止服务”或“退出 Baton”，且存在活动执行，THE 菜单栏应用 SHALL 先显示活动执行的任务数并请用户确认；用户确认后 SHALL 按 Requirement 29 第 10 条的受控停止流程停止（取得停写确认后才关闭）；IF 停写确认未在流程规定时间内取得，THEN THE 菜单栏应用 SHALL 显示服务保持 draining 的原因，不显示为已停止。
12. WHEN 用户选择“退出 Baton”且没有活动执行，THE 菜单栏应用 SHALL 停止服务、注销 LaunchAgent 的运行（开机自启设置保持不变）并退出。
13. THE 菜单栏应用 SHALL 将开机自启默认设为关闭；WHEN 用户开启开机自启，THE 菜单栏应用 SHALL 以系统登录项方式注册，使用户重新登录系统后服务与菜单栏应用自动启动；WHEN 用户关闭，THE 菜单栏应用 SHALL 注销登录项，此后重新登录不再自动启动。开机自启的状态 SHALL 以系统登录项的实际注册状态为准显示。
14. WHEN 系统休眠后唤醒，THE 菜单栏应用 SHALL 重新检查服务健康并刷新状态；WHILE 有活动执行，THE 菜单栏应用 SHALL 在菜单中提示“休眠期间任务暂停”。
15. THE 本机 CLI 的 `start`、`stop`、`status` SHALL 与菜单栏应用识别同一个服务实例：服务由菜单栏应用托管时，`baton stop` 走同一受控停止流程并使 LaunchAgent 不再自动拉起，`baton start` 不另起第二个实例。
16. WHEN Notifier 按 Requirement 14 第 1 条的矩阵需要发送桌面通知，THE 菜单栏应用 SHALL 发送一条系统通知，标题为节点名（例如“需要你”），正文为一句结论并以项目名开头（Requirement 23 第 7 条）；通知内容 SHALL 不含凭据、令牌、差异或代码。
17. WHEN 用户点击系统通知，THE 菜单栏应用 SHALL 按第 10 条打开该通知对应的处理界面，属于其他项目时先切换项目（Requirement 23 第 8 条）。
18. IF 用户未授予系统通知权限，或系统通知发送失败，THEN THE Notifier SHALL 将该 Notice 在桌面通知渠道的投递状态记为 unknown 或失败（Requirement 14 第 3 条），应用内渠道照常投递，THE 菜单栏应用 SHALL 在菜单中提示“系统通知未开启”并提供打开系统设置的入口。


### Requirement 32: 三道确定性防雷门禁、失败分流、豁免与验收追溯矩阵 [核心差异]

**User Story:** 作为 Tech Lead，我希望系统在代码进入人工签收前用确定性程序拦截改考题、跳测试、硬编码、私加依赖与安全降级等典型“埋雷”行为，并保证每条验收条件都有真实通过的验证绑定，这样我可以在 10 秒内基于证据链完成签收。

各项实现与验收状态见 [PROJECT.md](../../../../PROJECT.md) 及其阶段报告。决策 [0023](../../../decisions/0023-v08-trusted-gates-and-policy.md)。阶段划分：第 1～10 条属于 M-A（并入 P6.3），第 11 条验收追溯矩阵属于 M-B（并入 P6.3），第 12 条技术栈插件属于 M-D。威胁模型沿用决策 0007：防 Agent 的无意错误、投机取巧与随手伪造证据，不防以当前用户权限运行的恶意代码或恶意本机用户；拦截承诺限定为已枚举规则内的确定性拦截，各层门禁耗时为预算（超预算记 `WARN` 偏差，不作绝对耗时承诺）。

#### Acceptance Criteria

1. THE Baton_Service SHALL 在 Candidate 冻结后按顺序执行三道程序确定性门禁（`GATE_1_BOUNDARY`、`GATE_2_SEMANTIC`、`GATE_3_SANDBOX_TEST`）与一道异构独立审查（`REVIEW`），所有门禁检查均输出统一的 `GateCheckResult` 记录，绑定 `candidateId`、`candidateTreeHash`、`specVersion`、`policyHash`、`rulePackVersion` 与 `checkSetVersion`，状态取自 `PASS | FAIL | WARN | SKIPPED | ERROR | ESCALATE | WAIVED`。
2. WHEN 执行 `GATE_1_BOUNDARY` 时，THE Gate_Runner SHALL 对候选 diff 执行以下检查：（a）`immutable_eval_paths` 触碰检查；（b）`protected_paths` 与 `scope_paths` 边界检查；（c）`check-definition drift` 检查（比对默认保护集合——`package.json` scripts、测试框架配置、`tsconfig`、lint 配置、`.husky`、`.github/workflows`、lockfile、`.baton/policy.json`——与已确认检查集合）；（d）防作弊 AST/语法扫描（新增 `@ts-ignore`、`eslint-disable`、`it.skip`、`xit`、`it.only`、删除原有断言、空 `catch`）；（e）安全降级扫描（`rejectUnauthorized: false`、通配 `CORS *`、注释鉴权中间件）、生产目录 `src/` 下的硬编码 Mock / `TODO` 告警（默认 `WARN`）、新增敏感能力 diff（`child_process`、文件写入、网络调用、`eval`、`process.env` 读取）与候选 diff 密钥扫描；（f）依赖清单与 lockfile 差异检查。
3. WHEN 候选触碰 `immutable_eval_paths` 或发生 `check-definition drift` 时，THE Baton_Service SHALL 在冻结对账中由程序从目标分支 `base` 恢复被改文件、写入一条 `TamperEvent` 且**不消耗修复轮次**；同一任务累计发生 2 次 `TamperEvent` 时，THE Baton_Service SHALL 将任务置入 `WAITING_INPUT` 请求人工裁决。
4. WHEN 候选触碰未授权的 `protected_paths` 或超出 `scope_paths` 时，THE Baton_Service SHALL 将任务置入 `WAITING_INPUT`（不消耗修复轮次、不进入审查），用户在 Command_Center 确认扩大范围后按 Requirement 19 将 `spec_version` 加 1。
5. WHEN 候选引入新增第三方依赖时，WHERE 策略启用 `requireApprovalOnNewDeps`（默认开启），THE Gate_Runner SHALL 输出状态 `ESCALATE` 并生成依赖差异单（不消耗修复轮次）；仅当用户在 Command_Center 批准后，THE Baton_Service SHALL 启动唯一联网步骤重建绑定该 lockfile 哈希的依赖缓存，随后重跑 `GATE_3_SANDBOX_TEST`。
6. WHEN 执行 `GATE_2_SEMANTIC` 时，THE Gate_Runner SHALL 对变更文件运行增量类型检查与静态分析（检测类型错误、虚构方法与已枚举基础安全模式，不承诺通用空指针证明），运行测试稀有字面量在生产新增 diff 中的硬编码代理查重，并统计对原有代码的删除行比例与纯空白改动比例（超阈值记 `WARN` 并注入审查重点）。
7. WHEN 执行 `GATE_3_SANDBOX_TEST` 时，THE Gate_Runner SHALL 在断网沙箱中运行已确认的必需检查（结合已知失败基线），并解析测试运行器的结构化 JSON 报告，校验通过数不下降、无新增 `skipped/todo/only` 且验收关联测试实际执行；必需检查首次失败时自动重跑 1 次，重跑通过记 `PASS` 并标 `flaky = true` 偏差；涉及随机扰动时必须记录 `seed`。
8. IF 门禁执行遇到缓存缺失、沙箱不可用或命令超时等环境故障，THEN THE Gate_Runner SHALL 将该项记为 `ERROR`（附 `errorKind`），不判为代码缺陷、不消耗修复轮次，且在环境故障解决并重跑通过前 `Gate` 绝不放行 `DONE`。
9. 指挥台只可对当前候选的 ESCALATE 回执签发 Waiver，绑定任务、候选、契约版本、规则、文件和 hunk，到期须重新签发。DONE 时复核有效期并记录实际使用的决定。统计窗口按完成任务去重。
10. THE Contract_Builder SHALL 支持在契约中声明 `invariants`（业务不变量，区分 `user` 与 `coordinator` 来源；协调者提议的不变量未经用户在 Command_Center 确认不得进入硬门禁）以及每条 `AcceptanceItem` 的验证方式（`acceptance_test`、`command`、`review` 或 `manual`）。
11. THE Gate SHALL 在判定 `DONE` 时核对**验收追溯矩阵**：契约中的每条 `AcceptanceItem` 必须绑定至少一项状态为 `PASS` 的对应验证证据（带 `AC-n` 标题标签的测试运行记录、指定检查命令、审查通过结论或人工确认），缺任一条即拒绝放行 `DONE`，并在完成汇报顶层展示矩阵覆盖摘要。
12. WHERE 项目显式启用技术栈扩展插件（默认关闭，M-D），THE Gate_Runner SHALL 支持在沙箱对 `base` 抓取并回放历史请求快照，或在具备预设测试数据规模的测试库上对变更 SQL 运行 `EXPLAIN` 执行计划检查。
13. 验证阶段按冻结树与 base 的实际差异和 base 策略确定风险，任务内只升档。高危变更须两份当前候选的独立审查与人工验收。纯文档保留必需检查和审查。
14. 候选命令的失败须与同一 base 上相同检查的失败证据对照。已复现的基线故障阻塞交付，不消耗修复轮。未启动的检查单独记录并限制自动重试。

15. 新启动的验收测试型 AC 声明测试标签、边界、错误路径及反例；不适用时给出原因。行为变化使用同一测试在 base 上的断言失败和候选上的通过回执。兼容性要求两边同绿。两类证据都绑定检查定义、测试文件及执行环境。命令退出、准备错误、缺报告或过期回执不能替代逐 AC 配对。
16. 高危候选须在一次性副本中复跑并检查适用的改动行变异。观察到不一致或有变异存活时在审查前进入待核查。保证度声明列出验证范围和回执，真实盲测单独试点。
17. 冻结候选的每个 hunk 须由每份必需审查映射到当前 AC 或已由任务所有者确认的同文件维护项，并给出理由。公开接口、schema 和配置的受检变更须有精确的契约授权。
18. 依赖变更须验证锁定版本与制品、当前漏洞快照和基线允许的许可证。宿主显式批准元数据查询。入队、修改提交说明和生成交付提交时须扫描密钥。
19. 高风险候选的两份审查须有可辨别且不同的运行时模型族。冻结 diff 超出规则包的行数或字节上限时，须拆分任务后重新验证。
20. 校准使用预先标注的缺陷、良性与注入样本，按审查者、模型及规则版本发布分子、分母、置信区间和阻塞原因。规则升级可查询受影响的原完成回执，并追加绑定原回执的逐规则复评。

### Requirement 33: 仓库策略信任根（`.baton/policy.json`）、证据哈希链与离线只读验签 [核心差异]

**User Story:** 作为团队成员与 Tech Lead，我希望通过 Git 仓库同步团队防雷策略且不被拉取的新配置静默执行未知命令，同时让远端 CI 无需运行守护进程即可核验提交携带的门禁凭证与边界规则。

现状：未实现。决策 [0022](../../../decisions/0022-cli-ops-and-verify-only.md)、[0023](../../../decisions/0023-v08-trusted-gates-and-policy.md)。阶段划分：属于 M-B（并入 P6.3）。

#### Acceptance Criteria

1. THE Baton_Service 与 `baton verify` SHALL 始终从项目合并目标分支 `base` 提交读取 `.baton/policy.json` 作为策略信任根，绝不读取候选分支或工作区中被开发者修改的 `.baton/policy.json` 来放宽当次门禁；`.baton/policy.json` 自身始终位于默认保护集合内。
2. WHEN 目标分支 `base` 上的 `.baton/policy.json` 内容哈希与当前项目本地已信任的 `PolicySnapshot` 哈希不一致时，THE Baton_Service SHALL 暂停自动应用新策略中的可执行配置，在 Command_Center 顶部展示高优策略变更横幅与策略 Diff；仅当用户在 Command_Center 点击“信任并应用”后，才写入新的已信任 `PolicySnapshot` 并生效。
3. THE Baton_Service SHALL 对同一任务的 `GateCheckResult` 记录维护按序关联的 SHA-256 哈希链（`evidenceSha256` 与 `prevEvidenceHash`），并在事务级判定 `DONE` 时核对：全部证据绑定当前 `candidateId` 与 `specVersion` 且未过期、必需检查全部 `PASS`、无 `SKIPPED` / `ERROR` / 未豁免的 `ESCALATE`、无未处理的 `TamperEvent`、策略哈希未漂移或已按新策略重评。
4. WHEN Merge_Queue 生成压缩提交时，THE Merge_Queue SHALL 在原有提交 Trailer 基础上写入 `Baton-Task`、`Baton-Policy-Hash`、`Baton-Gates-Passed`、`Baton-Reviewed-By`、`Baton-Tree-Hash`（候选树对象哈希）与 `Baton-Evidence-Digest`（证据哈希链摘要）。
5. THE 本机 CLI SHALL 提供不依赖 `Baton_Service` 守护进程的离线只读命令 `baton verify <commit> [--base <ref>] [--json]`：校验该提交的 Baton Trailer 完整性、核对提交树哈希与 `Baton-Tree-Hash` 一致，并基于 `--base`（默认目标分支）上的 `.baton/policy.json` 独立重算 `GATE_1_BOUNDARY` 路径与静态防作弊规则，供 GitHub Actions / GitLab CI 在数秒内完成验签；文档须如实说明 Trailer 由本机生成、CI 可验证格式与可重算的 Gate 1，但不防御恶意本机用户蓄意伪造。

### Requirement 34: 审查独立性等级（L0～L3，默认 L2）、多 Agent 认证扩展与修复熔断 [核心差异]

**User Story:** 作为用户，我希望独立审查真正具备跨工具甚至跨模型族的独立视角，同时在修复陷入死循环时由系统及时换人或熔断交给我决定，避免空烧额度。

现状：部分基础已在 P3/P5 实现（按 harness 排除作者、R4 额度改派）；L0～L3 分级、二修同问题换异构开发者、三不过熔断三出口与 Codex / Antigravity 审查认证扩展为 v0.8 新增（决策 [0023](../../../decisions/0023-v08-trusted-gates-and-policy.md)、[0024](../../../decisions/0024-v08-scope-focus-and-deferrals.md)）。

#### Acceptance Criteria

1. THE Capability_Registry 与 Router SHALL 为每个已注册 Integration 记录底层模型族标识（可核验时记录模型族，未知时标 `unknown`），并将审查独立性划分为四个等级：`L0`（同会话）、`L1`（同 harness 新会话，即同源审查）、`L2`（异 harness 新会话，且审查者未曾写入该候选的任何历史轮次）、`L3`（异 harness 且异模型族的新会话，且未曾写入该候选）。
2. THE Baton_Service SHALL 将项目审查独立性下限 `minReviewerIndependence` 默认设为 `L2`；审查者不得是写过该候选（含初次开发与历次修复）的任何 harness；当不存在满足项目下限的已认证审查者时，THE Router SHALL 将任务置入 `WAITING_INPUT` 并列出缺失认证项，不静默降级。已满足独立性和资格、仅暂时满载的审查者适用 R9，等待期间不得改用同源审查。实际审查独立性等级写入汇报卡，低于项目下限（仅在用户于 Command_Center 显式调整项目策略后）计为偏差。
3. THE Capability_Registry SHALL 支持在 `work/p0` 隔离仓库中对内置 **Codex** 适配器及经 ACP 协议注册的 **Antigravity** 执行开发角色与只读审查角色（只读边界金丝雀 + 连续 3 次首轮有效审查契约）的实测认证，认证通过后纳入 `L2 / L3` 异构开发与审查路由池。
4. THE Baton_Service SHALL 在构造独立审查上下文时注入 4 条强制防雷红线清单（反需求外加戏、反硬编码与假实现、最小改动反顺手重构、资源与并发安全），并校验结构化 JSON 审查报告中每条红线均给出明确 `verdict`；判定不通过时必须附带候选 diff 中真实存在的 `file:line` 引用，缺失引用或空白通过按契约无效（Requirement 2 第 4 条）处理。
5. WHEN 门禁代码检查失败（`FAIL`）或独立审查返回 `changes_requested` 时，THE Router SHALL 执行两轮修复路由并把“修复换人”与“额度/认证故障改派（Requirement 4）”分开计数：（a）第 1 轮修复（`round = 1`）保留原开发者（原会话未超 60% 上下文且健康则续接，否则以完整事实记录在同 harness 重建会话）；（b）第 2 轮修复（`round = 2`）检查阻断问题是否与上一轮为同一未解决问题——若是则确认停写后以结构化交接包改派给异构开发者（排除所有已担任本任务审查者的 harness，每任务最多修复换人 1 次），若为新引入的局部问题则保留原开发者。
6. WHEN 第 2 轮修复后的第 3 次复验仍未通过（`round > 2`）时，THE Baton_Service SHALL 触发熔断，将任务置入 `WAITING_INPUT`（`reason = circuit_broken`），冻结工作区并打包前两轮失败证据，在 Command_Center 提供三个显式出口：（a）**追加一轮**——定为高风险操作，仅接受 Command_Center 确认，计 1 次人工介入，每任务最多追加 1 次，且确认后为该轮**额外顺延任务修复预算**（不因原预算触顶直接判 `FAILED`）；（b）**人工接管**——将任务 worktree 导出为独立分支并将任务标为已移交；（c）**放弃任务**——任务进入 `FAILED`。未追加顺延时的常规任务总预算耗尽仍直接进入 `FAILED`。

### Requirement 35: 高危任务先红测试（`AUTHOR_TESTS`）与宿主盲测（`BlindCheckRef`）[核心差异]

**User Story:** 作为处理核心模块变更的 Tech Lead，我希望在高危任务中先由独立角色写出必红的契约测试并锁定，再用开发者完全看不见的宿主盲测集检验实现，彻底杜绝“面向已知测试硬编码”和“改测试凑通过”。

现状：未实现。决策 [0023](../../../decisions/0023-v08-trusted-gates-and-policy.md)。阶段划分：属于 **M-C**，强前置条件为开发者 harness 的文件系统沙箱在 `work/p0` 隔离仓库通过实测认证。

#### Acceptance Criteria

1. THE Contract_Builder SHALL 支持在契约中将任务标记为 `riskLevel = 'high'`（默认为 `'standard'`）；仅当 `riskLevel = 'high'` 时才允许启用 `AUTHOR_TESTS` 阶段与 `blindChecks` 引用。
2. THE `.baton/policy.json` SHALL 支持按项目配置 `acceptanceTestPaths`（未配置时默认值为 `["tests/acceptance/**"]`）；THE Capability_Registry SHALL 对承担 `QA_Author` 角色的 harness 实测认证其写入范围严格受限于项目的 `acceptanceTestPaths`。
3. WHEN `riskLevel = 'high'` 的任务开启 `AUTHOR_TESTS` 时，契约须先声明 `interfaceSignatures`；THE Baton_Service SHALL 先调度 `QA_Author`（优先选用与预定开发者不同的 harness）在 `acceptanceTestPaths` 内编写带 `AC-n` 标签的验收测试，随后在断网沙箱运行一次验证其“初始必红”且失败原因为断言失败（而非语法、导入或编译错误）；验证通过并确认停写后，系统将 `acceptanceTestPaths` 置为只读锁定再进入 `IMPLEMENT`，开发者仍可在锁定目录外的其他测试路径补充单测（不计入先红验收锁定集）。
4. WHEN 启动后的契约发生修订（`spec_version` 加 1）时，THE Baton_Service SHALL 使此前锁定的先红验收测试、红灯证据与盲测结果一并作废，高危任务须重新经过 `AUTHOR_TESTS` 验证。
5. THE Baton_Service SHALL 将盲测脚本与数据存放在仓库外的本机宿主受控目录中，仓库内 `.baton/policy.json` 与契约只记录 `BlindCheckRef`（`id` 与 `contentHash`），绝不在仓库内写入明文盲测命令或测试输入；盲测失败回传给开发者修复时，输出须脱敏为类别级失败摘要，不得泄漏具体盲测输入与期望值。
6. WHILE 项目中任一候选开发者 harness 尚未通过文件系统沙箱认证（实测验证：拒绝读取 Baton 状态目录与宿主盲测目录、写入严格限制在 `scope_paths` 内），THE Baton_Service 与 Command_Center SHALL **直接禁止开启盲测**（不提供“弱证据盲测”放行模式），并在界面明确提示缺失的沙箱认证前置项。

<a id="requirements-42"></a>

## 任务 42 · 随时委托与验收（R36～R43）

**planned · 2026-12-13**　[设计](design.md#design-42) · [执行与验收](tasks.md#task-42) · [逐屏原型](../../../prototypes/v3/README.md) · [提案 0028](../../../decisions/0028-everyday-handoff.md)。用户可以留在现有开发环境中交代目标，关掉页面，等需要作决定或有结果时再回来。下文屏号均指 v3 的固定样例，批准范围为需求、方案与原型。未切换主线，未批准生产试点。

**适用关系**　以下为增量。启用时 R37 补充 R6.1、R12、R31.8 的入口，R38 调整 R6.4～5 的展示及默认值适用范围，R39 细化 R13.4、8 和 R23.7 的任务归类，R42 调整 R24.2、8～15 的呈现顺序。旧版仍按原规则。两版均遵守 0022、0025、0027。只读检查的对象与 R1 的可交付任务分开。R36、R40 不放宽 R4、R10、R20、R25 的停写、目标和提交约束。

| 用户正在做的事 | 从哪里开始 | 人需要明确决定什么 | 交付终点 |
| --- | --- | --- | --- |
| 帮我完成 | 一句话、粘贴、手填、MCP 方案或桌面快速输入 | 确认工作范围并启动，验收候选后决定是否入队 | 逐项显示合并、推送和本地同步结果 |
| 帮我检查 | 已有分支，或当前工作区的明确选区 | 选择基线、来源、内容和检查授权 | 针对固定快照的只读报告，无入队权 |
| 帮我修好 | 已有变更与失败证据，可从只读报告发起 | 确认所带改动与修复边界，重新授权启动和入队 | 新任务的新候选，独立验证原改动和修复的整体 |

### Requirement 36: 离开后仍能发现交付阻塞

用户入队后可以关闭页面。系统要能区分排队、可自行恢复、需要人工处理与结果未知。对应屏 22～27。

1. 队首尚未写入且原目标引用消失、Git 提交身份缺失时，下一次推进须暂停该条目，保存原因并生成一项可定位的待办。显示项目、任务、原目标、影响、下次恢复条件和允许的操作。不得提示“前面还有任务”、另选分支或修改本机身份。
2. 同一条目重复推进、服务重启或通知重投不得重复创建事项。原因变化须更新事项并使旧动作失效。同项目后项不能越过它，其他项目可推进。任务完成状态不回退。
3. 处理后按原意图重新检查。原目标前进须重放和复验。原授权不再适用时请用户重新决定。在途写入未确认停止时，禁止移出、释放或重派。用户移出未启动的条目后不得自动复活。
4. 远端已收取提交但本地待同步时，单列两个结果，禁止再次推送。原工作区阻塞消除且当前本地引用仍为该提交祖先时，允许安全快进，包含移到中间父提交的情况。分叉、文件冲突、引用权属不明时保留现场。推送失败与推送结果未知须分别显示重试和对账。
5. 离线或未完成对账时不得声称无待办。桌面通知未获许可、发送失败或未读时，站内事项持续可找。

### Requirement 37: 从对话和桌面直接到原草稿

用户不需要复述已经讨论的内容，也无需搜索草稿编号。对应屏 01～06。

1. 经项目授权的 `baton_propose_task` 成功后返回实际项目、草稿标识、创建或合并结果、摘要与“查看草稿”入口。用户确认过的字段保留。相同输入重试返回同一目标，已离开草稿时说明现状，不补建任务。无法提供可点击地址时给出项目和可搜索短编号。
2. 打开入口须在本机指挥台确认会话、权限、项目、任务及当前版本。入口无授权能力，不含凭据、原文或目录。过期、被替换、无权限时不代跳到新请求，不泄露其他项目。未登录时支持从菜单栏进入后找回原草稿。
3. 菜单栏与可配置、可关闭的全局快捷键共用快速输入。支持键盘选项目、选择意图、输入目标、显式附加所选上下文、提交或取消。默认不读取剪贴板、选中文本、前台应用或会话文件。项目有歧义需选择。冲突时保留菜单入口。
4. 桌面只负责传递待填写内容及打开指挥台。重连后由用户重试，超时按原输入查询，不静默提交。退出未提交输入时提示是否放弃。无论来源，打开、按回车、点击通知均不得隐式启动、信任策略、签发豁免或入队。
5. 在原对话可按现有读取权限查询简短进度、是否要用户处理和对应入口。报告与关键决定回到 Web。未连接 MCP 仍可用首页或粘贴。浏览器关闭后后台继续。
6. 屏 01 的对话草稿卡初始收起，显示当前标题、项目、草稿状态、短号和验收项数。“查看草稿”在原处展开逐条核对，勾选、撤销即时计数，收起不丢进度。勾选只记录读过，不改变任务、验收、启动或授权。只给有权用户读取回执指向的同版草稿，版本或对象变化不沿用勾选。保留独立的 Web 核对入口及短号回退。
7. 用户在常用 Agent 对话内可问“这份草稿要核对什么”“这件事到哪一步了”“这个项目有什么等我处理”。复用屏 01 的核对卡、屏 12 的任务进度和屏 06、11 的原事项。有权读取时显示项目、任务、当前阶段、是否需要人决定和下一步。可看同一项目内有权待办的简短原因，回到 Web 原事项或详细证据。查询失败显示未知，不把缺数据说成没有待办。已离开草稿只显示当前进度。
8. 按当前连接的能力提供对话内嵌卡、原生表单或可读文字。支持卡片时保留第 6 条全部交互。支持表单的终端在用户要求逐项核对时可用键盘选择、改选、退出。所有入口均保留文字摘要、短号、适用的受控链接和本机菜单栏找回说明。界面加载失败、拒绝或取消不得重提草稿或改变任务。客户端未提供状态回传时不声称已同步。
9. 各端共用项目、任务和版本校验，待办还须核对原事项身份及版本。切换连接、失权、换版和事项被替换时不得套用旧状态。核对不答复待办、不产生验收证据、不授权启动或入队。完整证据和关键决定留在 Web。远端可达性、用户身份和授权另行确认，默认不公开本机服务。

### Requirement 38: 用一张卡确定工作边界

用户首先核对业务结果。屏 07～10 共用同一草稿，含手工模式与自动调查失败的回退。

1. 首屏可核对项目、目标、允许和禁止改动、逐条可观察的验收行为、风险、目标分支与推送意图。保留来源、默认假设、预计文件与真实范围的区别。摘要不得覆盖契约字段。缺失内容标未知。
2. 可展开检查绑定、技术路径、不变量、接口、模型偏好、被忽略指令与排除方案。修改后突出差异，取消编辑还原。未保存、校验未过、版本已变时不得按旧摘要启动。
3. 每次只提一个阻断问题，给出选项、推荐依据和后果。扩大写入、引入依赖、删除数据、权限与不可逆动作不能交由默认项或协调者批准。常规“按默认启动”只在有符合 R6 的推荐项且用户看到其影响时提供，保留决定来源。
4. 提交前区分“可起草”“能启动”“预计能完成独立审查”。按意图预览所需角色组合、检查、身份、项目策略及目标。当前没有合格审查组合必须显式提示和给出修复入口，不为降低摩擦而降级。仅容量不足允许排队。已知无法满足必需条件时保留草稿，预检不占用资源，不保证今后额度。
5. 用户可保留草稿、修改或丢弃。只在有权 Web 用户明确确认当前版本后开始。重复点击、迟到应答和相同请求重试最多启动一次。

来自新对话提案的任务总时限为 60 分钟，每次开发、修复或正式审查最多 30 分钟，剩余总预算更小时提前截止。授权前的提案重试不得刷新时限。已启动任务保留原预算，检查、QA 与认证探针时限独立。审查因超时失败时，任务与报告首屏说明原因和实际重试次数。已确认停写收进技术详情，未确认时保留可见警示。

首次审查因超时用尽自动重试且尚无结论时，本地所有者可以从任务或汇报手动选择「重新审查」。仅限原契约、原候选、有效检查及授权均未变化且已停写、仍有预算的任务。一次操作只排队一次，原失败证据保留，禁止重新开发、重新检查或代替验收。

### Requirement 39: 打开今天即可找到下一步和结果

用户不必翻历史才能找回未处理结果。对应屏 06、11、12、17～22、27。

任务详情把当前结论、影响和可执行动作置顶。概览按阶段突出近期进展、待核对条件或交付回执。执行记录按阶段展示有来源的动作、结果与时间，可回查对应证据。证据和任务信息分别保留本版核对依据及契约、工作区、派工、预算和检查点。验收条件分列编号、核对方式、状态与定位，缺证或旧版不得算通过。授权失败时明确缺项或未知，可只读重查，不能靠文本答复获得授权。验收状态在行末独立居中。工作区直接展示任务分支与目标分支，派工先显示实际参与的 Agent，换人和偏差依据可追溯。

1. 首页按当前项目依次显示输入、需要你决定、等你验收、正在处理。“今天”、全部任务与任务详情显示当前步骤。覆盖排队、计划、测试编写、开发、基线与改动检查、修复、审查与报告补充、最终核对、等待验收和合并。详情保留近期进展与可核实的执行时间，失败显示原因。无可靠分母不显示百分比。运行中任务的图标随状态转动，遵守减少动态效果偏好。按短号找回草稿的入口放在“全部任务”。侧栏保留其他视图。草稿可继续，空项目沿用普通输入。首次加载时保留首页布局，未收到数据时不显示旧版或空项目状态。多个待办可逐项处理，稍后只调整顺序。
2. 阻断答复、人工门禁、抽检、认证、交付异常优先归“需要你决定”。正常完成但尚未处置的候选进入“等你验收”，可见不代表可入队。只读结果独立标为“检查报告”。自动排队、运行、合并及等待停写有明确进度。一个工作对象只占一个主位置，多个未决请求仍可逐项找到。
3. 未读结果跨刷新和重启保留。打开、稍后、关页均不等同接受。记录已阅只读报告后仍能从历史找到；完成任务按入队、退回或明确暂存到历史移出待验收，暂存可恢复，不等同合并。已入队又撤回的有效候选重新可见。
4. 铃铛、菜单栏按权限汇总，分开显示阻断和可验收数量。按项目筛选后和首页一致，不能由缓存暴露失权数据。同一事项通知去重，正常内部步骤不逐条打扰。点击回到原请求或原候选。失效时明确说明，允许回到列表。
5. 结果先说明改了什么、仍要人工看什么、证据位置、本次独立性要求与实际、缺证、豁免及偏差。保留三道门禁和详细证据。入队、退回各自给出资格或原因。操作前说明目标和推送后果，动作后分别显示接受、入队、本地、远端事实。不能用历史统计替代本次证据。

### Requirement 40: 在阻塞处解决问题

1. 每项给出原因、已保留工作、用户可做什么以及解决后会发生什么。有授权时可在 Web 原事项内针对失效角色复验，说明预计调用及影响。缺登录、额度耗尽和版本失效各有不同指引，不能把复验当作补额度。见屏 13、14。
2. 只在原用户选择且资格、请求、证据和版本仍匹配时，在复验成功后接续同一派工一次。未选择则提供显式重试。失败保留原候选和仍有效的检查。去设置处理时能回到同一事项。
3. 用户可以取消执行并看到“已受理，等待停写”。状态未知时保留占用，禁止提前宣称已取消。新增依赖、扩大范围、检查豁免等须列出具体变化与影响，按各自规则单独授权或拒绝。见屏 15、16。
4. 所有操作支持处理中防重、失败原因、无响应后读回、失效拒绝。无权时可知原因但不显示不可授权的敏感数据。切换项目后旧操作不生效。

5. 审查改动超限时，在原待办和任务详情显示已保存的改动、上限和拆分入口。旧版已收到的文字答复仍可查，不能替代确认。按可独立验收的需求分组，通用条件随每组保留，允许用户调整。项目所有者在 Web 确认当前方案后才暂停原任务并创建关联草稿，保留冻结成果，分别核对、授权和复验。禁止自动开工或豁免审查规模。
6. 后台自身异常不得创建提问、代答或计入用户决定。保留阶段和有效证据，停写确认前保留占用。系统暂停后可从原任务重试，仍由正常资格、授权与门禁判断。真实待办不受影响。

### Requirement 41: 从已有改动开始检查或修复

1. 首次可先选“帮我检查”。选择已登记仓库、比较基线与分支提交，核对变更文件、增删行及排除项。扩展到工作区前须单验暂存与未暂存并存、重命名、二进制、未跟踪文件及内容漂移。默认排除未跟踪和忽略文件，明确列出未覆盖类别，禁止越界内容。对应屏 28。
2. Web 明确确认本次快照和运行范围后，在隔离副本按已确认的检查集合运行，审查者只读。原工作目录、暂存区、引用和远端均不改动。对不受支持的来源或缺能力显示受限原因。不因等待、取消、失败或重启泄漏副本。
3. 屏 29、30、33 的报告只适用于所选快照，说明基线、来源、检查覆盖、未运行、作者可验证性、审查独立性、发现及位置。作者不明或缺证时不得声称独立审查通过。即使全绿也没有合并、推送、交付签收权，不能计作交付 DONE。
4. 源内容变化时保留原报告及过期标识，提供重选并重检，禁止把旧结果自动应用于新改动。仅打开不重跑。见屏 31。
5. “帮我修好”可以从报告或已有失败证据开始。核对原改动归属、引入范围、额外修复边界及验收条件后另建关联草稿。只在新授权后在隔离区执行。修复范围不能掩盖带入的原始差异，整体重过门禁和独立审查。作者或来源不能满足规则时保留只读路径。见屏 32。

### Requirement 42: 添加项目与交代任务分开

1. 添加项目从选择本地 Git 仓库开始。R24 的仓库校验、重复识别、目录访问范围与恢复能力延续。选择取消、权限拒绝、无提交或路径失效均给出原地替代方案，不扩大扫描权限。添加时不询问任务目标或意图。
2. 选定仓库后进入项目设置，可仅添加项目并稍后配置。试跑仓库命令、联网构建缓存、认证实际模型、信任策略和导入知识分别沿用原权限。发现不等于授权。
3. 添加项目不创建草稿、检查或任务。空项目与普通项目共用「今天」的委托和检查入口，不再以首次目标为前置步骤。旧链接仍能恢复已保存的记录。任务启动和只读检查仍须分别核对必要条件。

### Requirement 43: 验证用户真的少操心

1. 在已配置、普通风险、无例外且正常通过的委托上，目标为一次描述、两次关键决定（确认启动、验收后决定是否入队）、无需用户主动巡检。验收前人工检查、额外授权、主动查看、等待及失败成本均如实计入。首用、异常、只读和修复分组。
2. 在原 41.4、41.5 口径外另记重复输入、人工换应用、主动查状态、阻塞恢复步骤、首个有用结果耗时与用户是否正确识别不可交付。保留未完成、未接受和缺失值。不得从停留时间推断人工分钟。采样、真人演练、真实模型调用分别取得适用授权。
3. 错误放行、越权、错误归属、重复交付、无声停滞和错用旧证据均阻止扩展。核对七日质量和观察覆盖。没有真实对照不宣布节省时间，不以原型完成替代任何产品验收。

#### 体验目标如何计数

| 指标 | 记录起止与反例 |
| --- | --- |
| 一次描述 | 从用户第一次给出本次目标到确认启动。同一目的被要求重新输入或粘贴记一次重复。给原方案补充新决定另记，不能把重复输入改记为补充 |
| 两次关键决定 | 对已配置、无例外且通过的完整委托，分别记录确认执行、决定是否入队。额外授权、返工、意外跳转和查看证据分项计入人工时间。点击打开或 DONE 不代替明确接受 |
| 零主动巡检 | 确认启动后至首次可验收，以及入队至交付确定期间，用户因不知道是否仍在推进而主动查看或刷新记一次。响应提醒和自愿查看细节分别记录。无法判断动机时标未知 |
| 首次有用结果 | 从第一次选仓库开始，分别到首个可判断的交付报告或可定位问题的检查报告。列出未达到、放弃与原因。仅创建草稿、配置完成不算达到 |
| 异常恢复 | 从阻塞事实出现到恢复、撤回或放弃。拆出获知、主动排查、等待和操作往返。无提醒且需要用户自查的案例单列，不能归入正常等待 |
| 人工与质量 | 全部启动任务的主动人工分钟合计除以明确接受结果数。计入准备、认证、审核、返工、失败和取消。同步列分子分母、首次判断错误、漏报、误拦和七日可观察覆盖。零分母或缺证须标明 |

### 42 · 执行次数与续跑

启动前说明常规执行上限、故障重试和复审预留。执行中展示剩余次数。新授权的聊天任务将已停写且明确归类的基础设施故障和超时单独计数，保留同阶段同候选的重试上限和总时限。每任务额外预留一次修复后的正式复审。旧任务不追溯增加授权。仅因派工次数耗尽时，本地所有者可核对后追加一次并从原阶段继续，不重置时间和证据。
