# 当前项目状态

项目：Baton，本地优先的 coding agent 协调器。目标：让用户少操作、少操心地把开发任务交给
多个 coding agent，并只在有证据时交付（定位见 [COMPETITIVE](docs/internals/competitive.md)）。

## 当前目标

[今天首屏](docs/reports/p6/42-human-flow-6c32.md#f16-刷新今天闪现旧版) 在任务数据返回前保持新版输入区，列表显示加载占位。只有收到旧格式的首页数据时才使用兼容布局。

[42 真人流程 #6C32](docs/reports/p6/42-human-flow-6c32.md) 本地 4870 已更新执行预算。新授权的对话任务将已确认的超时和基础设施故障单独计数，预留一次修复后复审。已启动任务保持原授权，符合条件时本地所有者可确认追加一次。2026-12-16 回读，第一份已进入等待本人验收，尚未合并。

[添加项目](docs/reports/p6/42-human-flow-6c32.md#f15-添加项目不要求先交代任务) 从选择仓库开始。点击「仅添加项目」可推迟项目配置，进入「今天」。空项目也使用普通起草和检查入口，原有目标记录仍可从旧链接恢复。

普通开发任务在首次派工时按标题、目标与范围文件生成英文短名，用于工作树目录和 `baton/` 本地分支。命名规则在本机执行，遇到无法识别的内容时使用范围文件名或 `project-change`。工作树与分支重名时顺延编号，重新派工保留名称，已有目录不迁移。导入修复不创建分支。

任务进度按实际记录显示当前步骤，包括检查完成数、审查报告补充、修复与合并队列状态。任务详情的概览默认展示最近三组进展，执行记录按本地日期和阶段分组。指挥台本地所有者可查看执行、检查、审查、检查点和交付记录，按当前契约和候选核对逐项依据。缺少记录时保留未知，执行次数耗尽与超时分别呈现。[任务详情场景与验证记录](docs/reports/p6/task-detail.md)

[42 真人流程 #6C32](docs/reports/p6/42-human-flow-6c32.md) 已由本人确认分组并启动第一份。4870 本地控制台支持在审查副本中将核验过的原有仓内文件链接表示为普通文本，后台推进异常改为系统暂停，避免生成错误的答复待办。本人重试已通过 F12 派工。第一份两次审查超时后失败。F13 将对话任务的正式审查上限调至每次 30 分钟，受剩余总预算约束。任务和汇报显示超时原因与实际重试次数，停写确认收入技术详情。F14 支持原候选手动重新审查，限定本地所有者、已确认停写、原检查有效且仍有任务预算。第一份重审返回 5 条修改意见，修复后曾耗尽 6 次执行预算。后续状态见上方整合记录。

42 本地测试分支和控制台已整合 Python 依赖、Chrome 下载与 macOS 同级沙箱修复。Codex QA 离线自测由 Baton 统一执行单层隔离，常规认证继续使用 Codex 原生隔离。两条路径的定向用例都已通过。[决策 0029](docs/decisions/0029-single-seatbelt.md) 和自动化检查防止重复施加系统沙箱。两套缓存已就绪，五项仍在集合中，四项必需，完整测试两次超时。设置页可只重试剩余项并调整时限。新导入项目无固定开发者时可进入正常派工流程。#0C52 本人确认按现有四项继续，4870 已按调度结果创建工作区，四项基线通过，实际派给 Codex，随后两次开发执行均在 3 分钟超时。原生开发限时已修复，新对话提案的单次开发和修复最多 30 分钟，任务总预算仍为 60 分钟。任务详情及「今天」已精简，短号找回移至「全部任务」，待本人复验。详见 [F05～F10](docs/reports/p6/42-human-flow-0c52.md)。

[42 真人流程 #0C52](docs/reports/p6/42-human-flow-0c52.md) 的本地测试版已加入草稿卡跳转受限时的复制入口、舰队本机工具发现和离线试跑缓存恢复提示。检查页可显示当前试跑进度并自动刷新结果，运行中禁用重复试跑。定向自动检查已过，桌面和 Web 真人复验待做。发现工具不代表通过角色认证。

[总架构与实际责任入口](docs/internals/architecture.md#总体架构) · [目标图](docs/internals/baton-target.svg) · [交付流程图](docs/internals/baton-delivery.svg)。目标图中的 Q 是持久化执行意图。Agent 复用启动 Effect，普通检查、重放检查和合并队列长操作通过 v10 数据库的 operations 领取及对账。取消受理后，未确认停写的执行者仍占用资源。

按[决策 0027](docs/decisions/0027-delivery-first.md)优先验证最终交付可信度与用户的人工成本。接续开发只从 [TASK.md](TASK.md) 确认当前阶段与下一步，验收见[任务 41](docs/internals/specs/coordinator-command-center/tasks.md#41-可信交付收口)。

任务 42 在本地集成分支单独推进。[A0 版本基线](docs/reports/p6/42/baseline.md)与 [I1 队列接入记录](docs/reports/p6/42/round-1.md)包含版本和验证边界。I1 引入 v11。队首缺目标、缺提交身份或无法核实时，按条目和代次保留阻塞。Web 从原事项重查或移出，推送回执与本地同步分开核实。仅在隔离库定向回验，旧库迁移专项及 Web、原生端验证待做。v10 旧程序不能打开 v11 库。41 的验收记录保持原版本。

[第二轮接入](docs/reports/p6/42/round-2.md#i2-接入--i21)已将 MCP 回执、macOS 快捷输入、Web 确认卡与启动事务接通。只开放完成类意图。普通链接无授权能力，预填取用和保存均不开工。旧启动接口不能再绕过版本确认。缺少合格的独立组合阻止开工，单纯容量不足可排队。当前只有静态核对，未运行产品回归、真实 MCP 或原生实机验收。

[第三轮接口](docs/reports/p6/42/round-3.md)已定义今天分区、报告版本和按用户保存的视图。集成分支的 Store 现在默认迁移到 v12，旧库先备份，v11 程序不能直接打开升级后的数据库。本次未启动或升级用户库。[I3](docs/reports/p6/42/round-3.md#i3-接入--i31)已接入首页、个人视图、菜单、原版结果通知和报告操作。旧链接、失权、重投、撤回与独立证据的用例已编写。仅静态核对，迁移及操作用例尚未执行。

[第四轮接入](docs/reports/p6/42/round-4.md#i4-接入--i41)将 Web 原事项、单角色复验、手动重试、用户明确选择的一次性接续与派工重查串联。新依赖按原候选单次决定，取消受理和停写确认分列。沿用 v12。已静态核对，重启、跨项目、构建和停写等用例未执行。

[第五轮接入](docs/reports/p6/42/round-5.md#i5-接入--i51)已将本地 Web 的“帮我检查”接到独立只读记录。项目所有者选择两个本地分支并确认固定提交，在私有副本执行已确认的离线检查。正式服务因原生驱动的凭据隔离、输入清除与恢复保障不足，预览即排除模型审查。隔离库最小证明覆盖来源改变、取消、重启、清理与全绿拒写。报告中的问题定位仅用脚本审查验证。Web 只做了静态核对，真实模型未验证。Store 默认升级至 v13，沿用升级前备份，v12 程序不能直接打开 v13 库。未启动或升级用户库。

[第六轮接入](docs/reports/p6/42/round-6.md#i6-接入--i61)支持基于当前 HEAD 逐路径选暂存、工作树或显式未跟踪版本。只在私有副本做离线检查，来源变化要求重选，选区不能转修复。固定提交能核实目标与完整作者链时，可关联失败报告或预览时提供的失败描述，另存修复草稿。用户再次确认后才在独立工作树带入原差异，按原差异加修复的完整范围重新检查、独立审查，排除原作者及同族。隔离库验证使用真实 Git 和脚本执行者，尚未验证浏览器及真实模型。

[第七轮接入](docs/reports/p6/42/round-7.md#i7-接入--i72)的首次目标流程仅保留历史记录恢复。F15 已移除添加项目和空项目首页的首次目标引导。沿用 v13。[首次回归](docs/reports/p6/42-verification/v-i7.2.md)有失败。[T 定向复测](docs/reports/p6/42-verification/t-i7.3.md)核实首次选库在 375 px 下不再横向溢出，验收报告可区分所需等级、实际独立性与缺失的文件定位。原失败项已分批复测，实机与真人效果未验证。

[对话草稿卡](docs/reports/p6/42-chat-card.md)作为屏 01 的独立增量，支持项目级 MCP 用户读取当前版本的标题和验收条件。2026-12-15 在 42 控制台接通 Baton 后，Codex 桌面 26.1209.41427 的新聊天按自然语言请求自动查询状态并读取卡片，用户确认可在原处展开和勾选。Web 打开同版草稿，勾选不授权启动。原聊天仍使用旧连接，新卡的勾选状态回传尚未核实。

2026-12-12 [本机诊断](docs/reports/p6/delivery-baseline-20261212.json)发现四类缺口。[41.1 合并与推送](docs/reports/p6/merge-delivery-20261212.md)已通过新候选重验、冲突独立复审、推送范围核对和中断对账的 17 项入口验收，默认回归通过。本机隔离仓库已验证 SSH 签名、钩子、裸仓库推送和检出分支保护。OpenPGP 未运行。历史验收只覆盖各自版本和实测路径。

2026-12-12 [41.2 调度与恢复](docs/reports/p6/routing-20261212.md)已通过本地入口验收。无合格角色、独立性不足或额度受限时保留候选与检查，进入 `WAITING_INPUT` 并给出唯一派工待办。项目、槽位、工作区和范围暂时受阻时排队，释放后自动继续。派工与决定、尝试、执行权同事务，重复请求和迟到回执不会重复启动。Chrome 验证同一任务从待办到舰队、重试和完成。默认回归中 41.1 为 17/17、41.2 入口为 11/11。服务端与 Chrome 初次 564/571，更新旧状态断言后定向 7/7，Vitest 补跑 154/154。[本机证据](docs/reports/p6/routing-20261212.json)使用模拟执行者，未验证真实模型或生产交付。当时仍有慢检查期间请求延迟的反例。

2026-12-12 [41.3 响应与恢复](docs/reports/p6/execution-20261212.md)通过本机验收。检查释放前，健康、任务、待办、取消均已响应，另一项目启动一次，取消也已持久化。普通检查、合并重放、钩子、签名、推送和本地同步从原操作对账。三类执行者的三个重启窗口共 27 项通过，另用 SIGKILL 验证检查与 Git 控制进程中断后各保留一条操作。[运行证据](docs/reports/p6/execution-20261212.json)区分模拟执行者、本机进程、SSH 与本地裸库。`npm run check` 通过，`npm test` 服务端和 Chrome 初次 593/604。修复后 11 项失败与新增用例定向 12/12，修订相关 9/9，占用保护相关 8/8，Vitest 补跑 154/154。未重复全量。 未测外部模型、OpenPGP 和生产远端。

[第二轮整合](docs/reports/p6/round-2-integration-20261212.md)已接入 Web 角色证据、待办定位及执行状态。队列按服务端授权提供移出或请求取消，分别展示停写确认、推送结果与本地同步。已做定向验证。

2026-12-13 [41.4 用户决策](docs/reports/p6/user-decisions-20261213.md)已接入角色依赖失效与复验原因、同事项返回、入队与返工独立授权。菜单栏与 Web 使用同一待办，过期通知不转向新请求。提交时复核用户、渠道、项目、候选、契约与报告版本。活动合并未停写时不可退回修复。

[第三轮整合](docs/reports/p6/round-3-integration-20261213.md)收录了[原版](docs/reports/p6/decision-browser-20261212.md)与[改版](docs/reports/p6/decision-report-review-20261213.md)的隔离浏览器用例和计时材料。两版分别有 9 项和 4 项自动化通过记录。原生菜单与 Web 回到同一阻塞的路径经本机程序触发验证，系统通知横幅未手测。原版 3 次真人选择有 1 次误判。按用户意愿暂不计时，改版 41.4.6 与 P6-11 未验证，41.4 未签收。

[41.5 日常效果核对](docs/reports/p6/user-impact-20261213.md)已确定[入组、配对与随访方法](docs/reports/p6/sampling-v1/README.md)，复用[72 列空表](docs/reports/p6/sampling-template-20261212.csv)。真实任务入组 **0/30**，无实际人工成本和质量结论。合成复算、41.4 计时与真实组分别留存。知识对照 `memoryAB` 按任务 ID 去重，跨组重复拒绝比较。历史两组各 2 个样本，不足以证明收益。P5-02/03 与 41.5 均未签收。

## 已实现并验收

范围均限本机 macOS 15.8.1、Node 24.15、固定版本 Claude Code 2.1.90、Codex 0.160.0、DSH 0.2.1-rc.5。

| 阶段 | 状态 | 内容 | 证据 |
| --- | --- | --- | --- |
| P0 | PASS（2026-11-01） | 三工具真实修改、检查、恢复与取消；能力矩阵 | [报告](docs/reports/p0/report.md) |
| P1 | PASS（2026-11-02，模拟 driver 范围） | SQLite 事实库、Task/Attempt/Event、输入投递、Effects/Outbox、模拟 driver、CLI | [报告](docs/reports/p1/report.md) |
| P2 | PASS（2026-11-02） | 原生适配器、Registry、worktree、候选、交接包、项目知识 | [报告](docs/reports/p2/report.md) |
| P3 | PASS（2026-11-03） | 独立审查、有限修复、版本门禁、经验验证 | [报告](docs/reports/p3/report.md) |
| P4 | PASS（2026-11-03） | Web/CLI/MCP 统一入口、消息归属、记忆管理；74 项自动测试 | [报告](docs/reports/p4/report.md) |

舰队认证已区分探测受阻与报告校验失败，并保留同次探测的阶段证据。舰队分别显示开发、独立审查的认证状态和 QA 撰写者的派单资格。添加 ACP Agent 时可单选 QA 撰写者或与其他角色一起认证。「认证 QA 撰写者」用独立角色 HOME 和普通 QA 执行入口实测指定测试文件写入及两处越界拒写。Codex QA 用任务测试路径生成原生权限，认证、普通 AUTHOR_TESTS 和同一线程恢复共用该权限。Codex 0.172.0 已用真实沙箱和本地脚本化模型响应验证。Claude QA 复用普通 Claude 回合的供应商配置，支持通过 Magpie 在空 QA HOME 中认证。会话明确要求角色登录时才显示 QA 目录；「重试 QA 撰写者」只启动 QA 会话。指纹变化时列出每个角色的待重测能力，单角色重试由服务端核对资格。Antigravity 创建开发会话时若要求角色 HOME 授权，舰队显示对应目录的登录命令和「重试开发」入口。重认证会重新解析启动命令、读取当前版本，并在发布通过证据前复核。探测中身份变化会保留阶段证据、阻止普通任务派单。隔离验收覆盖舰队按钮、原生 worker、刷新后的原因及普通任务审查门禁。[认证归因回归](docs/reports/p6/fleet-certification-20261211.md)

## Web 首页

“今天”指令框的加号用于手工填写契约，右侧提供导入讨论、听写和提交目标。麦克风只在浏览器支持本机识别时启动，识别后由用户提交。[听写测试](apps/web/src/DictationButton.test.tsx) 使用模拟识别器。铃铛用蓝点标记待办，悬停提示与读屏名称保留数量。Baton 使用无腮红的品牌方块形象。创建草稿时轻跳，双眼短暂变为对勾，确认启动后再显示彩屑和任务飞入。切换到后台或开启减少动态效果会停止示例轮播和表情反馈。[动效测试](apps/web/src/BatonMotion.test.tsx)

桌面侧栏可收起和展开，提供今天、合并队列、全部任务、Agent 舰队和设置五个入口，侧栏顶部可切换项目。小于 1024px 时从顶栏菜单打开左侧导航抽屉。正常连接时顶栏省去后台状态和本地模式标签。首页牌堆与铃铛共用 `needs_you_list` 的全部分页结果；牌堆按当前项目筛选，铃铛按账号权限汇总。旧的 Agent、待办与汇报书签兼容。[P2 验收](docs/reports/p6/home-navigation-20261211.md)

触屏上按钮与导航项的点击区至少高 44px。窄屏可完整查看五步和六步任务进度。策略确认抽屉关闭后焦点回到打开它的按钮，导入讨论、设置和汇报证据标签支持方向键、Home 和 End。导入讨论仅在剪贴板写入成功后显示“已复制提示语”，失败时保留原文供手动复制。[Chrome 交互测试](apps/server/tests/unit/web-e2e.test.ts)与[复制反馈测试](apps/web/src/ImportDiscussionDialog.test.tsx)覆盖这些交互。

任务汇报在首屏突出结果、下一步和当前需要人工核对的内容，概览展示逐项验收与三道门禁。边界与防作弊、语义与契约、沙箱测试可独立展开。按候选回执区分失败、豁免、已接受的失败、跳过和缺证。验收行为可追到已记录的文件行号，无定位时明确提示。项目累计统计默认收起。偏差默认展开，选择“查看证据”会切换到证据页签并定位相应记录。合并资格仍由服务端判定。[汇报交互测试](apps/web/src/DeliveryViews.test.tsx)

流水线只在任务运行且没有待处理问题时显示旋环和流动连线。忙碌的 Agent 和执行中的合并队首显示流光，合并进度按阶段显示。通知和首页列表按事项标识提示新增项，选择“稍后”只调整当前牌堆顺序。系统开启减少动态效果时停止循环。[Chrome 动效测试](apps/server/tests/unit/web-e2e.test.ts)与[牌堆交互测试](apps/web/src/App.test.tsx)覆盖这些行为。

全部任务页默认收起近 30 天的项目统计，可切换到近 7 或 90 天，下载当前区间的 CSV。全局设置通过 `retention_get` 读取 SQLite 中的保留期限；策略页显示生产宿主盲测的禁用状态与沙箱认证情况。[真实 Chrome 回归](apps/server/tests/unit/web-e2e.test.ts)覆盖刷新后读回备份天数和下载所选区间的 CSV。

日常 CLI（2026-11-21，决策 0015，模拟测试 `apps/server/tests/unit/service.test.ts`、`apps/server/tests/unit/baton-cli.test.ts`）：`baton`/`open` 启动或连接后台服务并用一次性链接打开 Web；`start`、`status`、`stop`、`logs`、`doctor`、`serve` 已实现。停止在有活动执行时默认拒绝，`--cancel-running` 进入 draining，确认停写后才关闭；无法确认时保持 draining。已在本机 Chrome 验证一次性链接登录，用 PTY 挂断验证后台进程存活。真实 harness 执行中的取消停止仍待演练。见 [31.5 报告](docs/reports/p6/cli-live.md)。TUI 暂缓。

v2「今天」已接入 P4 本地服务，并于 2026-11-21 迁移为 React（`apps/web/`，决策 0016）：像素对比 9 张截图中 6 张一致、3 张差异在渲染噪声范围内；52 项组件测试、12 项真实 Chrome 端到端（含 SSE 实时更新、提交流程、CSP 零违规）通过。其余页面（旧工作台 `/workspace`）仍是原生 JS。首页按当前项目展示未结束任务、待答问题、草稿和等待处理事项，订阅项目事件更新。任务目标、修改范围和验收条件由用户确认后提交。原工作台保留详情、消息与记忆入口。跨项目待办汇总与人工介入统计见后续阶段。

首页的手工入口直接展开草稿契约卡。用户可保存字段、停止自动整理、丢弃草稿或确认推断答复。运行页支持暂停、复制人工接管命令，以及在契约修订预览中编辑和删除已有验收条件。停写超时后可重试或取消修订。[交互验收](docs/reports/p6/draft-running-controls-20261211.md)

首页目标、粘贴讨论、MCP 推送与草稿内消息已接入后台只读调查。2026-12-11 在隔离服务状态中，从普通草稿 RPC 验证 Claude Code 2.1.332 读取仓库文件并返回范围与验收条件，任务保持 DRAFT；Codex 0.172.0 未取得协调者资格。[23.11 探测与入口验收](docs/reports/p6/draft-investigations-20261211.md)

## 本机运行实例（2026-11-21）
`.baton`（Baton 仓库根目录，被 Git 忽略）注册项目 Libitu（`/Users/river/Documents/Libitu`，开发 codex、审查 claude，必需检查为 `apps/extension` 的 124 项 `node --test`，不依赖安装包）。
同日用 `npm run live:certify` 重新认证（证据 `work/p0/certify-2026-11-21T08-52-16-072Z/acceptance.json`，被 Git 忽略）：Codex 0.169.0（模型 gpt-6-astra）、Claude Code 2.1.90（经用户配置路由到 deepseek-v4-pro）、DSH 0.2.1-rc.5（deepseek-v4-flash）开发角色通过；Claude 对 Codex 候选的只读审查通过，取得审查角色。独立性只按 harness 区分，Claude 与 DSH 实际为同一供应商的模型。Libitu 上尚未运行任何真实任务；浏览器打开只做了 HTTP 冒烟检查。

## 部分完成

P7a 菜单栏已接入 HTTP 状态与 SSE 订阅。`baton start/status/stop` 通过发现文件识别 CLI 或 LaunchAgent 托管的实例，macOS CI 已配置 Swift 专项测试。33.8 的真实自愈、登录自启及菜单栏活动执行停写演练仍待执行。见[本机 launchd 与 CLI 互认记录](docs/reports/p7/cli-managed-service.md)。

P5 试运行（2026-11-11）未达到出口条件，详见 [P5 报告](docs/reports/p5/report.md)：

- 已验证：dsh 开发 → claude 审查的真实闭环、协调者冷启动恢复、知识注入生效、删除与重启持久化。
- 未达成：Codex 样本受账号额度阻塞；Claude 开发的任务因只有 Claude 一个已认证审查者而停在 WAITING_INPUT；
  A/B 样本量不足，不宣称记忆收益。
- 主要问题：首轮审查约 83% 输出无效；额度失败期间产生约 1100 条重复 unknown 事件。

P5 收尾（2026-11-21，tasks.md 任务 1～9 implemented，模拟测试通过：Node 206 项、Web 52 项、P0 Python 17 项；
2026-11-21 真实运行：17 个隔离任务 16 DONE，DSH 获审查角色，P5-05 通过；P5-01 缺跨 harness 恢复样本，P5 出口未通过。2026-11-22 起 P5 出口改为 P5-01、P5-04、P5-05 与候选冻结修复，P5-02、P5-03 移到 P6 出口（决策 0019），见 [P5 报告](docs/reports/p5/report.md)）：
- 能力观测只追加（`capability_observations`），角色按最新 verified+pass 且版本与指纹一致判定；版本或指纹变化写 `capability.pending`。
- 审查契约：AC-n 短 ID、绑定回显、单一 JSON 对象抽取、全部字段错误；格式纠正最多 2 次，优先同一审查会话，原会话不可用时回退到同一 Integration 的新会话，与基础设施重试分开；用尽后 WAITING_INPUT。审查者选择排除作者 harness；审查期间快照或分支变化使审查无效并追加 `readonly: fail`。审查角色需要连续 3 次首轮有效的探测。
- 指标：Clopper-Pearson 区间，首轮契约有效率按 n≥17 与下限 80% 判定；纠正成功率、采纳率与同源统计只报告。
- 门禁 `evaluateGate` 覆盖候选、检查、审查、Finding、人工验收、待答、写入者、未消费输入、停写与已清除证据，拒绝时写 `gate.rejected`，输入变化时最多重评 3 次。
- 对账期间重复的 unknown 只累加计数；quota/auth 失败在停写确认后改派并带结构化交接头，120 秒未确认则 WAITING_INPUT。
- 人工介入事件与终态度量、`stats_export`；知识状态 proposed/active/invalid/expired/retired/deleted、凭据拒绝、分类保留清理、项目清除、墓碑恢复与离线迁移回滚。P5-04 于 2026-11-23 在目录重组后的代码上通过[本地演练](docs/reports/p5/retention-drill-2026-11-23.json)。
- `packages/harness/runtime/worker.py` 已改，所有 Integration 指纹变化。隔离状态 `work/p0/p5-live/state` 已重新认证；本机 `.baton`（Libitu）已于同日重新认证：三者开发角色、Claude 与 DSH 审查角色通过（证据 `work/p0/p5-live/certify-baton.log`，被 Git 忽略）。
- 11.3 候选冻结过滤七类未跟踪工具缓存，候选的 `excluded_generated` 记录本次额外排除的路径，可在任务详情的详细证据中查看。隔离仓库回归覆盖 Python 实际生成的字节码和已跟踪缓存（`apps/server/tests/unit/workspace-handoff.test.ts`）。

## 目录重组后的认证状态与步骤 0 收尾（2026-12-02）

仓库改为 npm workspaces（决策 0017）并完成 `packages/harness/runtime/worker.py` 多审查者扩展（Codex `codex-native-read-only` 金丝雀与 ACP `acp-macos-write-deny` 金丝雀）后，已在最新指纹下完成实测认证与步骤 0 全部收尾（见 [P5 报告](docs/reports/p5/report.md) 与 [31.5 报告](docs/reports/p6/cli-live.md)）：
- 隔离状态 `work/p0/p5-live/state`：**Codex `0.172.0`**（`gpt-6.2-astra`）、**Claude Code `2.1.332`**（`codex/gpt-6.2-astra[1m]`）、**Antigravity `1.5.22`**（ACP，`gemini-4-neon-high`）三者开发与只读审查角色（均连续 3/3 首轮有效）全部通过；**DSH `0.2.1-rc.5`** 因上游 `-32603`（`infra`）未通过。
- 本机 `.baton`：**Codex `0.172.0`** 与 **Antigravity `1.5.22`** 开发与只读审查角色全部通过（已具备跨模型族 `L3` 异构审查池）；**Claude `2.1.332`** 开发通过，审查探测因当时上游本地代理 `ECONNREFUSED` 未通过；**DSH `0.2.1-rc.5`** 上游 `-32603` 未通过。
- **P5-01 跨 harness 故障恢复（PASS）**：真实 Claude `auth` 失败停写确认 → `task.reassigned` 自动改派 Antigravity 完成开发与检查 → Codex 独立 L3 首轮审查 `pass` → `DONE`。
- **31.5 运维 CLI 受控停止真实演练（PASS）**：真实 Codex 活动执行下 `baton stop` 拒停（exit 1），`baton stop --cancel-running` 进入 draining、确认停写（`cleanup.quiescent: true`）并零残留关闭。

普通独立审查已接入 Claude 和 Codex 的原生 JSON Schema 输出。派单时按审查者当前版本和环境指纹核对最新的 `structured_output` 观测；通过时启用，缺少有效观测或使用 ACP 时沿用提示词。两条路径都经服务端回执校验和纠正流程。worker 与适配器指纹已变化，现有实例需重新认证角色并重跑结构化输出探测。[P5 验证记录](docs/reports/p5/report.md#普通独立审查的原生结构化输出)

## 已知缺口（已有设计，未实现）

- DSH `0.2.1-rc.5` 当前受上游 `-32603` 阻塞，本机 `.baton` 的 Claude 审查待上游代理恢复后补跑。
- Step 3（P6.2 + v0.8 契约地基，2026-12-02 已实现并通过自动测试：Node v24.15.0 服务端 327/327、Web Vitest 64/64、Chrome 端到端 12/12）：已落地 v7 迁移与 `ContractV08`/`PolicySnapshot`/`GateCheckResult`/`TamperEvent`/`coordinator_sessions` 数据模型、全局 `~/.baton` 与仓库 `.baton/policy.json` 分离、`requireHighRisk` 业务高风险收窄至仅接受 `identity=user` + `channel=command_center`（保留 `/stop`、`/exchange` 给 CLI/菜单栏）、MCP 网关更新与 `baton_propose_task`、契约构建与开发模型选择、启动后先停写再应用的契约修订（`Core.revise` 旧顺序缺口已修复）、只读协调者起草与草稿讨论、本机会话拉取、Web 草稿形成页（含 v0.8 风险级别/不变量确认/AC 验证绑定/接口签名）与顶部策略变更横幅/Diff 确认抽屉。23.11 当前版本实测见[专项报告](docs/reports/p6/draft-investigations-20261211.md)。**未验证真实项**：23.16 本机会话格式实测、R6.15/R6.17 真实 harness 模型覆写探测均未运行。
- Step 4 Batch 4A + 4B（v0.8 M-A / M-B 核心门禁、离线验签与 P6.3 路由/调度/范围/Mission，2026-12-03 已完成实现、Workflow/`Core.finish`/`App.tick`/`applyRevision` 端到端接线并通过自动测试：Node v24.15.0 服务端 356/356、Web Vitest 64/64、Harness 18/18）：已落地 `apps/server/src/gate/`（Gate 1/2/3 防雷引擎、失败分流、篡改恢复、hunk 绑定 Waiver 与 `waiver_issue`）、审查独立性 L0～L3 与 4 条红线 `file:line` 校验、二修换人与三不过熔断三出口（`circuit_break_extend/handoff/abandon`）、`base` `.baton/policy.json` 信任根、`collectGateFacts`/`evaluateGate` 验收追溯矩阵与 SHA-256 证据链、`apps/server/src/git/trailers.ts` 及无守护进程离线命令 `baton verify <commit>`、`domain/scope.ts` + `Workspaces.freeze` 越界检测与 `scope_violation_reject`、`routeFull` 与 `errors.py` `invalid_model` 分类、跨项目 `Scheduler` 与顺序 `Mission`（`mission_create`）。
- Step 4 Batch 4C（tasks 20、21.1～21.17、36.3、25.1～25.6，2026-12-03 已实现并通过自动化测试；21.18 与 25.7 的后续实测见[41.1 报告](docs/reports/p6/merge-delivery-20261212.md)）：已落地 `apps/server/src/git/`（程序 `commit-tree`、Conventional Commits 消息与往返编辑、`pre-commit`/`commit-msg` 钩子与 `message_wait`、`gpg-nopin.sh` 无提示签名、只快进推送）、`workflow/merge.ts`（只读预演、幂等入队、`checkedOutGate`、6 个 v0.8 Trailer 与 `baton verify` 联调、Mission 解锁、单独分支重定向、机械 revert）、`workspace/checkpoints.ts`（回合检查点、差异与可撤销回滚）及对应 RPC。
- Step 4 Batch 4D（tasks 26.1～26.10、29.3～29.5、29.8、37.3 及 37.4 进行中/汇报/合并队列部分，2026-12-03 已实现并通过自动化测试）：已落地 `workflow/report.ts`（纯函数汇报卡 L0～L3 与 v0.8 追溯/红线/Trailer）、`server/notify.ts`（Notifier、默认通知矩阵、30s unknown、发送前抑制）、`server/task-list.ts`（只读 FTS5 trigram + LIKE 分页任务列表与 `Core.change` `statusChangedAt`）、`store/retention.ts` 动态保留提示 `retentionNotice`，以及 Web 指挥台 `RunningView`、`CircuitBreakWaiverView`、`ReportView`、`MergeQueueView`、`AllTasksView` 与 `Console.tsx` 壳层接入（`apps/web` Vitest 88/88 通过）。
- Step 5（P7b 系统通知：tasks 34.1～34.2，2026-12-04 已实现并通过自动化测试：Node v24.15.0 服务端 + Chrome 端到端 397/397、Web Vitest 103/103、Swift `swift test` 11/11，以及 `work/p7/macos/Baton.app` 发布构建与 `codesign --verify --deep --strict` 校验）：已落地服务端 `GET /menubar/status`（ETag/304）、`GET /events?scope=service`（`service.status` 与 `notice.deliver`）、`POST /notices/:id/receipt`、通知正文脱敏与 30s 超时 `unknown`、`POST /exchange` 深链参数与 `/open` 跨项目切换重定向，以及 macOS 外壳 `UNUserNotificationCenter` 投递、回执回报、点击直达和“系统通知未开启 · 打开系统设置”提示。**未验证真实项**：34.3 本机桌面真实系统通知弹窗、点击直达、权限拒绝及未签名构建限制演练尚未运行。
- P6.4 的 ACP 接入后端（6A，17.1～17.5）已实现。指挥台 RPC 支持添加、重试和移除，角色派单使用当前指纹下的认证结果。17.6 真实 ACP 探测已于 2026-12-06 在 `work/p0/` 采集：`agy acp`（CLI `1.5.23` / Server `1.5.25`）默认握手通过，但 6A `certifyAcp` 角色认证为 `未运行`；DSH `0.2.1-rc.5` 默认 `envNames: []` 因 Seatbelt 拒绝写入 `~/.dsh/profiles/acp/cordis.yml` 握手超时，显式隔离 `DSH_HOME` 后握手通过，角色认证因上游 `-32603` 与 Seatbelt 写入限制记为 `blocked`（见 [acp-live](docs/reports/p6/acp-live.md)）。
- 仓库选择与校验后端（6B，22.1、22.7～22.15）与四步导入向导界面（6E，29.9）已实现并通过自动与 Chrome E2E 测试（`OnboardingWizard.test.tsx`、`web-e2e.test.ts`）。22.17 已落地 `packages/harness/lab/picker_probe.py` 并运行 `--tcc-check`（当前终端上下文 `~/Documents`、`~/Desktop` 均已授权 `ok`），终端与 launchd 交互式选择框置前及首次 TCC 弹窗/拒绝 `EPERM`/`EACCES` 记为 `未运行`（见 [picker-tcc-live](docs/reports/p6/picker-tcc-live.md)）。
- 6C 导入后端支持恢复向导步骤、查询后台作业和重放确认。项目确认后先构建选定的依赖缓存，再试跑候选检查，仅将通过项编入首版必需检查集合。已识别的提交规则与用户选择导入的待验证知识分别保存。自动化用例覆盖临时 Git 仓库、模拟构建与认证，以及 SQLite 重启恢复。
- 6D Agent 舰队页（29.6、37.4）与 6F 设置联调及示例测试（29.7、29.11、37.2）已实现并通过全量自动与 Chrome 端到端测试（2026-12-06：`npm run build`、`npm run check`、`test:server` 445/445 含 `p6-web.test.ts` 7/7 与 `web-e2e.test.ts` 15/15 零 CSP 违规、`test:web` 112/112）：`SettingsView` 已打通真实 `wizard_get` 签名/推送/pre-push 状态与 `git_settings_set`、`wizard_knowledge_options` 规则列表、`project_remove_preview`/`project_remove` 与 `credential_reset`，Chrome E2E 已验证新导入项目的检查页与「策略与盲测」前置门禁。真实环境剩余未通过/未运行项见 [P6 报告](docs/reports/p6/report.md) 与 [证据索引](docs/reports/p6/evidence.json)。
- Step 7（v0.8 M-C：tasks 39.2～39.4 已实现并自动化测试验证，39.1 真实 P0 阻塞/受限，2026-12-06）：已落地 `packages/harness/sandbox.py`（Darwin Seatbelt 开发者文件沙箱与 `qa_write_scope` 边界，修改 `adapters.py`/`runtime/worker.py` 引发指纹变更，30/30 `npm run test:harness` 通过）、`apps/server/src/gate/red-test.ts` 与 `apps/server/src/workflow/author-tests.ts`（高危 `AUTHOR_TESTS` 编排、`interfaceSignatures` 前置、`qa_write_scope` 路由、断言级初始必红校验、`acceptanceTestPaths` 只读锁定与 `spec_version` 递增失效）、`apps/server/src/checks/blind.ts` 与 `gate/gate3.ts`（仓库外宿主盲测存储与 SHA-256 校验、Gate 3 注入与类别级脱敏、未认证沙箱硬门禁及服务端 RPC）以及 `apps/server/tests/unit/prop-v08-mc.test.ts`（Property 122、123 通过；`npm run check` 通过、`npm run test:web` 112/112、`test:server` 435/436，唯一失败为既有未提交 Step 6 `web-e2e.test.ts` 的 `settings` 用例超时）。**2026-12-06 首轮 P0 状态（当时 39.1 未通过）**：`work/p0/` 串行实测中 `claude`/`agy` Seatbelt 金丝雀通过但真实推理受代理/认证阻塞（`blocked`），`codex`/`dsh` 因嵌套 Seatbelt `rc=71` 失败关闭（`unsupported`），详见 [mc-sandbox-certification](docs/reports/p0/mc-sandbox-certification.md)；盲测在真实 P0 认证通过前保持禁用。
- 2026-12-10 复测 39.1：Claude 开发者与 agy 1.5.28 QA 在独立 HOME 下分别通过文件边界实测。agy QA 原生授权后已验证真实验收断言先红后绿、本地 MCP 调用和活动编辑取消；39.1 配对实测已收口。agy 原生终端无已确认受支持的无 PTY 模式，活动 shell 取消在当前 QA Seatbelt 配置下为 `unsupported`。盲测保持禁用。见[逐项实测](docs/reports/p0/mc-sandbox-certification.md)。
- 2026-12-11，39.1 已接入 agy 的正常 QA、开发和修复派单。指挥台启动与取消、独立 HOME、角色文件边界、专属 PTY 和取消后 16 秒停写已在 P0 隔离状态下实测；`sandbox.py` 已纳入 Integration 指纹，旧认证失效。生产能力未登记，盲测保持禁用。见[正常入口实测](docs/reports/p0/mc-sandbox-certification.md)。
- Step 8（v0.8 M-D：task 40.1 已实现并测试通过，task 40.2 脚本化 CP 评测已完成、真实 Agent 对抗生成未运行，延后池评估已落盘，2026-12-06）：已落地默认关闭的 `apps/server/src/gate/plugins.ts`（`snapshot_replay` 与 `sql_explain` 插件、`policy-loader.ts` 解析与 `gate2.ts` 接入、`gate-plugins.test.ts` 8/8 通过）、9 类植入缺陷与良性 diff 评测集（`md-eval-corpus.ts`、`md-eval.test.ts` 1/1 通过，脚本化拦截 45/45 CP 95% CI `[92.13%, 100.00%]`、良性误报 0/36 CP 95% CI `[0.00%, 9.74%]`，详见 [M-D 评测报告](docs/reports/v08-md/report.md)；真实 Agent 对抗生成未运行）及 [延后池评估报告](docs/reports/v08-md/deferrals-assessment.md)。验证：`npm run check` 通过、`test:web` 112/112、`test:server` 444/445（唯一失败为既有未提交 Step 6 `web-e2e.test.js` `settings` 场景超时，与 M-D 无关）。
- 首批范围瘦身（2026-12-07，决策 [0025](docs/decisions/0025-scope-trim-batch1.md)，`npm run check`、`npm test`（含 Chrome E2E 与 Web Vitest 115/115）、`npm run test:harness` 30/30 全绿通过）：已从代码与 UI 正式移出讨论会话（R30）预留、Telegram 通知与回调渠道、本机会话文件解析（`draft_session_list` / `draft_session_read` 与 `workflow/sessions.ts`）、旧工作台 `/workspace` 残余以及内置 DSH 支持（含 `packages/harness/tools/`），通用 ACP 协议分支直接归口到 `acp`。本次改动涉及 `packages/harness/adapters.py` 与 `runtime/worker.py`，触发全局 Integration 指纹变化，本机真实 Agent（Codex / Claude / Antigravity）需重新运行 `npm run live:certify` 认证。

## 风险与豁免（2026-12-11）

本地任务以开发前的 base 和冻结树计算风险，保留任务历次最高档。高危候选须双独立审查与人工确认。指挥台签发的 Waiver 绑定具体候选和契约，最长有效 24 小时。完成事件保存实际采用的决定，`stats_export.waiverUsage` 同时报告使用数、可核对的 DONE 分母及历史未知数。[第 2 项验收](docs/reports/p6/risk-waiver-20261211.md)

## 验收证据质量（2026-12-11）

行为变化的测试型 AC 需要同一具名测试的基线断言失败与候选通过回执。兼容性 AC 在保证度卡中标注基线同绿。高危候选额外复跑并记录支持的改动行变异，结果不一致、变异存活或执行无法判定时等待核查。[第 3 项验收与适用范围](docs/reports/p6/acceptance-quality-20261211.md)

本地 Gate 1 从冻结树提取 hunk，核查兼容性变更与依赖证据。DONE 保证度卡列出每处改动对应的 AC 或授权维护项。合并队列扫描提交说明。[第 4 项验收与适用范围](docs/reports/p6/change-attribution-20261211.md)

v0.8.5 在 Gate 1 限制冻结 diff 规模，在高风险签收时复核两份回执的运行时模型族。指挥台接口提供按项目的升级影响清单、所有者复评与每个任务的历史追加记录。[真实审查者、样本数与历史复评](docs/reports/p6/review-calibration-20261211.md)

## 保证度与交付后观测（2026-12-11）

本地指挥台按最终检查回执展示已接受失败基线和执行平台，列出 Waiver、经人工裁定的误拦和审查漏检的分母。全绿候选在签收事务中抽样，抽中后进入“需要你”。本地接收端按项目水位发现缺号和心跳过期，支持补投，并将同一原交付关联到一个修复草稿。[第 6 项验收及生产阻塞](docs/reports/p6/delivery-closure-20261211.md)

GitHub 专用演练仓库已验证 1 笔 Baton 队列合并与托管 CI 失败的 SHA 归因。真实停转发后，Chrome 显示心跳超时和缺号；补投恢复，重复投递共生成 1 个修复草稿。演练库与生产指标隔离。[GitHub 演练回执](docs/reports/p6/delivery-closure-github-20261211.json)

另一笔正常合并已通过 GitHub 原生 webhook 自动送达。签名接收器按仓库及合并 SHA 归因，GitHub 首投、重投和接收器重启后的再次投递只关联同一修复草稿。报告可确认致因文件并对后续同项目同路径候选升档。[原生 webhook 验收](docs/reports/p6/delivery-closure-webhook-20261211.json)

## Gate 3 签收证据（2026-12-10）

从指挥台启动任务后，绑定验收测试的 AC 需要当前候选的必需检查报告命中指定标签；契约中的每个盲测需要与候选树、契约版本、检查集合及盲测内容哈希相符的通过记录。缺证据时，流程在审查前等待，指挥台显示 AC 与标签或盲测 ID，签收事务再次核对。适配 Node TAP、新生成的 JUnit XML，以及确认命令输出的 Gate 3 结构化 JSON。历史记录保留；仅凭旧版普通检查的通过记录无法确认某个 AC 已执行。

[正常入口回归](apps/server/tests/unit/gate3-delivery.test.ts)使用隔离 Git 仓库、真实本机断网检查和模拟 Agent，覆盖两种阻断及恢复宿主定义后重新执行盲测。真实 harness 的盲测认证状态见 [39.1 实测报告](docs/reports/p0/mc-sandbox-certification.md)。

## v0.8 原八步进度（历史）

v0.8 规格与开发步骤已于 2026-12-02 完成重整（[requirements](docs/internals/specs/coordinator-command-center/requirements.md) R1～R35、[design](docs/internals/specs/coordinator-command-center/design.md) 第 1～26 节与 Property 1～123、[tasks](docs/internals/specs/coordinator-command-center/tasks.md) 任务 1～40，决策 [0022](docs/decisions/0022-cli-ops-and-verify-only.md)～[0024](docs/decisions/0024-v08-scope-focus-and-deferrals.md)）：
- P6.1（Wave 1：任务 12～16、29.1）已完成实现、全量测试与 macOS 15.8.1 断网沙箱及依赖缓存实测；出口条目 P6-14、P6-30、P6-34、P6-35 通过，详见 [P6.1 报告](docs/reports/p6/report.md) 与 [证据索引](docs/reports/p6/evidence.json)。
- Step 3（P6.2 + v0.8 契约地基：任务 35.1、18、23 非真实探测项、28.2～28.3、28.7、29.2、37.1、37.4 草稿部分）已完成实现与自动测试验证（Node v24.15.0 服务端 327/327、Web Vitest 64/64）；23.11 的 Codex 资格仍待验证；23.16 与 R6.15/R6.17 待后续在 `work/p0` 隔离仓库实测。
- Step 4（Batch 4A～4D：tasks 19、20、21.1～21.17、25.1～25.6、26、29.3～29.5、29.8、35、36、37.3 及 37.4 进行中/汇报/合并队列部分）已完成实现与自动化测试验证（21.18 已实测 SSH 与 pre-push，OpenPGP 未运行，25.7 已核对忽略文件覆盖反例与回滚拦截）；Step 5（P7b：tasks 34.1～34.2）已完成实现、全量自动测试与 `Baton.app` 构建签名校验（34.3 本机桌面交互演练未运行）；Step 6（P6.4 6A～6F：tasks 17.1～17.5、22.1～22.16、29.6、29.7、29.9、29.11、37.2、37.4）已完成实现与全量自动化/Chrome E2E 验证（`test:server` 445/445、`test:web` 112/112；17.6 DSH 角色认证 `blocked` / `agy` 角色认证 `未运行`，22.17 桌面交互选择框置前与首次 TCC 拒绝 `未运行`）；Step 7（v0.8 M-C：tasks 39.2～39.4）已完成实现与自动化验证（39.1 已收口，agy QA、开发、修复的专属 PTY 与取消停写已从正常入口实测，生产能力未登记，盲测保持禁用）；Step 8（v0.8 M-D：task 40.1 与 40.2 脚本化 CP 评测）已完成实现与自动化验证（真实 Agent 对抗生成未运行，三项延后特性维持 `deferred`）。
- 范围收敛：取消业务 CLI 子命令（0022）；正式移出讨论会话（R30）、Telegram 通知/答复、本机会话文件解析、旧工作台残余与内置 DSH 支持（0025）；方案拆任务组（R27）保持延后（0024）。
- 原开发顺序（现行顺序详见 [roadmap](docs/internals/roadmap.md) 与 [TASK](TASK.md)）：**步骤 0（P5 收尾 + 补齐 Codex 与 Antigravity 只读审查认证）→ P7a（菜单栏常驻）→ P6.2（契约形成 + v0.8 数据模型）→ P6.3 + M-A/M-B（并行交付 + 防雷门禁 + 策略信任根 + `baton verify`）→ P7b（系统通知）→ P6.4（上手、Agent 舰队与策略设置）→ M-C（沙箱认证后启用先红与盲测）→ M-D（可选插件与评测集）**。

## 边界

Baton 不防御以用户权限运行的恶意代码。各 harness 自行管理登录，Baton 不存储模型 API key。
不自动合并到远程、不强制推送、不跳过 git 钩子。

DONE 汇报卡按最终候选与契约逐项列出 AC 的执行回执、审查、人工确认或证据缺失，并显示未运行检查与实际使用的 Waiver。项目累计与区间统计可接收合并后 CI 失败、撤销、紧急修复信号。[本地观测入口](README.md#记录合并后的交付结果)
