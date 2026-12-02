# 0005：按渠道判定权限，指挥台与本机 CLI 为最高权限

状态：accepted（2026-11-18，部分由 [0022](0022-cli-ops-and-verify-only.md) 替代：本机 CLI 不再承载业务与高风险确认，全部收敛到 Web 指挥台）。实施：P6.1 已实现 `identity + channel` 单点检查，渠道收窄待 0022 落地。

## 背景

P4 中 CLI 与 MCP 共用同一种 Bearer 令牌，只按角色判定权限，MCP 调用方（含协调者）可以触发高风险操作。

## 选择

调用身份拆成 identity 与 channel，签发凭据时固定。Command_Center 与本机 CLI 同为最高权限渠道；高风险操作（确认撤销、修改契约、添加 ACP Agent、试跑检查、开启依赖安装脚本等）只接受这两个渠道，在 `App.dispatch` 单点检查。
答复问题（包括阻断性问题）不属于高风险：MCP 与 Telegram 可以答复，但来自协调者或 Agent 的 MCP 答复被拒绝。

## 影响

需要修改 P4 的凭据与权限模型（tasks 13.1～13.3）。

## 验证

权限相关性质测试与 P6 权限渠道验收条目。

## 相关

design DD-1、DD-2、DD-13、DD-15；requirements 权限渠道相关条款。
