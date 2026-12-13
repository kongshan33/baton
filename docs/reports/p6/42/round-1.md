# 第一轮交接 · r1.2

2026-12-13 · A0、A1 发布准备。42.1.1～3 尚未签收。A 只接入共享声明、存储和示例。未运行产品测试，未启动服务或升级本机实例。部署和真实推送均不在本轮范围。

## 共同起点

- [改版前产品与观察口径](baseline.md)为 `4ad19ce272670025fec55b36a352053504afc921`。A0 方案为 `6fe8ba99c0a1b606205f3f63dd1c439c5895f0b3`。两版 apps、packages 各自 Git 树相同。v3 树为 `40144ec2adfcbd2c1327afb0761ce6fc2e69a165`，含 48 张桌面、48 张窄屏原图及 11 份源码与索引。
- 发布提交从 `git rev-parse codex/42-r1.2-base` 取得。每条线在自己的工作区运行 `node tools/task-42.mjs B1 --ready`，替换末尾操作码。先核对整个委托路径，再按下面的交接检查边界。暂停和恢复遵循[并行手册](../../../internals/parallel-42.md#交接与恢复)。
- 只使用隔离库。v11 启动迁移会备份已有数据库并新增一张表。业务故障路径仍在。v10 程序拒绝较新库，切回旧产品时使用原版隔离副本，禁止改低 user_version。A0、A1 没有将迁移应用到用户库。

## 工作区与版本修正

桌面端未能关联最初的长目录名。A 使用 Git 移动新建的三个工作区后，桌面端已回读三个关联。保留 r1.1 接口提交 `d35c38fc66ae70e4a860399c5ba5f15ad84dd4c8` 和旧分支。r1.2 只校正操作路径、发布编号及任务卡读取，产品接口和验证预算不变。

| 操作 | 已关联的工作区 | 领取命令 |
| --- | --- | --- |
| B1 | `/Users/river/.codex/worktrees/42b1/Baton` | `node tools/task-42.mjs B1 --ready` |
| C1 | `/Users/river/.codex/worktrees/42c1/Baton` | `node tools/task-42.mjs C1 --ready` |
| D1 | `/Users/river/.codex/worktrees/42d1/Baton` | `node tools/task-42.mjs D1 --ready` |

## 先看这三处

1. [唯一设计的 42.1 节](../../../internals/specs/coordinator-command-center/design.md#421-合并状态与可恢复事实--r36)和[需求 R36](../../../internals/specs/coordinator-command-center/requirements.md#requirements-42)。[类型](../../../../apps/server/src/domain/types.ts)是共用字段来源。Web 只做 type import。上轮 `pushStatus`、`execution`、取消字段与旧待办仍保留。
2. [类型化示例](../../../../apps/server/tests/fixtures/merge-recovery.ts)中 `missingTarget` 换成 `missingIdentity` 时，`notice` 只指第二代。`valid` 是同代重查，`stale` 是旧代撤回，应返回 409 且零写入。`unknown` 只对账，`pendingSync` 只同步本地，`rejectedPush` 才可重试原推送。示例不提供真实授权。
3. [存储接口](../../../../apps/server/src/store/merge-blocks.ts)提供 `readMergeBlock`、`readMergeRecoveryBinding` 以及只在 Store.tx 事务内使用的 `recordMergeBlock`、`clearMergeBlock`。同因 `changed=false`，禁止重发通知。清除必须携带原代次。读回绑定仅用于判旧。业务资格和外部事实仍需重读。[迁移用例](../../../../apps/server/tests/unit/migrations.test.ts)已编写，留到集中回归。

## 分工和接入

| 操作 | 分支 | 交给下一线的内容 |
| --- | --- | --- |
| B1 | `codex/42-r1.2-b` | 42.1.1 先用 [旧反例](../queue-stall-20261213.json)和中间祖先样例从显式入队取证，再做 42.1.2、42.1.3。独占 merge、merge-replay、operations、projects 实现。向 C 提供队列 recovery，向 D 提供 MergeEntrySnapshot 与 NeedsYouListItem 的 mergeBlock、稳定 itemId 和链接。向 A 提供可复用的重查、撤回和仅同步入口，说明事务与原操作归属 |
| C1 | `codex/42-r1.2-c` | 42.1.2、42.1.3 独占 Web。[22～27](../../../prototypes/v3/walkthrough.html#22)和移出确认按示例实现。只在服务端明确允许时向 merge_recover 送绑定和动作。过期、超时和仅受理都要重读，不替用户重投 |
| D1 | `codex/42-r1.2-d` | 42.1.2 独占 server/needs-you、notify、menubar-status。依赖 B 的投影，按示例准备，不改 projects。须核对原项目、任务、条目和代次，过期回失效页。失权、断线和通知失败各有反例 |
| I1 | `codex/42-integration` | A 按 B1 → D1 → C1 审阅接入。核对 v11 升级与旧库、tick、merge_recover 的 Web 权限、旧命令防绕过和原操作对账，未完成接入前不开放新动作 |

A1 静态核对使用仓库 TypeScript 配置，仅对本次 9 份 TypeScript 文件读取语法和语义诊断，结果为 0。改动代码的 Prettier 检查通过。没有运行迁移用例、队列回归或真实 Git 交付。B1 核对推送结果时特别检查 `awaiting_remote_proof` 和 `unconfirmed`，无法证明已拒推就保留未知。

本轮只预排 B1 修改前和 I1 接入后各一组 `queue-recovery.test.ts`。中间祖先是否能复现以 B1 的实际记录为准。C1、D1 同步提交用例，默认不运行。保留未验证结果，不替代 41.4 真人及 41.5 日常证据。
