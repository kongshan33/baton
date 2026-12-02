# 0015：Web 为主界面，CLI 负责打开、服务管理与诊断

状态：accepted（2026-11-21，由 [0022](0022-cli-ops-and-verify-only.md) 进一步收窄：日常 CLI 固定为运维命令加只读 `baton verify`，不再扩展业务子命令）；实施：运维入口已实现并通过模拟测试（2026-11-21，tasks 31.2～31.4），`verify` 为 planned。

## 背景

用户明确暂时不做 TUI，要求重新设计命令体验。原 0014 把默认入口绑定到 Rust TUI，
将界面、工具链和服务生命周期混在一起；当前已经有 Web 与服务发现基础，可先统一日常入口。

## 选择

- `baton` 默认打开 Web；显式入口为 `baton open`，`--web` 保留别名。非 TTY 无参数仅显示帮助。
- CLI 提供 start、serve、status、stop、logs、doctor，业务交互集中在 Web。
- 后台服务不随浏览器或启动终端退出；停止必须保护活动执行与停写确认。
- TUI deferred，本轮不引入 Rust，不决定未来重写服务或 React 改造；继续现有技术栈。
- 既有调试入口保留，统一命令实施与文档迁移分阶段完成。

## 影响

替代 [0014](0014-terminal-ui.md)，不替代菜单栏与 launchd 的 0004。
需求在 requirements.md R29，唯一技术设计在 design.md 第 14 节；任务为 tasks.md 31.2～31.5。
后台启动、停止门禁和只读诊断属于新增实现，不能仅把现有 CLI 重命名后宣称完成。

## 验证

`apps/server/tests/unit/baton-cli.test.ts`（10 项：帮助与非 TTY、状态目录与 linked worktree、未初始化不建库、后台启动与打开/状态/日志/停止、并发启动、协议不匹配与不可达、启动超时、前台 Ctrl-C、活动执行拒停与 draining、draining 不调度）。未运行：真实浏览器、关闭终端、真实 harness 执行中的取消停止。
