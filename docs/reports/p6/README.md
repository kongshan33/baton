# P6.1 地基：使用与验证说明

P6.1（Wave 1）的需求与任务见 [tasks.md](../../internals/specs/coordinator-command-center/tasks.md) 任务 12～16、29.1 与 31，验收条件见 [PRODUCT_SPEC](../../internals/product-spec.md) 的 P6-13、14、28、30、31、34、35，验证结果见 [REPORT](report.md) 与 [evidence.json](evidence.json)。

## 状态（2026-11-27）

| 范围 | 状态 | 证据 |
| --- | --- | --- |
| 12 v6 迁移与事件解码 | verified（本机自动测试） | `migrations-v6.test.ts` |
| 13 身份与权限渠道、本机凭据与兑换码 | verified（自动测试 + 本机 Chrome 演练） | `prop-21/42/43.test.ts`、[cli-live.md](cli-live.md) |
| 14 同源审查设置与迁移回滚票据 | verified（本机自动测试） | `p6-same-source.test.ts`、`gate-conditions.test.ts` |
| 15 项目注册表、切换、可用性与移除 | verified（本机自动测试 + Chrome E2E） | `prop-68/70/71.test.ts`、`web-e2e.test.ts` |
| 16 必需检查识别、试跑、断网沙箱与依赖缓存 | verified（自动测试 + macOS 15.8.1 实测） | `prop-53～59/63～67.test.ts`、`p6-detect-golden.test.ts`、`p6-checks.test.ts`、`p6-sandbox.test.ts`、[REPORT](report.md) |
| 29.1 Web 页面骨架与公共组件 | verified（Vitest + Chrome E2E + 截图基准） | `apps/web/src/Shell.test.tsx`、`web-e2e.test.ts`、`work/p0/web-shots-wave1/` |
| 31.5 CLI 浏览器打开与关终端存活 | 部分完成：浏览器登录与 PTY SIGHUP 存活已实测；真实 harness 活动执行取消待验 | [cli-live.md](cli-live.md) |

## 常用验证命令（不调用模型）

在 Node v24.15.0 环境下运行常规构建、类型与格式检查及全套自动测试：

```sh
npm run build
npm run check
npm test
npm run test:harness
```

重拍 Today 页中性灰视觉基准截图（使用本机 headless Chrome，零模型调用，校验零 CSP 违规）：

```sh
npm --workspace @baton/server run build:test
node apps/server/build/tests/live/web-shots.js work/p0/web-shots-wave1
```

## 16.25 macOS 断网沙箱与构建探针（只在 `work/p0/` 隔离目录运行）

运行网络、DNS、mDNSResponder、IPv4/IPv6 回环、`node --test` 子进程与缓存只读/构建写入边界探针：

```sh
work/p0/venv/bin/python -I packages/harness/lab/sandbox_probe.py
work/p0/venv/bin/python -I packages/harness/lab/sandbox_probe.py --postinstall-only
```

每次运行在 `work/p0/sandbox-<id>/` 创建独立目录并输出 `evidence.json`，外部进程均在独立进程组与 `TreeGuard` 下回收，不触碰仓库根 `.baton`。

## v4 → v5 迁移回滚票据（P6 起）

服务运行中先通过本机高风险渠道准备一次性回滚票据（10 分钟有效，只存哈希，签发后请求服务受控停止），停止后再离线执行回滚：

```sh
baton migrate rollback --backup <state>/backups/control-v4-<ts>.sqlite --prepare
baton migrate rollback --backup <state>/backups/control-v4-<ts>.sqlite --confirm <digest> --ticket <ticket>
```
