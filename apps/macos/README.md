# Baton 菜单栏 · Wave 2A

开工点为 `5aa77ee6f23c7fb401eb0a3e8d74567e9e493d55`。本线覆盖任务 33.1～33.7 的原生应用、状态计算与专项测试。共享入口由集成人接入，33.8 和 31.5 真实演练在合流后单独安排。

## 本机构建

需要 macOS 13+、Swift 6.1 工具链（测试使用 Swift Testing）与仓库指定的 Node 24。在仓库根运行：

```sh
npm ci --ignore-scripts
npm run build
swift test --package-path apps/macos --scratch-path work/p7/macos
apps/macos/build-app.sh
```

构建脚本生成本机 ad-hoc 签名的 `work/p7/macos/Baton.app`。脚本可接收已初始化的状态目录作为唯一位置参数，否则按 CLI 的环境变量与 Git 主工作树规则解析。应用绑定生成时的 Node、CLI 和状态目录，移动安装或更换 Node 后需重新构建。Xcode 项目 Baton 的外部构建目标调用同一脚本。构建过程不注册系统登录项。演练时将应用放在稳定位置再打开；系统要求批准托管时，在系统设置中允许 Baton 的后台项目。

## 集成接线

- 本机用户 Bearer 校验通过后，`GET /menubar/status` 调用 `menubarStatus(store, principal, app.activeExecutions(), lifecycle === 'draining')`。响应包含返回的 ETag，匹配 If-None-Match 返回 304；成功响应须按用户隔离缓存。执行集合包含任务、检查试跑与依赖缓存构建。
- `GET /events?scope=service` 只允许本机用户 Bearer。汇总数或排空状态变化时写入已有 `service.status` 空载荷失效通知，复用 id、Last-Event-ID 与 410 恢复。客户端收到事件重新验证 ETag，空闲兜底 60 秒。
- `/health`、`/exchange`、`/stop` 沿用现有接口。普通停止返回 409 时带 `activeExecutions`，接受停止时返回 202。保留服务端排空后关闭 HTTP、仅由退出实例移除自己发现文件的次序，供菜单确认退出和处理迟到停写。CLI 托管提示和 `managedBy` 标识由集成人补入发现协议。服务锁与启动前对账由既有服务维护。
- 集成人增加 macOS CI 的 Swift 测试，合流后复验路由权限、两项目状态变化 5 秒内可见、游标过期、CLI 与托管服务互认，再执行 33.8 的自愈、登录自启与真实活动执行停写演练。
