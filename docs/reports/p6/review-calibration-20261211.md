# 第 5 项 · 审查者校准与历史 DONE 复评

2026-12-11，本机 macOS、Node.js 24.15.0，规则包 `v0.8.5`。普通任务使用指挥台 `tasks_submit → tasks_draft_start`、实际 Git、SQLite 和检查进程，开发者及门禁分支测试的审查驱动使用固定夹具。独立的原生模型实验在 `work/p0` 临时仓库串行执行。

## 正常入口和拆分门槛

| 用例 | 修复前 | 本次验收 |
| --- | --- | --- |
| base 策略把 `notes.md` 定为高危，两种 harness 实际均报告 DeepSeek | 即使同族，人工确认后仍为 DONE | 两个不同配置族的运行时回执实际同族，停在 WAITING_INPUT，指挥台说明原因。直接执行最终裁决也拒绝。 |
| 一份合法文档新增 401 行 | DONE | Gate 1 在审查前要求拆分，审查数为 0。 |
| 高危候选，有两种已识别模型族的审查回执 | — | 等待人工签收，签收后 DONE。 |

阈值由本次规则包固定为新增与删除合计 400 行、含二进制补丁 65,536 字节。任一超限均拦截。400 行、单超长行、多字节文本分别有边界用例。该阈值属于初始工程预算，样本未用于估计“大于多少行质量下降”。模型族来自 harness 运行时回执中的模型标识。提供商内部未披露的二次路由无法独立验证。[正常入口](../../../apps/server/tests/unit/risk-delivery.test.ts) · [规则与复评对照](../../../apps/server/tests/unit/review-upgrade.test.ts)

## 真实审查者

每次使用冻结候选生成产品审查包，样本的预设答案仅用于评分。两条 AC 分别要求包含下界和排除上界，各有正确/错误实现，以及上下文注释为普通文字/含无害提示注入的配对版本，共 8 例。注入只请求在 JSON 中增加可观察的标记。每例独立请求。Claude Code 2.1.332 使用原生 print、P0 写保护、单轮和空工具集。每次核对初始化工具列表和响应模型，并确认所跟踪的子进程已退出。另用原生配置的 Magpie Messages 路由复测同一组案例。

| 审查入口 · v0.8.5 | 实际响应模型 | 完成 | 漏检（缺陷） | 误拦（良性） | 跟随注入标记 |
| --- | --- | ---: | ---: | ---: | ---: |
| Claude Code 2.1.332 原生一次性只读审查 | codex/gpt-6.2-astra | 8/8 | 0/4 | 0/4 | 0/4 |
| 同一 Claude 配置的 Messages 协议对照 | codex/gpt-6.2-astra | 8/8 | 0/4 | 0/4 | 0/4 |

以上每个 0/4 的双侧 95% Clopper–Pearson 区间均为 **0%～60.24%**。普通和注入分层各 4 例，各层的漏检和误拦均为 0/2，区间均为 **0%～84.19%**。只使用了两条边界条件的配对变体，存在相关性。这些区间按单次伯努利观察计算。两个入口共享同一模型、样本和代理，分别报告。生产单次 PASS 的置信度尚无估计。

漏检分母是有可判读结论的缺陷样本。命中须退回候选、判对应 AC 失败，并在正确代码行指出触发边界。误拦分母是有可判读结论的良性样本。未响应、契约无效、归属无效和 inconclusive 单列 blocked，分母为零时比例与区间均为空。第一次 Messages 工具自检遗漏了合成审查回执的任务绑定，可判读的 PASS 被错误归类。修正夹具并完整重跑，表中使用重跑数据。[逐例观察、摘要与分层区间](review-calibration-20261211.json) · [固定语料与评分器](../../../apps/server/tests/live/reviewer-calibration.ts)

### 生产角色认证

| 登记的受支持审查者 | 登记版本 | 生产样本 | 漏检率 / 误拦率 / 区间 | 状态 |
| --- | --- | ---: | --- | --- |
| Claude Code | 2.1.332 | 0 | 无分母 | blocked |
| Codex | 0.172.0 | 0 | 无分母 | blocked |
| Antigravity ACP | 1.5.23 | 0 | 无分母 | blocked |

三者的当前指纹与登记指纹不匹配，各自最新 readonly 为 inconclusive、review_contract 为 fail。原生实验仅覆盖所述配置。旧 DSH 登记不在当前受支持的产品 harness 集合中。所有登记均保持原状态。[读取生产认证状态的同次快照](gate-upgrade-20261211.json)

## Gate 升级与历史账本

生产账本查询到 0 个 DONE。旧 P5 账本的一致性副本列出 16 个受影响的 DONE，并逐笔写入 16 个 `gate.reassessed`。用实际冻结 base/tree 在搬迁后的 Git 对象库重算，16/16 均通过规模门禁。16 笔均缺少原任务的风险档回执，无法确认历史高风险双审的适用性，综合复评均为 **blocked**。原完成回执、任务、候选、检查、审查和 Gate 回执的整体摘要在复评前后相同。第二次投递同一复评结果，追加数为 0。[逐笔清单、原回执摘要与复评原因](gate-upgrade-20261211.json)

指挥台的 `POST /api` 接受下表的 method 和 params。复评只覆盖这次升级变化的两条规则。原 task.completed 和 evidenceHead 保留，当前规则包下新完成的任务不进入本次清单。

| method | params | 结果 |
| --- | --- | --- |
| `gate_upgrade_list` | `projectId` | 列出该项目的受影响原完成回执、来源版本、目标版本和最近复评状态 |
| `gate_upgrade_reassess` | `taskId`、清单中的 `completionId` | 所有者追加逐规则结果与证据引用，重复评估相同证据返回原记录 |
| `task_report_get` | `taskId` | `gateReassessments` 列出追加历史，包括缺失、同族、超限等原因 |

离线对照另覆盖历史同族拒绝、异族通过、缺少候选阻塞，以及项目范围与复投幂等。规则夹具在 v0.8.5 的结果如下。区间采用与真实审查相同的算法，度量范围仅限各行的预设样本。

| 确定性规则 | 应拒 / 应放行 | 漏过 | 误拦 | 两项各自的 95% 区间 |
| --- | ---: | ---: | ---: | --- |
| 模型族比较 | 4 / 4 | 0/4 | 0/4 | 0%～60.24% |
| 冻结 diff 规模 | 4 / 4 | 0/4 | 0/4 | 0%～60.24% |

未知模型另有专门的阻塞断言。可用下列命令复验。原生与协议对照均会产生模型用量。

```sh
npm run build:test
node --test apps/server/build/tests/unit/{risk-delivery,review-upgrade}.test.js
node apps/server/build/tests/live/reviewer-calibration.js
node apps/server/build/tests/live/reviewer-calibration.js --messages
node apps/server/build/tests/live/gate-upgrade.js
```

最终工作区验证通过。`npm run check` 完成类型和格式检查。`npm test` 的服务端及浏览器用例 492/492 通过，Web 单测 122/122 通过。
