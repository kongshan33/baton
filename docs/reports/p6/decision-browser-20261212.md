# 41.4.5 Web 入口与完成卡联调

共同基线 `dbf37bdea6da9d656a7fd2af12ff650ae495e8db`，支线 `codex/41-ui-acceptance`。基线含 [41.3 停写语义](execution-20261212.md)及[第二轮整合](round-2-integration-20261212.md)。按[原始页面对照](user-decision-matrix-20261212.md)、[字段清单](user-decision-fields-20261212.md)和[任务 41.4](../../internals/specs/coordinator-command-center/tasks.md#task-41-4)核对。主线提供正式的完成卡和权限，测试独占[独立浏览器用例](../../../apps/server/tests/acceptance/decision-browser.test.ts)。

## 联调输入与复现

2026-12-13 在本机用 A 的 `8f9d939cc7bfb4464389b85ddaa92105b59481ba` 做联调。以下各行的产品版本均为该提交。用 `git archive` 在本工作树的 `work/p0/` 下展开隔离副本，仅叠加独立测试文件。对 Web 和服务端源码、原服务端用例、harness 与包清单等 525 个文件逐一核对 Git 对象哈希，一致。正式 Web、HTTP、事件流、SQLite、调度器与本地检查，使用脚本执行者和临时仓库。Node 24.15.0，Chrome 158.0.8127.108，375 × 812 CSS 像素，中文界面。

在上述产品版本放入[该用例](../../../apps/server/tests/acceptance/decision-browser.test.ts)后从仓库根运行。需本地 Chrome、`/usr/local/bin/python3` 与[检查环境](../../../packages/harness/SETUP.md)的 psutil。本工作树最初缺少虚拟环境，准备样本时检查试跑返回 timeout。按仓库说明在 `work/p0/venv` 安装 psutil 7.2.2 后，样本构造完成。构建保留既有 PostCSS 与分块大小提示。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run build:test
npm run build:web
node --test apps/server/build/tests/acceptance/decision-browser.test.js
```

## 任务、预期与观察

下表用本次隔离任务和候选的前八位追溯。重跑会生成新编号。“仅返工”检查可用入口，未要求提交有效返工或真实合并。

| 场景 | 输入与操作 | 预期 | 实际与证据（`8f9d939`） |
| --- | --- | --- | --- |
| H7 | 窄屏查看当前候选，Tab 到核对链接，Enter 下钻，刷新 | L3，入队和返工均可用，焦点可见，页面不横向溢出 | `56d77775 / 3671448b`。L3，AC-1 审查、AC-2 执行。进入保证度声明，刷新后仍是原候选，两项可用。 |
| K4 | 同族的不同审查工具 | 完成卡显示 L2，系统许可与额外发布要求分开 | `421db077 / 3d9c7bca`。L2，两项可用。页面与服务端级别一致。 |
| D9 | 在临时库模拟原检查记录已清除，刷新 | 展示原始证据缺失，刷新不恢复入队 | `e77018ee / 9c87fa12`。L3，AC-2 未知，无检查引用。补测 `592bef3a / 82f05da5` 显示已清除、验收证据已失效，刷新后仍无入队，仅返工可用。 |
| R1 | 清空测试项目目标分支，打开退回表单 | 仅可返工，给出无法入队的原因 | `b5cd8037 / 70b36ef0`。“未设置目标分支，无法入队。”键盘展开退回表单。 |
| R2 | 展示后通过渠道头将权限降至 MCP，再读同一卡 | 拒绝旧页面提交，重新核对后只读 | `a780e0cc / 5d94c600`。HTTP 403，提示刷新。再次读取两项权限均为否，两个按钮均无，新增条目 0。 |
| R3 | 入队请求发出后，服务接收前在临时仓库切换目标分支 | 绑定原报告版本，拒绝旧操作，不自动重试 | `fb99c05d / ffab427c`。原版本只提交一次，HTTP 409，提示刷新。重读版本已变化，两项可用，新增条目 0。 |
| R4 | 打开退回表单后，在隔离数据中解除当前候选绑定 | 旧返工被拒，刷新不恢复入口 | `5bf439c2 / 2d3c9d4e`。提交携带原项目、任务、候选、契约与报告版本。HTTP 409，显示原操作过期及版本不匹配，刷新前后均无写操作，新增任务 0。 |
| N1 | 项目 p 的铃铛打开 p2 的派工待办，两次查看并刷新 | 事项只有一条，链接仍定位到原项目、任务、请求与决定 | 任务 `bbb84e57`。两次打开都只有一个对应链接。切到 p2，刷新和从舰队返回后，地址与卡片仍对应同一请求，服务端待办数 1。 |
| N2 | 审查者指纹失效，键盘打开舰队详情后退出 | 显示受影响角色和原因，Esc 后焦点返回，不能以旧证据派工 | 同一任务。服务返回 `role_unverified` 和 `identity_changed`。Tab 到 reviewer，整卡焦点可见。详情显示执行环境指纹已变化。Esc 后焦点回到原入口，审查者未选中。 |
| N3 | 断网时从另一客户端取消阻塞任务，重连，再打开旧链接 | 连接状态更新，旧入口不再显示原动作 | 同一任务。令 Chrome 离线并断开隔离服务的既有连接，顶栏连接标志由真变假。服务确认 CANCELLED。重连后标志恢复，页面提示事项已处理或变化。旧链接无重试按钮，待办数 0。 |
| S1 | 活动任务取消，脚本执行者延迟停写，刷新后补回执 | 受理后仍等待，未停写保留占用，确认后才显示已取消 | `3dd5b81c`。回执 `stopRequested=cancel`，先观察到 stopping，刷新时为 unknown。两次 `stopConfirmed=false`，同一运行仍持有工作区，不再提供取消。释放模拟执行者后显示已取消，任务 CANCELLED，确认停写，占用清除。 |

N1～N3 共用一次运行。事项 `task:bbb84e57-01bd-4839-9c25-116bac4ac122`，请求 `ce99e4a1-e5a2-4010-91b3-177b2a9efdb0`，派工决定 `13c8c14b-8571-4236-8462-fa33c702c65e`。窄屏测量点覆盖三类完成卡、退回表单、通知面板、阻塞任务、舰队抽屉和停写等待。固定视口与文档宽度均为 375，检查的可见操作未超出左右边界。

## 定向验证过程

| 运行 | 结果 | 后续处理 |
| --- | --- | --- |
| 初次执行上述独立文件 | 7/8 | N1～N3 的任务 `4f6af6ee`、请求 `edc616e0`、派工决定 `f6d83f8b` 定位正确。用例在舰队中只查按钮轮廓。[样式](../../../apps/web/src/components/AgentFleet.module.css)将焦点框画在整卡。用例改查按钮的键盘焦点和整卡的实线轮廓。 |
| 定向 D9 与 N1～N3 | 1/2 | D9 补验刷新后授权。任务 `865ce070`、请求 `2a3492c8`、派工决定 `77fecd0c` 定位正确。舰队抽屉在滑入时被测到 5 个按钮越界。保留相同边界断言，改为等待抽屉自身动画结束再测。 |
| 定向新增 R4 与 N1～N3 | 2/2 | 过期返工、焦点回归、抽屉宽度和重连通过。只调整独立用例，无生产页面改动。 |

同一产品快照下，9 个独立用例分别取得通过记录，N1～N3 连续使用同一任务。未重复整组，未跑全量。为保留已交给 A 的展示构建，复测编译到单独目录。

```sh
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir apps/server/build-recheck
node --test --test-name-pattern='^41[.]4[.]5 (D9|N1-N3) ' apps/server/build-recheck/tests/acceptance/decision-browser.test.js
# 调整抽屉测量并增加 R4 后重新编译至同一目录，再运行下列两例。
node --test --test-name-pattern='^41[.]4[.]5 (R4|N1-N3) ' apps/server/build-recheck/tests/acceptance/decision-browser.test.js
```

## 展示版本

提供给 A 的 41.4.6 展示入口使用原 `apps/server/build/` 产物，视口设为 1280 × 800。用例的自动化模式设为 375 × 812。真人记录可用下表第一行的 SHA-256 区分版本。重新构建时需记录实际哈希。

| 文件 | SHA-256 |
| --- | --- |
| 展示用 `apps/server/build/tests/acceptance/decision-browser.test.js` | `2ace27f0169074151355ac15e0772271bd85a3ef35b7dc66c6565ea064c320e5` |
| 复测用 `apps/server/build-recheck/tests/acceptance/decision-browser.test.js` | `95c5cd1e817543825c1fe7109ef51aff1ce501f352403b5e267856a929bd2145` |
| 本支线 `apps/server/tests/acceptance/decision-browser.test.ts` | `9a422439f06c40957d9bfd53862efc97e70bab0ca2d13391139cc0e8dbb4a0c2` |

核对两份编译脚本后，三类任务生成方式、展示界面和真人操作流程一致。新版在 D9 展示就绪前增加了无入队授权及无入队按钮的断言。自动化路径另加 D9 刷新、R4 返工、主动断开隔离连接和抽屉动画等待，调整了焦点断言与越界诊断。Web 与服务端产品代码保持同版。

## 复用边界

资格变更、清除和版本错配在隔离数据中构造。R2 使用服务端支持的降权请求头，R3 在放行浏览器原请求前变更目标，未替换任何 HTTP 响应。N3 通过取消关闭事项。恢复真实资格后的重试与最终交付、系统通知的重复投递和菜单栏原生交互由 A 另证，既有 [41.2 完整派工恢复](routing-20261212.md)未重复执行。S1 覆盖脚本 Agent 的执行权，不外推到真实模型、Git 或检查进程。浏览器记录不计入 [41.4.6 真人计时](decision-timing-20261212/facilitator.md)，不据此签收阶段。
