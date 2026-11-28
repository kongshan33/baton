# 0008：知识状态与迁移回滚

状态：accepted（2026-11-18）。实施：planned。

## 背景

原有 deprecated 状态含义不清；v5 迁移需要可回滚，且回滚可能与迁移后的删除冲突。

## 选择

- 知识状态为 proposed、active、invalid、expired、retired、deleted；deprecated 迁移为 retired（O-4）。
- 回滚优先：被迁移条目从迁移前备份原样恢复（O-11）。
- 回滚为整库替换：用迁移前 v4 备份替换主库，当前库另存；执行 v6 迁移后拒绝回滚 v5 迁移（O-12）。

## 影响

迁移前 `VACUUM INTO` 备份；P5 中回滚是离线 CLI 命令，P6 起经高风险票据。

## 验证

tasks 1、9、10.5；P5-04。

## 相关

design DD-7、「v5 知识状态迁移」。
