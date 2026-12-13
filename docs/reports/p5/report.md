# P5 试运行报告

日期：2026-11-11（Asia/Shanghai）。状态：**部分完成，未达到 P5 出口条件**。真实运行发生在 Tiko 仓库自身（隔离 worktree，未合并），状态目录 `work/p5/state`（Git 忽略），服务为 P4 `serve` 回环 HTTP。

## 环境与方法

- 集成沿用 P4 已验证记录复制到新状态库，注册前重新校验指纹：codex 0.160.0、claude 2.1.90、dsh 0.2.1-rc.5；developer 三者 eligible，reviewer 仅 claude。
- 项目均指向 `/Users/river/Documents/Tiko`，每任务独立 worktree；检查为 `node --test scripts/p5/*.test.mjs`（候选快照内只读沙箱运行）。
- 任务交付物为 `scripts/p5/` 下的 `.mjs` 工具与同名 `.test.mjs`，契约中显式给出验收行为。
- A/B 对照：`p5-ab-*`/`p5-ab2-*` 两两项目，mem 侧在提交前通过 `memory_create` 写入同一约定知识（已核对 developer 启动 prompt 中确实包含该知识，plain 侧不含）；两侧同为 dsh 开发 + claude 审查。

## 结果总览

| 任务 | 项目 | 开发者 | 结果 | repairs | spentMs | 备注 |
|---|---|---|---|---|---|---|
| c94491f0 | p5-cx | codex | FAILED | 0 | 50.7s | Codex 账号额度耗尽（usage_limit_exceeded，恢复时间约当日 19:14），两次启动均在 turn 内失败，基础设施重试预算耗尽，按规则 FAILED |
| 68ad390e | p5-dsh | dsh | FAILED | 0 | 150.9s | 开发与检查通过；首轮 claude 审查返回缺 `candidate_id`/`spec_version` 的 JSON，两次格式纠正机会用尽 → FAILED |
| e155cb41 | p5-dsh | dsh | **DONE** | 0 | 188.0s | 同契约重试（inputId -002）；dsh→claude 跨工具组合闭环 |
| 16c4e723 | p5-claude | claude | WAITING_INPUT | 0 | 80.0s | 开发与独立检查通过；REVIEW 阶段无合格独立审查者（仅 claude 认证），系统拒绝作者自审并挂起等待 |
| cc2fbc2e | p5-ab-plain | dsh | DONE | 0 | 113.8s | A/B 基线（tokenize，无知识） |
| 5bcb8af2 | p5-ab-mem | dsh | DONE | 0 | 103.1s | A/B 知识组（tokenize）；FINALIZE 人工验收前重启服务后由新会话批准 |
| 9b18a67f | p5-ab2-plain | dsh | DONE | 0 | 136.7s | A/B 基线（csv，无知识） |
| 09c853a8 | p5-ab2-mem | dsh | DONE | 0 | 100.3s | A/B 知识组（csv） |

## P5-01 真实任务与恢复演练

- **三工具成功样本：未达成。** dsh 有 DONE 样本；codex 因账号额度在本次会话窗口内不可用（非 Tiko 缺陷，属外部配额）；claude 开发产物通过独立检查，但 REVIEW 被正确阻断——当前仅 claude 持有 reviewer 认证（execute/stop/readonly/review_contract），作者自审被门禁拒绝，任务停在 WAITING_INPUT 等待第二个认证审查者。
- **跨工具开发/独立审查组合：1/2 完成。** dsh→claude 完整闭环 DONE；codex→claude 因额度未跑通。
- **协调者冷启动：通过。** tok-mem 任务在 WAITING_INPUT（人工验收）期间 SIGTERM 停止 serve 并重启，新会话经 API 读取任务事实与待答复请求、核对候选与检查证据后 `tasks_approve`，任务 DONE。全程未重新提交目标。
- **跨 harness 恢复：部分。** 每个 DONE 任务的开发与审查均跨 harness 完成上下文交接（开发者自评被白名单排除，审查 packet 由程序组装）。P4 工作流中 developer 在 pipeline 内固定，**不支持开发中途切换 harness**；P2 CLI 的换集成交接路径未在 P5 复验。如实记录为产品边界。

