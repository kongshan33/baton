import { useI18n } from '../i18n';
import { phaseLabel } from '../model';
import type { RunningTaskDetail } from '../types';
import { AgentIcon } from './AgentOverview';
import { DetailFold } from './TaskDetail';
import { formatTaskTime } from './TaskJournal';
import d from './TaskDetail.module.css';
import s from './TaskRouting.module.css';

const DEVIATION_REASON_LABEL: Record<string, { zh: string; en: string }> = {
  quota_limited: { zh: '原指定工具额度受限', en: 'Requested tool is quota-limited' },
  role_unverified: {
    zh: '原指定工具开发角色未认证',
    en: 'Requested tool is not certified for developer role',
  },
  failed_this_attempt: {
    zh: '原指定工具本轮执行失败',
    en: 'Requested tool failed this attempt',
  },
};

const REPAIR_ACTION_LABEL: Record<string, [string, string]> = {
  RESUME_SAME_DEVELOPER: ['续用原开发者', 'Resume same developer'],
  REBUILD_SAME_HARNESS: ['重建同工具会话', 'Rebuild same tool session'],
  SWITCH_HETEROGENEOUS_DEVELOPER: ['切换异构开发者', 'Switch heterogeneous developer'],
  CIRCUIT_BREAK: ['触发修复熔断', 'Circuit break triggered'],
};

const FAILURE_KIND_LABEL: Record<string, [string, string]> = {
  quota: ['额度受限', 'quota'],
  auth: ['认证失败', 'auth'],
  timeout: ['执行超时', 'timeout'],
  infra: ['环境故障', 'infra'],
  invalid_model: ['模型不可用', 'invalid model'],
  contract_invalid: ['格式无效', 'invalid contract'],
  unknown: ['原因未知', 'unknown'],
};

function Agent({ id }: { id: string }) {
  const brand = id.toLowerCase();
  const title =
    brand === 'codex'
      ? 'Codex'
      : brand === 'claude'
        ? 'Claude'
        : brand === 'antigravity' || brand === 'agy'
          ? 'Antigravity'
          : brand === 'deepseek' || brand === 'dsh'
            ? 'DeepSeek'
            : id;
  return (
    <span className={s.agent}>
      <AgentIcon agent={{ id, kind: brand }} title={title} />
      {title}
    </span>
  );
}

export function TaskRouting({
  detail,
  open,
}: {
  detail?: Partial<RunningTaskDetail>;
  open: boolean;
}) {
  const { tr, locale } = useI18n();
  const decisions = detail?.routingDecisions ?? [];
  const phases = new Map<string, Map<string, string | null>>();
  const agents = new Set<string>();
  for (const { chosen, phase, effectiveModel } of decisions) {
    if (!chosen) continue;
    agents.add(chosen);
    const selected = phases.get(phase) ?? new Map<string, string | null>();
    selected.set(chosen, effectiveModel ?? selected.get(chosen) ?? null);
    phases.set(phase, selected);
  }
  const marks = (ids: Iterable<string>) => (
    <span className={s.agents}>
      {Array.from(ids, (id) => (
        <Agent key={id} id={id} />
      ))}
    </span>
  );
  const { repairSwitches, reassignments, maxReassignments } = detail?.task ?? {};
  const repairs = detail?.repairRouting ?? [];
  const history = detail?.developerHistory ?? [];
  const deviations = decisions.filter((r) => r.deviatedFromUserChoice || r.deviationReason);
  const hasRepairs = !!(repairSwitches || repairs.length);
  const hasReassignments = !!(reassignments || history.length);
  const hasNotes = deviations.length > 0 || hasRepairs || hasReassignments;
  return (
    <DetailFold
      testId="routing-section"
      icon="agent"
      title={tr('派工与换人', 'Routing & handoffs')}
      sub={agents.size ? marks(agents) : tr('尚未派工', 'Not assigned')}
      open={open}
    >
      {!phases.size && !hasNotes && (
        <p data-testid="no-routing-record">
          {decisions.length
            ? tr('无可用 Agent', 'No available agent')
            : tr('无路由记录', 'No routing records')}
        </p>
      )}
      {phases.size > 0 && (
        <dl className={d.dataList}>
          {Array.from(phases, ([phase, selected]) => (
            <div key={phase} data-routing-phase={phase}>
              <dt>{phaseLabel(phase, locale)}</dt>
              <dd>
                <span className={s.agents}>
                  {Array.from(selected, ([id, model]) => (
                    <span key={id} className={s.agentEntry}>
                      <Agent id={id} />
                      {model && <span className={s.model}>{model}</span>}
                    </span>
                  ))}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {deviations.length > 0 && (
        <div className={s.changeBlock}>
          <strong className={s.warning}>{tr('已偏离用户指定', 'Deviated from user choice')}</strong>
          <dl className={d.dataList}>
            {deviations.map((r) => {
              const reason = DEVIATION_REASON_LABEL[r.deviationReason ?? ''];
              return (
                <div key={r.id}>
                  <dt>
                    {phaseLabel(r.phase, locale)}
                    {r.createdAt != null && (
                      <small className={s.timestamp}>{formatTaskTime(r.createdAt)}</small>
                    )}
                  </dt>
                  <dd className={s.notes}>
                    <p>
                      {tr('原指定：', 'Requested: ')}
                      {r.requestedPreference?.integrationId ?? tr('未知', 'Unknown')}
                      {r.requestedPreference?.model && ' / ' + r.requestedPreference.model}
                    </p>
                    <p>
                      {reason
                        ? tr(reason.zh, reason.en)
                        : (r.deviationReason ?? tr('按规则自动改派', 'Reassigned by policy'))}
                    </p>
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      )}
      {(hasRepairs || hasReassignments) && (
        <div className={s.changeBlock} data-testid="handoff-vs-reassign">
          <div className={s.notes}>
            {hasRepairs && (
              <>
                <strong>
                  {tr(
                    '修复换人（质量/审查触发）· ' + (repairSwitches ?? 0) + ' 次',
                    'Repair handoffs (quality/review) · ' + (repairSwitches ?? 0),
                  )}
                </strong>
                {repairs.map((r, i) => (
                  <p key={i}>
                    {tr('第 ' + r.round + ' 轮', 'Round ' + r.round)} ·{' '}
                    {REPAIR_ACTION_LABEL[r.action]
                      ? tr(...REPAIR_ACTION_LABEL[r.action])
                      : r.action}
                    {r.targetHarness && ' → ' + r.targetHarness} · {r.reason}
                  </p>
                ))}
              </>
            )}
            {hasReassignments && (
              <>
                <strong>
                  {tr(
                    '故障改派（R4 额度/认证故障）· ' +
                      (reassignments ?? history.length) +
                      '/' +
                      (maxReassignments ?? 2) +
                      ' 次',
                    'Fault reassignments (R4 quota/auth) · ' +
                      (reassignments ?? history.length) +
                      '/' +
                      (maxReassignments ?? 2),
                  )}
                </strong>
                {history.map((h) => {
                  const kind = FAILURE_KIND_LABEL[h.failureKind]
                    ? tr(...FAILURE_KIND_LABEL[h.failureKind])
                    : h.failureKind;
                  return (
                    <p key={h.runId}>
                      {formatTaskTime(h.at)} ·{' '}
                      {tr(
                        h.integrationId + '（' + kind + '）→ ' + h.replacedBy,
                        h.integrationId + ' (' + kind + ') → ' + h.replacedBy,
                      )}
                    </p>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}
    </DetailFold>
  );
}
