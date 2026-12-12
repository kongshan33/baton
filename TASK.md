# 当前交接 · 41.2 调度与阻塞

**目标**　在保证实际交付可信的前提下，降低每个用户接受结果的人工时间。目标和取舍见 [0027](docs/decisions/0027-delivery-first.md)，验收逐条对照[任务 41](docs/internals/specs/coordinator-command-center/tasks.md#41-可信交付收口)。本页是唯一执行断点，旧对话无需恢复。

[目标架构](docs/internals/architecture.md#总体架构) · [打开总图](docs/internals/baton-target.svg) · [交付流程](docs/internals/baton-delivery.svg) · [分步任务](docs/internals/specs/coordinator-command-center/tasks.md#41-的分步执行说明)

**按编号接续**　`node tools/task-41.mjs` 读取当前阶段。指定阶段或子项时追加编号，例如 `node tools/task-41.mjs 41.2.4`。只执行点名范围，按图中的节点和反例核对结果。

## 下一次从这里开始

- **已完成**　2026-12-12，[41.1 合并与推送](docs/reports/p6/merge-delivery-20261212.md)通过。目标前进后重放并重新验证，冲突解决须独立审查和显式入队，自动推送与重试都核对提交范围，中断后按 SHA 对账。见[原始反例](docs/reports/p6/delivery-baseline-20261212.json)和[本次证据](docs/reports/p6/merge-delivery-20261212.json)。
- **验证范围**　`sh tools/test-delivery.sh --test-name-pattern="^41[.]1 "` 17/17，`npm run check` 通过，`npm test` 服务端与 Chrome 557/557、Vitest 154/154，`npm run test:harness` 37/37。阶段切换后[交接测试](apps/server/tests/unit/delivery-handoff.test.ts) 19/19。21.18 实测 SSH、pre-push 与裸仓库，25.7 实测同名忽略文件覆盖及回滚拦截。本机缺少 gpg，OpenPGP 未运行。开发和审查使用模拟执行者，未验证生产交付。
- **当前阻塞**　41.2 尚未实现。授权后撤销审查者资格，任务仍停在 `QUEUED`，预期进入 `WAITING_INPUT`。在最终构建上单独复现，见[入口用例](apps/server/tests/acceptance/trusted-delivery.ts)与[本次观测](docs/reports/p6/merge-delivery-20261212.md#412-交接反例)。
- **下一步**　从 [41.2.1](docs/internals/specs/coordinator-command-center/tasks.md#task-41-2) 开始，先运行 `sh tools/test-delivery.sh --test-name-pattern="^41[.]2 "`，核对[需求](docs/internals/specs/coordinator-command-center/requirements.md) R2.1～2、R3.2～6、R9、R34.2，先统一临时满载规则，再让接单、派工、恢复与界面共用资格判断。用 `App.tick` 验证无合格开发者、审查失效、额度与槽位满载。容量释放后自动恢复，缺独立审查者须保留候选、列明原因与可执行动作，禁止自审，补齐资格只派发一次。

## 交接与遗留事项

整阶段连续推进。分步交接时更新上半页，保留阶段号、已做和未做、有效验证记录、阻塞原因和下一条动作。长记录放入 [P6 报告](docs/reports/p6/)。按 [AGENTS.md](AGENTS.md#验证与交付) 在阶段末统一验收。切换阶段时把报告链接写在任务勾选行，标题指向首个未完成阶段。若只更新了交接信息，定向运行[交接检查](apps/server/tests/unit/delivery-handoff.test.ts)，无需再跑全量。

- [路线图](docs/internals/roadmap.md) 保留旧阶段依赖。[当前事实](PROJECT.md) 和任务明细保留真实验收欠项，包括 21.18 的 OpenPGP 未测路径、17.6、22.17、23.11、R6.15/17、33.8、34.3 与 P5-02/03。历史交接可用 `git show fbba994:TASK.md` 查看。
- 12 月 11 日的[远端授权](docs/reports/p6/remote-authority-20261211.md)、[风险与豁免](docs/reports/p6/risk-waiver-20261211.md)、[验收证据](docs/reports/p6/acceptance-quality-20261211.md)、[改动归属](docs/reports/p6/change-attribution-20261211.md)、[审查复评](docs/reports/p6/review-calibration-20261211.md)和[交付后演练](docs/reports/p6/delivery-closure-20261211.md)仍可追溯。生产信任根、第二位真人批准、生产角色资格与观测另验。盲测保持关闭。
