# 文档职责与更新规则（DOCUMENTATION）

## 唯一职责

| 文件 | 保存什么 | 何时更新 |
| --- | --- | --- |
| `AGENTS.md` | 工程规则、P0 约束、提交规则、阅读入口 | 规则、目录职责或命令改变 |
| `README.md` | 当前能力摘要、安装与各阶段入口命令 | 使用方法改变 |
| `CONTRIBUTING.md` | 外部贡献者的环境、检查、提交与评审流程 | 开发命令或贡献流程改变 |
| `SECURITY.md` | 安全边界与漏洞报告方式 | 安全边界或报告渠道改变 |
| `CHANGELOG.md` | 面向用户的版本变更记录 | 用户可见行为改变或发布版本 |
| `LICENSE` | MIT 许可证 | 许可证或版权人改变 |
| `PROJECT.md` | 已实现与已验证能力、已知缺口、当前目标 | 阶段验收完成或能力改变 |
| `TASK.md` | 当前阶段的活跃任务、验收条件、待确认项 | 任务开始、范围变化、验收完成 |
| `DECISIONS.md`、`docs/decisions/` | 长期决策、理由与取舍 | 出现需长期保留的决策，或替代旧决策 |
| `docs/internals/specs/coordinator-command-center/` | 主规格：需求（requirements.md）、技术设计（design.md，唯一副本）、实施任务（tasks.md） | 需求或设计改变时先改这里，再同步下面的文档 |
| `docs/internals/specs/cross-agent-memory/` | 跨 Agent 项目记忆独立规格草案（决策 0020） | 记忆检索与提取设计改变时更新 |
| `docs/internals/roadmap.md` | 阶段顺序、依赖、出口与状态 | 阶段顺序、范围或状态改变 |
| [任务 42 并行操作手册](internals/parallel-42.md) 与 [只读任务卡](../tools/task-42.mjs) | 各轮文件归属、操作指令、交接和验证分工 | 并行安排变化。断点仍在 TASK.md，产品验收仍在主规格 |
| `docs/internals/product-spec.md` | 用户流程、产品规则、状态、P0～P7 验收清单 | 产品行为改变；验收勾选附证据 |
| `docs/internals/architecture.md` | 边界、数据流、数据模型、D-01～D-03 详述 | 模块、契约或数据所有权改变 |
| `docs/internals/design-system.md` | 设计原则、布局、组件行为、动效与交互规范 | 交互或行为规则改变 |
| `docs/internals/visual-spec.md` | 视觉令牌、字体、形状、阴影与组件外观（参照 ElevenLabs 产品端实测） | 视觉规则改变；与 `apps/web/src/styles/tokens.css` 同步 |
| `docs/internals/competitive.md` | 竞品对照与差异化 | 竞品或定位改变 |
| `docs/history/design-v0.6.md` | v0.6 设计基线 | 历史文档，不再更新 |
| `docs/reports/pN/` | 阶段 README、REPORT、evidence.json、检查与测试输出 | 阶段验收时 |
| `docs/prototypes/v2/README.md` | 原型页面、状态参数与对应需求 | 原型改变 |
| [v3 委托与验收原型](prototypes/v3/README.md) | 任务 42 的交互入口、逐屏桌面与窄屏图、关键路径和需求映射 | 新增或修订原型时保留旧版本 |
| [v3 屏 01 对话草稿卡增量](prototypes/v3-01-chat.html) | 单独保留对话中试用的收起、展开、勾选和撤销样例，使用演示数据 | 对话交互改变时另存版本 |
| `apps/web/`、决策 0016 | Web 指挥台的技术栈、目录规则与验证结果 | 前端依赖、构建方式或边界规则改变 |
| `packages/harness/README.md` | Python 监管代码的目录、指纹约束与测试命令 | harness 目录、指纹范围或命令改变 |
| `packages/harness/SETUP.md` | P0 实验与运行时 Python 的依赖安装、真实实验命令与权限边界 | 依赖、实验命令或边界改变 |

一次改动只同步相关文档。例如契约修改流程变化：先改 requirements.md 与 design.md，再同步 PRODUCT_SPEC、
ARCHITECTURE 和对应原型；不因此新增决策记录。

## 事实与预期

用户当前明确要求优先。已接受的决策约束产品与架构预期；规格与专项文档表达约定；代码和实际运行结果证明实施状态。
它们冲突时说明差异，不修改文档掩盖缺陷。

状态分开写：planned（已设计）、implemented（代码已有）、verified（有运行证据）。自动测试、模拟 driver、
真实 harness 集成与实际用户效果的证据不能互相替代。真实推理、取消或恢复被阻塞时，P0 及各阶段出口不记为通过。
不在任何文档、日志或证据中写入凭据。

## 控制上下文体积

`PROJECT.md` 只保留当前事实，`TASK.md` 只保留当前阶段的队列。完整历史放在 Git、`pN/` 报告与决策记录中，
被替代的文档标为历史（如 `DESIGN.md`）。不要求每个 agent 每次读取全部规格、全部报告或全部原型。

## 交付前

1. 根据 diff 找到受影响的文档职责。
2. 同步行为、配置与状态，保留未验证边界。
3. 按 [AGENTS.md](../AGENTS.md#验证与交付) 在阶段末统一运行 `npm run check` 与 `npm test`。分步交接复用有效证据。真实集成另按阶段报告记录版本、命令与结果。
4. 提交前检查 `git diff --cached --stat` 与 `git diff --cached`，按 AGENTS.md 的提交规则提交。
