import { useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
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
export function CircuitBreakWaiverView({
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
  const defaultBranch = task?.branch || `baton/handoff-${taskId}`;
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
    setCbResult('已追加 1 轮修复（已计 1 次人工介入，修复预算已顺延）。');
    onResolved?.('circuit_break', res);
  });

  const handoffAction = useAction(async () => {
    const branch = handoffBranch.trim() || defaultBranch;
    const res = await api<{ branch?: string }>('circuit_break_handoff', {
      taskId,
      branch,
    });
    setCbResult(`已导出接管分支：${res?.branch ?? branch}`);
    onResolved?.('circuit_break', res);
  });

  const abandonAction = useAction(async () => {
    const res = await api('circuit_break_abandon', { taskId });
    setConfirmAbandon(false);
    setCbResult('已放弃任务，状态已标记为 FAILED，改动不会合并。');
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
    setDepResult(
      `已批准依赖变更并触发缓存重建（${dependencyApproval.lockfileHash.slice(0, 12)}）。`,
    );
    onResolved?.('dependency', res);
  });

  async function handleIssueWaiver(item: EscalationItem, hunk: EscalationHunk, key: string) {
    const reason = (waiverReasons[key] ?? '').trim();
    if (!reason) {
      setWaiverError((prev) => ({ ...prev, [key]: '请填写豁免原因' }));
      return;
    }
    setWaiverPending((prev) => ({ ...prev, [key]: true }));
    setWaiverError((prev) => ({ ...prev, [key]: null }));
    try {
      const res = await api<{ id?: string; decisionId?: string }>('waiver_issue', {
        taskId,
        ruleId: item.ruleId,
        file: hunk.file,
        hunkHash: hunk.hunkHash,
        reason,
        idempotencyKey: makeIdempotencyKey('waiver_issue', `${item.ruleId}:${hunk.hunkHash}`),
      });
      const decisionId = res?.decisionId ?? res?.id ?? '已签发';
      setWaivedKeys((prev) => ({ ...prev, [key]: decisionId }));
      onResolved?.('waiver', res);
    } catch (e) {
      setWaiverError((prev) => ({
        ...prev,
        [key]: e instanceof Error ? e.message : '签发豁免失败',
      }));
    } finally {
      setWaiverPending((prev) => ({ ...prev, [key]: false }));
    }
  }

  const hasAny = Boolean(circuitBreak || dependencyApproval || escalations.length > 0);

  if (!hasAny) {
    return (
      <section className={s.stack} aria-label="熔断仲裁与豁免">
        {onBack && (
          <div>
            <button type="button" className={b.ghost} onClick={onBack}>
              ← 返回
            </button>
          </div>
        )}
        <div className={s.empty}>当前没有待处理的熔断、依赖审批或豁免仲裁事项。</div>
      </section>
    );
  }

  return (
    <section className={s.stack} aria-label="熔断仲裁与豁免">
      {onBack && (
        <div>
          <button type="button" className={b.ghost} onClick={onBack}>
            ← 返回
          </button>
        </div>
      )}

      {circuitBreak && (
        <article className={s.card} data-testid="circuit-break-card">
          <div className={s.cardHeader}>
            <span className={s.dangerTag}>熔断待裁决</span>
            <h3 className={s.title}>修复已达上限，需要你决定下一步</h3>
          </div>
          <p className={s.desc}>{circuitBreak.summary}</p>
          <div className={s.metaRow}>
            <span>
              修复轮次：
              <code>
                {repairRounds}/{maxRepairs}
              </code>
            </span>
            {task?.specVersion != null && (
              <span>
                契约版本：<code>v{task.specVersion}</code>
              </span>
            )}
          </div>
          <p className={s.riskNote}>
            熔断后的「追加一轮」属于高风险操作：仅限指挥台本机确认、计 1 次人工介入、每个任务限 1
            次，并自动额外顺延 1 轮修复预算与尝试上限。
          </p>

          <div className={s.choices}>
            <div className={s.choiceRow}>
              <div className={s.choiceInfo}>
                <div className={s.choiceTitle}>
                  <span>追加一轮修复</span>
                  <span className={s.kindTag}>高风险 · 计 1 次介入 · 限 1 次</span>
                </div>
                <p className={s.choiceSub}>
                  额外顺延 1 轮修复预算与时间预算，重新排队进入修复阶段。
                </p>
              </div>
              <ActionButton
                type="button"
                state={extendAction.state}
                error={extendAction.error}
                timedOut={extendAction.timedOut}
                pendingLabel="追加中…"
                unavailable={alreadyExtended ? '本任务已使用过一次追加机会（限 1 次）' : null}
                onClick={() => void extendAction.run()}
              >
                追加一轮
              </ActionButton>
            </div>

            <div className={s.choiceRow}>
              <div className={s.choiceInfo}>
                <div className={s.choiceTitle}>导出分支接管</div>
                <p className={s.choiceSub}>
                  将当前工作区改动导出到独立分支，由你在本地手动接管完成。
                </p>
              </div>
              <div className={s.inlineForm}>
                <input
                  type="text"
                  className={s.input}
                  aria-label="导出接管分支名"
                  value={handoffBranch}
                  onChange={(e) => setHandoffBranch(e.target.value)}
                />
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={handoffAction.state}
                  error={handoffAction.error}
                  timedOut={handoffAction.timedOut}
                  pendingLabel="导出中…"
                  onClick={() => void handoffAction.run()}
                >
                  导出分支接管
                </ActionButton>
              </div>
            </div>

            <div className={s.choiceRow}>
              <div className={s.choiceInfo}>
                <div className={s.choiceTitle}>放弃任务</div>
                <p className={s.choiceSub}>终止本任务并标记为 FAILED，当前候选改动不会合并。</p>
              </div>
              <button
                type="button"
                className={b.ghost}
                disabled={abandonAction.state === 'pending'}
                onClick={() => setConfirmAbandon(true)}
              >
                放弃
              </button>
            </div>
          </div>

          {confirmAbandon && (
            <div className={s.confirmBox} role="alertdialog" aria-label="确认放弃任务">
              <span>确定放弃该任务？放弃后任务将标记为 FAILED，且改动不会合并。</span>
              <button type="button" className={b.ghost} onClick={() => setConfirmAbandon(false)}>
                暂不放弃
              </button>
              <button
                type="button"
                className={s.dangerBtn}
                disabled={abandonAction.state === 'pending'}
                onClick={() => void abandonAction.run()}
              >
                {abandonAction.state === 'pending' ? '处理中…' : '确认放弃'}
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
            <span className={s.kindTag}>新增依赖审批</span>
            <h3 className={s.title}>核对 SBOM 差异并重建依赖缓存</h3>
          </div>
          <p className={s.desc}>
            {dependencyApproval.summary ||
              '候选改动引入了新的或变更的第三方依赖，需在指挥台核对 SBOM 差异后批准重建依赖缓存。'}
          </p>
          <div className={s.metaRow}>
            <span>
              生态：<code>{dependencyApproval.ecosystem}</code>
            </span>
            <span>
              Lockfile 哈希：<code>{dependencyApproval.lockfileHash}</code>
            </span>
          </div>

          {dependencyApproval.sbomDiff.length > 0 ? (
            <ul className={s.sbomList} aria-label="依赖 SBOM 差异">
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
            <p className={s.desc}>未提供逐项包清单，请核对上方 lockfile 哈希后决定是否重建缓存。</p>
          )}

          <ActionButton
            type="button"
            state={depRebuildAction.state}
            error={depRebuildAction.error}
            timedOut={depRebuildAction.timedOut}
            pendingLabel="重建缓存中…"
            onClick={() => void depRebuildAction.run()}
          >
            批准并重建依赖缓存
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
            <span className={s.dangerTag}>防雷 / 受保护路径升级（ESCALATE）</span>
            <h3 className={s.title}>签发 hunk 绑定豁免（Waiver）或修改契约升版</h3>
          </div>
          <p className={s.desc}>
            豁免严格绑定到单条规则、文件与 hunk 哈希（且绑定当前契约版本 v{task?.specVersion ?? 1}
            ），任何代码或契约变动都会使豁免失效。
          </p>

          <div className={s.escalateList}>
            {escalations.map((item) => {
              const hunks: EscalationHunk[] =
                item.offending.length > 0
                  ? item.offending
                  : [{ file: '(未定位具体文件)', hunkHash: item.id }];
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
                      {issuedId && <span className={s.okTag}>已签发豁免 · {issuedId}</span>}
                    </div>
                    <div className={s.choiceSub}>{item.summary}</div>

                    {!issuedId && (
                      <div className={s.hunkActions}>
                        <input
                          type="text"
                          className={s.textInput}
                          aria-label={`豁免原因 ${hunk.file}`}
                          placeholder="输入豁免原因（必填）"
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
                          pendingLabel="签发中…"
                          onClick={() => void handleIssueWaiver(item, hunk, key)}
                        >
                          签发 hunk 豁免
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
                            修改契约并升版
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
