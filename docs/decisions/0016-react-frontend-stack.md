# 0016：Web 前端改用 React，技术栈选型
状态：accepted（2026-11-21）。实施：「今天」页（原型 01）已迁移并通过模拟测试与真实 Chrome 端到端；其余视图未迁移。
## 背景
迁移前（2026-11-21 核对）：`apps/server/src/web` 是 7 个文件、约 2000 行原生 JS 与 CSS，没有构建步骤、没有第三方依赖；规格 design.md 第 14 节与 tasks 29 写明“不引入前端框架”。决策 0015 只确认继续现有技术栈，没有决定前端框架。
用户要求改用 React，并先迁移「今天」页。原因：P6 的指挥台有 9 个视图（原型 00～08）、实时事件、写操作的四态按钮、中英文并行与无障碍要求，原生 JS 的维护成本会随视图数量上升。
必须保持的约束：
1. 服务运行时零第三方依赖。前端依赖只进入 devDependencies，产物是静态文件。
2. 现有 CSP 不放宽：`script-src 'self'; style-src 'self'; connect-src 'self'`，默认不允许 `data:`。
3. 只监听回环地址，校验 Host 与 Origin，Cookie 为 HttpOnly、SameSite=Strict。
4. 单页应用，本机运行，不需要服务端渲染。
5. 视觉遵循 DESIGN_SYSTEM：令牌（第 3、4 节）、动效与 `prefers-reduced-motion`（第 6 节）、ICU 消息格式的中英文文案（第 8 节）、无障碍清单（第 9 节）。
## 选择
已采用（首个页面迁移时实际安装并使用）：
| 层 | 选择 | 理由 |
| --- | --- | --- |
| 构建 | Vite 8.3 + `@vitejs/plugin-react` 6.3 | 要求 Node 20.19+ 或 22.12+，本项目固定 24.15；输出带哈希的静态文件 |
| 语言 | TypeScript strict，独立 `apps/web/tsconfig.json`（含 DOM 与 JSX） | 与服务端共用协议类型，只做 `import type` |
| 框架 | React 19.3，只做客户端渲染 | 用户指定；不启用 React Compiler，不用 SSR、RSC |
| 服务端状态 | TanStack Query 5 | 重复刷新的合并与结构共享替代手写快照比较；`useMutation` 的 pending 状态对应提交按钮与对话框锁定 |
| 样式 | CSS Modules + CSS 自定义属性 | 令牌落成 `apps/web/src/styles/tokens.css`；原型 CSS 可按组件原样迁入；不注入 `<style>`，与 CSP 兼容；Libitu 已是同一做法 |
| 测试 | Vitest 5 + Testing Library + jsdom；Playwright（`playwright-core`，使用本机 Chrome） | Vitest 共用 Vite 配置；`playwright-core` 不下载浏览器，端到端用本机 Chrome，缺失时自动跳过 |
| 包管理 | npm，精确版本，`--ignore-scripts` | 沿用仓库规则 |
暂缓（出现对应需求时再加，各自需要先写进规格）：
| 层 | 候选 | 触发条件 |
| --- | --- | --- |
| 路由 | TanStack Router（备选 React Router 8） | 第二个页面或需要深链接的视图出现；全部任务列表的筛选与游标放进 URL |
| 控件 | 原生 `<dialog>` 优先；缺口用 Base UI | 出现原生元素覆盖不了的菜单、选择器或标签页；Base UI 须先通过 CSP 与可访问性验证 |
| 国际化 | react-intl（备选 Lingui） | 英文版并行维护开始；现有文案是中文常量 |
| 静态检查 | ESLint 仅对 `apps/web/` 启用 `react-hooks` 规则 | 组件数量增长后；目前靠 tsc strict 与 Prettier |
| 客户端状态库 | Zustand | 跨页面的客户端状态出现；目前只有 React state |
## 仓库布局
- 前端在顶层 `apps/web/`：`apps/web/src/` 为源码，`apps/web/vite.config.ts` 同时承载 Vitest 配置。构建输出 `apps/web/dist/`。
- 前端只允许对 `apps/server/src/domain/types.ts` 与 `apps/server/src/server/types.ts` 做 `import type`；`apps/server/tests/unit/web-boundary.test.ts` 检查这条规则，并检查产物不含内联脚本、内联样式与 `data:` URL。
- 服务端 `apps/server/src/server/static.ts` 提供静态文件：`/` 为 `apps/web/dist/index.html`（`no-store`），`/assets/<单段名>` 为带哈希文件（`immutable` 一年），路径校验为单个安全片段；`apps/web/dist` 不存在时 `/` 返回 503 并提示 `npm run build`。旧工作台（`/workspace`、`app.js`、`style.css`、`client.js`）仍从 `apps/server/src/web/` 提供。
- Vite 设 `build.assetsInlineLimit: 0` 与 `cssCodeSplit: false`。
- 开发默认用 `npm run dev:web`（`vite build --watch`），页面由真实服务提供，与生产同源、同 CSP。
- `baton doctor` 增加 `web_console` 检查。
## 影响
- 规格已改：design.md 第 14 节、架构图与 tasks 29（路径改为 `apps/web/src/`，技术栈改为 React）。
- `npm run build` 增加前端构建；`npm test` 先构建前端，再运行服务端与浏览器端到端测试，最后运行 Vitest。
- devDependencies 传递依赖由约 6 个增至 135 个（`package-lock.json`）。缓解：精确版本、锁文件、`--ignore-scripts`；运行时服务仍零依赖。
- 旧的「今天」页文件（`apps/server/src/web/today.*`）已删除，新旧页面没有并存。旧工作台页面仍是原生 JS，其余视图迁完前保留。
## 验证
已做（2026-11-21，本机 macOS，Chrome，Node 24.15）：
1. **像素对比**：迁移前后各拍 9 张截图（3 个场景 × 桌面与移动、确认对话框、登录页）。6 张完全一致；另外 3 张差异最大通道值 ≤3/255，同一份新代码连拍两次也出现同区域、同量级的差异，判定为渲染噪声。
2. **CSP**：真实 Chrome 在现有 CSP 下加载页面、操作卡片、打开两个对话框与面板，监听 `securitypolicyviolation` 与控制台，零违规。
3. **行为**：52 项组件测试（含三处故意破坏后确认测试会失败：幂等 id 复用、忙碌时禁止取消、"稍后"逻辑）；12 项浏览器端到端，覆盖登录链接与令牌表单、SSE 实时更新、游标续传、提交流程、对话框 Esc、项目切换、移动端无横向滚动、减少动态效果下无无限动画；静态文件 6 项，含 12 种路径穿越写法。
4. **依赖规模**：135 个包（见上）；产物为一个 JS 约 274 KB（gzip 约 86 KB）、一个 CSS 约 10.5 KB。
未做：
- Vite 开发服务器加代理的开发方式（需要在代理侧改写 Host、Origin 与 Cookie）。目前不用，开发走 `dev:web`。
- Base UI、路由、react-intl 的 CSP 与可访问性验证（尚未引入）。
- 其他浏览器（Safari、Firefox）；只在 Chrome 验证。
- 完整 `npm test` 中 P4 的“外部 MCP 工具”测试偶发失败 1 次（进程树停止确认，机器负载敏感）；单独重跑 5 次、完整节点测试重跑 4 次均通过，未能确认与本次改动无关。
## 相关
决策 0015、DESIGN_SYSTEM 第 3、4、6、8、9 节、规格 R22 与 tasks 29、原型 `docs/prototypes/v2/01-today.html`。
