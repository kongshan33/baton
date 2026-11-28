# 0001：定位为可信交付层，不与竞品对接

状态：accepted（2026-11-18）。实施：planned。

## 背景

herdr、t3code、orca、multica、paseo 都能并行运行多个 coding agent，单纯的“多 agent 编排”会被覆盖。

## 选择

Baton 的差异化放在交付可信度上：证据绑定的 DONE 门禁、程序编排的独立审查、能力认证、确认停写后的交接、持久化事实。
不作为竞品产品的后端，也不与它们对接。

## 影响

需求与验收优先覆盖上述能力；界面以“少操作、少操心”为原则，只在关键处请用户确认。

## 验证

由各阶段出口条目验证，P5-05 与 P6 的门禁类条目是主要证据。

## 相关

[COMPETITIVE](../internals/competitive.md)、PRODUCT_SPEC「差异化定位」。
