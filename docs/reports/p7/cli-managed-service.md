# R31.15 菜单栏托管服务与 CLI 互认

2026-12-11，本机 macOS 15.8.1、Node 24.15.0、Swift 6.1.2。

在一个临时状态目录中初始化本机 owner，用 `BatonConfig` 为构建后的 CLI 生成 LaunchAgent plist。只给 Label 追加测试专用 UUID，再用 `launchctl bootstrap` 将它载入当前用户的 GUI 域。服务由真实 launchd 启动，测试结束后用 `launchctl bootout` 移除临时作业。

| 操作 | 观察结果 |
| --- | --- |
| 读取服务发布的 `service.json` | `managedBy` 为 `launchd` |
| `baton start --no-menubar` | 输出 `already running` 和 `macOS menu bar (launchd)` |
| `baton status --json` | `data.service.pid` 与启动时记录一致，`data.service.managedBy` 为 `launchd` |
| `baton stop` | 退出码 0，提示从菜单栏选择 Start Service |
| 停止 12 秒后复查 | 发现文件仍已移除，CLI 返回 `stopped` |

Swift 专项 12/12 通过，覆盖 LaunchAgent 的参数、环境和异常重启策略。CLI 回归另覆盖普通 CLI 服务及缺少或无法识别托管来源的 v2 记录。33.8 的桌面操作、登录项、自愈与真实活动执行停写另行验收。
