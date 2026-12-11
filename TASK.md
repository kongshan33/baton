# 当前任务

完整任务清单与依赖在 [tasks.md](docs/internals/specs/coordinator-command-center/tasks.md)，
需求与唯一技术设计在同目录的 [requirements.md](docs/internals/specs/coordinator-command-center/requirements.md)、[design.md](docs/internals/specs/coordinator-command-center/design.md)。
阶段与完整八步开发顺序见 [roadmap](docs/internals/roadmap.md)，已实现事实见 [PROJECT.md](PROJECT.md)。

## 可信交付 · 当前演练（2026-12-11）

- 第 1 项已推送并读回引导标签 `baton-trust-bootstrap-v1`。本地独立 Git 接收端 12 项通过；GitHub 专用仓库 #1 精确 SHA 合并，#2 缺少独立批准被拦，#3 自改检查被旧内核拦。生产发布和另一位真人批准后的正向托管用例仍待实施。
- 第 2 项已接入本地裁决。风险升档、双审、限时 Waiver 和失败归因从正常任务入口验收。[风险与豁免报告](docs/reports/p6/risk-waiver-20261211.md)
- 第 3 项已接入本地 Gate 3 与 DONE。生产盲测继续禁用，独立 QA 试点另行安排。[验收证据质量报告](docs/reports/p6/acceptance-quality-20261211.md)
- 第 4 项已接入本地 Gate 1、独立审查、DONE 与合并队列。[改动归属与供应链验收](docs/reports/p6/change-attribution-20261211.md)
- 第 5 项本地门禁和历史复评已验收。Claude Code 独立实测 8 例。生产审查者当前认证与历史风险证据仍有阻塞。[审查校准与升级复评](docs/reports/p6/review-calibration-20261211.md)
- 第 6 项已完成演练仓库验收。正常 Baton 合并后的失败 CI 经 GitHub 原生 webhook 自动归因，GitHub 重投、接收器重启和修复去重均有回执。致因文件经复核后回灌路径风险。生产指标单列，原 CI #7 对账保留。[第 6 项验收](docs/reports/p6/delivery-closure-20261211.md)

## v0.8 规格重整（2026-12-02 已完成文档定稿）

- [x] 决策记录落盘：[0022](docs/decisions/0022-cli-ops-and-verify-only.md)（CLI 仅运维 + `baton verify`，业务高风险收敛到 Web 指挥台）、[0023](docs/decisions/0023-v08-trusted-gates-and-policy.md)（三道防雷门禁、默认 L2 独立性、base 策略信任根、熔断追加顺延预算、`acceptanceTestPaths`、盲测沙箱硬门槛）、[0024](docs/decisions/0024-v08-scope-focus-and-deferrals.md)（延后讨论会话 R30、方案拆任务组 R27 与 Telegram；优先认证 Codex 与 Antigravity）。
- [x] 规格同步：新增 R32～R35、design 第 26 节与 Property 114～123、tasks 35～40；移除业务 CLI 任务 28.1/28.6，标注延后任务 24、28.4/28.5、29.10、32。
- [x] 内部文档同步：`roadmap.md`、`product-spec.md`、`architecture.md`、`docs/prototypes/v2/README.md`、`DECISIONS.md`、`PROJECT.md`。

## 当前活跃队列（步骤 0：P5 收尾 & 多审查者认证扩展 — 已完成，2026-12-02）

真实样本只在 `work/p0` 隔离仓库串行运行，与模拟测试分开记录；被额度、认证或权限阻塞的项记为 `blocked` 或 `未运行`。

