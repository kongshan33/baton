# 0010：启动后修改契约先停写、后应用

状态：accepted（2026-11-18）。实施：planned。

## 背景

当前 `Core.revise` 先改契约再停止 Agent，Agent 可能在旧契约下继续写入。

## 选择

用户确认修改后，先停止 Agent 并取得停写确认，再在同一事务内应用修订。停止窗口内不能取消（O-13）；任务保留原排队顺序键（O-14）；任务进入终态时未确认的修订作废（O-15）。

## 影响

新增 `contract_revisions` 表；修订只经新 Attempt 的交接包交给 Agent；修订操作只接受本地最高权限渠道。

## 验证

tasks 18.6 与相关性质测试。

## 相关

design DD-12、DD-13；requirements R19。
