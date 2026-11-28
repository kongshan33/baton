# 安全策略

## 支持范围

Baton 处于 0.x 开发阶段，只对默认分支的最新代码处理安全问题。

## 安全边界

- Baton 以当前用户权限在本机启动 coding agent。Git worktree 只用于隔离改动，不是安全沙箱。
  Baton 不防御以用户权限运行的恶意代码。
- 各 harness（Claude Code、Codex、DSH 等）自行管理登录。Baton 不存储模型 API key。
- 本地服务的 CLI 与 MCP 目前共用 Bearer 令牌，只按角色判定权限；按渠道判定尚未实现，见 [PROJECT.md](PROJECT.md)
  的「已知缺口」。
- Baton 不自动合并到远程、不强制推送、不跳过 Git 钩子。

只有经过验证的权限边界才算安全承诺；已验证的范围与版本见 [PROJECT.md](PROJECT.md) 与 `docs/reports/pN/` 的阶段报告。

## 报告漏洞

请不要在公开 issue 中报告漏洞。使用 GitHub 仓库的 **Security → Report a vulnerability** 私密提交，
并附上：

- 受影响的版本或提交；
- 复现步骤与影响；
- 是否需要特定 harness 版本或配置。

报告中不要包含真实凭据、认证文件或完整环境变量。
