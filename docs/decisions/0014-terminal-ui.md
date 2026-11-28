# 0014：终端入口为 TUI，技术栈与 Codex 相同；`--web` 打开 Web 指挥台
状态：superseded（2026-11-21），由 [0015：Web 优先 CLI](0015-web-first-cli.md) 替代。用户暂缓 TUI；以下保留历史选择，不再指导当前入口实现。实施：服务发现与免令牌打开已实现（模拟测试）；TUI 与统一 `baton` 命令为 planned。
## 背景
用户希望像 Codex 一样，在终端输入 `baton` 就能开始使用，并与 Web 指挥台搭配：终端里快速查看与回答，大面积内容（草稿讨论、汇报卡与 diff、合并队列、设置、知识管理）留在 Web。
## 选择
- `baton` 不带参数时启动 TUI；服务未运行时由该进程启动服务，退出时有任务运行需先确认。`baton --web` 改为打开已登录的 Web 指挥台。
- TUI 技术栈与 Codex 相同：Rust、ratatui、crossterm（核对来源：openai/codex `codex-rs/tui/Cargo.toml`，2026-11-21）。
- TUI 只是本地服务的客户端，通过 `/api` 与 `/events`（SSE）读写，不含业务逻辑，不直接读写 SQLite。
- 第一版只做查看、回答、暂停与取消、打开 Web；在权限渠道（0005）落地前不提供高风险操作。
## 影响
- 仓库增加 Rust 工具链与第二种编译语言；CI 需要 cargo 构建与测试。
- TS 服务与 Rust 客户端不共享类型，协议一致性依赖协议版本握手（`PROTOCOL_VERSION`，服务发现文件与 `/health` 均带版本），协议变更须同步升版。
- 未决：`baton` 由 Node CLI 启动服务再拉起 Rust TUI，还是由 Rust 可执行文件作为入口再拉起 Node 服务；分发方式随之决定。
- 设计系统需补充终端规则（16/256 色、`NO_COLOR`、窄窗口、中文字符宽度）。
## 验证
已完成：`apps/server/tests/unit/service.test.ts`（发现文件、端口回退、一次性登录链接、版本与陈旧检测、`serve --open` 与 `ui open` 子进程用例）。TUI 的验证待实现时补充。
## 相关
ARCHITECTURE「常驻服务与发现」「本地访问模型」；决策 0004（菜单栏外壳同样依赖发现文件与免令牌打开）、0005（权限渠道）。
