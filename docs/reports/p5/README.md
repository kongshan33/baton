# P5 收尾：使用与验证说明

P5 的需求与任务见 [tasks.md](../../internals/specs/coordinator-command-center/tasks.md) 任务 1～11，验收条件见
[PRODUCT_SPEC](../../internals/product-spec.md)「P5：真实效果与运行边界」，结果见 [REPORT](report.md)。

## 状态（2026-11-23）

| 范围 | 状态 | 证据 |
| --- | --- | --- |
| 任务 2～9（观测、审查契约、指标、门禁、去重、改派、介入度量、知识与保留） | implemented，模拟测试通过 | `npm test`：Node 206 项、Web 52 项；P0 Python 17 项 |
| 10.5 / P5-04 保留、清除与迁移回滚演练 | P5 范围通过，界面提示随 P6-f | [重组后本地复跑](retention-drill-2026-11-23.json)、[首次演练](retention-drill.json) |
| 10.1～10.4 真实探测与样本 | 已运行（2026-11-21）；跨 harness 改派样本未出现 | [live-2026-11-21.json](live-2026-11-21.json) |
| P5-05 | 通过 | 见 REPORT |
| P5-01～P5-03 | P5-01 缺跨 harness 恢复样本，P5-02、P5-03 移至 P6 出口 | 见 REPORT |

`harness/runtime/worker.py` 在本轮改动（审查会话保持输入、失败类别、DSH 审查者写拒绝），所有已注册
Integration 的指纹因此变化。旧观测保留，但角色判定失败，必须重新运行 `npm run live:certify` 才能再派工。

## 真实探测与样本（会调用模型，只在 `work/p0` 下运行）

先认证。审查者需要连续 3 次首轮有效的只读审查（R2.12）；`--reviewers` 可列出 Claude 以外的 harness：

```sh
npm run live:certify -- --state <state-dir> --only claude,codex --reviewers claude,codex
```

然后按需运行：

```sh
npm run live:p5 -- structured --state <state-dir> --only claude,codex   # 10.1 原生结构化输出
npm run live:p5 -- multiturn  --state <state-dir> [--only claude,dsh]         # 10.3 同 Session 纠正
npm run live:p5 -- samples    --state <state-dir> --developers dsh,codex,claude \
  --reviewers claude,dsh,codex --count 17                                    # 10.4 真实审查样本
```

每次运行在 `work/p0/p5-<mode>-<time>/` 新建仓库与 `results.json`，外部进程有总超时并按进程组回收。
`structured` 通过普通只读 worker 采集 `structured_output` 观测。当前版本与指纹上的最新观测为 verified + pass 时，后续普通独立审查自动使用该通道。`samples` 不会主动制造额度失败，
跨 harness 改派样本只在真实额度或认证失败发生时出现，未出现时记为未运行。

## 保留与清除

| 类别 | 默认天数 | 内容 |
| --- | --- | --- |
| conversation | 90 | 消息正文 |
| log | 30 | `logs/*.log` |
| evidence | 180 | CheckRun 输出与日志文件、候选归档、审查原文 |
| knowledge | 不过期 | 按知识状态处理 |
| backup | 30 | `backups/*.sqlite` |

服务启动后的第一次调度与之后每 24 小时清理一次；非终态任务的数据跳过。命令（服务运行中）：

```sh
tiko memory delete <id>
tiko project purge <project-id>
tiko data cleanup
```

三条命令都先打印固定说明“已删除内容最长会在备份中保留至备份保留期限（默认 30 天），到期后随备份清除”，
失败时也一样。界面中带具体天数与日期的提示属于 P6-f。

## v4 → v5 迁移回滚（服务停止时）

迁移前的备份与墓碑副本在 `<state>/backups/control-v4-<ts>.sqlite` 与 `tombstones-v4-<ts>.sqlite`。

```sh
tiko stop
tiko migrate rollback --backup <state>/backups/control-v4-<ts>.sqlite          # 列表与确认摘要
tiko migrate rollback --backup <...> --confirm <digest>                        # 无终端时
```

命令列出迁移后被删除或停用的迁移条目（不含正文），要求输入确认摘要；当前 v5 库另存为
`control-v5-before-rollback-<ts>.sqlite`。被迁移条目恢复为迁移前的值，其他条目的删除照常保留。
回滚后数据库为 v4，必须运行 v4 版本的程序；v5 版本会再次迁移。中途中断时重新运行同一命令即可补完。

从仓库根目录运行本地演练，按上海日期保存证据：

```sh
npm run build:test && node apps/server/build/tests/live/retention-drill.js --out "docs/reports/p5/retention-drill-$(TZ=Asia/Shanghai date +%F).json"
```
