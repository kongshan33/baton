# P2 原生执行与上下文验收报告

日期：2026-11-02。项目：`/Users/river/Documents/Tiko`。范围：本机 macOS、固定 harness 版本、隔离 Git worktree、可信本地 CLI/API。

## 结论

**P2 PASS（限定本机固定版本与可信本地入口）**。P2-01～P2-06 完成：4 条真实开发路径、3 条跨工具交接、真实 Claude 控制器崩溃取消回归均通过；48 项自动测试全部通过，跨进程 CLI 补充检查通过。可以进入 P3 独立审查与有限修复闭环。

| 条目 | 实现与验收证据 |
| --- | --- |
| P2-01 | Codex、Claude、DSH 各完成真实修改，监管器确认停写后生成候选，独立检查通过；DSH 另经用户配置的通用 ACP 接入通过。能力声明不直接启用角色；可控 ACP 实际写入与 readonly 声明冲突时拒绝 reviewer，工作区外金丝雀未变化 |
| P2-02 | 新 Core/Driver 从同一数据库重建目标、验收、输入、阻塞与预算，不增加 Task；排队上下文及工具配置跨进程保留。另以逐条新进程 CLI 验证执行和查询 |
| P2-03 | Codex→Claude、Claude→DSH、DSH→Codex 全部成功；第一次只修 add，独立 multiply 检查留下失败证据，新工具使用新 Session 完成剩余实现，保留全部验收条件和失败 CheckRun 引用 |
| P2-04 | spec、candidate、policy、后续输入分别令旧快照失效；旧页读取拒绝，重建采用最新事实。候选尚不存在时为 null |
| P2-05 | 同名知识跨项目和角色隔离；伪造导入根拒绝；来源/依赖哈希变化与废弃状态排除条目；结构化规则与当前契约冲突时记录并省略，不能覆盖当前要求 |
| P2-06 | 必需契约、授权及阻断信息完整分页；知识预算省略显式列出；完整检查日志可按授权和哈希分页读取；删除索引后可重建 |

## 实际版本与模型

| 接入 | 实测版本 | 本轮实际模型 | 独立候选检查 |
| --- | --- | --- | --- |
| Codex app-server | 0.160.0 | gpt-6-astra | PASS |
| Claude Code stream-json | 2.1.90 | deepseek-v4-pro | PASS |
| DeepSeek Harness ACP | npm 0.2.1-rc.5；ACP agentInfo 0.0.1 | deepseek-official / deepseek-v4-flash | PASS |
| 配置注册的 ACP | 同一 DSH 可执行文件，kind=acp | deepseek-official / deepseek-v4-flash | PASS |

通用 ACP 真机样本使用同一 DSH 的标准协议入口，不代表第四家供应商。另有 Python 可控 ACP 服务验证协议、写保护、虚假能力声明、崩溃与取消。Claude 使用用户现有 DeepSeek provider，不代表本轮验证了 Anthropic 模型服务。

## 持久化与进程恢复

Core 的业务状态及 Effect 保存在 control.sqlite，NativeDriver 将任务写入独立 native.sqlite 后启动 Python supervisor。启动上下文、集成配置、run_id 和 spec_version 随 Effect 持久化。控制器只执行有界操作，不在 SQLite 事务内等待模型 I/O。队列关闭与输入接收使用事务串行化，防止执行结束时接受一条永远无人处理的新输入。

supervisor 从进程启动时跟踪归属和创建时间，退出前完成清理并保存停写证据。只有明确停止证据才能释放所有权、交接或冻结候选。遗失执行账本、监管器失联、未知原生消费均保留 unknown；不会因查询不到或 PID 消失而重新启动写入者。

自动测试中向控制器发送真实 SIGKILL，确认独立 supervisor 仍管理同一 run；重启后取消，子进程原计划 5 秒后写入，等待 5.5 秒后未出现迟到文件。此项新增于原 P1 的六个真实崩溃窗口测试。

