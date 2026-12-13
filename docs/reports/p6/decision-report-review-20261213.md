# 完成卡改版专项 · 41.4.5 与 41.4.6

## 版本和边界

支线 `codex/41-ui-acceptance` 从 `dbf37bdea6da9d656a7fd2af12ff650ae495e8db` 建立。A 给出的新版产品为 `ec51c41333e97be52cd2387cd8b5d07e2648397f`，包含服务端 `d5fea92bfa5db12be7439b3da2819605a30124d1`。在本工作树 `work/p0/` 下用 `git archive` 新建产品快照，叠加[独立用例](../../../apps/server/tests/acceptance/decision-browser.test.ts)。上一轮的[浏览器证据](decision-browser-20261212.md)、展示产物及真人记录保留。上一轮报告内的脚本哈希对应当时的版本。

只核对受影响的完成卡。原 N、S、R 的证据仅适用于上轮版本，本轮没有复跑。逐一核对新版快照的 Web、服务端源码、原服务端用例、harness 和包清单等 528 个文件，Git 对象哈希均与联调提交一致。使用 Node 24.15.0、Chrome 158.0.8127.108（无头、中文、375 × 812 CSS 像素）、正式本地 HTTP 服务、SQLite、脚本执行者与隔离 Python 检查。任务从指挥台入口提交并经调度器执行，临时仓库的 `calc.py` 包含各自的运费条件。模拟证据清除仅发生在一次性测试库，未替换接口响应。

## 41.4.5 窄屏与键盘

