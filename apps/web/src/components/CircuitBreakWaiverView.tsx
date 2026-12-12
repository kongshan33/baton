import { useQuery } from '@tanstack/react-query';
import type { RunningTaskDetail } from './RunningView';
import { useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import type { Status } from '../types';
import { ActionButton } from './ActionButton';
import s from './CircuitBreakWaiverView.module.css';

export interface CircuitBreakTaskSummary {
  id: string;
  goal: string;
  status: Status;
  specVersion: number;
  repairRounds: number;
  maxRepairs: number;
  circuitBreakExtended?: boolean;
  handedOffBranch?: string | null;
  branch?: string | null;
}

export interface CircuitBreakContext {
  requestId?: string;
  summary: string;
  repairRounds?: number;
  maxRepairs?: number;
  alreadyExtended?: boolean;
}

export interface SbomDiffEntry {
  name: string;
  change: 'added' | 'updated' | 'removed';
  fromVersion?: string | null;
  toVersion?: string | null;
  license?: string | null;
  dev?: boolean;
}

export interface DependencyApprovalContext {
  requestId?: string;
  ecosystem: string;
  lockfileHash: string;
  summary?: string;
  sbomDiff: SbomDiffEntry[];
}

export interface EscalationHunk {
  file: string;
  line?: number;
  hunkHash: string;
}

export interface EscalationItem {
  id: string;
  ruleId: string;
  gateLevel?: string;
  summary: string;
  offending: EscalationHunk[];
}

export interface CircuitBreakWaiverViewProps {
  taskId: string;
  projectId: string;
  task?: CircuitBreakTaskSummary | null;
  circuitBreak?: CircuitBreakContext | null;
  dependencyApproval?: DependencyApprovalContext | null;
  escalations?: EscalationItem[];
  onResolved?: (
    kind: 'circuit_break' | 'dependency' | 'waiver' | 'revise',
    result?: unknown,
  ) => void;
  onOpenRevise?: (suggestedPaths?: string[]) => void;
  onBack?: () => void;
}

function makeIdempotencyKey(prefix: string, suffix: string): string {
  return `${prefix}:${suffix}:${Date.now()}`;
}

/**
 * Human adjudication view for v0.8 (Task 37.3, R32.4, R32.5, R32.9, R34.6):
 * 1. Circuit break 3-way choice: extend 1 round / handoff branch / abandon
 * 2. New dependency SBOM diff approval & cache rebuild
 * 3. Anti-sabotage / protected-path ESCALATE hunk-bound Waiver issuance or contract revision
 */
export function waiverContext(detail: RunningTaskDetail) {
  const { task } = detail;
  const cbReq = detail.requests.find((r) => r.status === 'open' && r.kind === 'circuit_broken');
  const circuitBreakCtx: CircuitBreakContext | null = cbReq
    ? {
        requestId: cbReq.id,
        summary: cbReq.question,
        repairRounds: task.repairRounds,
        maxRepairs: task.maxRepairs,
        alreadyExtended: Boolean(task.circuitBreakExtended),
      }
    : null;

  const depReq = detail.requests.find(
    (r) => r.status === 'open' && r.kind === 'dependency_cache_missing',
  );
  const dependencyCtx: DependencyApprovalContext | null =
    detail.dependencyApproval ??
    (depReq
      ? {
          requestId: depReq.id,
          ecosystem: String(depReq.meta?.ecosystem ?? 'npm'),
          lockfileHash: depReq.lockfileHash ?? String(depReq.meta?.lockfileHash ?? 'unknown'),
          summary: depReq.question,
          sbomDiff: Array.isArray(depReq.meta?.sbomDiff)
            ? (depReq.meta.sbomDiff as SbomDiffEntry[])
            : [],
        }
      : null);

  const escalations: EscalationItem[] = (detail.gateChecks ?? [])
    .filter((g) => g.status === 'ESCALATE')
    .map((g) => ({
      id: g.id,
      ruleId: g.ruleId,
      gateLevel: g.gateLevel,
      summary: g.summary,
      offending: g.offending ?? [],
    }));

  return { circuitBreak: circuitBreakCtx, dependencyApproval: dependencyCtx, escalations };
}

export function CircuitBreakWaiverView(props: CircuitBreakWaiverViewProps) {
  return props.task ? <WaiverControls {...props} /> : <WaiverDetail {...props} />;
}

function WaiverDetail(props: CircuitBreakWaiverViewProps) {
  const { tr } = useI18n();
  const query = useQuery({
    queryKey: ['task-detail', props.taskId],
    queryFn: () => api<RunningTaskDetail>('tasks_get', { taskId: props.taskId }),
  });
  if (!query.data)
    return (
      <div>
        <button type="button" className={b.ghost} onClick={props.onBack}>
          {tr('← 返回', '← Back')}
        </button>
        <p role={query.error ? 'alert' : 'status'}>
          {query.error?.message ?? tr('正在读取任务…', 'Loading task…')}
        </p>
      </div>
    );
  return (
    <WaiverControls
      {...props}
      {...waiverContext(query.data)}
      task={{ ...query.data.task, branch: query.data.branch }}
    />
  );
}

function WaiverControls({
  taskId,
  projectId,
  task,
  circuitBreak,
  dependencyApproval,
  escalations = [],
  onResolved,
  onOpenRevise,
  onBack,
}: CircuitBreakWaiverViewProps) {
  const { tr } = useI18n();
  const defaultBranch = `baton/handoff-${taskId}`;
  const [handoffBranch, setHandoffBranch] = useState(defaultBranch);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [cbResult, setCbResult] = useState<string | null>(null);
  const [depResult, setDepResult] = useState<string | null>(null);
  const [waiverReasons, setWaiverReasons] = useState<Record<string, string>>({});
  const [waivedKeys, setWaivedKeys] = useState<Record<string, string>>({});
  const [waiverError, setWaiverError] = useState<Record<string, string | null>>({});
  const [waiverPending, setWaiverPending] = useState<Record<string, boolean>>({});

  const alreadyExtended = Boolean(circuitBreak?.alreadyExtended || task?.circuitBreakExtended);
  const repairRounds = circuitBreak?.repairRounds ?? task?.repairRounds ?? 0;
  const maxRepairs = circuitBreak?.maxRepairs ?? task?.maxRepairs ?? 2;

  const extendAction = useAction(async () => {
    const res = await api('circuit_break_extend', {
      taskId,
      idempotencyKey: makeIdempotencyKey('circuit_break_extend', taskId),
    });
    setCbResult(
      tr(
        '已追加 1 轮修复（已计 1 次人工介入，修复预算已顺延）。',
        'Extended by 1 repair round (1 human intervention recorded; repair budget extended).',
      ),
    );
    onResolved?.('circuit_break', res);
  });

  const handoffAction = useAction(async () => {
    const branch = handoffBranch.trim() || defaultBranch;
    const res = await api<{ branch?: string }>('circuit_break_handoff', {
      taskId,
      branch,
    });
    const target = res?.branch ?? branch;
    setCbResult(tr(`已导出接管分支：${target}`, `Exported handoff branch: ${target}`));
    onResolved?.('circuit_break', res);
  });

  const abandonAction = useAction(async () => {
    const res = await api('circuit_break_abandon', { taskId });
    setConfirmAbandon(false);
    setCbResult(
      tr(
        '已放弃任务，状态已标记为 FAILED，改动不会合并。',
        'Task abandoned. Status set to FAILED; changes will not be merged.',
      ),
    );
    onResolved?.('circuit_break', res);
  });

  const depRebuildAction = useAction(async () => {
    if (!dependencyApproval) return;
    const res = await api('deps_cache_build', {
      projectId,
      ecosystem: dependencyApproval.ecosystem,
      lockfileHash: dependencyApproval.lockfileHash,
      idempotencyKey: makeIdempotencyKey('deps_cache_build', dependencyApproval.lockfileHash),
    });
    const shortHash = dependencyApproval.lockfileHash.slice(0, 12);
    setDepResult(
      tr(
        `已批准依赖变更并触发缓存重建（${shortHash}）。`,
        `Dependency change approved; cache rebuild triggered (${shortHash}).`,
      ),
    );
    onResolved?.('dependency', res);
  });

  async function handleIssueWaiver(item: EscalationItem, hunk: EscalationHunk, key: string) {
    const reason = (waiverReasons[key] ?? '').trim();
    if (!reason) {
      setWaiverError((prev) => ({
        ...prev,
        [key]: tr('请填写豁免原因', 'Please enter a waiver reason'),
      }));
      return;
    }
    setWaiverPending((prev) => ({ ...prev, [key]: true }));
    setWaiverError((prev) => ({ ...prev, [key]: null }));
    try {
      const res = await api<{ id?: string; decisionId?: string }>('waiver_issue', {
        taskId,
        gateResultId: item.id,
        ruleId: item.ruleId,
        file: hunk.file,
        hunkHash: hunk.hunkHash,
        reason,
      });
      const decisionId = res?.decisionId ?? res?.id ?? tr('已签发', 'Issued');
      setWaivedKeys((prev) => ({ ...prev, [key]: decisionId }));
      onResolved?.('waiver', res);
    } catch (e) {
      setWaiverError((prev) => ({
        ...prev,
        [key]: e instanceof Error ? e.message : tr('签发豁免失败', 'Failed to issue waiver'),
      }));
    } finally {
      setWaiverPending((prev) => ({ ...prev, [key]: false }));
    }
  }

  const hasAny = Boolean(circuitBreak || dependencyApproval || escalations.length > 0);

  if (!hasAny) {
    return (
      <section
        className={s.stack}
        aria-label={tr('熔断仲裁与豁免', 'Circuit-break adjudication & waivers')}
      >
        {onBack && (
          <div>
            <button type="button" className={b.ghost} onClick={onBack}>
              {tr('← 返回', '← Back')}
            </button>
          </div>
        )}
        <div className={s.empty}>
          {tr(
            '当前没有待处理的熔断、依赖审批或豁免仲裁事项。',
            'No pending circuit-break, dependency approval, or waiver items.',
          )}
        </div>
      </section>
    );
  }

  return (
    <section
      className={s.stack}
      aria-label={tr('熔断仲裁与豁免', 'Circuit-break adjudication & waivers')}
    >
      {onBack && (
        <div>
          <button type="button" className={b.ghost} onClick={onBack}>
            {tr('← 返回', '← Back')}
          </button>
        </div>
      )}

      {circuitBreak && (
        <article className={s.card} data-testid="circuit-break-card">
          <div className={s.cardHeader}>
            <span className={s.dangerTag}>{tr('熔断待裁决', 'Circuit break')}</span>
            <h3 className={s.title}>
              {tr('修复已达上限，需要你决定下一步', 'Repair limit reached — choose next step')}
            </h3>
          </div>
          <p className={s.desc}>{circuitBreak.summary}</p>
          <div className={s.metaRow}>
            <span>
              {tr('修复轮次：', 'Repair rounds: ')}
              <code>
                {repairRounds}/{maxRepairs}
              </code>
            </span>
            {task?.specVersion != null && (
              <span>
                {tr('契约版本：', 'Contract version: ')}
                <code>v{task.specVersion}</code>
              </span>
            )}
          </div>
          <p className={s.riskNote}>
            {tr(
              '熔断后的「追加一轮」属于高风险操作：仅限指挥台本机确认、计 1 次人工介入、每个任务限 1 次，并自动额外顺延 1 轮修复预算与尝试上限。',
              'Extending by 1 round after a circuit break is high-risk: requires local command-center confirmation, counts as 1 human intervention, is limited to once per task, and extends repair budget and attempt limit by 1 round.',
            )}
          </p>

          <div className={s.choices}>
            <div className={s.choiceRow}>
              <div className={s.choiceInfo}>
                <div className={s.choiceTitle}>
                  <span>{tr('追加一轮修复', 'Extend 1 repair round')}</span>
                  <span className={s.kindTag}>
                    {tr('高风险 · 计 1 次介入 · 限 1 次', 'High risk · 1 intervention · max once')}
                  </span>
                </div>
                <p className={s.choiceSub}>
                  {tr(
                    '额外顺延 1 轮修复预算与时间预算，重新排队进入修复阶段。',
                    'Extend repair and time budgets by 1 round and requeue into repair.',
                  )}
                </p>
              </div>
              <ActionButton
                type="button"
                state={extendAction.state}
                error={extendAction.error}
                timedOut={extendAction.timedOut}
                pendingLabel={tr('追加中…', 'Extending…')}
                unavailable={
                  alreadyExtended
                    ? tr(
                        '本任务已使用过一次追加机会（限 1 次）',
                        'Extension already used for this task (max once)',
                      )
                    : null
                }
                onClick={() => void extendAction.run()}
              >
                {tr('追加一轮', 'Extend 1 round')}
              </ActionButton>
            </div>

            <div className={s.choiceRow}>
              <div className={s.choiceInfo}>
                <div className={s.choiceTitle}>{tr('导出分支接管', 'Export handoff branch')}</div>
                <p className={s.choiceSub}>
                  {tr(
                    '将当前工作区改动导出到独立分支，由你在本地手动接管完成。',
                    'Export current workspace changes to a separate branch to finish locally.',
                  )}
                </p>
              </div>
              <div className={s.inlineForm}>
                <input
                  type="text"
                  className={s.input}
                  aria-label={tr('导出接管分支名', 'Handoff branch name')}
                  value={handoffBranch}
                  onChange={(e) => setHandoffBranch(e.target.value)}
                />
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={handoffAction.state}
                  error={handoffAction.error}
                  timedOut={handoffAction.timedOut}
                  pendingLabel={tr('导出中…', 'Exporting…')}
                  onClick={() => void handoffAction.run()}
                >
                  {tr('导出分支接管', 'Export handoff branch')}
                </ActionButton>
              </div>
            </div>

            <div className={s.choiceRow}>
              <div className={s.choiceInfo}>
                <div className={s.choiceTitle}>{tr('放弃任务', 'Abandon task')}</div>
                <p className={s.choiceSub}>
                  {tr(
                    '终止本任务并标记为 FAILED，当前候选改动不会合并。',
                    'Stop this task, mark it FAILED, and discard candidate changes.',
                  )}
                </p>
              </div>
              <button
                type="button"
                className={b.ghost}
                disabled={abandonAction.state === 'pending'}
                onClick={() => setConfirmAbandon(true)}
              >
                {tr('放弃', 'Abandon')}
              </button>
            </div>
          </div>

          {confirmAbandon && (
            <div
              className={s.confirmBox}
              role="alertdialog"
              aria-label={tr('确认放弃任务', 'Confirm abandon task')}
            >
              <span>
                {tr(
                  '确定放弃该任务？放弃后任务将标记为 FAILED，且改动不会合并。',
                  'Abandon this task? It will be marked FAILED and changes will not be merged.',
                )}
              </span>
              <button type="button" className={b.ghost} onClick={() => setConfirmAbandon(false)}>
                {tr('暂不放弃', 'Cancel')}
              </button>
              <button
                type="button"
                className={s.dangerBtn}
                disabled={abandonAction.state === 'pending'}
                onClick={() => void abandonAction.run()}
              >
                {abandonAction.state === 'pending'
                  ? tr('处理中…', 'Abandoning…')
                  : tr('确认放弃', 'Confirm abandon')}
              </button>
            </div>
          )}

          {cbResult && (
            <p className={s.resultNote} role="status">
              {cbResult}
            </p>
          )}
        </article>
      )}

      {dependencyApproval && (
        <article className={s.card} data-testid="dependency-sbom-card">
          <div className={s.cardHeader}>
            <span className={s.kindTag}>{tr('新增依赖审批', 'Dependency approval')}</span>
            <h3 className={s.title}>
              {tr('核对 SBOM 差异并重建依赖缓存', 'Review SBOM diff and rebuild dependency cache')}
            </h3>
          </div>
          <p className={s.desc}>
            {dependencyApproval.summary ||
              tr(
                '候选改动引入了新的或变更的第三方依赖，需在指挥台核对 SBOM 差异后批准重建依赖缓存。',
                'Candidate changes introduced new or updated third-party dependencies. Review the SBOM diff before approving a dependency cache rebuild.',
              )}
          </p>
          <div className={s.metaRow}>
            <span>
              {tr('生态：', 'Ecosystem: ')}
              <code>{dependencyApproval.ecosystem}</code>
            </span>
            <span>
              {tr('Lockfile 哈希：', 'Lockfile hash: ')}
              <code>{dependencyApproval.lockfileHash}</code>
            </span>
          </div>

          {dependencyApproval.sbomDiff.length > 0 ? (
            <ul className={s.sbomList} aria-label={tr('依赖 SBOM 差异', 'Dependency SBOM diff')}>
              {dependencyApproval.sbomDiff.map((dep, i) => (
                <li
                  key={`${dep.name}-${i}`}
                  className={cx(
                    s.sbomItem,
                    dep.change === 'added' && s.sbomAdd,
                    dep.change === 'updated' && s.sbomUpdate,
                    dep.change === 'removed' && s.sbomRemove,
                  )}
                >
                  <span className={s.sbomMark} aria-hidden="true">
                    {dep.change === 'added' ? '+' : dep.change === 'removed' ? '-' : '~'}
                  </span>
                  <span>
                    {dep.name}{' '}
                    {dep.change === 'updated'
                      ? `${dep.fromVersion ?? '?'} → ${dep.toVersion ?? '?'}`
                      : (dep.toVersion ?? dep.fromVersion ?? '')}
                    {dep.dev ? ' (dev)' : ''}
                  </span>
                  {dep.license && <span className={s.sbomLicense}>{dep.license}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className={s.desc}>
              {tr(
                '未提供逐项包清单，请核对上方 lockfile 哈希后决定是否重建缓存。',
                'No package-level diff provided. Verify the lockfile hash above before rebuilding the cache.',
              )}
            </p>
          )}

          <ActionButton
            type="button"
            state={depRebuildAction.state}
            error={depRebuildAction.error}
            timedOut={depRebuildAction.timedOut}
            pendingLabel={tr('重建缓存中…', 'Rebuilding cache…')}
            onClick={() => void depRebuildAction.run()}
          >
            {tr('批准并重建依赖缓存', 'Approve & rebuild cache')}
          </ActionButton>

          {depResult && (
            <p className={s.resultNote} role="status">
              {depResult}
            </p>
          )}
        </article>
      )}

      {escalations.length > 0 && (
        <article className={s.card} data-testid="escalate-waiver-card">
          <div className={s.cardHeader}>
            <span className={s.dangerTag}>
              {tr(
                '防雷 / 受保护路径升级（ESCALATE）',
                'Anti-sabotage / protected-path escalation (ESCALATE)',
              )}
            </span>
            <h3 className={s.title}>
              {tr(
                '签发 hunk 绑定豁免（Waiver）或修改契约升版',
                'Issue hunk-bound waiver or revise contract',
              )}
            </h3>
          </div>
          <p className={s.desc}>
            {tr(
              `豁免只对当前候选和契约 v${task?.specVersion ?? 1} 的这条规则、文件和 hunk 生效。签发后 24 小时到期。`,
              `This waiver covers this candidate, contract v${task?.specVersion ?? 1}, rule, file, and hunk. It expires in 24 hours.`,
            )}
          </p>

          <div className={s.escalateList}>
            {escalations.map((item) => {
              const hunks: EscalationHunk[] =
                item.offending.length > 0
                  ? item.offending
                  : [{ file: tr('(未定位具体文件)', '(file unspecified)'), hunkHash: item.id }];
              return hunks.map((hunk, idx) => {
                const key = `${item.id}:${hunk.file}:${hunk.hunkHash}:${idx}`;
                const issuedId = waivedKeys[key];
                const isPending = Boolean(waiverPending[key]);
                const err = waiverError[key];
                return (
                  <div key={key} className={s.hunkBox} data-testid={`waiver-hunk-${hunk.hunkHash}`}>
                    <div className={s.hunkMeta}>
                      <span className={s.kindTag}>{item.ruleId}</span>
                      <code>
                        {hunk.file}
                        {hunk.line != null ? `:${hunk.line}` : ''}
                      </code>
                      <code>hunk:{hunk.hunkHash}</code>
                      {issuedId && (
                        <span className={s.okTag}>
                          {tr(`已签发豁免 · ${issuedId}`, `Waiver issued · ${issuedId}`)}
                        </span>
                      )}
                    </div>
                    <div className={s.choiceSub}>{item.summary}</div>

                    {!issuedId && (
                      <div className={s.hunkActions}>
                        <input
                          type="text"
                          className={s.textInput}
                          aria-label={tr(`豁免原因 ${hunk.file}`, `Waiver reason for ${hunk.file}`)}
                          placeholder={tr('输入豁免原因（必填）', 'Enter waiver reason (required)')}
                          value={waiverReasons[key] ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setWaiverReasons((prev) => ({ ...prev, [key]: val }));
                            if (err) setWaiverError((prev) => ({ ...prev, [key]: null }));
                          }}
                        />
                        <ActionButton
                          type="button"
                          state={isPending ? 'pending' : err ? 'failed' : 'idle'}
                          error={err}
                          pendingLabel={tr('签发中…', 'Issuing…')}
                          onClick={() => void handleIssueWaiver(item, hunk, key)}
                        >
                          {tr('签发 hunk 豁免', 'Issue hunk waiver')}
                        </ActionButton>
                        {onOpenRevise && (
                          <button
                            type="button"
                            className={b.ghost}
                            disabled={isPending}
                            onClick={() => {
                              onOpenRevise([hunk.file]);
                              onResolved?.('revise', { file: hunk.file, ruleId: item.ruleId });
                            }}
                          >
                            {tr('修改契约并升版', 'Revise contract')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              });
            })}
          </div>
        </article>
      )}
    </section>
  );
}
