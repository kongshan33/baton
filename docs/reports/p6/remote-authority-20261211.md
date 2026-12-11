# 远端裁决演练与真实 CI 对账 · 2026-12-11

## 引导标签

已将附注标签 [baton-trust-bootstrap-v1](https://github.com/kongshan33/baton/releases/tag/baton-trust-bootstrap-v1) 推送到 `kongshan33/baton`。通过 `git ls-remote` 读回标签对象 `2fb3216ea68628277c859e0b22e5833296cada4d`，解引用到提交 `9ac876f5d76c0d387e4551d6e0bc1a931b5dc032`，与创建前读回的远端 main 一致。该标签为未签名的演练引导标识；独立核对和固定完整对象号是此次建锚步骤。该提交的仓库 CI 有失败记录。

## 接收端演练

在 macOS、Node 24 和 Git 环境中从仓库根运行 `node tools/remote-authority/rehearse.mjs`。脚本先核对标签对象和解引用提交，在新的隔离目录导出固定内核，按锁文件安装依赖并构建。演练使用本地 Git bare 接收端、真实 push 与 pre-receive 钩子。初始 main 在安装钩子前由演练控制端建立。

- **裁决输入**。接收端以当前 main 的完整 SHA 为 base，只接收其直接单亲子提交。base 中的演练契约限定任务、版本、检查输入与期望输出。控制端从候选 Git 树提取加法夹具的实现 blob，在新目录和只读断网 Seatbelt 中运行，独立比对两个输出。使用固定内核的离线 trailer/Gate 1 验证器、证据链校验器和 Gate 3，要求每个检查通过且无 flaky。该演练只实现这个无依赖检查集。
- **签发与接收**。控制端验证本地链头，并把独立重跑产生的远端链头、项目、目标 ref、base、commit、tree、契约摘要、策略摘要、规则版本、内核对象号绑定到 Ed25519 签名。接收钩子验证精确候选。实现文件以外的改动归入最高风险，接收还需要另一把钥匙对同一声明签名。两把密钥均为演练临时密钥；人工批准在本轮由独立测试密钥模拟。
- **留存与复核**。逐项接收结果、最终接收 ref、公钥、签名和 Gate 3 回执见[机器回执](remote-authority-20261211.json)。只有公钥和测试数据写入报告。演练用控制目录、候选工作区和私钥在退出时删除。

### 托管验收与换锚

演练账号使用 GitHub Free，专用[公开演练仓库](https://github.com/kongshan33/baton-authority-rehearsal)仅含合成算术夹具、裁决程序、公钥和工作流。初始 main 的夹具 JSON 在预检时发现换行转义错误。修正后建立独立受保护目标 `certified-main` 并设为默认分支，全程保留旧分支保护。原项目 `kongshan33/baton` 的 main 未修改，本次 GitHub API 读回该分支 `protected=false`。

| 托管用例 | 实际观测 |
| --- | --- |
| 健康候选 | [PR #1](https://github.com/kongshan33/baton-authority-rehearsal/pull/1) 在无签名状态时合并 API 返回 405，直接推送被拒。受保护分支上的 [macOS 作业](https://github.com/kongshan33/baton-authority-rehearsal/actions/runs/48687160316) 从引导标签构建旧内核，验证 base 契约并重跑两项检查后签发。接收器核对签名、当前 base、树和 PR head，发布状态，用演练接收凭据快进。GitHub 返回 merged，目标 ref、PR 合并提交和签名 commit 三者均为 `5db7831dd1d69c2cdd948cbaba5f1e79e74657ea`。 |
| 修改控制规则 | [PR #2](https://github.com/kongshan33/baton-authority-rehearsal/pull/2) 的[技术检查](https://github.com/kongshan33/baton-authority-rehearsal/actions/runs/48687185416)通过，签名声明标明高危。接收器因缺少另一人对本次声明的批准而拒绝。独立真人批准后的正向托管用例未运行；保留 PR 供核查。 |
| 候选删除检查并交付错误结果 | [PR #3](https://github.com/kongshan33/baton-authority-rehearsal/pull/3) 的[旧内核 Gate 3](https://github.com/kongshan33/baton-authority-rehearsal/actions/runs/48687209020) 以 base 中原来的断言判失败，该 run 产生 0 个签名 artifact。 |
| 写权限边界 | 普通管理员 SSH 身份在技术状态已绿后仍被规则集 GH013 拒绝。部署密钥只被授权通过“谁可以更新目标”的规则集，还须满足另一层 PR、CODEOWNERS 和严格状态要求。用同一部署密钥直接推送一笔无 PR、无检查的新提交仍被 GitHub 拒绝；目标 SHA 保持在 #1。 |

[远端规则、作业和可离线验签的回执](remote-authority-github-20261211.json)保存了目标树和两条链头。托管签发密钥保存在仅允许 `certified-main` 的 GitHub environment，候选在断网只读的子进程中运行。PR 作者不能给自己的高危改动出具独立批准。状态检查的发布者字段未绑定专用 GitHub App；因此准入另外依赖“仅接收器可以更新目标”的规则集。受控仓库在演练时只有一把可写部署密钥，结束后已撤销，本地临时私钥已移除。仓库管理员修改规则、注册其他部署密钥属于信任边界。

**复跑入口。** 从新的受保护 base 建立单亲候选和 PR，向受保护分支 dispatch [judge.yml](../../../tools/remote-authority/github/judge.yml)，传入 PR 编号、base SHA、候选 SHA 和本地证据链 JSON。检查成功后用 [receive.mjs](../../../tools/remote-authority/github/receive.mjs) 核实签发来源及精确绑定；参数依次为受信控制端仓库目录、PR 编号、run ID 和仅用于演练仓库的临时接收密钥路径。高危改动还需不同身份在对应 SHA 上批准，并在批准中写入签名声明的摘要。生产发布另行实施，包括生产规则、密钥托管和真实项目检查集接线。

首次生产建锚需独立批准并固定发行提交、标签对象、构建来源和验证公钥。换锚时为新版本创建新的不可复用标签，让旧内核验证新版本和门禁语料，保存独立审批和新旧公钥指纹；演练通过后更新受保护的验证配置。在途候选按新锚重验，历史回执保留原验证材料。撤销受损密钥后停止接收其新回执。

## 第 6 项 · 一笔真实事件

| 字段 | 读回结果 |
| --- | --- |
| 来源 | [GitHub Actions CI #7](https://github.com/kongshan33/baton/actions/runs/47687153032)，run ID `47687153032`，2026-12-06 18:44:59 UTC 创建 |
| 归因键 | `kongshan33/baton` 映射本地项目 `baton`，`push`，`main`，`9ac876f5d76c0d387e4551d6e0bc1a931b5dc032` |
| 结果 | 已完成，failure。[test 作业](https://github.com/kongshan33/baton/actions/runs/47687153032/job/146201163247) 的 check、build 步骤成功，npm test 失败，后续 harness 步骤跳过。 |
| 本地核对 | 生产服务状态库中项目目标分支是 main，merge_entries 共 0 条。用 GitHub REST 返回的已完成 run 重建 workflow_run 完成通知，实际送入运行中的本地服务 `baton observe baton workflow_run`，返回 `{"recorded":0}`。delivery_signals 复核为 0。 |
| 结论 | 真实 CI 失败，归因结果为“无匹配合并”。当前项目合并分母为 0，逃逸率无样本。本次为人工回放；自动 webhook 送达和真实正向匹配仍待验证。 |

后续正向验收应选从 Baton 队列真实合并并推送的一笔交付，按压缩提交 SHA 核对远端结果与本地条目，再重放一次确认去重。保留本条未匹配观测，避免用普通 main 提交补造合并记录。
