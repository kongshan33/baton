import { useI18n } from '../i18n';
import type { DraftViewData } from '../types';
import s from './DraftView.module.css';

function changes(before: DraftViewData, after: DraftViewData) {
  const fields = (d: DraftViewData) => ({
    title: d.task.title,
    goal: d.task.goal,
    scope: d.task.scope,
    scopePaths: d.task.scopePaths,
    acceptance: d.task.acceptance,
    acceptanceItems: d.acceptanceItems,
    changePlan: d.task.changePlan,
    riskLevel: d.riskLevel,
    invariants: d.invariants,
    interfaceSignatures: d.interfaceSignatures,
    blindChecks: d.blindChecks,
    minReviewerIndependence: d.minReviewerIndependence,
    authorTestsEnabled: d.task.authorTestsEnabled,
    checks: d.readiness,
    decisions: d.decisions.map(({ id, kind, optionId, via }) => ({ id, kind, optionId, via })),
    messages: d.messages.map(({ seq, author, text }) => ({ seq, author, text })),
    developerPreference: d.developerPreference,
    question: d.openQuestion,
    assumptions: d.assumptions,
    sources: d.fieldSources,
    target: d.startFacts,
    status: d.task.status,
  });
  const from = fields(before),
    to = fields(after);
  return (Object.keys(from) as (keyof typeof from)[])
    .filter((key) => JSON.stringify(from[key]) !== JSON.stringify(to[key]))
    .map((key) => ({ key, from: from[key], to: to[key] }));
}

export function DraftChanges({
  before,
  current,
  conflict,
}: {
  before: DraftViewData;
  current: DraftViewData;
  conflict: boolean;
}) {
  const { tr } = useI18n();
  const rows = changes(before, current);
  const labels = {
    title: '标题',
    goal: '目标',
    scope: '范围',
    scopePaths: '允许路径',
    acceptance: '验收条件',
    acceptanceItems: '验收绑定',
    changePlan: '维护与兼容性授权',
    riskLevel: '风险',
    invariants: '不变量',
    interfaceSignatures: '接口',
    blindChecks: '盲测',
    minReviewerIndependence: '独立性',
    checks: '预检结果',
    decisions: '决定记录',
    messages: '草稿讨论',
    authorTestsEnabled: '编写验收测试',
    developerPreference: '开发偏好',
    question: '待确认问题',
    assumptions: '假设',
    sources: '字段来源',
    target: '目标、策略和检查',
    status: '任务状态',
  };
  const display = (v: unknown) => (typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? '—'));
  return (
    <details className={s.changes} open={conflict}>
      <summary>
        {conflict
          ? tr(
              '请核对当前版本，原操作未自动重试',
              'Review the current version. No automatic retry.',
            )
          : tr('已保存，查看这次变化', 'Saved. Review changes')}
        {' · '}
        {before.revision?.slice(0, 8)} → {current.revision?.slice(0, 8)}
      </summary>
      {rows.length === 0 && (
        <p>
          {tr(
            '主要字段未变化，请复核问题、记录和启动条件。',
            'Main fields unchanged. Review the questions, history and preflight.',
          )}
        </p>
      )}
      {rows.map(({ key, from, to }) => (
        <div key={key}>
          <b>{tr(labels[key], key)}</b>
          <div className={s.comparison}>
            <div>
              {tr('之前', 'Before')}
              <pre>{display(from)}</pre>
            </div>
            <div>
              {tr('当前', 'Current')}
              <pre>{display(to)}</pre>
            </div>
          </div>
        </div>
      ))}
    </details>
  );
}