- [x] **38.3 目录重组后重新认证与 P5-01 收尾**：已在 `work/p0/p5-live/state`（Codex/Claude/Antigravity 开发与审查全通）与本机 `.baton`（Codex/Antigravity 开发与审查全通，Claude 开发通过/审查因本地代理 `ECONNREFUSED` 阻塞，DSH 上游 `-32603` 阻塞）完成最新指纹重认证；补齐 1 次真实跨 harness 故障恢复样本（Claude `auth` 失败 → 停写确认并改派 Antigravity 开发 → Codex 独立 L3 审查 → `DONE`），P5-01 通过，见 [P5 报告](docs/reports/p5/report.md)。
- [x] **38.1 内置 Codex 只读审查角色认证**：在 `packages/harness/runtime/worker.py` 补齐 `codex sandbox --`（`codex-native-read-only`）金丝雀探测，Codex `0.172.0`（`gpt-6.2-astra`）在隔离状态与 `.baton` 均完成连续 3/3 首轮有效只读审查认证。
- [x] **38.2 Antigravity（ACP）接入与开发/审查认证**：在 `worker.py` 补齐 ACP 只读金丝雀（`acp-macos-write-deny`）、`currentModelId` 采集与开发 `accept-edits` 模式切换，Antigravity `1.5.22`（`agy acp`，`gemini-4-neon-high`）在隔离状态与 `.baton` 均完成开发与连续 3/3 首轮有效只读审查认证，启用 `L3` 跨模型族审查池。
- [x] **31.5 运维 CLI 受控停止真实演练**：在隔离状态以真实 Codex `0.172.0` 活动执行实测通过 `baton stop` 拒停与 `baton stop --cancel-running` 取消停写确认（零残留进程、零 token 泄露），见 [cli-live](docs/reports/p6/cli-live.md)。

- [x] **首批范围瘦身（2026-12-07，决策 [0025](docs/decisions/0025-scope-trim-batch1.md)）**：正式移出讨论会话（R30）预留、Telegram 通知/回调渠道、本机会话文件解析（`draft_session_list/read`）、旧工作台 `/workspace` 残余与内置 DSH 支持（通用 ACP 协议归口到 `acp`）；`npm run check`、`npm test`（含 Chrome E2E 与 Web Vitest 115/115）、`npm run test:harness`（30/30）全部通过。注：因修改 `packages/harness/` 触发指纹变更，本机真实 Agent 待执行 `npm run live:certify` 重认证。

## 后续确立的开发步骤概览

1. **已完成 —— 步骤 1：P6.1 地基**（tasks 12～16、29.1：v6 迁移、`requireHighRisk`、多项目、必需检查断网沙箱与依赖缓存、React 顶栏骨架，见 [P6.1 报告](docs/reports/p6/report.md)）。
2. **步骤 2：P7a 菜单栏常驻**（tasks 33：原生 Swift 菜单栏外壳、LaunchAgent 托管与自愈、单实例、停止确认、开机自启）。

