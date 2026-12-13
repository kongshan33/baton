# Baton v3 · 随时委托与验收

**[打开图册](index.html)　·　[从对话开始](walkthrough.html#01)　·　[直接看首页](walkthrough.html#11)　·　[检查已有改动](walkthrough.html#28)　·　[首次使用](walkthrough.html#34)**

2026-12-13　设计提案。36 个场景、12 张展开或确认细节，每张保留桌面和窄屏两份，共 96 张 PNG。所有项目、时间、测试和版本均为演示数据。原生窗口、通知、Agent 与 Git 回执均由本地 HTML 模拟。不接触实际仓库，不运行产品服务或模型。

- [需求与验收标准](../../internals/specs/coordinator-command-center/requirements.md#requirements-42) · [唯一技术设计](../../internals/specs/coordinator-command-center/design.md#design-42) · [分阶段执行方案](../../internals/specs/coordinator-command-center/tasks.md#task-42) · [取舍与范围](../../decisions/0028-everyday-handoff.md)
- [v1 总览](../v1-command-center.html) 和 [v2 页面与状态](../v2/README.md)继续保留。未重新设计的舰队、项目管理、设置、任务列表和其他历史状态仍可在 v2 查阅。

## 如何评审

[打开可点击的委托流程图](journeys.svg)。深色节点标明用户在 Web 中作决定的位置。下排六张卡片是各自独立的异常入口。

![委托完整开发、接手已有改动与六种例外](journeys.svg)

直接用浏览器打开本目录的 `index.html`。图册提供桌面和窄屏切换。点击主画面进入操作，点“原图”查看完整长图。若代码托管页面不渲染 HTML，使用下表逐屏查看原图。浏览器无需联网。

顶部黑条只属于原型。下拉选择场景，“说明”显示需求和演示边界，“演示下一步”可跳过等待看预设的后续结果。使用画面内部按钮体验确认、编辑、返回、异常处置和拒绝。状态只保留在本页内存里，刷新当前地址恢复该场景的固定样例。各分支是独立案例，可以展示互斥的结果。模拟输入仅用于示范信息保留，后续文件和检查内容取自固定样例。

| 建议走读 | 路径 | 观察要点 |
| --- | --- | --- |
| 讨论完直接委托 | 01 → 07 → 12 → 06 → 19 → 22 → 27 | 只在 07 授权开工，19 决定是否入队。12 和 22 用顶部“演示下一步”模拟后台结束 |
| 临时想到工作 | 02 → 03 → 07；05 → 03 | 确认项目和意图，检查断线保留输入、重新连接不自动提交 |
| 有争议的范围 | 08 → 07 ⇄ 09；10 → 07 | 核对推荐行为、字段来源与修改差异，预检失败先补资格 |
| 中途需要决定 | 11 → 13 → 11；14 → 13；12 → 15；16；17 → 04 | 复验有无勾选自动继续，额度和认证分开，取消等待停写，旧通知不接管新请求 |
| 验收有疑点 | 11 → 19；20 → 21 → 12 | 检查未达要求时不能入队，仍可针对具体行为退回 |
| 交付受阻 | 23 或 24 → 22 → 27；25 或 26 → 27 | 两种队首原因。远端已成功只处理本地，明确拒推才重试原提交 |
| 接手已有代码 | 28 → 29 → 30 → 32 → 12；31 → 28；33 | 只读报告不提供合并。改动变化需重选，启动修复要新授权 |
| 第一次使用 | 34 → 35 → 07；34 选择“帮我检查” → 35 → 28；36 → 34；18 | 必要配置随意图变化。跳过只存草稿，可选知识不阻塞 |

## 场景与原图

### 从熟悉的地方委托

| 屏号与交互 | 评审时看什么 | 开发项 | 完整原图 |
| --- | --- | --- | --- |
| [01　从对话交给 Baton](walkthrough.html#01) | MCP 回执只定位草稿，重复提交仍可找到原任务。 | [42.2](../../internals/specs/coordinator-command-center/tasks.md#task-42-2) · R37 | [桌面](screens/desktop/01.png) · [窄屏](screens/mobile/01.png) |
| [02　菜单栏常驻](walkthrough.html#02) | 汇总有权项目，阻塞和可验收结果分开计数。 | [42.2](../../internals/specs/coordinator-command-center/tasks.md#task-42-2) · R37 | [桌面](screens/desktop/02.png) · [窄屏](screens/mobile/02.png) |
| [03　快速输入](walkthrough.html#03) | 选择项目和委托方式，按回车到 Web 核对。 | [42.2](../../internals/specs/coordinator-command-center/tasks.md#task-42-2) · R37 | [桌面](screens/desktop/03.png) · [窄屏](screens/mobile/03.png) |
| [04　旧入口已失效](walkthrough.html#04) | 原请求已结束，不跟随替换请求。 | [42.2](../../internals/specs/coordinator-command-center/tasks.md#task-42-2) · R37 | [桌面](screens/desktop/04.png) · [窄屏](screens/mobile/04.png) |
| [05　服务断开](walkthrough.html#05) | 保留本次输入，重连后由用户重新提交。 | [42.2](../../internals/specs/coordinator-command-center/tasks.md#task-42-2) · R37 | [桌面](screens/desktop/05.png) · [窄屏](screens/mobile/05.png) |
| [06　系统通知](walkthrough.html#06) | 只提醒有结果或需要决定的事，点击回到原版本。 | [42.2](../../internals/specs/coordinator-command-center/tasks.md#task-42-2) · R37 | [桌面](screens/desktop/06.png) · [窄屏](screens/mobile/06.png) |

### 确认边界，交给后台

| 屏号与交互 | 评审时看什么 | 开发项 | 完整原图 |
| --- | --- | --- | --- |
| [07　确认任务](walkthrough.html#07) | 先核对改动边界、验收行为和交付目标，再授权。 | [42.3](../../internals/specs/coordinator-command-center/tasks.md#task-42-3) · R38 | [桌面](screens/desktop/07.png) · [窄屏](screens/mobile/07.png) |
| [08　一个关键问题](walkthrough.html#08) | 用户可确认建议或补充边界，不能默许扩大权限。 | [42.3](../../internals/specs/coordinator-command-center/tasks.md#task-42-3) · R38 | [桌面](screens/desktop/08.png) · [窄屏](screens/mobile/08.png) |
| [09　调整完整契约](walkthrough.html#09) | 展开来源、路径、检查绑定与模型偏好。保存不启动。 | [42.3](../../internals/specs/coordinator-command-center/tasks.md#task-42-3) · R38 | [桌面](screens/desktop/09.png) · [窄屏](screens/mobile/09.png) |
| [10　开工前发现缺口](walkthrough.html#10) | 开发可用，审查组合缺失。先补齐必要资格。 | [42.3](../../internals/specs/coordinator-command-center/tasks.md#task-42-3) · R38 | [桌面](screens/desktop/10.png) · [窄屏](screens/mobile/10.png) |
| [11　今天](walkthrough.html#11) | 需决定、等验收、在处理分开，保留未处置结果。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/11.png) · [窄屏](screens/mobile/11.png) |
| [12　后台推进](walkthrough.html#12) | 展示已验证步骤、当前执行及取消入口，用户可离开。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/12.png) · [窄屏](screens/mobile/12.png) |

### 回到需要决定的事

| 屏号与交互 | 评审时看什么 | 开发项 | 完整原图 |
| --- | --- | --- | --- |
| [13　只复验受影响的角色](walkthrough.html#13) | 确认复验成本，决定成功后是否接续原派工。 | [42.5](../../internals/specs/coordinator-command-center/tasks.md#task-42-5) · R40 | [桌面](screens/desktop/13.png) · [窄屏](screens/mobile/13.png) |
| [14　审查额度耗尽](walkthrough.html#14) | 保留候选和已有检查，补额度后再核对资格。 | [42.5](../../internals/specs/coordinator-command-center/tasks.md#task-42-5) · R40 | [桌面](screens/desktop/14.png) · [窄屏](screens/mobile/14.png) |
| [15　等待停写](walkthrough.html#15) | 取消受理与已停止分开，未知时保留工作区。 | [42.5](../../internals/specs/coordinator-command-center/tasks.md#task-42-5) · R40 | [桌面](screens/desktop/15.png) · [窄屏](screens/mobile/15.png) |
| [16　新增依赖审批](walkthrough.html#16) | 展示具体差异与构建影响，拒绝不触发联网。 | [42.5](../../internals/specs/coordinator-command-center/tasks.md#task-42-5) · R40 | [桌面](screens/desktop/16.png) · [窄屏](screens/mobile/16.png) |
| [17　跨项目收件箱](walkthrough.html#17) | 按权限聚合，保留每个任务的项目和返回目标。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/17.png) · [窄屏](screens/mobile/17.png) |
| [18　新项目的今天](walkthrough.html#18) | 没有消息时直接从目标或已有改动开始。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/18.png) · [窄屏](screens/mobile/18.png) |

### 验收结果和合并队列

| 屏号与交互 | 评审时看什么 | 开发项 | 完整原图 |
| --- | --- | --- | --- |
| [19　结果与验收](walkthrough.html#19) | 核对行为、证据和本次独立性，单独授权入队。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/19.png) · [窄屏](screens/mobile/19.png) |
| [20　证据不足](walkthrough.html#20) | 揭示独立性不足、未运行和失效证据，拒绝入队。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/20.png) · [窄屏](screens/mobile/20.png) |
| [21　退回修复](walkthrough.html#21) | 写清未满足的验收条件，保留本次报告。 | [42.4](../../internals/specs/coordinator-command-center/tasks.md#task-42-4) · R39 | [桌面](screens/desktop/21.png) · [窄屏](screens/mobile/21.png) |
| [22　合并队列](walkthrough.html#22) | 展示顺序、重验与允许动作，入队不代表合并。 | [42.1](../../internals/specs/coordinator-command-center/tasks.md#task-42-1) · R36 | [桌面](screens/desktop/22.png) · [窄屏](screens/mobile/22.png) |
| [23　目标分支消失](walkthrough.html#23) | 原队首被阻塞，禁止替换目标，恢复后重新核对。 | [42.1](../../internals/specs/coordinator-command-center/tasks.md#task-42-1) · R36 | [桌面](screens/desktop/23.png) · [窄屏](screens/mobile/23.png) |
| [24　提交身份缺失](walkthrough.html#24) | 原条目更新原因，修复仓库身份后重检。 | [42.1](../../internals/specs/coordinator-command-center/tasks.md#task-42-1) · R36 | [桌面](screens/desktop/24.png) · [窄屏](screens/mobile/24.png) |

### 交付回执与只读检查

| 屏号与交互 | 评审时看什么 | 开发项 | 完整原图 |
| --- | --- | --- | --- |
| [25　远端成功，本地待同步](walkthrough.html#25) | 原提交已送达，保留用户文件，重查只处理本地。 | [42.1](../../internals/specs/coordinator-command-center/tasks.md#task-42-1) · R36 | [桌面](screens/desktop/25.png) · [窄屏](screens/mobile/25.png) |
| [26　本地成功，推送失败](walkthrough.html#26) | 核对远端和提交，只重试已拒绝的推送。 | [42.1](../../internals/specs/coordinator-command-center/tasks.md#task-42-1) · R36 | [桌面](screens/desktop/26.png) · [窄屏](screens/mobile/26.png) |
| [27　实际交付回执](walkthrough.html#27) | 区分用户决定、合并、远端、本地同步与后续观测。 | [42.1](../../internals/specs/coordinator-command-center/tasks.md#task-42-1) · R36 | [桌面](screens/desktop/27.png) · [窄屏](screens/mobile/27.png) |
| [28　选择已有改动](walkthrough.html#28) | 锁定基线、来源与差异。首版提交与后续选区版分开。 | [42.6](../../internals/specs/coordinator-command-center/tasks.md#task-42-6) · R41 | [桌面](screens/desktop/28.png) · [窄屏](screens/mobile/28.png) |
| [29　正在检查快照](walkthrough.html#29) | 隔离执行已授权检查，原目录不写入。 | [42.6](../../internals/specs/coordinator-command-center/tasks.md#task-42-6) · R41 | [桌面](screens/desktop/29.png) · [窄屏](screens/mobile/29.png) |
| [30　只读报告有发现](walkthrough.html#30) | 给出复现行为与文件位置，修复需要另建草稿。 | [42.6](../../internals/specs/coordinator-command-center/tasks.md#task-42-6) · R41 | [桌面](screens/desktop/30.png) · [窄屏](screens/mobile/30.png) |

### 修复与首次使用

| 屏号与交互 | 评审时看什么 | 开发项 | 完整原图 |
| --- | --- | --- | --- |
| [31　来源已经变化](walkthrough.html#31) | 历史报告仍可查看，不能直接用于当前内容。 | [42.6](../../internals/specs/coordinator-command-center/tasks.md#task-42-6) · R41 | [桌面](screens/desktop/31.png) · [窄屏](screens/mobile/31.png) |
| [32　帮我修好](walkthrough.html#32) | 区分原始差异和新增允许路径，新任务重新授权。 | [42.6](../../internals/specs/coordinator-command-center/tasks.md#task-42-6) · R41 | [桌面](screens/desktop/32.png) · [窄屏](screens/mobile/32.png) |
| [33　只读检查未发现问题](walkthrough.html#33) | 即使没有发现，也没有合并权。作者缺证另列。 | [42.6](../../internals/specs/coordinator-command-center/tasks.md#task-42-6) · R41 | [桌面](screens/desktop/33.png) · [窄屏](screens/mobile/33.png) |
| [34　选择仓库与第一件事](walkthrough.html#34) | 可在配置完成前写下目标，检查无需先选开发者。 | [42.7](../../internals/specs/coordinator-command-center/tasks.md#task-42-7) · R42 | [桌面](screens/desktop/34.png) · [窄屏](screens/mobile/34.png) |
| [35　按需准备项目](walkthrough.html#35) | 分开已发现、已确认与可稍后处理，跳过只存草稿。 | [42.7](../../internals/specs/coordinator-command-center/tasks.md#task-42-7) · R42 | [桌面](screens/desktop/35.png) · [窄屏](screens/mobile/35.png) |
| [36　目录权限受限](walkthrough.html#36) | 系统拒绝访问时保留输入，可改选授权目录。 | [42.7](../../internals/specs/coordinator-command-center/tasks.md#task-42-7) · R42 | [桌面](screens/desktop/36.png) · [窄屏](screens/mobile/36.png) |

### 展开状态与操作确认

| 所在画面 | 如何打开 | 重点 | 完整原图 |
| --- | --- | --- | --- |
| [02　快捷键设置](walkthrough.html#02) | 快捷键设置 | 快捷键可关闭，菜单入口仍然可用。 | [桌面](screens/desktop/02-hotkey.png) · [窄屏](screens/mobile/02-hotkey.png) |
| [03　附加上下文](walkthrough.html#03) | 添加上下文 | 选中示例资料后才附加，不自动采集。 | [桌面](screens/desktop/03-attach.png) · [窄屏](screens/mobile/03-attach.png) |
| [07　展开契约和来源](walkthrough.html#07) | 完整契约和来源 | 复核字段来源、默认假设、排除方案和技术偏好。 | [桌面](screens/desktop/07-contract.png) · [窄屏](screens/mobile/07-contract.png) |
| [07　允许的文件](walkthrough.html#07) | 查看路径 | 在确认之前核对三条具体路径。 | [桌面](screens/desktop/07-files.png) · [窄屏](screens/mobile/07-files.png) |
| [11　导入讨论](walkthrough.html#11) | 导入讨论 | 可以粘贴摘要或查看对话推送示例。 | [桌面](screens/desktop/11-import.png) · [窄屏](screens/mobile/11-import.png) |
| [12　取消前确认](walkthrough.html#12) | 请求取消 | 明确受理和实际停写的区别。 | [桌面](screens/desktop/12-cancel.png) · [窄屏](screens/mobile/12-cancel.png) |
| [13　手动接续](walkthrough.html#13) | 取消勾选后复验 | 不勾选自动继续时，由用户重试原请求。 | [桌面](screens/desktop/13-retry.png) · [窄屏](screens/mobile/13-retry.png) |
| [19　核对本次证据](walkthrough.html#19) | 展开全部改动和证据 | 逐文件变更及本次模型族、策略和检查记录。 | [桌面](screens/desktop/19-evidence.png) · [窄屏](screens/mobile/19-evidence.png) |
| [19　人工查看位置](walkthrough.html#19) | 查看代码 | 定位到具体行为和对应代码行。 | [桌面](screens/desktop/19-code.png) · [窄屏](screens/mobile/19-code.png) |
| [22　移出队列](walkthrough.html#22) | 移出队列 | 保留原候选，不会继续写入目标。 | [桌面](screens/desktop/22-withdraw.png) · [窄屏](screens/mobile/22-withdraw.png) |
| [28　工作区选区](walkthrough.html#28) | 工作区选区 | 同一路径二选一，未跟踪文件须显式选择。 | [桌面](screens/desktop/28-selection.png) · [窄屏](screens/mobile/28-selection.png) |
| [35　试跑结果确认](walkthrough.html#35) | 确认并试跑 | 先检查运行结果，再决定是否纳入。 | [桌面](screens/desktop/35-trial.png) · [窄屏](screens/mobile/35-trial.png) |

## 保留与复核

- `scenes.js` 保存固定编号和需求映射，`book.js` 生成图册，`ui.js`、`views.js`、`walk.js` 和 `style.css` 负责离线演示。相对链接允许整个 v3 目录一起移动。
- `screens/desktop` 取 1440 × 900 视口，`screens/mobile` 取 390 × 844 视口。长页面保留完整高度，对话框按当前视口截取。窄屏是排版对照，未声明 macOS 菜单可运行在手机上。
- [capture.js](capture.js) 是 Playwright CLI 的 `run-code` 函数，不随页面执行。它检查 320、390、1024、1440 四种宽度，输出两种原图。复核脚本需要在仓库根目录启动只读预览，然后在独立的输出目录采集。保留当前图集；变更设计时另存版本并更新对应索引。

```sh
python3 -m http.server 42816 --bind 127.0.0.1 --directory docs/prototypes/v3
```

另开终端，在仓库根运行以下命令。完成后可停止前一终端的临时预览。

```sh
mkdir -p output/playwright
review_dir=$(mktemp -d "$PWD/output/playwright/v3.XXXXXX")
cp docs/prototypes/v3/capture.js "$review_dir/"
cd "$review_dir"
mkdir desktop mobile
npx --package @playwright/cli playwright-cli -s=baton-v3 open http://127.0.0.1:42816/walkthrough.html --browser=chrome
npx --package @playwright/cli playwright-cli -s=baton-v3 run-code --filename capture.js
npx --package @playwright/cli playwright-cli -s=baton-v3 close
```

自动检查只针对原型的渲染与交互。真实菜单唤起、项目隔离、执行可靠性、真人判断和日常收益分别按任务 42 验证。
