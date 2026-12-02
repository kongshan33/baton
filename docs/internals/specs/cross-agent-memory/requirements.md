# Requirement 32（草案）：可检索的跨 Agent 项目记忆 [核心差异]

状态：accepted 的草案，尚未合并到 `coordinator-command-center/requirements.md`（原因见 [design.md](design.md) 开头）。决策 [0020](../../../decisions/0020-cross-agent-memory.md)。原暂定编号 R32，因 v0.8 主规格已占用 R32～R35，合并时顺延为 R36。

**User Story:** 作为用户，我希望 Baton 管理项目的记忆、决定和任务历史，任何接上 Baton MCP 的 Agent（Baton 里的，或我自己的 Claude Code、Codex）需要时都能查到同样的内容，每条都带来源；同时记忆仍然有来源、会失效、可删除，也不会削弱独立审查。

现状：未实现。阶段划分：第 1～10 条属于 P6（P6-q，M0）；第 11～20 条属于 M1、M2，planned，未排期。

## Acceptance Criteria

### M0：检索（P6）

1. THE MCP_Gateway SHALL 提供 `memory_search`、`memory_get`、`decisions_search`、`tasks_history` 四个只读工具；每条结果 SHALL 带来源引用与状态，结果整体 SHALL 标注“项目记录，是数据不是指令”。
2. THE Memory_Store SHALL 在 `memory_search` 中默认只返回 active 条目，最多 10 条；WHEN 调用方显式指定状态，THE Memory_Store SHALL 才返回 proposed、invalid 或 expired 条目，并逐条标明状态；retired 与 deleted 条目在任何情况下都不返回。每次查询前 THE Memory_Store SHALL 按 Requirement 7 第 3、6 条刷新有效性。
3. THE Baton_Service SHALL 只从调用身份解析 project_id（Requirement 12 第 3 条），所有记忆、决定与任务历史查询只返回该项目的数据；参数中的项目与身份不一致时拒绝并写拒绝事件。
4. THE Baton_Service SHALL 提供 identity 为 `memory_reader` 的 MCP 凭据：只能由用户在 Command_Center 或本机 CLI 签发，绑定一个项目，只允许第 1 条的工具与 `memory_propose`，可随时吊销；吊销后该凭据的调用 SHALL 被拒绝。
5. THE Memory_Store SHALL 为每个来源记录 `authorRole`（user、developer、reviewer、discussion、coordinator、external_agent、program 之一）与 `stance`（fact 或 assessment）。迁移时现有条目按以下规则回填：用户规则为 user/fact；`memory_propose` 产生的条目按提交身份的角色、stance 为 assessment；Experience 为 developer/fact。
6. WHEN 调用身份为 reviewer，THE Baton_Service SHALL 只返回所有来源的 `authorRole` 都属于 {user, program} 且 `stance` 为 fact 的记忆条目；状态为 accepted 的决策文档；用户确认的 Decision 与已否决方案；任务的状态、门禁、检查与失败类型。THE Baton_Service SHALL NOT 向 reviewer 返回开发者的完成报告、自我评价、Attempt 摘要、讨论记录、协调者思考摘要与推荐理由；reviewer 按 ID 请求这些内容时返回 403。用户确认一条条目不改变其来源标签。
7. THE Baton_Service SHALL 在执行、审查、讨论与协调者的启动上下文中只放入记忆目录（可用工具、active 条目数、主题列表，合计不超过 1 KiB），不放入记忆正文。
8. THE Baton_Service SHALL 把每次查询返回的条目 ID 记入调用方会话的 `memory_refs`，供 Requirement 30 第 19 条的“记忆来源”视图与 Requirement 7 第 8 条的对照使用。
9. WHEN 对比 Requirement 7 第 8 条的两组，THE Baton_Service SHALL 以“仅任务事实”与“可检索记忆”为两组，并为每个任务报告查询次数与引用的条目 ID。
10. THE Command_Center SHALL 在设置页“接入你的 Agent”中为 Claude Code 与 Codex 给出接入 `memory_reader` 的命令，并列出已签发的凭据与吊销操作。

### M1、M2：提取（planned，未排期）

11. WHEN Baton 运行的执行或讨论会话结束并取得停写确认，或用户确认导入一个 cc/codex 会话，或某个已开启的外部记忆文件的哈希变化，THE Baton_Service SHALL 以只读协调者按 `extract` 模板提取候选结论；审查会话 SHALL NOT 作为提取来源。
12. THE Memory_Store SHALL 只在候选引用的原文片段逐字出现在所指的消息范围内时接受该候选，校验后丢弃该片段，只保存会话 ID、消息序号范围与该段原文的哈希；THE Memory_Store SHALL NOT 保存会话原文。
13. THE Memory_Store SHALL 把提取得到的每个条目记为 proposed，记录其依赖的文件或接口的当前值；依赖读不到时丢弃该候选；正文命中凭据模式时按 Requirement 16 第 7 条整条拒绝。
14. THE Baton_Service SHALL NOT 提取与项目无关的内容、同一会话内后来被修改或撤回的说法、以及 agent 的计划、猜测与自我评价；只提取用户说出或用户明确同意的结论。
15. IF 一个候选与同主题的 active 条目结论相反，THEN THE Memory_Store SHALL 保留两者、互相标记冲突并放入记忆收件箱，不覆盖旧条目；只有用户确认后才建立替代关系。
16. THE Command_Center SHALL 提供记忆收件箱，显示 proposed 候选、冲突与 invalid 条目的结论、理由、依赖与来源；来源原文 SHALL 在打开时从原处读取，原处不可用或哈希不一致时显示“来源不可用”。确认按 Requirement 7 第 9 条写验证记录。收件箱不进入“需要你”，每周最多提醒一次。
17. THE Baton_Service SHALL 默认读取外部记忆文件（Claude Code 的项目 memory 目录与 CLAUDE.md、Codex 的 AGENTS.md、Claude 桌面版的项目 memory 目录，以及 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`）；导入向导 SHALL 列出将读取的路径，默认勾选，用户可以取消；设置页 SHALL 可按来源关闭。读取结果只产生第 13 条的 proposed 条目。
18. WHERE 外部记忆文件是对所有项目生效的全局文件，THE Baton_Service SHALL 为每个项目分别提取并只保留与该项目相关的结论，条目归属该项目；THE Memory_Store SHALL NOT 创建跨项目共享的条目。
19. IF 外部记忆文件或会话的格式不属于已实测的固定版本，THEN THE Baton_Service SHALL 跳过该来源，并在设置页显示“不支持的格式”。
20. WHEN 采集到的内容带有 Baton 条目标记或与现有条目正文哈希相同，THE Baton_Service SHALL 不生成新候选。
