import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../api';
import { useAction } from '../hooks/useAction';
import { confirmDiscard, useConfirmLeave } from '../hooks/useConsolePage';
import { useI18n } from '../i18n';
import type { ConsolePage } from '../navigate';
import type {
  InspectionView,
  LinkedRepair,
  LinkedRepairInput,
  LinkedRepairReceipt,
  WizardFirstView,
  WizardFirstRepair,
} from '../types';
import { boundInspection, destinationPage, firstBinding, readFirst } from './wizardFirst';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { InspectionFiles } from './InspectionPlan';
import { SubpageTopline } from './TaskDetail';
import { inspectionExplanation } from './inspectionText';
import { importedPaths, repairBlock, repairFile } from './repairEligibility';
import s from './DraftSummary.module.css';
import v from './InspectionView.module.css';

export function RepairSource({
  source,
}: {
  source: Pick<LinkedRepair, 'base' | 'source' | 'authors' | 'files'>;
}) {
  const { tr } = useI18n();
  const { authors } = source;
  return (
    <section className={v.repairSource}>
      <div className={s.warning}>
        <strong>{tr('需要重新授权整个差异', 'Authorize the full change again')}</strong>
        {tr(
          '原改动与修复将一起重新检查和独立审查。旧报告不提供交付资格。',
          'The original changes and repair require new checks and independent review together. The old report cannot authorize delivery.',
        )}
      </div>
      <h2 className={s.title}>{tr('带入的原改动', 'Imported changes')}</h2>
      <dl className={s.facts}>
        {[source.base, source.source].map((ref, i) => (
          <div key={i}>
            <dt>{i ? tr('来源', 'Source') : tr('基线', 'Baseline')}</dt>
            <dd>
              <bdi>{ref.branch}</bdi> · <code>{ref.commit}</code>
            </dd>
          </div>
        ))}
        <div>
          <dt>{tr('作者已核实', 'Verified authorship')}</dt>
          <dd>
            <code>{authors.evidenceRef}</code>
          </dd>
        </div>
        <div>
          <dt>{tr('审查排除工具', 'Excluded reviewers')}</dt>
          <dd>{authors.excludedIntegrations.join(', ')}</dd>
        </div>
        <div>
          <dt>{tr('排除模型族', 'Excluded families')}</dt>
          <dd>{authors.excludedFamilies.join(', ')}</dd>
        </div>
      </dl>
      <InspectionFiles files={source.files} />
    </section>
  );
}

