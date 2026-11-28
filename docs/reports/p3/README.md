# P3 独立审查与有限修复

P3 将开发、候选检查、独立审查、问题回派和最终验收串成持久化流程。`run` 会在当前控制进程存活期间自动推进，无需用户转述审查意见。当前是本地 CLI/API，验收与边界见 [REPORT.md](report.md)。

## 环境与检查

在 `/Users/river/Documents/Tiko` 执行，沿用 [P2 环境](../p2/README.md) 的 Node 24.15.0、macOS、Git、Python/psutil 与原生登录。无需新建 API key，不更改全局 Agent 配置。

```sh
export PATH=/Users/river/.nvm/versions/node/v24.15.0/bin:$PATH
npm ci --ignore-scripts
npm run check
npm test
```

60 项自动测试使用持久化模拟执行器及受控 ACP 服务，不调用模型。真实接入与闭环验收另行运行，会使用已有登录、消耗模型额度，并在 `work/p0/p3/` 创建隔离仓库：

```sh
npm run test:p3:live
```

该脚本按本机固定版本注册三个工具，重新验证开发能力，再验证 Claude 只读审查，最后运行三个闭环样本。所用状态目录写入 `work/p0/p3/latest-live.txt`。它还包含明确记录的缺陷注入，仅操作已确认停止的测试仓库，不是生产任务的隐藏行为。其他机器先调整可执行路径与版本；不要把本机 PASS 复制成另一环境的能力证据。

## 流程与持久化边界

```mermaid
flowchart TD
  BASE[原始候选与基准检查] --> DEV[开发 Attempt]
  DEV --> STOP[确认执行停止]
  STOP --> SNAP[冻结新 Candidate]
  SNAP --> CHECK[独立必需检查]
  CHECK -->|代码检查失败| FIX[有限修复 Attempt]
  CHECK -->|通过| REVIEW[新会话只读审查]
  REVIEW -->|需要修改| FIX
  REVIEW -->|通过| GATE[事务内最终门禁]
  FIX --> STOP
  GATE -->|需要人工验收| HUMAN[等待当前候选的人工答复]
  HUMAN --> GATE
  GATE -->|全部满足| DONE[DONE：交付候选与证据]
  CHECK -->|基础设施故障| RETRY[有限重试或停止]
  REVIEW -->|格式错误或无法判断| RETRY
```

SQLite schema v3 增加 pipelines、reviews、findings、experiences、approvals。原 P1/P2 事实保留，嵌套控制操作使用 SAVEPOINT；阶段变更、run 归属与流程游标一同提交。进程重启后读取同一 control.sqlite 和 native.sqlite，继续已登记的工作，不再启动第二个写入者。

系统阶段 VERIFY/FINALIZE 直接执行程序检查，不为推进状态额外调用模型。基准检查在首个开发 Attempt 前运行，保存原有失败。每次修复生成新 Candidate，重跑全部配置的必需检查；旧候选通过记录不能替代当前检查。检查进程退出错误、缺失可执行程序、超时等有独立记录，其中明确的基础设施故障计入重试预算。

检查是只读操作；若控制器在检查完成、流程游标写入前死亡，可能重新执行该只读检查并留下额外 CheckRun。原生 launch 仍通过 Effect 与独立执行账本对账，不宣称所有外部操作 exactly-once。

## 配置并运行任务

集成注册、Policy、独立 Git worktree 和 Task 创建沿用 [P2 CLI](../p2/README.md)。工作流配置必须在 Task 仍为 DRAFT 时完成，不再手动 queue/launch。developer 必须有当前指纹的开发证据；reviewer 必须同时有 execute、stop、readonly、review_contract 证据。

`workflow.json` 示例：

```json
{
  "developer": "codex",
  "reviewers": ["claude"],
  "checks": [
    {
      "id": "addition",
      "argv": ["/usr/local/bin/python3", "-B", "-c", "from calc import add; assert add(2,3)==5"],
      "timeoutMs": 20000
    }
  ],
  "humanRequired": false,
  "maxInfraRetries": 1
}
```

检查 argv 由可信操作者配置，不从作者“测试通过”的回复中生成。验收条件仍须完整列在 Task.acceptance；自动检查未覆盖的条件由独立审查逐项评估。需要人的业务验收时将 humanRequired 设为 true。

```sh
npm run workflow -- STATE_DIR configure TASK_ID workflow.json
npm run workflow -- STATE_DIR run TASK_ID
npm run workflow -- STATE_DIR show TASK_ID
```

为指定状态目录认证（2026-11-21）：`npm run certify:live -- --state <dir> [--only codex,claude,dsh]` 按二进制自报的版本注册，在 `work/p0/certify-<时间>/` 的一次性仓库中做开发探测，并让 Claude 只读审查另一 harness 的候选以取得审查角色；已具备角色的 Integration 不重复探测；会消耗模型额度。

STATE_DIR 指含 control.sqlite 与 native/ 的同一目录。已有 P2 数据库自动迁移，但监管器或启动配置变化会使原能力观察过期，需重新验证。真实验收脚本产生的状态目录可用于继续本地试用；为实际项目添加新的 Policy、worktree 和 Task，不能复用 fixture 的授权。

`run TASK_ID 600` 最多观察并推进 600 秒，可指定 1～3600 秒。观察超时返回 exit 2 与 watchExpired，不取消任务。关闭控制进程后，当前原生 supervisor 仍可执行并保留结果，下一阶段需再次 run；尚未实现开机常驻服务。单步调试使用 `tick TASK_ID`。只有同一控制库内的单实例能持有控制锁。

