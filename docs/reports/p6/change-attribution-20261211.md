# 第 4 项 · 改动归属、兼容性与供应链

## 正常任务入口

2026-12-11，在本机 macOS、Node.js 24.15.0 上，从指挥台的 `tasks_submit` 创建草稿，使用 `draft_edit` 确认范围和授权，再用 `tasks_draft_start` 启动。每个用例使用临时 Git 仓库、冻结候选、实际 SQLite 和检查进程。开发者和独立审查者使用脚本驱动。各场景均保留普通乘法检查。

修复前，候选只把合法路径 `settings.py` 中 `retry_count(attempts=3)` 的默认值改为 8。任务仍到达 DONE。合法的局部重命名也进入 DONE，但报告查不到维护项。两个回归断言均失败。

| 候选或操作 | 验收观察 |
| --- | --- |
| 默认重试次数从 3 改为 8，契约仅允许维护乘法 | 审查前停在 WAITING_INPUT。指挥台显示 `settings.py · default:retry_count.attempts` 和缺少授权的原因。 |
| 保留默认值，重命名局部计数器，草稿明确授权 `M-1` | DONE 的保证度声明列出文件、行、hunk 摘要、`M-1` 和审查理由。 |
| 草稿明确要求默认值改为 8，精确授权对应键到 `AC-1` | 通过兼容性检查，审查确认新默认值，报告显示 `AC-1`。 |
| PASS 审查漏报一个 hunk | WAITING_INPUT 给出文件、行和 `orphan hunk`。 |
| 新迁移删除表、JSON Schema 新增必填项、配置改变已有值 | 三个独立候选均在审查前被阻断，分别定位到 `schema:migration`、`schema:/required` 和 `config:/limit`。 |
| 锁定依赖命中合成公告、许可证不在允许列表或宿主没有快照 | 三个独立候选均被阻断。指挥台指出公告、许可证或缺失的 OSV 与 registry 回执。 |
| 将合成凭据写入已完成任务的提交说明 | `merge_enqueue` 拒绝请求，错误不回显原值，队列表没有新增记录。 |

[正常入口用例](../../../apps/server/tests/unit/change-attribution.test.ts) · [冻结对象与供应链对照](../../../apps/server/tests/unit/change-audit-controls.test.ts) · [草稿授权](../../../apps/web/src/DraftView.test.tsx) · [运行页原因](../../../apps/web/src/RunningView.test.tsx) · [保证度声明](../../../apps/web/src/DeliveryViews.test.tsx)

## 配置和使用

- 在草稿展开“维护项与兼容性授权”。维护项每行填写编号、具体文件、授权改动。例如 `M-1 | settings.py | 仅重命名局部计数器，保留默认值`。已知公开行为变更还需添加精确授权，例如 `AC-1 | settings.py | default:retry_count.attempts`。当前任务的所有者在指挥台保存授权。文件允许列表单独控制路径边界。
- 基线的 `.baton/policy.json` 用 `allowedLicenses` 指定允许的许可证表达式，例如 `["MIT", "Apache-2.0"]`。表达式按完整文本匹配。新增依赖的既有审批和构建缓存的联网审批仍各自执行。
- 宿主采集器仅在操作者提供网络授权参数后联网。先执行 `npm run build:server`。下列命令从指定 Git 树读取锁文件，以项目和锁文件 SHA-256 保存快照。Gate 本身离线执行。

```sh
node apps/server/dist/cli/supply-review.js \
  --state "$BATON_STATE_DIR" --project "$PROJECT_ID" --repo "$PROJECT_REPO" \
  --tree "$CANDIDATE_TREE" --file package-lock.json --allow-network
```

- 锁文件变更检查全部外部锁定包，包括此前已存在的传递依赖。支持 npm 官方源及本仓库使用的 npm 公共镜像（package-lock v2/v3），以及 PyPI 的 uv.lock。镜像锁定的 SRI 也须与 npm 官方发布信息匹配；采集器只向固定的公告和元数据服务发请求。比较名称、版本、制品完整性、OSV 全部分页和 registry 的许可证。未知来源、识别到的不支持的依赖格式、缺失或超过 24 小时的快照均阻断。最终裁决再次核对快照时间。
- 本机在 2026-12-11 10:27 直接查询公共 `typescript@5.9.3`，随后在 10:42（UTC+8）通过编译后的宿主 CLI 复验。第二次使用临时 Git 仓库的冻结树、Baton 自身锁定的镜像 URL 与 SRI。npm 官方 registry 返回 `Apache-2.0`，OSV 当时返回 0 条公告，离线 gate 接受 1 个包，快照 SHA-256 为 `aeefd7fd6b1d59e360c15df1dce770401743a2d6a67559d076e1b97ed49e6f8a`。当前项目整份 npm 锁文件另做了离线清单提取，共 135 个外部制品身份；在线采样覆盖其中 1 个。合成公告、过期、跨项目、制品不一致和分页失败路径使用固定样本。此次真实查询只覆盖该 npm 包。[OSV 查询接口](https://google.github.io/osv.dev/post-v1-query/) · [npm registry](https://github.com/npm/registry/blob/master/docs/REGISTRY-API.md) · [PyPI JSON API](https://docs.pypi.org/api/json/)

## 保证范围

Gate 从 base 和冻结树生成每个 hunk 的标识。重命名按删除和新增两端处理；二进制、模式和空文件改动也有清单条目。每份必需的 PASS 审查须逐项给出一个当前 AC 或同文件的已授权维护项和理由。最终裁决核对回执、候选树和契约版本。覆盖完整性由程序判定，理由与代码是否相符仍取决于审查者。

兼容性判定覆盖 Python 与 JS/TS 的常见公开签名、默认参数及部分配置回退，结构化配置、JSON Schema/OpenAPI 的字段和约束变化，以及可识别的破坏性 SQL。部分语言和不透明的 schema 格式要求显式兼容性决定。动态生成接口、数据库真实迁移结果和任意业务语义仍需项目契约测试。许可证记录来自发布元数据。OSV 数据受公告发布时间影响。

本次交付覆盖本地任务和合并入口。生产签名内核升级、远端重新发布和真实模型审查均单独验收。

## 验证结果

- `npm run check` 通过。最终代码的 `npm test` 通过，服务端及 Chrome 用例 487/487，跳过 0，Web Vitest 122/122。Gate 规则包为 `v0.8.4`。
- 第 4 项包含 10 个从指挥台任务入口启动的场景和 4 组冻结对象、依赖采集与锁文件对照。组件用例覆盖草稿授权提交、Gate 1 阻断原因和 DONE 卡的 hunk 归属。
- 此前一次全仓运行中，CLI 前台服务的 Ctrl-C 用例收到信号退出，退出码为 null，预期为 0。该用例单独复跑通过，随后相同代码全仓复跑通过。