function Failures({ view }: { view: InspectionView }) {
  const { tr } = useI18n();
  const report = view.report!;
  return (
    <section>
      <h2 className={s.title}>{tr('原始失败和发现', 'Original failures and findings')}</h2>
      <ul className={s.list}>
        {report.checks
          .filter((c) => c.outcome === 'failed')
          .map((c) => (
            <li key={c.id}>
              {c.id} · {tr('未通过', 'Failed')}
              {c.reason && c.reason !== 'check_failed' && ' · ' + inspectionExplanation(c.reason)}
            </li>
          ))}
        {report.review.outcome === 'findings' && (
          <li>
            {tr('审查发现问题', 'Review found issues')}
            {report.review.reason && ' · ' + inspectionExplanation(report.review.reason)}
          </li>
        )}
        {report.findings.map((item, i) => (
          <li key={i}>
            <div>
              <strong>
                <bdi>{item.path}</bdi>
                {item.line !== null && ' · ' + item.line}
              </strong>
              <div>{item.summary}</div>
              {item.reproduction}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const lines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export function RepairEditor({
  first,
  view,
  projectName,
  onBack,
  navigate,
}: {
  first?: WizardFirstView;
  view: InspectionView;
  projectName: string;
  onBack: () => void;
  navigate: (page: ConsolePage) => void;
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const checkpoint = first?.saved.checkpoint;
  const wizard = first && firstBinding(first);
  const session = useRef(new AbortController());
  useEffect(() => {
    session.current = new AbortController();
    return () => session.current.abort();
  }, []);
  const [goal, setGoal] = useState('');
  const [failure, setFailure] = useState('');
  const [additional, setAdditional] = useState('');
  const [criteria, setCriteria] = useState('');
  const [retry, setRetry] = useState<LinkedRepairInput | WizardFirstRepair>();
  const [refused, setRefused] = useState(false);
  const inputId = useRef('');
  const leaveMessage = tr(
    '修复草稿尚未保存，确定离开？',
    'Leave without saving this repair draft?',
  );
  const leave = useConfirmLeave(!!(goal || failure || additional || criteria), leaveMessage);
  const direct = view.state === 'awaiting_confirmation';
  const plan = view.plan!;
  const origin = {
    projectId: view.projectId,
    sourceInspectionId: view.inspectionId,
    snapshotDigest: view.snapshotDigest,
    reportVersion: view.reportVersion,
  };
  const paths = lines(additional);
  const imported = importedPaths(plan.files);
  const invalid =
    new Set(paths).size !== paths.length || paths.some((p) => !repairFile(p) || imported.has(p));
  const acceptance = lines(criteria);
  const target = first ? checkpoint?.goal.trim() : goal.trim();
  const ready =
    !!target &&
    (!first ||
      (checkpoint?.intent === 'repair' &&
        !!wizard &&
        first.projectId === view.projectId &&
        boundInspection(first, view.inspectionId))) &&
    (!direct || !!failure.trim()) &&
    !!acceptance.length &&
    !invalid &&
    !repairBlock(view);
  const save = useAction(
    async (input: LinkedRepairInput | WizardFirstRepair, result: { taskId?: string }) => {
      const { signal } = session.current;
      // A lost response may have advanced the checkpoint. Follow a verified
      // original destination before resending anything from the editor.
      if (retry && 'wizard' in input) {
        const latest = await readFirst(view.projectId, signal);
        const cp = latest.saved.checkpoint;
        if (
          !cp ||
          cp.inputId !== input.inputId ||
          cp.intent !== 'repair' ||
          cp.goal.trim() !== input.goal
        )
          throw new ApiError('Repair target changed', 409);
        const original = destinationPage(latest);
        if (original?.kind === 'draft') {
          result.taskId = original.taskId;
          return;
        }
        if (
          !boundInspection(latest, view.inspectionId) ||
          cp.revision !== input.wizard.expectedRevision ||
          latest.preparation?.digest !== input.wizard.preparationDigest
        )
          throw new ApiError('Repair binding changed', 409);
      }
      const receipt = await api<LinkedRepairReceipt>('inspection_repair_draft', input, signal);
      if (
        receipt?.projectId !== view.projectId ||
        typeof receipt.taskId !== 'string' ||
        !receipt.taskId.trim() ||
        receipt.taskId !== receipt.taskId.trim() ||
        receipt.taskId.length > 512 ||
        receipt.taskId.startsWith('inspection:') ||
        typeof receipt.duplicate !== 'boolean'
      )
        throw Error('Unconfirmed repair receipt');
      if (first) {
        const current = await readFirst(view.projectId, signal);
        const page = destinationPage(current);
        if (
          current.saved.checkpoint?.inputId !== input.inputId ||
          current.saved.checkpoint?.goal.trim() !== input.goal ||
          current.saved.checkpoint?.intent !== 'repair' ||
          page?.kind !== 'draft' ||
          page.taskId !== receipt.taskId
        )
          throw new ApiError('Repair handoff changed', 409);
      }
      result.taskId = receipt.taskId;
    },
    {
      onSuccess(_, result) {
        leave.current = false;
        void client.invalidateQueries({ queryKey: ['today', view.projectId] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
        navigate({ kind: 'draft', taskId: result.taskId!, repair: origin });
      },
      onError(error, input) {
        if (error instanceof ApiError && error.status < 500 && error.status !== 408) {
          setRetry(undefined);
          setRefused(error.status !== 400 && error.status !== 422);
        } else setRetry(input);
      },
    },
  );
  const busy = save.state === 'pending' || save.state === 'ok';
  const locked = busy || refused || !!retry;
  const backOriginText = direct ? tr('原检查', 'Inspection') : tr('原报告', 'Report');
  const backOriginLabel = direct
    ? tr('返回原检查', 'Back to inspection')
    : tr('返回原报告', 'Back to report');
  const handleBack = async () => {
    if (busy) return;
    if (!leave.current || (await confirmDiscard(leaveMessage))) onBack();
  };
  return (
    <form
      className={s.summary}
      autoComplete="off"
      onChange={() => {
        if (locked) return;
        inputId.current = '';
        if (save.error) save.reset();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || !target || busy || refused) return;
        inputId.current ||= checkpoint?.inputId ?? crypto.randomUUID();
        const input = retry ?? {
          ...origin,
          version: view.version,
          inputId: inputId.current,
          goal: target,
          ...(wizard ? { wizard } : {}),
          additionalPaths: paths,
          acceptance,
          ...(direct ? { failure: failure.trim() } : {}),
        };
        void save.run(input, {});
      }}
    >
      <SubpageTopline
        taskId={view.inspectionId}
        sectionLabel={tr('关联修复', 'Linked repair')}
        backText={backOriginText}
        backLabel={backOriginLabel}
        onBack={() => void handleBack()}
      />
      <div className={v.meta}>
        <span>{tr('关联修复', 'Linked repair')}</span>
        {projectName} · {view.inspectionId}
      </div>
      <h1 className={s.heading}>
        {tr('修复问题并保留原改动', 'Repair the issue and keep the original changes')}
      </h1>
      <p className={s.goal}>
        {tr(
          '先保存为新草稿，再核对启动条件。原检查保持只读。',
          'Save a new draft and review its start conditions. The original inspection stays read-only.',
        )}
      </p>
      <div className={s.columns}>
        <div className={s.contract}>
          <RepairSource source={plan} />
          {!direct && <Failures view={view} />}
        </div>
        <aside className={s.preflight}>
          <h2 className={s.title}>{tr('新增修复范围', 'Additional repair scope')}</h2>
          {direct && (
            <label className={f.field}>
              {tr('原始失败说明', 'Original failure')}
              <textarea
                required
                disabled={locked}
                rows={4}
                value={failure}
                onChange={(e) => setFailure(e.target.value)}
                placeholder={tr(
                  '写明复现步骤和实际结果，不要粘贴密钥或原始日志',
                  'Describe reproduction and actual results. Omit secrets and raw logs.',
                )}
              />
            </label>
          )}
          <label className={f.field}>
            {tr('修复目标', 'Repair goal')}
            <textarea
              required
              disabled={locked}
              rows={3}
              readOnly={!!first}
              value={first ? target : goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <label className={f.field}>
            {tr('额外允许修改的文件（可选）', 'Additional allowed files (optional)')}
            <textarea
              disabled={locked}
              rows={3}
              value={additional}
              aria-invalid={invalid}
              onChange={(e) => setAdditional(e.target.value)}
              placeholder={tr('每行一个仓库相对文件路径', 'One repository-relative file per line')}
            />
          </label>
          {invalid && (
            <p className={a.callout} role="alert">
              {tr(
                '请逐行填写不同的相对文件路径，去掉已带入路径、通配符和越界路径。',
                'Use distinct relative files. Remove imported paths, wildcards and paths outside the repository.',
              )}
            </p>
          )}
          <label className={f.field}>
            {tr('验收条件', 'Acceptance criteria')}
            <textarea
              required
              rows={4}
              disabled={locked}
              value={criteria}
              onChange={(e) => setCriteria(e.target.value)}
              placeholder={tr(
                '至少一条，每行一个可验证的结果',
                'At least one verifiable result, one per line',
              )}
            />
          </label>
          <p className={s.meta}>
            {tr(
              '仅允许原始差异和列出的额外文件。未列出的路径保持不变。',
              'Only the imported changes and listed extra files are in scope. All other paths stay unchanged.',
            )}
          </p>
        </aside>
      </div>
      {save.error && (
        <p role="alert" className={s.warning}>
          {retry
            ? tr(
                '尚未确认建单结果。重试会沿用原请求。',
                'Draft creation unconfirmed. Retry uses the same request.',
              )
            : refused
              ? tr(
                  '来源、证据或权限已变化。请返回原检查重新核对。',
                  'Source, evidence or permission changed. Return to the inspection and recheck.',
                )
              : tr(
                  '无法保存，请核对失败说明、路径和验收条件。',
                  'Could not save. Check the failure, paths and acceptance criteria.',
                )}
        </p>
      )}
      <footer className={v.repairActions}>
        <button
          type="button"
          className={b.secondary}
          disabled={busy}
          onClick={() => void handleBack()}
        >
          {backOriginLabel}
        </button>
        <button type="submit" className={b.primary} disabled={!ready || busy || refused}>
          {busy
            ? tr('正在保存…', 'Saving…')
            : retry
              ? tr('按原请求重试', 'Retry original request')
              : tr('保存修复草稿', 'Save repair draft')}
        </button>
      </footer>
    </form>
  );
}
