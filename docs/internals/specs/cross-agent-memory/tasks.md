# 任务 35（草案）：跨 Agent 项目记忆

状态：planned。尚未合并到 `coordinator-command-center/tasks.md`，原暂定编号 35 与 Property 114～116（因 v0.8 主规格已占用任务 35～40 与 Property 114～123，合并时顺延为任务 41 与 Property 124～126）。需求见 [requirements.md](requirements.md)，设计见 [design.md](design.md)。

- [ ] 35. 可检索的项目记忆 M0（P6-q，里程碑 P6.2；依赖 13 权限渠道、15 多项目与每项目 MCP 凭据）
  - [x] 35.1 来源标签与迁移
    - `Memory.sources[]` 增加 `authorRole`、`stance`；v6 迁移按 R32.5 回填现有条目；`memory_propose` 写入调用身份的角色与 `assessment`
    - _Requirements: R32.5_
  - [ ] 35.2 检索函数与角色过滤
    - 新建 `apps/server/src/knowledge/retrieve.ts`：纯函数 `visibleTo(identity, entry)` 与 `retrieve(identity, query)`，覆盖记忆、决定（`docs/decisions/` 按路径加哈希、草稿 Decision）与任务历史；查询前调用 `refreshedStatus()`；结果包 `<baton-memory>` 块
    - _Requirements: R32.1, R32.2, R32.3, R32.6_
  - [ ] 35.3 MCP 工具与 `memory_reader` 身份
    - `apps/server/src/server/types.ts` 增加 identity `memory_reader`；签发与吊销（本地渠道）；`apps/server/src/cli/mcp.ts` 注册 `memory_search`、`memory_get`、`decisions_search`、`tasks_history`；讨论会话第 24.2 节的 `memory_search`、`tasks_facts` 改为调用同一函数
    - _Requirements: R32.1, R32.4, R30.6_
  - [ ] 35.4 记忆目录替换知识注入
    - `Contexts.assemble` 只放记忆目录（≤ 1 KiB）；`memory_refs` 记入执行、审查、讨论与协调者会话
    - _Requirements: R32.7, R32.8_
  - [ ] 35.5 A/B 对照口径
    - `metrics.memoryAB()` 两组改为“仅任务事实”“可检索记忆”，每任务报告查询次数与引用 ID
    - _Requirements: R32.9, R7.8_
  - [ ] 35.6 设置页“接入你的 Agent”
    - Claude Code、Codex 的接入命令；已签发凭据列表与吊销
    - _Requirements: R32.10_
  - [ ]* 35.7 编写检索角色过滤性质测试
    - **Property 114: 审查者检索不含开发者评价与讨论倾向**
    - *For any* 条目集合（任意来源标签组合，含用户确认过的讨论提取条目）与任意查询，reviewer 身份的四个工具的结果都不含 `authorRole ∉ {user, program}` 或 `stance = assessment` 的来源；按 ID 请求这类条目返回 403
    - 测试文件 `apps/server/tests/unit/prop-114.test.ts`
    - **Validates: Requirements R32.6, R2.1**
  - [ ]* 35.8 编写项目隔离与状态过滤性质测试
    - **Property 115: 检索只返回本项目、默认只返回 active**
    - *For any* 多项目条目集合与任意身份、参数（含伪造 project_id 与 status），结果只属于身份所在项目；未显式指定状态时只含 active；retired 与 deleted 从不返回
    - 测试文件 `apps/server/tests/unit/prop-115.test.ts`
    - **Validates: Requirements R32.2, R32.3, R7.4**
  - [ ]* 35.9 编写启动上下文上界性质测试
    - **Property 116: 启动上下文只含记忆目录**
    - *For any* 条目数量与正文长度，启动上下文中来自记忆的部分不超过 1 KiB，且不含任何条目正文
    - 测试文件 `apps/server/tests/unit/prop-116.test.ts`
    - **Validates: Requirements R32.7**
  - [ ] 35.10 外部 Agent 检索实测（真实环境证据）
    - 在 `work/p0/memory-<ts>/` 隔离仓库，对固定版本 Claude Code 与 Codex 配置 `memory_reader`，各调用四个工具一次；再以 reviewer 身份调用确认过滤生效；结果写 `docs/reports/p6/`
    - _Requirements: R32.1, R32.4, R32.6_

M1（会话提取、来源校验、收件箱，R32.11～16、20）与 M2（导入会话与外部记忆文件，R32.17～19）planned，未排期，排期时再展开任务。