## P5-02 知识收益对照（小样本）

后续见 [P6 期间的 P5-02 与 P5-03 核对](../p6/user-impact-20261213.md#p5)。保留以下 2026-11-11 的原始结论，日常验收仍缺证据。

两对同契约任务（tokenize、csv）各跑 plain/mem：4/4 DONE，repairs 均 0；文件布局完全一致（均为 `.mjs` + `.test.mjs`）。spentMs：plain 113.8/136.7s，mem 103.1/100.3s；csv 对为并发提交，时序受干扰。**样本量不足，不宣称记忆收益**；仅确认知识注入链路真实生效（developer prompt 含知识原文，plain 不含），且未观察到知识导致的负面偏差。

## P5-03 真实运行审计

- **重复通知：** notices 9 条，`task.completed` 事件每任务 1 条，无重复 notice_id。
- **错误归属：** messages 表无 pending/冲突样本（本阶段未制造歧义消息）；终态后续消息→关联 DRAFT 路径未在真实运行中触发。
- **陈旧记忆干扰：** 未出现；mem/plain 知识按 project_id 隔离，跨项目同词条未串用（ab-mem 与 ab2-mem 知识内容相同但分属不同项目，检索互不可见由 P4-05 既有证据与本阶段 prompt 核对旁证）。
- **审查契约稳定性（主要发现）：** 6 个到达 REVIEW 的任务中 5 个首轮 claude 审查 invalid（缺绑定字段或证据绑定不满足），仅 csv-mem 一次通过；每次 invalid 消耗一次格式纠正机会，68ad390e 因此 FAILED。首轮 invalid 率约 83%，是本阶段最主要的非配额失败模式，建议在 P5 后续或 P6 处理（提示词强化绑定字段或放宽纠正预算）。
- **事件量：** codex 额度失败期间 `effect.unknown`/`execution.unknown` 事件约 1100 条（对账轮询期间逐 tick 记录），未造成状态错误但令事件流膨胀，值得后续评估是否按变化去重。
- **用量：** developer 模型记录为 deepseek-official/deepseek-v4-flash（dsh）、deepseek-v4-pro（claude 审查）；token 用量字段未取得可靠数值，记为未知。

## P5-04 保留与清理演练

- 删除演练：`memory_create` 新增条目 → `memory_change delete` → MemoryJob done；`state/memory/<id>.txt` 已删除、`knowledge_index` 行清零、项目 contexts 快照清除。受影响任务（已 DONE）无需重建。
- 重启持久化：serve 两次重启（含冷启动演练）后任务、流水线、记忆、令牌全部恢复。
- 边界：**无项目级删除 API**；原仓库文件、候选归档、原生/供应商会话历史、外部备份不自动删除（见 `retention` 字段原文）。状态目录整体可通过文件系统备份/迁移；无内置过期清理（记忆条目无 TTL）。

## 结论与剩余项

P5-01～04 均未全部满足出口条件：codex 样本受外部配额阻塞、claude 开发样本受 reviewer 认证缺口阻塞、跨 harness 中途恢复在 P4 产品面不支持、A/B 样本量不足。已验证部分：真实仓库 worktree 闭环、跨工具审查组合、冷启动恢复、知识注入有效性、删除/重启持久化、以及上述审计发现。建议下一步：Codex 额度恢复后补跑 p5-cx；评估第二个 reviewer（codex/dsh 只读边界证据设计）以解锁 claude 开发闭环；处理审查首轮 invalid 高发问题。

## 2026-11-21 收尾实现（模拟测试，真实样本未运行）

针对 11-11 的发现，tasks.md 任务 2～9 已实现，并由自动测试覆盖；这些测试使用 fake 与脚本化驱动，不证明真实
harness 的行为。

| 11-11 发现 | 收尾改动 | 验证 |
| --- | --- | --- |
| 首轮审查约 83% invalid | 验收条件短 ID（AC-n）、绑定字段首尾回显、恰好一个 JSON 对象的抽取、列出全部字段错误的校验；格式纠正最多 2 次、优先同一审查会话、与基础设施重试分开；用尽后 WAITING_INPUT | 模拟（`p5-review`、`prop-04/05/44`） |
| 只有 Claude 能审查，Claude 开发停在 WAITING_INPUT | 审查者选择不选作者 harness，缺认证时列出缺少的能力；DSH 审查者加 macOS 写拒绝与金丝雀探测；审查角色要求连续 3 次首轮有效 | 模拟；DSH/Codex 真实认证未运行 |
| Codex 额度失败直接 FAILED | 失败类别（quota、auth 等），停写确认后改派到另一合格 Integration 并带结构化交接头；120 秒未确认停写则 WAITING_INPUT，工作区不释放 | 模拟（`p5-reassign`、`prop-12/13`）；真实额度失败未复现 |
| 额度失败期间约 1100 条重复 unknown 事件 | 同一状态与原因的 unknown 只写一条事件并累加 `repeat_count` | 模拟（`prop-16`：1000 次轮询不新增事件） |
| 无项目级删除、无过期清理 | 分类保留、项目清除（可重试的分部）、墓碑与备份恢复、离线迁移回滚 | 模拟 + 本地演练 PASS（[retention-drill.json](retention-drill.json)） |

另外：能力观测改为只追加；门禁 `evaluateGate` 返回全部未满足条件并在拒绝时写 `gate.rejected`；首轮契约有效率按
Clopper-Pearson 95% 区间与 n≥17 判定；终态任务写人工介入次数等四项度量，可按时间区间导出。

**出口状态不变：P5-01～P5-05 均未通过。** P5-01、P5-05 需要的真实样本（≥17 个真实审查、Claude 开发→非 Claude 审查
闭环、跨 harness 改派）与 10.1～10.3 的真实探测都还没有运行。P5-02 的 A/B 仍为每组 2 个样本，按规则不宣称收益。
P5-04 的界面保留提示属于 P6-f，P5 只有 CLI 固定说明。运行方法见 [README](README.md)。

`harness/runtime/worker.py` 已修改，所有 Integration（含本机 `.tiko` 的 Libitu 配置）需要重新认证后才能派工。

## 2026-11-21 真实探测与样本

在隔离状态 `work/p0/p5-live/state` 与 `work/p0` 下新建的仓库中运行（Codex 0.169.0 / gpt-6-astra、Claude Code 2.1.90 / 经用户配置路由到 deepseek-v4-pro、DSH 0.2.1-rc.5 / deepseek-v4-flash）。完整结果见 [live-2026-11-21.json](live-2026-11-21.json)。

| 项 | 结果 |
| --- | --- |
| 重新认证 | 三者开发角色通过；审查角色 Claude、DSH 通过（各连续 3 次首轮有效、金丝雀写入被拒绝）；Codex 3 份报告有效，但 worker 不对 Codex 做金丝雀探测，未获审查角色 |
| 结构化输出（10.1） | Claude `-p --json-schema` 通过、Codex `exec --output-schema` 通过（第 3 次运行；前两次因 prompt 传参和 Codex 严格 schema 要求失败，已修脚本）；DSH 无原生通道，inconclusive。当时尚未接入普通审查，后续见[接入验收](#普通独立审查的原生结构化输出) |
| 同 Session 纠正（10.3） | Claude、DSH 都在同一会话内对缺 `candidate_id` 的首轮完成纠正，快照不变，进程树静默 |
| 真实样本（10.4） | 17 个任务（dsh、codex、claude 轮流开发），16 DONE、1 FAILED，人工介入 0 次，改派 0 次 |
| 首轮契约有效率 | 全部真实独立审查 28/29，95% 区间 82.2%～99.9%，pass；只算工作流样本 19/20，75.1%～99.9%；按 harness：Claude 15/15（78.2% 起，样本不足 17）、DSH 10/11、Codex 3/3 |
| 纠正 | 1 次同会话纠正成功（DSH 首轮 verdict 与 findings 矛盾）；无新会话回退 |
| unknown 事件 | effect.unknown 96 条（另计 500 次重复）、execution.unknown 45 条（另计 490 次重复）；11-11 是约 1100 条逐条记录 |

**新发现：** 样本 11（Claude 开发、DSH 审查）修复 2 轮后 FAILED。冻结的候选包含开发者运行 python 生成的 `__pycache__/calc.cpython-312.pyc`，DSH 每轮都判定越出范围。这是 Tiko 候选冻结的缺陷（未跟踪的生成文件被纳入候选），尚未修复。样本 14 也因同类问题多修复了 1 轮。

**出口：** P5-05 通过（PRODUCT_SPEC 已勾选并附证据与限制：样本是同一个夹具任务，Claude 与 DSH 都用 DeepSeek 模型）。P5-01 仍缺一次真实的跨 harness 恢复：运行期间没有发生额度或认证失败，我没有通过改动凭据来制造失败。P5-02 未重跑；P5-03 新增上面的候选冻结问题；P5-04 缺界面提示（P6-f）。

## 2026-11-23 目录重组后复跑 P5-04

在 macOS 15.8.1、Node v24.15.0 上，从当前工作树编译并运行本地演练。在 `work/p0/` 下新建临时 SQLite 状态，全程无模型调用。[逐步计数与 CLI 输出](retention-drill-2026-11-23.json)

- 过期清理：已结束任务的 1 条对话正文和 1 份检查输出被清除，待输入任务的 1 份检查输出保留，失败数为 0。
- 项目清除：项目 q 的 1 条知识进入 deleted，1 份证据清除；项目 p 的活跃知识正文保留。随后单独删除 p 的迁移条目，重新打开数据库后仍为 deleted。
- 离线回滚：CLI 在确认前列出 1 条受影响知识，确认后退出码为 0。数据库回到 v4，该条目恢复迁移前的正文与 deprecated 状态，并写入 1 条回滚审计事件。只读核对回滚后的数据库，q 的知识仍为 deleted、正文为空，知识索引中仅有 p 的活跃条目。

同一工作树上，`npm run check` 通过；`npm test` 的 Node 测试 223 项通过（0 跳过），Web 组件测试 52 项通过。

按决策 0019，P5-04 的 P5 范围通过。动态保留提示随 P6-f 验收，P5-01 仍缺一次真实跨 harness 恢复样本。

## 2026-12-02 目录重组后全量重认证、多审查者扩展与 P5-01 收尾

在 macOS 15.8.1、Node `v24.15.0` 上，`packages/harness/runtime/worker.py` 补齐了内置 Codex 审查者的 `codex-native-read-only` 金丝雀探测（`codex sandbox --`）与通用 ACP 审查者的 `acp-macos-write-deny` 金丝雀探测（及 `currentModelId` 采集、开发角色 `accept-edits` 模式切换），`npm run test:harness` 18/18 通过。

- **隔离状态库 `work/p0/p5-live/state` 全量认证**（`npm run live:certify -- --state work/p0/p5-live/state --only codex,claude,dsh,antigravity --reviewers claude,dsh,codex,antigravity`）：
  - **Codex `0.172.0`**（`gpt-6.2-astra`）：开发角色通过，只读审查角色通过（`codex-native-read-only` 金丝雀写入被拒 + 连续 3/3 首轮有效审查，完成 **38.1**）。
  - **Antigravity `1.5.22`**（ACP，`gemini-4-neon-high`，Gemini 模型族）：开发角色通过，只读审查角色通过（`acp-macos-write-deny` 金丝雀写入被拒 + 连续 3/3 首轮有效审查，完成 **38.2**，提供真正跨模型族 `L3` 异构审查能力）。
  - **Claude Code `2.1.332`**（经本机配置路由到 `codex/gpt-6.2-astra[1m]`）：开发与只读审查角色均通过（连续 3/3 首轮有效）。
  - **DSH `0.2.1-rc.5`**：开发与审查探测均返回上游 JSON-RPC `-32603`（`infra`），未通过。
- **本机 `.baton` 状态库重认证**（使用稳定 v6 产物 `apps/server/dist/`，避免触发工作树中并行 WIP 的 v7 迁移）：
  - **Codex `0.172.0`**（`gpt-6.2-astra`）与 **Antigravity `1.5.22`**（`gemini-4-neon-high`）开发与只读审查角色（各连续 3/3 首轮有效）均通过；**Claude `2.1.332`** 开发角色通过，审查探测因当时上游本地代理 `ECONNREFUSED` 未通过；**DSH `0.2.1-rc.5`** 返回上游 `-32603` 未通过。
- **P5-01 跨 harness 故障恢复真实样本（PASS）**：
  - 隔离目录 `work/p0/p5-reassign-2026-12-02T15-10-25-808Z/`（克隆 `work/p0/p5-live/state` 与全新 fixture 仓库，未改动任何用户凭据）。
  - 任务 `2bc0d5e9-025d-47b6-b240-65b94700e6f0` 初始由真实 Claude `2.1.332` 在空 `HOME` 隔离环境启动，触发 `failureKind: "auth"` 并确认停写（`status: "stopped"`）→ `Workflow` 写入 `task.reassigned`（`from: "claude", to: "antigravity", failureKind: "auth", reassignments: 1`）并自动改派给真实 Antigravity `1.5.22`（`gemini-4-neon-high`）完成 `calc.py` 开发与独立检查 → 真实 Codex `0.172.0`（`gpt-6.2-astra`）作为独立 L3 审查者首轮有效返回 `verdict: "pass"` → 任务达到 `DONE`（`FINALIZE`）。
  - 至此 **P5-01、P5-04（P5 范围）、P5-05 与 11.3 候选冻结修复全部通过**。

## 普通独立审查的原生结构化输出

2026-12-11，普通独立审查派单时使用审查者当前版本和环境指纹下最新的 `structured_output` 观测。Claude Code 通过 `--json-schema` 接收候选回执契约，worker 读取终态 `structured_output`；Codex app-server 每次 `turn/start` 接收 `outputSchema`，worker 从该轮结束的 agent 消息读取最终 JSON。缺少 verified + pass 观测的审查者以及 ACP 审查者使用提示词。回执经 `validateReport` 核对候选、规格版本、验收项、Finding 复核、红线和判定一致性；变更块归因仍由交付门禁核对。

在 macOS 15.8.1、Node v24.15.0 的隔离状态中重新认证开发和审查角色。两位审查者各连续 3 次首轮有效。随后对认证指纹运行 `live:p5 -- structured`，每个 harness 各 1 次，均通过原生回执校验、拒写金丝雀、仓库摘要和进程停止检查。[认证记录](../../../work/p0/certify-2026-12-11T09-22-43-805Z/acceptance.json) · [探测与普通任务回执](native-review-output-20261211.json)

| 普通任务 | 审查者及通道 | 结果 |
| --- | --- | --- |
| Codex 开发 → Claude 审查 | Claude Code 2.1.332，stream-json 终态 `structured_output` | 首轮有效，0 次纠正，DONE |
| Claude 开发 → Codex 审查 | Codex 0.172.0，app-server 当前 turn 的已完成 agentMessage | 首轮有效，0 次纠正，DONE |

从持久化审查作业核对，两次派单均携带绑定实际候选和规格版本的 Schema，使用通过探测的指纹。两例使用同一计算器夹具，模型均属 GPT-6.2 系列。第二例的样本脚本遇到 SQLite 临时锁后退出；重新打开隔离状态，通过普通 `Workflow.tick` 续跑原任务至 DONE。[样本脚本原始结果](../../../work/p0/p5-samples-2026-12-11T09-27-29-421Z/results.json)

自动测试覆盖正常工作流派单时的观测判定、候选绑定、无效首轮的同会话纠正、ACP 回退，以及原生结果和普通助手文本的区分。[工作流测试](../../../apps/server/tests/unit/review-sessions.test.ts) · [传输测试](../../../packages/harness/tests/test_review_output.py)

全量验证通过 `npm test`（服务端及浏览器 516/516，Web 组件 123/123）与 `npm run test:harness`（37/37）。工作树直接运行 `npm run check` 时两端类型检查通过，Prettier 报出 14 个已有的 `apps/macos/.build/` 生成文件；在包含当前源码及未跟踪源码、排除构建产物的副本中，同一命令通过。认证和任务均在隔离状态运行，日常实例仍需按自身指纹重新认证和探测。
