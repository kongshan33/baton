# 0004：桌面版为原生 macOS 菜单栏应用（D-03）

状态：accepted（2026-11-19）。实施：planned。排期由 [0019](0019-phase-adjustments.md) 调整为 P7a、P7b 两段；需求已写入 R31。

## 背景

用户需要不输入令牌、不记端口就能打开 Baton，且关闭页面后任务继续。

## 选择

原生 macOS 菜单栏应用（Swift `MenuBarExtra`）托管现有 Node 本地服务，主界面仍是浏览器中的 Web 指挥台。暂不做 Windows、Linux 与内嵌窗口。P7 提前启动，不等待 P6 出口。

## 影响

需要常驻服务与发现文件、免令牌打开、单实例与版本协商。需求：R29（已实现部分）与 R31。

## 验证

P7-01～06。

## 相关

ARCHITECTURE「D-03」「常驻服务与发现」、PRODUCT_SPEC「P7」。
