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

## I1 接入 · i1.2

本地集成已完成，尚未签收 42.1。起点为 `2c385721e4b6ed8018be74a01c6a27a517ed566a`。三条线均有本地回执，工作区干净，交付前的 `--ready` 通过。按下表逐笔检查，每笔暂存差异与原提交一致。

| 操作 | 支线原提交 | 集成提交 |
| --- | --- | --- |
| B1 反例 | `ca046a24196c2164f73ad231789bf4c6ef01b353` | `6664aaa76e150badbef01056c1ff0d0166fc5e3e` |
| B1 控制器 | `31967aded3084c4e31c0416122640c0d89f5a63a` | `4794086beca5ef6c7061dcb08f385538d02c789a` |
| D1 通知 | `1c5510bbbea57d7c665f280fdb68ad39125065ec` | `ae997b821190ec34b3ac535f7b8d6612cb023cdf` |
| C1 Web | `4473131598b26675084dcc0a1ee233bdcfe1e7c9` | `cc497bb84585ad28f75082c79d2309017905e3d6` |
| I1 接线与回验 | A 在集成分支提交 | `96e0b2fe6737e251fbec73576b76a42df0698866` |

### 42.1.1 复现与版本

B1 原提交正文记录，首次准备夹具缺少隔离 venv，补齐 psutil 7.2.2 后旧版 0/2。目标消失和邮箱缺失均为零事项，无原因和代次，另一项目可推进。第二例推送一次，远端为 `59619ab761b0b82c3bdeb9af8590502e95e1d354`，本地停在 `9f00ae622d0f40c1978aab211f2cb56cd24ce760`。原始对照见[队首观测](../queue-stall-20261213.json)。I1 使用 Node v24.15.0、Apple Git 2.39.5、Python 3.12.0 与相同版本 psutil，在隔离库运行[入口用例](../../../../apps/server/tests/unit/queue-recovery.test.ts)。模拟 Agent，真实本地 Git 与文件协议裸库。

### 42.1.2 队首、恢复和通知

- 显式入队后经 App.tick 写 v11 条目和同一事务内的 merge_blocked 事件。App.syncEvents 按游标交给 Notifier。队列、站内事项和桌面载荷同代。换因后旧链接失效。重启保留 FIFO、DONE 与原目标，另一项目正常合并。
- 四个动作均走 Web 的 merge_recover。拒绝 CLI、MCP、Agent、被收回的任务权限和附加推送选项。旧代次返回 409，旧动作不能撤回阻塞条目。未领取的移出使用当前绑定，独立于执行中的停止请求。Web 已修正旧 canCancel 对新移出动作的误拦。
- 修改推送设置会阻止旧授权继续执行。恢复设置、目标前进后重放并复验，原任务保持 DONE。通知回执、事件流、列表和兑换后打开时复核范围。仅服务端投影与重定向解析有本组证据，HTTP 浏览器和系统弹窗留待后续。

### 42.1.3 远端与本地

裸库收到提交后，能从中间父提交快进，远端 SHA 不变，pre-push 仅一次。未跟踪、忽略文件、分叉与引用更新后中断均保留用户内容，恢复检出后两端一致，post-receive 仅一次。明确拒推可重试原提交。五种未知结果注入后仅重读证明，后续对账没有增加推送。

### 验证账本

1. `npm run build:test` 成功。接入后 `node --test apps/server/build/tests/unit/queue-recovery.test.js` 首次 4/5，两个原始反例均通过。唯一失败在 42.1.2 最后一条断言。独立的随机 green_sample 深审仍在待办里，重放和合并已通过。
2. 只改测试助手，对照 green_samples 单独断言抽检项数量，继续要求合并事项清空。未修改抽检率、验收规则或产品。重新编译后仅执行 `node --test --test-name-pattern='42[.]1[.]2 recheck holds' apps/server/build/tests/unit/queue-recovery.test.js`，命中 1 项，通过 1 项。未重跑整组。
3. 改动文件 Prettier、diff 空白检查通过。Web 14 份 TypeScript 文件的静态诊断为 0。未运行迁移专项、D1 通知专项、Web 用例、Chrome、Swift、41.1/41.3 完整回归、全量检查和真实交付。v11 新库与重启已覆盖，v10 旧库升级用例仍待 V。真实 MCP、真人计时和日常样本均未启动。后续 D2 处理原生离线状态，不能用 0 表示未知。

下一步发布 A2。保留本轮全部分支、原型、回执与 41 的验收断点。
