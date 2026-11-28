# 0021：起草页按需选择开发工具与模型（默认自动，允许改派并提示）

状态：accepted（2026-11-23）。实施：planned（随 P6.2 实施）。

## 背景

在现有设计中，任务起草页没有暴露开发工具或模型的选择入口：协调者、讨论会话、开发与审查全部由规则自动分配并沿用工具本机默认模型。用户在起草不同复杂度的任务时，常希望按需指定某个开发工具或具体模型（例如简单改动用更轻快的模型，复杂重构用更强的模型），同时不希望在每次起草时都被迫做额外选择，也不希望换个模型就要重跑整套能力认证。

## 选择

- **默认自动，按需先选工具再选模型**：草稿默认保持“自动分配（按规则路由）”。需要指定时，在草稿页先选一个开发角色已通过认证的 Integration（Claude Code、Codex、DSH 或 ACP Agent），再选该工具下的模型；模型默认“跟随工具默认”（不传覆盖参数），也可从可用列表（ACP 工具来自最近探测到的 `configOptions[id=model]`，Claude Code / Codex 来自本机配置与常用预设）选择或手动输入模型 ID。
- **仅作用于开发与修复阶段**：该选择只影响 `DEVELOP` 与 `FIX` 阶段。独立审查（R2）继续严格遵守“与作者不同 harness”与同源审查设置，协调者起草（R26）与讨论会话（R30）保持各自默认设置，不受此选择影响。
- **与能力认证解耦**：开发与修复角色要求的四项能力（`execute`、`stop`、`workspace_write`、`check`）均属于工具外壳与宿主边界，更换模型不触发重新认证；但每次执行照常记录实际运行的 `harness / provider / model`。模型列表获取只读本地配置或最近探测缓存，不额外调用模型推理、不消耗额度。
- **不可用或故障时允许自动改派并提示**：
  - 未通过开发角色认证的工具在草稿页不可选，并附“去认证”链接；当前额度受限的工具允许选中并提示“当前额度受限，启动时将自动改派”。
  - 首次派工（R3）或中途因 quota/auth 触发改派（R4）时，若用户指定的工具因 `quota_limited`、`role_unverified` 或 `failed_this_attempt` 被排除，Router 自动改派给另一合格开发工具，**清除原工具的模型覆盖参数**（使用新工具的本机默认模型，绝不跨工具透传模型名），在 `RoutingDecision` 中记录原指定与偏离原因，并在进行中视图与汇报卡 L1 标注为偏差。
  - 若工具因模型名不存在、不支持或无权限启动失败，归类为 `failureKind = 'invalid_model'`，不盲目自动重试同一非法模型名，也不静默降级，直接进入 `WAITING_INPUT` 并给出错误摘要，由用户选择“改回工具默认模型并重试”或“更换开发模型”。
- **边界与安全**：
  - 仅用户本人可在 DRAFT 阶段的本地渠道设置，外部推送（`baton_propose_task`）与协调者不得代选或覆盖；DRAFT 内调整不计人工介入，启动时随授权快照锁定。
  - 模型 ID 做严格白名单字符与长度校验（禁止前导 `-`、空白与控制字符），传参只走 argv 数组或 JSON-RPC 参数（Claude Code `--model`、Codex `-m`、ACP `session/set_config_option(model)`），不经 shell 拼接。

## 影响

- **requirements**：R3 新增第 9 条（开发偏好排序、改派清除模型覆盖与偏离记录）；R6 新增第 14～18 条（默认自动、选工具与模型、与认证解耦、仅限开发/修复、`invalid_model` 阻塞、外部渠道不可代选）；术语表“偏差”增加“偏离用户指定的开发工具或模型”。
- **design**：第 4 节 `route()` 扩展 `developerPreference` 与偏离输出；第 5 节新增 `failureKind = 'invalid_model'`；第 7 节新增 `draft_developer_preference_set`、`integration_models_list`、模型传参映射与校验；第 9 节偏差列表同步；v6 schema 的 `tasks` 增加 `developer_integration_id`、`developer_model`，`integrations` 增加 `model_options_json`；新增 Property 113。
- **tasks**：任务 18.1、19.3、19.14（Property 113）、26.1、29.2、29.3 补充对应工作项，随 P6.2 实施。
- **原型**：更新 `docs/prototypes/v2/02-draft.html` 与 `docs/prototypes/v2/README.md`。

## 验证

Property 113 性质测试（开发工具/模型指定、改派清覆盖、审查与协调者隔离、`invalid_model` 校验与阻塞）；`02-draft.html` 原型交互与视觉验证；P6.2 实施时在 `work/p0` 隔离仓库实测三类 harness 的模型参数传参与实际返回 `actual_model` 一致性。

## 相关

requirements R3、R6、R8；design 第 4、5、7、9 节与 Property 113；决策 0005、0018、0019。
