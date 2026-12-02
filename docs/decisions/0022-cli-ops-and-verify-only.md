# 0022：CLI 仅保留服务运维与只读验签，业务与高风险操作收敛到 Web 指挥台

状态：accepted（2026-12-02）。实施：planned。部分替代 [0005](0005-permission-channels.md) 中“本机 CLI 与指挥台同为高风险业务操作渠道”与 [0015](0015-web-first-cli.md) 中保留业务 CLI 扩展的约定。

## 背景

v0.7 原计划在本机 CLI 复制一套检查确认、契约修订、分支设置、Agent 管理、项目移除等高风险子命令（原任务 28.1）。这不仅使每项高风险确认逻辑、提示文案与状态展示需要在 Web 与终端重复维护，还增加了终端误操作面。与此同时，v0.8 需要远端 CI 与本机在不启动守护进程的情况下独立验签提交凭证并重算边界门禁。

## 选择

- **日常 CLI 范围固定为两类**：
  1. 服务生命周期与诊断：`baton` / `baton open`（`--web`）、`start`、`serve`、`status`、`stop`、`logs`、`doctor`；
  2. 不依赖守护进程的只读验签：`baton verify <commit>`（供 CI 与本地核验 Commit Trailer、候选 tree hash 并基于目标分支 `base` 策略重算 Gate 1）。
- **唯一业务与高风险控制入口**：契约确认与修订、检查确认、策略哈希信任、豁免签发、新增依赖批准、熔断追加一轮、合并入队与撤销、Agent 管理、项目移除与凭据重置等**所有业务与高风险确认全部收敛到 Web 指挥台**（`channel = command_center`）。
- 菜单栏原生外壳（0004）与本机运维 CLI 继续持有本机服务凭据，仅用于服务启停、健康读取与签发一次性登录兑换码打开指挥台，不承载业务变更命令；内部测试/数据辅助入口不暴露在日常 CLI 帮助中。

## 影响

- 权限模型：`requireHighRisk` 对业务与高风险写操作只接受 `identity = user` 且 `channel = command_center`；服务受控停止与 `/exchange` 仍允许本机服务凭据。
- 规格与任务：移除原任务 28.1（CLI 业务子命令）与 28.6（Property 22 指挥台与 CLI 业务高风险等价），调整 P6-28、P6-31 验收口径；新增 `baton verify <commit>` 设计与测试。

## 验证

权限拒绝性质测试（CLI Bearer 调用业务高风险接口返回 403 并提示前往指挥台）、`baton verify` 离线验签与 CI 重算 Gate 1 测试。

## 相关

[0005](0005-permission-channels.md)、[0015](0015-web-first-cli.md)、[0023](0023-v08-trusted-gates-and-policy.md)；requirements R15、R29、R33；design 第 1.3、14、26 节。