额外的真实 Claude 样本启动前台 20 秒延迟写入脚本，待 started 文件出现后杀死控制器。新控制器确认原 run 仍受监管，Attempt 数保持 1，随后取消；确认停写后再观察 21 秒，未产生 late 文件，清理 quiescent=true。没有杀死无关进程。

CLI 补充检查发现并修复了初次恢复时的派发停滞：pending launch 是未 claim 或明确未发生的持久化事实，此时不能因原生账本为空而进入失联恢复。回归覆盖恢复后正常派发；逐条新进程 CLI 还验证了仅供协调者使用的知识不会进入开发者启动上下文。启动过但证据遗失的 unknown 分支仍禁止重复派发。

## 候选、检查与知识

Candidate 保存 task/spec、Git tree/base、只读 tar 路径和 SHA-256。检查使用独立候选副本与可信 argv，禁止写候选；记录实际退出状态、清理结果和完整日志哈希。测试确认修改当前工作区不会改变旧候选检查，篡改归档后检查被拒绝。

上下文从权威 Task、Attempt、Input、Event、Policy、Candidate、CheckRun 重新组装。当前授权始终高于旧知识；必需事实不因知识预算被裁掉。角色过滤发生在检索之前，来源和依赖失效在查询时判断。结构化 goal/scope/acceptance 冲突有明确记录；普通自然语言的冲突检测尚未自动化。

## 证据与复现

- [自动测试记录](test-results.txt)：48 项通过，0 失败、0 跳过，含原 P1 的 37 项回归。
- [检查记录](checks.txt)：TypeScript、格式、Python 语法与跨进程 CLI 检查。
- [证据索引](evidence.json)：P2 条目映射、真实调用摘要、版本、候选/检查 ID、源码与测试记录哈希。
- [使用说明](README.md)：配置注册、运行、取消、交接、知识导入、日志分页和原生复现命令。

原始 native.sqlite、会话与模型输出保留于被 Git 忽略的 work/p2。导出索引只包含白名单摘要与原始文件哈希，不导出密钥、原生会话正文或登录配置。P0/P1 报告是各自完成时的历史证据，不用当前源码覆盖旧哈希。

## 支持边界与下一阶段

- P2 使用已有 P0 协议与监管组件。真实结果限定当前 macOS、工具版本及配置；升级后重新注册和验证。Codex 的 [app-server 文档](https://learn.chatgpt.com/docs/app-server) 将接口标为实验性，不能假定未来版本兼容。
- 控制器崩溃恢复已验证；supervisor 自身被 SIGKILL、整机重启或从未观测到的极速双重 fork，不在本轮停写保证内。出现不确定状态保留所有权，不自动接管。文件写保护也不等于完整读取/网络隔离。
- 接收回执不冒充 consumed。原生输入回执仍可能 unknown，需要带证据对账；没有 exactly-once 的泛化承诺。P2 尚未将模型原生用量接入 Core 的累计计费预算，当前依靠时间和次数边界。
- 三向交接故意不给后继工具原 Session，只依赖新 Session 和统一交接包；不是再次制造供应商历史丢失事故。P0 已验证缺失会话错误，P2 尚未实现原 Session 恢复优化。
- 目前每次 CLI 调用执行一个有界操作；原生 supervisor 可以持续执行，但控制状态推进仍需 step。没有常驻调度 daemon、Web、MCP 或远程鉴权。工作区唯一写入权限于同一控制库管理范围。
- 知识采用最小元数据、字面检索和可重建 FTS 索引，分页预算为字符。CLI 作为可信协调入口，权限对象并非远程身份验证；导入知识限定任务工作区。完整经验验证/替代链、模型 token 预算与按需分步读上下文留待后续。
- P3 才实现合格独立 reviewer、Review/Finding 解析、失败自动回派、有限修复与最终 DONE 门禁。本阶段 CheckRun 通过不自动批准交付，所有集成的 reviewer 仍关闭，不自动合并或发布。
