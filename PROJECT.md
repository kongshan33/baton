# 当前项目状态

项目：Baton，本地优先的 coding agent 协调器。目标：让用户少操作、少操心地把开发任务交给
多个 coding agent，并只在有证据时交付（定位见 [COMPETITIVE](docs/internals/competitive.md)）。

## 已实现并验收

范围均限本机 macOS 15.8.1、Node 24.15、固定版本 Claude Code 2.1.90、Codex 0.160.0、DSH 0.2.1-rc.5。

| 阶段 | 状态 | 内容 | 证据 |
| --- | --- | --- | --- |
| P0 | PASS（2026-11-01） | 三工具真实修改、检查、恢复与取消；能力矩阵 | [报告](docs/reports/p0/report.md) |
| P1 | PASS（2026-11-02，模拟 driver 范围） | SQLite 事实库、Task/Attempt/Event、输入投递、Effects/Outbox、模拟 driver、CLI | [报告](docs/reports/p1/report.md) |
| P2 | PASS（2026-11-02） | 原生适配器、Registry、worktree、候选、交接包、项目知识 | [报告](docs/reports/p2/report.md) |
| P3 | PASS（2026-11-03） | 独立审查、有限修复、版本门禁、经验验证 | [报告](docs/reports/p3/report.md) |
| P4 | PASS（2026-11-03） | Web/CLI/MCP 统一入口、消息归属、记忆管理；74 项自动测试 | [报告](docs/reports/p4/report.md) |

## Web 首页

日常 CLI（2026-11-21，决策 0015，模拟测试 `apps/server/tests/unit/service.test.ts`、`apps/server/tests/unit/baton-cli.test.ts`）：`baton`/`open` 启动或连接后台服务并用一次性链接打开 Web；`start`、`status`、`stop`、`logs`、`doctor`、`serve` 已实现。停止在有活动执行时默认拒绝，`--cancel-running` 进入 draining，确认停写后才关闭；无法确认时保持 draining。已在本机 Chrome 验证一次性链接登录，用 PTY 挂断验证后台进程存活。真实 harness 执行中的取消停止仍待演练。见 [31.5 报告](docs/reports/p6/cli-live.md)。TUI 暂缓。

v2「今天」已接入 P4 本地服务，并于 2026-11-21 迁移为 React（`apps/web/`，决策 0016）：像素对比 9 张截图中 6 张一致、3 张差异在渲染噪声范围内；52 项组件测试、12 项真实 Chrome 端到端（含 SSE 实时更新、提交流程、CSP 零违规）通过。其余页面（旧工作台 `/workspace`）仍是原生 JS。首页按当前项目展示未结束任务、待答问题、草稿和等待处理事项，订阅项目事件更新。任务目标、修改范围和验收条件由用户确认后提交。原工作台保留详情、消息与记忆入口。协调者自动起草、跨项目待办汇总与人工介入统计仍属后续规格。

## 本机运行实例（2026-11-21）
`.baton`（Baton 仓库根目录，被 Git 忽略）注册项目 Libitu（`/Users/river/Documents/Libitu`，开发 codex、审查 claude，必需检查为 `apps/extension` 的 124 项 `node --test`，不依赖安装包）。
同日用 `npm run live:certify` 重新认证（证据 `work/p0/certify-2026-11-21T08-52-16-072Z/acceptance.json`，被 Git 忽略）：Codex 0.169.0（模型 gpt-6-astra）、Claude Code 2.1.90（经用户配置路由到 deepseek-v4-pro）、DSH 0.2.1-rc.5（deepseek-v4-flash）开发角色通过；Claude 对 Codex 候选的只读审查通过，取得审查角色。独立性只按 harness 区分，Claude 与 DSH 实际为同一供应商的模型。Libitu 上尚未运行任何真实任务；浏览器打开只做了 HTTP 冒烟检查。

## 部分完成

P7a Wave 2A 的 Swift 菜单栏外壳和服务状态汇总模块已实现。macOS 自动测试与应用包签名校验已通过。HTTP/SSE、CLI 托管发现与 macOS CI 待接入，33.8 和 31.5 剩余真实演练待执行。见 [构建与集成交接](apps/macos/README.md)。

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

## 目录重组后的认证状态（2026-11-22）

仓库改为 npm workspaces（决策 0017）。`harness/` 移到 `packages/harness/` 并去掉 `p0_` 前缀，指纹文件的路径与内容都变了，上述 2026-11-21 的认证对新代码不再有效：本机 `.baton` 与 `work/p0/p5-live/state` 中的 Integration 在下次检查时会变为 pending，需要运行 `npm run live:certify` 重新认证（未运行）。

## 已知缺口（已有设计，未实现）

- Codex 审查角色没有只读金丝雀探测，未获认证；原生结构化输出通道已探测通过（Claude、Codex）但未接入审查流程。

- `Core.revise` 先应用契约修改再停止 Agent；设计要求先取得停写确认再应用（R19，待任务 18.6）。
- P6.1 已将权限判定升级为 `identity + channel` 单点 `requireHighRisk` 并实现服务层移除项目（`project_remove`）；对应的 CLI 检查/分支/修订/合并子命令（28.1）、设置页检查与移除界面（29.7）、导入向导（29.9）、并行调度、合并队列与提交推送待后续波次实现。
- 删除界面的动态备份保留提示待 P6-f 交付。

## 当前目标

v0.7 规格已写完（[requirements](.kiro/specs/coordinator-command-center/requirements.md)、
[design](.kiro/specs/coordinator-command-center/design.md)、[tasks](.kiro/specs/coordinator-command-center/tasks.md)），
P6.1（Wave 1：任务 12～16、29.1）已完成实现、全量测试（Node 288/288、Web Vitest 56/56、Python harness 17/17）与 macOS 15.8.1 断网沙箱及依赖缓存实测；出口条目 P6-14、P6-30、P6-34、P6-35 通过，P6-13、P6-28、P6-31 因含后续波次子项保持未勾选，详见 [P6.1 报告](docs/reports/p6/report.md) 与 [证据索引](docs/reports/p6/evidence.json)。2026-11-22 规格补充：三个任务入口（一句话、外部 Agent 推送、拉取）与推送合并、任务上下文续接与背景要点、讨论会话（R30，决策 0018）、导入向导直接扫描、启动、答复与入队只在指挥台；原型 v2 补到 00～09，只用中性灰。均为 planned，未实现。下一步是取得一次真实跨 harness 恢复样本以完成 P5-01，并推进后续波次，任务见 [TASK](TASK.md)。之后的顺序为 P6.1 → P7a（菜单栏常驻，R31）→ P6.2 → P6.3 → P7b → P6.4 → P6.5，见 [roadmap](docs/internals/roadmap.md) 与决策 0019。

## 边界

Baton 不防御以用户权限运行的恶意代码。各 harness 自行管理登录，Baton 不存储模型 API key。
不自动合并到远程、不强制推送、不跳过 git 钩子。
