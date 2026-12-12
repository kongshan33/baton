# 参与贡献

感谢参与 Baton。本文说明外部贡献者需要的环境、检查与提交流程；仓库的完整工程规则见 [AGENTS.md](AGENTS.md)，
文档职责见 [DOCUMENTATION](docs/README.md)。

## 环境

- Node.js 版本遵循 `package.json` 的 `engines`（当前 `>=24.15.0 <25`）。
- Python 3 与 Git：部分测试夹具和 P0 实验脚本需要它们。
- 安装依赖：`npm ci --ignore-scripts`。

## 开始之前

1. 先读 [PROJECT.md](PROJECT.md)（已实现与已验证能力）与 [TASK.md](TASK.md)（当前阶段任务）。
2. 需求与技术设计在 [docs/internals/specs/coordinator-command-center/](docs/internals/specs/coordinator-command-center/)。
   行为或设计变化先改这里的 `requirements.md` 与 `design.md`，再改代码和其他文档。
3. 源码目录职责与依赖方向见 [ARCHITECTURE「代码布局」](docs/internals/architecture.md#代码布局)。
4. 较大的改动请先开 issue 讨论范围。

## 按编号接续主线

在仓库根运行 `node tools/task-41.mjs` 查看当前阶段，或指定 `node tools/task-41.mjs 41.2`、`node tools/task-41.mjs 41.2.4`。命令只读取[总体架构](docs/internals/architecture.md#总体架构)、主规格与交接，不调用 Agent 或启动服务。先对照任务的前置条件、边界和验证步骤。41.2 起，报告须逐项引用子任务号及实际证据。默认回归会核对图中节点和方向、编号入口、子项覆盖和阶段顺序。证据是否充分仍需审阅。

## 检查

按 [AGENTS.md](AGENTS.md#验证与交付) 在阶段末或独立任务交付前统一执行一次检查。同一阶段的子项只做必要的定向验证，修复后只复测失败及受影响项。

```sh
npm run check   # 服务端与前端类型检查、Prettier 格式
npm test        # 构建前端，运行服务端测试（apps/server/tests/unit）、浏览器端到端（需本机 Chrome，缺失时跳过）与 Vitest
```

本地开发时可用 `npm run dev:web` 监听 `apps/web/` 变化并重新构建到 `apps/web/dist`，页面由 `baton` 服务提供。

开发[任务 41](docs/internals/specs/coordinator-command-center/tasks.md#41-可信交付收口) 时按需筛选专项用例，例如 `sh tools/test-delivery.sh --test-name-pattern="^41[.]2 "`。该命令编译并运行 `apps/server/tests/acceptance/` 中匹配的用例，失败会返回非零退出码。用例使用模拟 Agent、macOS、Git、`/usr/local/bin/python3` 与 `work/p0/` 下的临时仓库，推送只使用本地文件协议。编译产物单独放在 `work/p0/delivery-build/`。

`npm test` 中的[交接检查](apps/server/tests/unit/delivery-handoff.test.ts)核对 `TASK.md` 标题中的阶段号与任务 41 首个未勾选项。每个完成项须在同一行链接 `docs/reports/p6/` 下写明阶段号的 Markdown 报告。41.1、41.2 和 41.3 的入口回归始终运行，含慢检查和三类执行器的重启窗口。只复测 41.3 的交付用例可用 `sh tools/test-delivery.sh --test-name-pattern="^41[.]3[.]"`。报告内容和真实验收仍需人工核对。

改动 `packages/harness/` 的 Python 代码时另运行（venv 准备见 [packages/harness/SETUP.md](packages/harness/SETUP.md)）：

```sh
npm run test:harness
```

修改 `packages/harness/runtime/worker.py`、`packages/harness/supervisor.py`、`packages/harness/adapters.py` 会让已注册的 harness 失去资格，
PR 中要写明，并在合入后重新认证（见 [packages/harness/README.md](packages/harness/README.md)）。

`live:native`、`live:workflow` 等真实集成脚本会调用真实模型并产生用量，不属于普通测试。
需要运行时只在 `work/p0/` 的隔离仓库中进行，方法见 [packages/harness/SETUP.md](packages/harness/SETUP.md)，
结果与模拟测试分开记录版本、命令与限制。

## 提交

- 提交信息使用 `<type>(<scope>): <summary>`，type 为 `feat`、`fix`、`docs`、`refactor`、`perf`、`test`、
  `build`、`ci`、`chore` 或 `revert`；summary 用英文小写开头的祈使句，首行不超过 72 个字符。
- 每个提交只包含一项相关改动，不跳过 Git 钩子。
- 不提交凭据、认证文件、完整环境变量或原始会话日志。

## Pull Request

- 说明改动内容、验证结果和未验证项。测试失败或未运行要如实写明。
- 区分 planned、implemented、verified：模拟测试通过不等于真实 harness 集成已验证。
- 能力变化同步 `PROJECT.md`，使用方法变化同步 `README.md`，用户可见变化记入 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

提交的贡献按 [MIT 许可证](LICENSE) 授权。