- [ ] P7a 集成验收：HTTP/SSE、CLI 托管发现与 macOS CI 的 Swift 专项测试已接入。待执行 33.8 真实演练，覆盖自愈、登录自启、关闭浏览器后继续推进以及菜单栏活动执行停写。见[菜单栏验证说明](apps/macos/README.md)。
3. **已实现并模拟测试验证（待真实探测） —— 步骤 3：P6.2 + v0.8 契约地基**（2026-12-02 完成实现与自动测试：Node v24.15.0 服务端 327/327、Web Vitest 64/64；覆盖 tasks 35.1、18、23 非真实探测项、28.2～28.3、28.7、29.2、37.1、37.4 草稿部分：v7 迁移与 `ContractV08`/`PolicySnapshot`/`GateCheckResult`/`TamperEvent`/`coordinator_sessions`、全局 `~/.baton` 与仓库 `.baton/policy.json` 分离、一句话与推送/拉取起草、不变量确认、AC 验证方式绑定、开发模型选择、启动后先停写再应用的契约修订、策略变更横幅与 Diff 确认抽屉、业务高风险收窄至仅接受 `command_center`；**23.11 在当前安装版本已实测，Claude 隔离验收通过，Codex 受阻，详见[入口验收](docs/reports/p6/draft-investigations-20261211.md)。23.16 与 R6.15/R6.17 尚未运行**）。
4. **已实现并自动化测试验证（待真实探测 21.18、25.7） —— 步骤 4：P6.3 + M-A / M-B 可信交付闭环**
   - [x] **Batch 4A + 4B（2026-12-03 已完成实现、Workflow/`Core.finish`/`App.tick`/`applyRevision` 端到端接线并自动测试验证：Node v24.15.0 服务端 356/356、Web 64/64、Harness 18/18）**：tasks 19.1～19.14、35.2～35.5、36.1～36.2、36.4～36.5 及 36.3 Trailer 纯函数模块（Gate 1/2/3 防雷引擎、篡改自动恢复与 hunk 绑定 Waiver、L0～L3 审查独立性与 4 条红线、二修换人与三不过熔断三出口、base `.baton/policy.json` 信任根、SHA-256 证据链、`evaluateGate` v0.8 `DONE` 谓词、离线 `baton verify <commit>`、`scope.ts` 与 `Workspaces.freeze` 越界检测、`routeFull` 与 `invalid_model` 分类、跨项目 `Scheduler`、顺序 `Mission`）。
   - [x] **Batch 4C（2026-12-03 已完成实现与自动化测试验证；21.18 与 25.7 真实探测未运行）**：tasks 20、21.1～21.17、36.3、25.1～25.6（`apps/server/src/git/` 提交/消息/钩子/消息等待/签名/只快进推送、`packages/harness/runtime/gpg-nopin.sh`、`workflow/merge.ts` 预演/入队幂等/`checkedOutGate`/6 个 v0.8 Trailer 写入与 `baton verify` 联调/Mission 解锁/机械 revert、`workspace/checkpoints.ts` 回合检查点与可撤销回滚、对应服务端 RPC 及 11 个性质/Git 集成测试）。
   - [x] **Batch 4D（2026-12-03 已完成实现与自动化测试验证）**：tasks 26.1～26.10（`workflow/report.ts` 汇报卡与 v0.8 字段、`server/notify.ts` Notifier 与通知矩阵、`server/task-list.ts` 只读 FTS/LIKE 分页任务列表与 `Core.change` `statusChangedAt`、`store/retention.ts` 动态保留提示、`prop-28/29/30/40/61/62.test.ts`）及步骤 4 Web 指挥台视图（29.3 `RunningView`、29.4 `ReportView`、29.5 `MergeQueueView`、29.8 `AllTasksView`、37.3 `CircuitBreakWaiverView`、37.4 进行中/汇报/合并队列 v0.8 增量字段与 `Console.tsx` 壳层接入，`apps/web` Vitest 88/88 通过；`37.4` 仅剩 `06 Agent` 待步骤 6 完成）。
5. **已实现并自动化测试验证（待本机桌面演练 34.3） —— 步骤 5：P7b 系统通知**（2026-12-04 完成 tasks 34.1～34.2 实现、Node 24.15.0 服务端 397/397、Web Vitest 103/103、Swift 11/11 与 `work/p7/macos/Baton.app` 构建签名校验：服务端 `GET /menubar/status`、`GET /events?scope=service`（`service.status` + `notice.deliver`）、`POST /notices/:id/receipt`、`POST /exchange` 深链与 `/open` 跨项目切换重定向、`App.tick()` 30 秒回执超时 `unknown` 与正文脱敏；macOS 外壳 `UNUserNotificationCenter` 投递与回执、点击直达、权限拒绝/不可用菜单提示与“打开系统设置”；**34.3 真实桌面弹窗/点击与未签名构建限制演练未运行**）。
6. **已实现并自动化/Chrome E2E 验证（17.6 角色认证 blocked/未运行、22.17 桌面交互未运行） —— 步骤 6：P6.4 上手、Agent 舰队与策略设置**（tasks 17、22、29.6、29.7、29.9、29.11、37.2：导入向导、ACP Agent 舰队页、项目检查与「项目策略与盲测」设置页）。
   - 6A 已实现（17.1～17.5），自动验收见 `p6-acp.test.ts` 与 `prop-60.test.ts`。
   - 6B 已实现（22.1、22.7～22.15）。选择框、粘贴路径和最近仓库共用仓库校验；导入写入 importing 项目与 setup 向导。自动验收见 `prop-84.test.ts` 至 `prop-90.test.ts`。
   - 6C 已实现（22.2～22.6、22.16）。项目设置确认后即可进入 Agent 步骤，依赖构建、检查试跑与角色认证在后台执行。断点恢复、并发确认与凭据补发见 [性质 72](apps/server/tests/unit/prop-72.test.ts)，Agent 发现见 [性质 73](apps/server/tests/unit/prop-73.test.ts)。
   - 6D 已实现（29.6、37.4 的 Agent 部分）。舰队卡片展示运行状态、角色与边界认证；本地用户可添加、重试或移除 ACP Agent。验收见 [服务端状态投影](apps/server/tests/unit/fleet.test.ts)、[舰队交互](apps/web/src/AgentFleet.test.tsx) 和 [Chrome 桌面与窄屏用例](apps/server/tests/unit/web-e2e.test.ts)。
   - 6E 已实现（29.9 四步导入向导），通过 `OnboardingWizard.test.tsx` 与 `web-e2e.test.ts` 端到端用例。
   - 6F 已完成实现与验证（2026-12-06：`npm run build`、`npm run check`、`test:server` 445/445、`test:web` 112/112）：完成 29.7/37.2 `SettingsView` 与 6A～6E 真实 RPC 联调及新导入项目 Chrome E2E（零 CSP 违规）、新增 29.11 `apps/server/tests/unit/p6-web.test.ts`（7/7）；真实环境探测中 17.6 握手已实测（`agy acp` 握手 PASS / 角色认证 `未运行`；DSH 默认握手超时、隔离 `DSH_HOME` 后握手 PASS / 角色认证 `blocked`，见 [acp-live](docs/reports/p6/acp-live.md)），22.17 已落地 `packages/harness/lab/picker_probe.py` 并实测 `--tcc-check`（桌面交互式选择框置前与首次 TCC 拒绝 `未运行`，见 [picker-tcc-live](docs/reports/p6/picker-tcc-live.md)）。