用上述版本和本轮最终用例在新副本复现。需本机 Chrome、`/usr/local/bin/python3` 和[检查环境](../../../packages/harness/SETUP.md)的 psutil（本次 7.2.2）。不设置展示用环境变量，保留名称过滤，避免执行其他场景。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run build:test
npm run build:web
node --test --test-name-pattern='^41[.]4[.]5 shipping ' apps/server/build/tests/acceptance/decision-browser.test.js
```

以下均为 `ec51c41` 下的隔离任务，编号为任务与候选各自的前八位。每次重新构造都会生成新编号。

| 输入 | 预期 | 实际与证据 |
| --- | --- | --- |
| B8 · 正常任务 | 三道门禁分别可用 Enter、空格开合，互不影响。复核和项目历史默认收起。人工重点显示当前行为与关联行。 | `3029431d / 5f0e3eb2`，DONE。三道通过。AC-1 标明“仅经审查”，业务行为关联 `calc.py:2`。复核四组分别 14、2、1、1 条，与每组展开的回执数一致。单独打开历史可见“误拦率”。 |
| M3 · 不同边界的候选 | 检查和审查对应其任务约定。自动化另清除当前检查回执，第三道应显示缺证，不将原始通过当作现状。 | `d51a7ec3 / d063d682`，DONE。AC-1 仅经审查，关联 `calc.py:2`，AC-2 执行通过。初始三道通过。清除检查回执后重读，检查状态为 `unknown`，第三道显示“缺少证据”，Enter 展开提示缺少本次候选的有效回执。 |
| U6 · 缺审查记录 | 明确需补证据，无改动关联时说明未定位，不能从文件范围猜行号。 | `ce459fa7 / 51dd2448`，DONE。清除审查原件后 AC-1 依据为 `unknown`，无对应 `changeTrace`。人工重点显示“需补证据”“未定位到文件”，没有代码位置。AC-2 仍有执行依据，三道门禁仍显示通过。 |
| regression · 仅自动化 | 非会员满额也错误免运费。本地检查失败，第三道门禁显示未通过，区别于缺证。 | `f3690906 / d4c02fe2`，WAITING_INPUT。检查回执为 `fail`，前两道通过，第三道“未通过”。Tab 定位后用空格打开，看到规则的失败结果。 |

### 首屏、分组与键盘

- 四个场景的 `report-results` 内均有 `report-gates`。三个 `data-gate-level` 依次为 `GATE_1_BOUNDARY`、`GATE_2_SEMANTIC`、`GATE_3_SANDBOX_TEST`。标题对应边界与防作弊、语义与契约、沙箱测试。初始均折叠，三个标题边界都在 375 像素内。
- 三张 DONE 卡均核对当前候选、逐项验收依据和 `report-review-focus`。徽标为“L2 · 不同工具”，人工重点提示“未证实模型族不同”。文件与行号按 AC-1 的 `changeTrace` 实测。U6 说明门禁通过时仍可能缺少业务审查证据。
- B8 以 Tab 依次聚焦三行 `summary`，确认键盘焦点指示可见。用 Enter、空格、Enter 顺序展开，再用 Shift+Tab 逆序移焦，以空格、Enter、空格收起。每次只改变所选行，核对其余行的 `open` 状态。三行同时展开时均有规则明细。
- `receipt-audits` 与 `project-history` 均默认收起。Enter 打开复核，逐组 Tab 到边界与防作弊、语义与契约、沙箱测试、审查结论。各组用空格单独展开、Enter 收起。倒退到父级收起复核，单独用 Enter 打开历史、空格关闭，复核和门禁维持收起。
- 在初始、展开门禁、逐组展开复核、展开历史和两种异常回执状态下，文档宽度均为 375，检测范围内可见按钮与链接横向越界为 0。通过的场景未捕获页面异常或 CSP 报错。仅覆盖本机 Chrome 的 CSS 视口与键盘，未测实体手机、触控或读屏器。

### 运行记录与版本区分

| 运行 | 结果 | 处理 |
| --- | --- | --- |
| 首次准备 | 0/4 进入浏览器 | 隔离项目未设置目标分支，`checks_detect` 返回 `target_branch_unset`。按已有验收用例先通过 `target_branch_set` 设置临时仓库当前分支。 |
| 仅四个新场景 | 3/4 | M3、U6、regression 通过。B8 `009a4795 / 9b0dc1a6` 的门禁开合通过，刚展开复核就批量读取时四个标题为空，断言失败。 |
| 仅 B8 | 1/1 | `.more` 的原生折叠内容有 400 ms 过渡。改为逐组等到标题可见、Tab 聚焦后读文字，增加逐组开合和回执数量核对。保留三项通过记录，未重复运行。 |

四个新场景在同一产品提交上各有通过证据。未修改生产页面。修正独立用例后改用以下编译路径，最后只复测 B8。原 `build/` 内的首次构建没有目标分支设置，不作为本轮最终脚本。

```sh
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir apps/server/build-recheck
node --test --test-name-pattern='^41[.]4[.]5 shipping B8 ' apps/server/build-recheck/tests/acceptance/decision-browser.test.js
```

| 版本 | 源文件 SHA-256 | 编译脚本 SHA-256 |
| --- | --- | --- |
| 补齐目标分支后，四项运行 | `5f887031abd4be04c5218d3b9ab18e382b52221a5bc99655a0f483ff04aae80b` | `9c3456c1140d4e2907b23c97b5ba522d14fa5a6485366841096fa255c124596e` |
| 逐组核对后，B8 复测 | `aa87f156b0ac832c7da1ae8b068dd3f4e04507035c29e8038f47b6414cf707ed` | `335cb24ff98edadc1703cccd3ff208739caec8f2ddddbb2926b1cb9310c54173` |

上轮 `8f9d939` 展示脚本 SHA-256 仍以 `2ace27f0` 开头，未在原目录重建。本轮新增了独立样本、构造逻辑和键盘场景，不能用上轮展示脚本运行新样本。未重跑原套、全量、真实模型或真人场景。阶段签收、历史权限场景在新版的复用范围和是否恢复真人验收由 A 确认。

## 41.4.6 新一组材料

提供[参与者说明](decision-timing-20261213/participant.md)、[主持人判分与操作说明](decision-timing-20261213/facilitator.md)、[真人记录空表](decision-timing-20261213/timing.csv)。仅三张新卡供后续真人独立判断。自动化的清除检查、错误实现和键盘操作均不属于参与者操作。本轮未开启真人展示、未计时，改版效果与 P6-11 保留未验证。
