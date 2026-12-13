# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/zh-CN/)。尚未发布正式版本。各阶段的验收证据见 [PROJECT.md](PROJECT.md)。

## [Unreleased]

### Added

- 任务汇报首屏逐道显示三道门禁，列出优先人工审查的业务行为和文件位置。复核记录分类展开，项目历史单列。
- 完成卡分别显示入队与返工权限。指挥台提交时复核原候选与版本。菜单栏、通知和 Web 可回到同一待办，原请求失效时提示重新核对。

- 全部任务页支持近 7、30、90 天的项目统计与 CSV 下载。全局设置刷新后显示已保存的保留期限，策略页明确显示生产宿主盲测状态。

- 新增 macOS 菜单栏外壳、本机构建脚本和跨项目状态汇总模块。完整启用待 P7a 服务接线。

- Web 指挥台改用 React：「今天」页迁移到 `web/`（Vite、React 19、TypeScript、CSS Modules、TanStack Query），构建到 `dist/web`；`baton doctor` 增加 `web_console` 检查；新增 `npm run build:web`、`dev:web`、`test:web`。
- `npm run certify:live`：按真实版本注册 harness，并把开发与审查认证写入指定状态目录。
- 日常 `baton` 命令（`package.json` 的 `bin`）：`baton`/`open` 打开 Web，`start`、`status`、`stop`、`logs`、`doctor`、`serve` 管理本地服务；`--web` 为别名。停止在有活动执行时默认拒绝。
- 免令牌打开 Web：`serve --open` 启动服务并在浏览器中直接登录，`ui open` 连接已运行的服务；一次性链接 60 秒有效、只能用一次。
- 服务发现文件 `service.json` 带协议版本与启动时间，退出时删除；默认端口 4870，被占用时改用随机端口。
- SQLite 结构迁移：按 `user_version` 逐级迁移到 v5，迁移前用 `VACUUM INTO` 备份。
- 审查格式纠正最多 2 次，优先发给同一审查会话，不再消耗基础设施重试；用尽后任务等待用户而不是失败。验收条件在审查中使用 AC-n 短 ID。
- Codex/Claude/DSH 额度或认证失败时，确认旧执行停写后自动改派到另一已认证 Integration，并带结构化交接内容。
- `baton memory delete`、`baton project purge`、`baton data cleanup`、`baton migrate rollback`；数据按类别保留并定期清理。
- 知识增加 invalid、expired、retired 状态；写入含凭据的内容会被整次拒绝。
- `npm run p5:live`：P5 真实探测与样本（会调用模型）。
- Web「今天」首页：按当前项目展示未结束任务、待答问题、草稿与待处理事项。
- MIT 许可证、贡献指南、安全策略与 CI。

### Changed

- Web 从待办进入任务时核对原事项，舰队显示角色认证失效与复验入口。合并队列按权限提供“移出队列”或“请求取消”。取消受理后显示停写进度，推送结果以刷新后的队列记录为准。

- 任务详情显示项目并行上限、共享槽位、工作区和范围占用。授权后缺少合格执行者或独立审查者、额度受限时，“需要你”提供舰队入口与重试派工。重复重试沿用同一请求，候选和检查证据保留。

- 合并目标前进后，队列在新候选上重跑全部必需检查。组合检查失败时保留目标分支并创建修复草稿，冲突解决后须独立审查并重新入队。
- 自动推送和重试逐笔核对待推送提交。发现用户尚未推送的提交时只在本地合并，显示 `local_unpushed_commits`。检查点回滚遇到会被覆盖的忽略文件时停止并列出冲突路径。

- Web「今天」的胶囊指令框加入动态光球，提供手工填写、导入讨论、本机听写和发送。铃铛改用待办蓝点。Baton 采用无腮红的品牌方块形象，保留眨眼和目光跟随，成功时双眼变为对勾。首页、设置、通知和任务页删去重复说明，保留风险与阻塞原因。设置和任务提示使用中性底色与彩色矢量图标，修复草稿同时显示圆点和对勾的问题。
- Agent 舰队新增空闲、工作中和需处理筛选。卡片显示已认证角色，点击后可在详情抽屉查看受阻原因、重试认证或移除接入。添加 ACP Agent 时可直接选择 QA 撰写者。
- 桌面侧栏可收起，窄屏导航从左侧滑入和滑出。顶栏移除正常运行和本地模式标签，全局设置移除重复的舰队链接。

- Web 指挥台缩小标题，减轻列表、徽章和普通按钮的字重。用灰阶、图形和文字区分提醒、失败和完成，移除警示光晕，保留 Toast 原有配色。

