# Task 22.17：macOS 文件夹选择框置前与 TCC 实测证据

日期：2026-12-06（UTC `2026-12-06T14:10:58Z`）。结论：**已实现可重复运行的探针脚本 [picker_probe.py](../../../packages/harness/lab/picker_probe.py) 并执行 `--tcc-check` 非破坏性探测；本机当前终端上下文对 `~/Documents` 与 `~/Desktop` 均已获得访问权限（`opendir`/`readdir` 返回 `ok`，`errno: null`）。交互式桌面选择框置前演练（终端启动服务与 `launchd` 启动服务各一次）及首次 TCC 弹窗/拒绝后 `EPERM`/`EACCES` 实测需交互式桌面会话人工点击且禁止绕过 TCC，本次均诚实记录为 `未运行`。因此 Task 22.17 整体保持 `未运行`（未勾选）。**

## 环境

| 项 | 值 |
| --- | --- |
| 操作系统 | macOS 15.8.1（Build `24H32`，darwin） |
| Git | `git version 2.39.5 (Apple Git-154)` |
| Python 监管环境 | `work/p0/venv/bin/python`（Python `3.12.0`） |
| 探针脚本 | `packages/harness/lab/picker_probe.py`（已通过 `python3 -m py_compile`） |
| 证据目录 | `work/p0/picker-h13d8gi8/evidence.json`（未触碰仓库根 `.baton`） |

## 探针能力与安全边界（`packages/harness/lab/picker_probe.py`）

- 支持 `--tcc-check` 与 `--mode terminal|launchd`，默认总超时 `300` 秒（5 分钟，参数 `--timeout` 限制在 `1..300`）。
- 交互式选择框子进程在独立进程组（`start_new_session=True`）运行，并由 `packages/harness/supervisor.py` 的 `TreeGuard` 与 `os.killpg` 在正常结束或超时后执行整棵进程树回收与静默确认（`cleanup.quiescent`）。
- 交互式选择框复刻 `apps/server/src/projects/picker.ts` 的固定 `/usr/bin/osascript` 参数，且强制校验选中路径必须位于 `work/p0/` 之内（超出 `work/p0/` 标记为 `rejected_outside_work_p0`，不修改外部仓库），并在运行期间采样 `System Events` 置前应用名称。
- `--tcc-check` 仅对 `~/Documents` 与 `~/Desktop` 执行 `os.scandir` + `next(it, None)`（等价于 `opendir`/`readdir` 权限检查），不读取任何文件内容，不记录任何文件名或环境变量。

## 实测结果

### 1. 非破坏性 TCC `opendir` 检查（`--tcc-check`）— 已运行

- **命令**：
  ```sh
  work/p0/venv/bin/python -I packages/harness/lab/picker_probe.py --tcc-check
  ```
- **观测结果**（`work/p0/picker-h13d8gi8/evidence.json`）：

| 目录 | 存在 | 状态 | `errno` | 说明 |
| --- | --- | --- | --- | --- |
| `~/Documents` | `true` | `ok` | `null` | 当前会话进程已获 macOS TCC 授权，未触发首次弹窗或 `EPERM`/`EACCES` |
| `~/Desktop` | `true` | `ok` | `null` | 当前会话进程已获 macOS TCC 授权，未触发首次弹窗或 `EPERM`/`EACCES` |

### 2. 需交互式桌面的未运行项（诚实标记 `未运行`）

| 验收项 | 状态 | 原因与复现命令 |
| --- | --- | --- |
| 终端启动服务打开选择框置前检查（仅选 `work/p0` 隔离仓库） | **未运行** | 需要交互式 macOS 桌面会话中人工点击弹窗，无人值守运行不悬挂也不绕过 GUI；可在本地桌面终端运行 `work/p0/venv/bin/python -I packages/harness/lab/picker_probe.py --mode terminal` |
| `launchd` 启动服务打开选择框置前检查（仅选 `work/p0` 隔离仓库） | **未运行** | 需要通过 `launchd` 启动并由用户在桌面会话中人工观察置前与选择；可在 `launchd` 作业中运行 `work/p0/venv/bin/python -I packages/harness/lab/picker_probe.py --mode launchd` |
| 首次扫描 `~/Documents`、`~/Desktop` 的 TCC 弹窗提示与拒绝后 `EPERM`/`EACCES` 实测 | **未运行** | 当前终端上下文已获 TCC 授权，未触发拒绝路径；需在未授权上下文（例如独立 `launchd` 代理或未授权终端）观察实际拒绝 `errno`，禁止绕过或重置系统 TCC 数据库 |
