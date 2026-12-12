# 指挥台 P2 · 首页待办和导航

首页「需要你」显示当前项目的待办。顶栏铃铛使用同一次 `needs_you_list` 查询的结果。拥有全部项目权限的所有者可从铃铛切换到其他项目处理事项。项目范围账号只查询当前项目，任务范围凭据只能看到获准任务的待办。列表按游标读完后再按项目筛选，当前项目出现在后续分页时也能显示。

| 场景 | 验证入口 |
| --- | --- |
| 项目范围、任务范围、拒绝未授权项目、跨项目并集 | [服务端权限与待办性质测试](../../../apps/server/tests/unit/prop-70.test.ts) |
| 策略变更出现待办，信任当前目标分支策略后清除 | [策略集成测试](../../../apps/server/tests/unit/v7-migration.test.ts) |
| 首页与铃铛共享分页、打开草稿与设置、跨项目跳转、二级导航 | [指挥台组件测试](../../../apps/web/src/Shell.test.tsx) |
| 稍后轮换、焦点恢复、SSE 刷新 | [首页组件测试](../../../apps/web/src/App.test.tsx) |
| 旧 agents、needs、report 链接、浏览器后退与刷新、抽检完成后待办消失 | [真实 Chrome 与本地服务](../../../apps/server/tests/unit/web-e2e.test.ts) |
| 已完成筛选含合并前后的 DONE 任务，与搜索和游标分页组合 | [任务列表性质测试](../../../apps/server/tests/unit/prop-62.test.ts) |

最终工作树使用 Node 24.15.0 和本机 Chrome 验证。`npm test` 的服务端及浏览器测试通过 532/532，零跳过。随后运行的 Web 测试中，一项 P0 草稿测试在默认等待时间内仍显示加载状态。本机使用相同默认参数独立重跑 `npm run test:web`，通过 134/134。

前后端 TypeScript 检查和 `git diff --check` 通过。`npm run check` 的 Prettier 步骤只报告 14 个 Git 已忽略的 Swift 本地构建文件，排除 `apps/macos/.build/` 后同范围格式检查通过。