- 流水线只在任务运行时显示旋环和流动连线。待办点“稍后”会沉到牌堆底部，新增事项会提示一次。通知面板、导航和策略抽屉按各自方向入场。合并队首和忙碌的 Agent 显示流光，合并进度按实际阶段显示。

- Web 指挥台统一按钮、表单与标题层级，加深次级文字和输入提示。任务汇报先显示结论、操作和偏差，再展示交付保证度。点击「查看证据」会将焦点移到证据区。

- 首页「需要你」与铃铛共用待办列表。首页只保留「今天」和「合并队列」，旧的舰队、待办和汇报链接仍可使用。

- 手工填写契约可从空白草稿开始。运行页新增排队和执行暂停、人工接管提示、逐项修订验收条件，以及停写超时后的重试与取消。任务详情随项目事件刷新。
- 首页输入目标、粘贴讨论、MCP 推送和草稿消息会自动安排只读调查。草稿页显示核对结果；没有合格协调者时可手工填写契约。

- 舰队分别显示额度、身份认证、运行故障和缺少独立开发者造成的认证阻塞，并保留已完成探测步骤的证据。
- 舰队按实际派单门槛展示 QA 缺项和额度限制。新增「认证 QA 撰写者」，以独立 HOME 验证指定测试文件写入与越界拒写。开发与 QA 分别提示自己的登录目录并支持单角色重试。Codex QA 支持认证、普通派单和恢复会话，按任务测试文件配置原生沙箱。Claude QA 沿用供应商代理配置，供应商认证受阻时提示检查该配置。
- 舰队可分别认证、重试开发和独立审查。指纹变化后显示旧认证过期及待重测项，受阻操作显示服务端给出的原因。
- Antigravity 创建开发会话时要求角色 HOME 登录，认证记为 `auth`。舰队显示该开发 HOME 的登录命令和「重试开发」按钮。
- 舰队重认证会重新解析可执行文件并读取内置工具或 ACP 服务端的版本，展示版本和指纹的变化。探测期间身份变化会保留证据并要求重测。

- 仓库改为 npm workspaces（决策 [0017](docs/decisions/0017-monorepo-layout.md)）：服务端与 CLI 在 `apps/server/`，Web 指挥台在 `apps/web/`，Python 监管代码在 `packages/harness/`（去掉 `p0_` 前缀），文档统一到 `docs/`。测试按被测模块重命名。`live:*` 取代 `test:p2:live`、`test:p3:live`、`certify:live`、`p5:live`。harness 文件改名后已注册的 Integration 需重新运行 `npm run live:certify`。
- 修复 `agents_list`、`baton doctor` 与每次角色检查反复哈希整个 Agent 二进制导致服务阻塞 12～17 秒的问题：摘要按文件身份缓存，服务启动后异步预热。指纹取值不变，已有认证保持有效。
- `harness/runtime/worker.py` 改动（审查会话保持输入、失败类别、DSH 审查者写拒绝）：已注册 Integration 的指纹变化，需重新运行 `npm run certify:live`。审查角色认证改为需要连续 3 次首轮有效的审查。
- 能力观测改为追加记录；`memory_propose` 必须带 `sourceRefs`；“弃用”知识改为“停用”（retired）。

- 服务端静态文件改由 `src/server/static.ts` 提供：`/` 与 `/assets/*` 来自 `dist/web`（带哈希的资源长期缓存），未构建时 `/` 返回 503；删除 `src/web/today.*`。
- `npm run baton` 改为日常入口；P1 模拟内核调试 CLI 改为 `npm run fake`。服务协议版本升到 2。
- 源码按职责重组为 `src/domain`、`store`、`core`、`agents`、`workspace`、`knowledge`、`workflow`、`server`、`cli`、`web`，
  不再按阶段分 `src/p2`～`p4`。npm 命令不变；直接运行 `dist/` 的路径改变（见下文构建产物）。
- 真实集成脚本移至 `tests/live/`，测试夹具移至 `tests/fixtures/`。
- `scripts/` 拆为 `harness/`（共享监管模块）、`harness/runtime/`（运行时启动）、`harness/lab/`（P0 实验）与 `harness/tests/`；
  运行时 Python 文件内容未变，已注册 Integration 的指纹不受影响。
- `npm run build` 只编译 `src/` 到 `dist/`，入口改为 `dist/cli/*.js`（如 MCP bridge 为 `dist/cli/mcp.js`）；测试编译到 `build/`。
- 文档迁至 `design/docs/`；技术设计只保留规格 `design.md`，删除副本 `TECH_DESIGN.md`。

## 0.1.0（未发布）

P0～P4 的初始实现：持久化任务状态机、原生 harness 适配、worktree 候选、独立审查与有限修复、
Web/CLI/MCP 统一入口与记忆管理。