```sh
npm run workflow -- STATE_DIR cancel TASK_ID
npm run workflow -- STATE_DIR run TASK_ID
```

cancel 持久化并派发取消；继续 run 可等待停写确认。未知停止状态仍保留所有权。失败终态也不能被解释为“进程一定已停止”。

## 审查契约与角色

审查使用候选解包副本和新原生 Session。首轮包只白名单纳入当前及原始契约、用户输入/答复、当前授权、代码文件、差异、客观检查和问题；不包含作者回复、自评、开发者知识或模型内部思维链。完整必需条件和已有问题不按摘要截断。

输出必须为一个 JSON 对象：

```json
{
  "candidate_id": "CURRENT_CANDIDATE_ID",
  "spec_version": 1,
  "verdict": "changes_requested",
  "acceptance_results": [
    {"id": "multiply(2,3) == 6", "status": "fail", "evidence": "calc.py:4 uses addition"}
  ],
  "findings": [
    {"id": "multiply-operation", "severity": "high", "path": "calc.py", "line": 4,
     "trigger": "multiply(2,3)", "impact": "returns 5 instead of 6", "validation": "assert multiply(2,3)==6"}
  ],
  "rechecks": []
}
```

acceptance_results 必须包含当前 Task 的全部条件且不重复。verdict 为 pass/changes_requested/inconclusive；结果状态为 pass/fail/unknown。修复后的 rechecks 必须覆盖之前全部审查 Finding，引用系统给出的完整 finding_id，说明 resolved/open 及证据。问题还必须具有候选内有效位置、触发、影响及建议验证；纯 low 级建议不会自动扩大范围触发修复。

格式非法最多补一次新会话纠正；inconclusive 和执行失败计入有限基础设施重试。仍不合格则 FAILED，并保存失败记录。没有合格独立审查者则 WAITING_INPUT，不能退化为作者自审。

当前真实认证的 reviewer 是 Claude Code：只提供 Read 工具，用与实际启动相同的 macOS 写保护进行拒写探测，并核对审查副本未变化和结构化契约。Codex/DSH 已重新验证开发与修复接入，但 P3 未给其审查角色发放能力认证。Claude 自己开发的任务因此需要另一个经认证的独立 reviewer，当前配置不足时会等待。用户工具不能凭 manifest 的 readonly 声明启用该角色。

可信本地探测 API 为 `Reviews.prepare/packet/record/certifyReviewer`；`tests/live/workflow.ts` 给出完整用法。只读边界证据来自监管器，格式与候选绑定由程序校验。不同 harness 仍可能使用同一供应商或模型；实际模型分别保存，不把工具名称差异当作模型独立性的证明。

## 最终门禁与人工验收

Core.finish 在同一事务内读取持久化证据，复核最新候选、spec/input/policy 版本、必需 CheckRun、有效独立 Review、所有阻断 Finding 的当前候选解决证据、输入对账、待答复问题和写入所有权。调用方传入 checksPassed/reviewPassed=true 不能批准工作流。原 P1 非工作流测试的模拟 Gate API 保留，只用于可信本地测试。

如果 humanRequired=true，流程为当前候选生成待答复事项：

```sh
npm run workflow -- STATE_DIR approve TASK_ID CANDIDATE_ID '用户完成验收，证据或说明'
npm run workflow -- STATE_DIR run TASK_ID
```

approve 只能来自可信操作者；它绑定候选、需求、输入和授权版本。远程身份鉴别尚属 P4，不将传入一段 source 字符串当成远程用户认证。

其他问题使用 `answer TASK_ID REQUEST_ID '答复'`，再 `resume TASK_ID`。若执行中出现新的需求、输入或授权版本，P3 会停止自动推进、要求对账；本版不自动改写旧流程契约，需按最新要求创建关联的新 Task。原生输入消费仍允许 unknown，不能靠回复摘要虚构 consumed。

## 经验与统计

experience-propose 接收本地 JSON 文件：content 为建议说明，environment 为源开发集成的完整 fingerprint，sources 引用 beforeCheck、afterCheck、reviewId，可含 dependency（工作区内相对路径）及 supersedes。

```sh
npm run workflow -- STATE_DIR experience-propose TASK_ID proposal.json
npm run workflow -- STATE_DIR experience-activate TASK_ID EXPERIENCE_ID
npm run workflow -- STATE_DIR experience-list TASK_ID
```

无证据提案保持 proposed。activate 要求同一任务、同一定义的检查从旧候选失败变为新候选通过，且新候选独立审查通过；环境指纹必须与源开发运行一致，不能给旧证据换一个版本标签。可选文件依赖变化时停止召回。替代旧经验只将其标为 superseded，保留原检查、Review 和失败历史。

验证范围是具体的 check_transition，自动生成 validation 元数据；content 仍是低优先级建议，不代表任意自然语言归纳已被证明。经验不能批准候选或扩大 Policy。检索限定项目、环境、状态和依赖；P3 不启用向量服务，也不做无来源的自动学习。

show 返回 Attempt、修复轮数、基础设施失败次数、累计执行时间、每次实际 harness/model 以及候选/检查/审查引用。检查耗时计入任务预算；原生执行另有监管器 180 秒上限。用量与费用仍未整合，不把未知填零。
