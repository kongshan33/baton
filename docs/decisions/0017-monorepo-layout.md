# 0017：仓库改为 apps/ + packages/ 的 npm workspaces 布局
状态：accepted（2026-11-22）。实施：目录、配置、导入路径与文档链接已迁移；`npm run check`、`npm run build`、`npm test` 在 Linux 沙箱中与迁移前结果一致（见「验证」）；macOS 本机未复跑，harness 未重新认证。
## 背景
迁移前是单包：服务端与 CLI 在 `src/`，React 前端在顶层 `web/`，测试在 `tests/`（大量按阶段或 Property 编号命名，如 `p3.test.ts`、`prop-12.test.ts`），Python 监管代码在 `harness/`（`p0_` 前缀），依赖锁在 `tooling/p0/`，文档在 `design/docs/` 与 `design/prototypes/`。
用户要求参考 t3code 与 orca 的文件命名，整理成常见开源项目的结构。两者的共同点：根目录只放 README、AGENTS、CONTRIBUTING、SECURITY、LICENSE、CHANGELOG 与工具配置；文档统一在 `docs/`；文件名用小写 kebab-case。t3code 用 `apps/*` 与 `packages/*` 的 workspace；orca 是单包。
## 选择
采用 t3code 式 workspace（用户选择），保留 `PROJECT.md`、`TASK.md`、`DECISIONS.md` 在根目录（AGENTS.md 把它们作为阅读入口）。

| 迁移前 | 迁移后 |
| --- | --- |
| `src/` | `apps/server/src/`（包 `@baton/server`，`bin` 为 `baton`） |
| `tests/*.test.ts` | `apps/server/tests/unit/`，按被测模块命名，首行注明原文件名与 Property 或阶段验收编号 |
| `tests/helpers.ts`、`p3-helpers.ts` 等 | `apps/server/tests/support/`（`p3-helpers.ts` → `scenario.ts`） |
| `tests/live/`、`tests/fixtures/`、`tests/cli_smoke.py` | `apps/server/tests/live/`、`apps/server/tests/fixtures/` |
| `tsconfig.json`、`tsconfig.build.json` | 根 `tsconfig.base.json`；`apps/server/tsconfig*.json`、`apps/web/tsconfig.json` 继承它 |
| `web/`、`dist/web/` | `apps/web/`（包 `@baton/web`），构建到 `apps/web/dist/` |
| `dist/`、`build/` | `apps/server/dist/`、`apps/server/build/` |
| `harness/p0_runtime.py`、`p0_acceptance.py`、`p0_errors.py`、`p0_probe.py` | `packages/harness/supervisor.py`、`adapters.py`、`errors.py`、`probe.py`；`lab/`、`tests/` 同样去掉 `p0_` 前缀 |
| `tooling/p0/README.md`、`requirements.txt`、`package*.json` | `packages/harness/SETUP.md`、`requirements.txt`、`tools/package*.json` |
| `design/docs/*.md`（大写） | `docs/internals/`：`architecture.md`、`product-spec.md`、`design-system.md`、`roadmap.md`、`competitive.md` |
| `design/docs/DOCUMENTATION.md` | `docs/README.md` |
| `design/docs/decisions/`、`design/docs/pN/` | `docs/decisions/`、`docs/reports/pN/`（`REPORT.md` → `report.md` 等小写） |
| `design/prototypes/` | `docs/prototypes/`（中文文件名的 v1 原型改为 `v1-command-center.html`） |
| 工作区中已删除的 `docs/DESIGN.md` | 从 HEAD 恢复到 `docs/history/design-v0.6.md` |

npm 脚本：`test:p2:live`、`test:p3:live`、`certify:live`、`p5:live` 改为 `live:native`、`live:workflow`、`live:certify`、`live:p5`；删除 `test:p4`；新增 `test:server`、`test:harness`、`typecheck`。根包名为 `@baton/monorepo`，`installRoot()` 按此名查找仓库根。

不变：`work/`、`.baton/` 的位置（原 `.kiro/specs/` 于 2026-12-02 迁入 `docs/internals/specs/` 并移除 Kiro 元数据）；运行时仍以仓库根为工作目录；`packages/harness` 不是 npm 包。阶段报告的正文、`evidence.json` 与测试输出保持原样（其中的旧路径是当时的事实），只更新了 Markdown 链接使其可以打开。
## 影响
- Integration 指纹包含 `packages/harness/runtime/worker.py`、`supervisor.py`、`adapters.py` 的路径与内容。文件改名并改了导入名，本机 `.baton`（Libitu）和 `work/p0/p5-live/state` 中的全部 Integration 会变为 pending，需要运行 `npm run live:certify` 重新认证（调用真实模型）。
- 依赖需要重新安装：`npm ci --ignore-scripts`（根 `package-lock.json` 已改为 workspace 结构，依赖版本不变）。DSH 若按 SETUP.md 安装，改为 `npm ci --prefix packages/harness/tools`；已有的 `work/p0/tools` 安装仍作为回退路径。
- `design.md` 15.3 的「Baton 仓库自身」检查识别示例按迁移前的脚本名编写，已加注说明，实现黄金测试时需按新 package.json 重写。
## 验证
Linux 沙箱（Node 24.22.3、Python 3.10，无 macOS sandbox-exec 与 Chrome，测试夹具的 `/usr/local/bin/python3` 临时改为 `/usr/bin/python3`）：迁移前后 `npm run check` 均通过；`npm test` 均为 220 项中 164 通过、44 失败、12 跳过，失败项名单完全相同（都依赖 macOS 检查沙箱，报 `checker confinement not verified on this platform`）；Vitest 52 项通过；harness 单元测试 14 项中 13 项通过，另 1 项因 Python 3.10 没有 `tomllib` 在迁移前后都无法导入。`baton --version` 与 `baton doctor` 能找到新的仓库根、worker 与 Web 构建。未验证：macOS 本机全量测试、真实 Chrome 端到端、CI、harness 重新认证。