7. **已实现并自动化测试验证（39.1 配对实测已收口，盲测保持禁用） —— 步骤 7：v0.8 M-C 高危先红测试与宿主盲测**（2026-12-06 完成 tasks 39.2～39.4 实现与自动化验证：`npm run check` 通过、`npm run test:harness` 30/30、`prop-v08-mc.test.ts` 2/2（Property 122、123）、`npm run test:web` 112/112、`test:server` 435/436（唯一失败为既有未提交 Step 6 `web-e2e.test.ts` 的 `settings` 场景超时，与 M-C 无关）；39.1 沙箱实现与 Seatbelt 金丝雀已通过，但 `work/p0/` 串行真实 P0 实测中 `claude`/`agy` 受外部代理/认证阻塞、`codex`/`dsh` 受嵌套 Seatbelt `rc=71` 限制失败关闭，详见 [mc-sandbox-certification](docs/reports/p0/mc-sandbox-certification.md)，盲测默认保持禁用直至真实 P0 通过）。
   - 2026-12-10 复测：agy QA 独立 HOME 登录已恢复，验收写入、读写边界、MCP 和活动编辑取消均通过。39.1 已收口。agy 1.5.28 的 QA 原生终端需要 PTY，活动 shell 取消在当前配置下为 `unsupported`，宿主管道对照不计入验收。盲测保持禁用。见[报告](docs/reports/p0/mc-sandbox-certification.md)。
   - 2026-12-11 验收：agy 1.5.28 在 QA、开发、修复的正常派单路径通过专属 PTY、文件隔离和取消停写实测，旧指纹失效。详见[验收报告](docs/reports/p0/mc-sandbox-certification.md)。生产能力未登记，盲测保持禁用。
8. **已实现并自动化评测验证（真实 Agent 对抗生成未运行；延后项维持 deferred） —— 步骤 8：v0.8 M-D 可选插件、评测集与延后池**（2026-12-06 完成 tasks 40.1 实现与测试：`gate/plugins.ts` 默认关闭的 `snapshot_replay` 与 `sql_explain` 插件、`gate-plugins.test.ts` 8/8 通过；完成 40.2 脚本化 9 类植入缺陷集 45/45（CP 95% CI `[92.13%, 100.00%]`）与良性 diff 集 0/36 误报（CP 95% CI `[0.00%, 9.74%]`）评测，详见 [M-D 评测报告](docs/reports/v08-md/report.md)，真实 Agent 对抗生成轨未运行；延后池评估见 [deferrals-assessment](docs/reports/v08-md/deferrals-assessment.md)，讨论会话 32、方案拆任务组 24/29.10、Telegram 28.4 三项在 Step 6/7 实测与指纹重认证收口前均维持 `deferred`）。
