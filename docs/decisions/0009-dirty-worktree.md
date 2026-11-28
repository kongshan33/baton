# 0009：目标分支被检出且有改动时等待，不动用户改动

状态：accepted（2026-11-18）。实施：planned。

## 背景

合并时目标分支（如 main）可能正被用户的主工作目录检出，且有未提交改动。

## 选择

MergeEntry 进入 waiting_clean_worktree，进入“需要你”；可选“合并到单独分支”。Baton 从不 stash、reset、checkout 或 clean 用户改动；工作目录干净后重新比较并交换，自动恢复（O-5、O-10）。

## 影响

目标分支只经 `git update-ref` 比较并交换写入，工作目录用 `read-tree -m -u` 两树合并更新。

## 验证

P6 合并队列验收条目；`read-tree` 行为需真实核对。

## 相关

design DD-8、DD-11。
