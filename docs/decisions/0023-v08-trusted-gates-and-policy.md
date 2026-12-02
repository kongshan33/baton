# 0023：v0.8 可信交付门禁、防雷规则包、策略信任根与修复熔断

状态：accepted（2026-12-02）。实施：planned。扩展 [0001](0001-trusted-delivery-layer.md)、[0006](0006-review-contract-and-metrics.md)、[0007](0007-security-boundary.md)、[0011](0011-required-checks-offline.md)。

## 背景

在多 Agent 自动开发中，执行者常出现改测试凑绿灯、跳过检查注解、硬编码测试字面量、顺手重构无关代码、静默降级安全配置或私自新增依赖等“埋雷”行为。仅靠传统单测与泛化代码审查容易漏放，而过宽的路径锁定或把盲测写进仓库内配置又会被执行者轻易读取或阻塞正常补测。

## 选择

- **威胁模型**：延续 0007（不防御以当前操作系统用户权限运行的恶意代码或恶意本机用户）；防的是 Agent 的无意错误、投机取巧、越界修改与随手伪造证据。承诺表述限定为“已枚举规则内确定性拦截”，门禁耗时作为预算（超预算记 `WARN`）。
- **三道确定性门禁 + 一道异构审查**：
  - Gate 1（边界与防作弊）：`immutable_eval_paths`、`protected_paths`、`check-definition drift`、防作弊 AST、安全降级、新增能力 diff 与密钥扫描、依赖与 SBOM 差异；
  - Gate 2（静态语义与契约）：增量类型/Lint、硬编码字面量查重、顺手重构比例告警，以及默认关闭的技术栈插件（快照回放、SQL EXPLAIN）；
  - Gate 3（断网沙箱与盲测）：断网沙箱必需检查、运行时 JSON 测试报告校验、失败单次重跑记 `flaky` 偏差、高危宿主盲测；
  - 独立审查：强制核查 4 条红线（反需求外加戏、反硬编码、最小改动、资源与并发安全），每条须附 diff 中真实存在的 `file:line`，并校验验收追溯矩阵全满。
- **审查独立性等级**：定义 L0（同会话）、L1（同 harness 新会话）、L2（异 harness）、L3（异 harness 且异模型族）。项目默认下限为 **L2**，找不到合格审查者时阻塞在 `WAITING_INPUT` 不静默降级；优先补齐 Codex 与后续 Antigravity（经 ACP 接入）的只读审查认证。
- **失败分流、豁免与修复熔断**：按篡改恢复、越界升版、环境 `ERROR`、依赖 `ESCALATE` 与代码 `FAIL` 分流（非代码缺陷不消耗修复轮）；`ESCALATE` 豁免（Waiver）绑定文件与 hunk 哈希。修复采用“一修留原人、二修同阻断问题换异构开发者（排除已任审查者）、三不过熔断”。熔断进入 `WAITING_INPUT` 提供三出口：**追加一轮**（定为高风险操作，仅指挥台确认、计 1 次人工介入、每任务限 1 次，且**额外顺延一轮预算**而不直接因原预算触顶判 `FAILED`）、**导出分支人工接管**、**放弃（`FAILED`）**。
- **策略信任根与先红/盲测门槛**：本地与 CI 均读取目标分支 `base` 上的 `.baton/policy.json`（哈希变更须在指挥台一键信任后生效，运行时状态目录与仓库内 `.baton/policy.json` 分离）。高危任务可选开启 `AUTHOR_TESTS`（QA 测试官仅可写验收测试路径，默认 `tests/acceptance/**`，可由 `policy.json` 的 `acceptanceTestPaths` 按项目配置，红在断言后锁定只读）。盲测脚本存于仓库外宿主目录，policy 仅存 `BlindCheckRef`；**在开发者 harness 的文件系统沙箱未通过 P0 实测认证前，直接禁止开启盲测**。

## 影响

- 新增契约字段（`riskLevel`、`invariants`、`AcceptanceItem.verify`、`interfaceSignatures`、`blindChecks`、`minReviewerIndependence`）、统一证据模型 `GateCheckResult`（含哈希链与版本绑定）、`PolicySnapshot`、`TamperEvent` 与新 Commit Trailer（`Policy-Hash`、`Gates-Passed`、`Tree-Hash`、`Evidence-Digest`）。
- 落地拆为 M-A（核心防雷门禁与绑定字段）、M-B（追溯矩阵、base policy 信任根、哈希链与 `baton verify`）、M-C（沙箱认证后的先红测试与盲测）、M-D（技术栈插件与缺陷/良性评测集）。

## 验证

Property 114～123 性质测试；植入缺陷集（9 类埋雷）与良性 diff 集的 Clopper-Pearson 95% 区间评测；真实隔离仓库演练。

## 相关

requirements R1、R2、R6、R8、R25、R32～R35；design 第 26 节；[0022](0022-cli-ops-and-verify-only.md)、[0024](0024-v08-scope-focus-and-deferrals.md)。
