import { useState } from 'react';
import { useI18n } from '../i18n';
import type {
  InspectionPlan,
  InspectionSources,
  InspectionSelectionOptions,
  InspectionWorkspace,
} from '../types';
import { SelectionDetails, WorkspaceSelection } from './WorkspaceSelection';
import { inspectionCheckLabel, inspectionExplanation } from './inspectionText';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './InspectionPlan.module.css';

interface PickerProps {
  sources: InspectionSources;
  busy: boolean;
  menu?: InspectionSelectionOptions | null;
  onWorkspace?: (selected: boolean) => void;
  onPrepare: (baseBranch: string, sourceBranch: string, workspace?: InspectionWorkspace) => void;
}

export function InspectionPicker(props: PickerProps) {
  const { tr } = useI18n();
  const exclusions = useExclusionLabels();
  const { menu, sources, busy, onWorkspace, onPrepare } = props;
  if (sources.available !== true || sources.selectionEnabled !== true || !onWorkspace)
    return <BranchPicker {...props} />;
  return (
    <>
      <fieldset className={s.choices} disabled={busy}>
        <legend>{tr('选择来源', 'Select source')}</legend>
        <label>
          <input
            type="radio"
            name="origin"
            checked={menu === undefined}
            onChange={() => onWorkspace(false)}
          />
          {tr('本地分支', 'Local branches')}
        </label>
        <label>
          <input
            type="radio"
            name="origin"
            checked={menu !== undefined}
            onChange={() => onWorkspace(true)}
          />
          {tr('工作区选区', 'Workspace selection')}
        </label>
      </fieldset>
      {menu === undefined ? (
        <BranchPicker {...props} />
      ) : menu ? (
        <WorkspaceSelection menu={menu} busy={busy} onPrepare={onPrepare} exclusions={exclusions} />
      ) : (
        <p role="status">{tr('正在核对可选版本…', 'Checking available versions…')}</p>
      )}
    </>
  );
}

function BranchPicker(props: PickerProps) {
  const { tr } = useI18n();
  const { available, branches, projectId } = props.sources;
  const options = [...new Set(branches.filter(Boolean))];
  if (!available || options.length < 2)
    return (
      <p className={s.warning} role="status">
        {available
          ? tr(
              '需要两个不同的本地分支。请核对当前项目的分支后刷新。',
              'Two different local branches are required. Check this project’s branches and refresh.',
            )
          : tr(
              '此项目暂时无法检查固定提交。请稍后刷新，重新核对可用来源。',
              'Fixed-commit inspection is unavailable for this project. Refresh later to check the sources.',
            )}
      </p>
    );
  return <BranchChoice key={projectId} {...props} options={options} />;
}

function BranchChoice({ sources, busy, onPrepare, options }: PickerProps & { options: string[] }) {
  const { tr } = useI18n();
  const [base, setBase] = useState(sources.defaultBase ?? '');
  const [source, setSource] = useState('');
  const ready = options.includes(base) && options.includes(source) && base !== source;
  const fields = [
    [tr('比较基线', 'Base branch'), base, setBase],
    [tr('来源分支', 'Source branch'), source, setSource],
  ] as const;
  return (
    <form
      className={s.wrap}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) onPrepare(base, source);
      }}
    >
      <p className={s.note}>
        {tr(
          '选择两个本地分支，预览已提交的差异。核对提交和运行范围后，再确认是否检查。',
          'Choose two local branches to preview committed changes. Review the commits and scope before starting an inspection.',
        )}
      </p>
      <div className={s.fields}>
        {fields.map(([label, value, set]) => (
          <label className={f.field} key={label}>
            {label}
            <select
              required
              value={options.includes(value) ? value : ''}
              disabled={busy}
              onChange={(event) => set(event.currentTarget.value)}
            >
              <option value="" disabled>
                {tr('选择本地分支', 'Select a local branch')}
              </option>
              {options.map((branch) => (
                <option key={branch} value={branch}>
                  {branch}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className={s.actions}>
        {base && source === base && (
          <span role="status">{tr('请选择不同的分支。', 'Choose different branches.')}</span>
        )}
        <button type="submit" className={b.primary} disabled={!ready || busy}>
          {busy ? tr('正在准备预览…', 'Preparing preview…') : tr('预览改动', 'Preview changes')}
        </button>
      </div>
    </form>
  );
}

export function InspectionFiles({ files }: { files: InspectionPlan['files'] }) {
  const { tr } = useI18n();
  const changes = {
    added: tr('新增', 'Added'),
    modified: tr('修改', 'Modified'),
    deleted: tr('删除', 'Deleted'),
    renamed: tr('重命名', 'Renamed'),
  };
  const totals = (key: 'added' | 'removed') =>
    files.some((file) => file[key] === null)
      ? '?'
      : files.reduce((n, file) => n + (file[key] ?? 0), 0);
  return (
    <div className={s.files}>
      <h3>
        {files.length} {tr('个文件', files.length === 1 ? 'file' : 'files')} · +{totals('added')} −
        {totals('removed')}
      </h3>
      <ul className={s.list} aria-label={tr('变更文件', 'Changed files')}>
        {files.map((file) => (
          <li key={file.path}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h5" />
            </svg>
            <div>
              <strong>
                {file.previousPath && (
                  <>
                    <bdi>{file.previousPath}</bdi> →{' '}
                  </>
                )}
                <bdi>{file.path}</bdi>
              </strong>
              <div className={s.note}>
                {changes[file.change]}
                {file.binary
                  ? tr(' · 二进制文件', ' · Binary file')
                  : (file.added === null || file.removed === null) &&
                    tr(' · 行数不全', ' · Incomplete line counts')}
              </div>
            </div>
            <span className={s.stat}>
              +{file.added ?? '?'} −{file.removed ?? '?'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function useExclusionLabels() {
  const { tr } = useI18n();
  return {
    staged: tr('暂存改动', 'Staged changes'),
    unstaged: tr('未暂存改动', 'Unstaged changes'),
    untracked: tr('未跟踪文件', 'Untracked files'),
    ignored: tr('忽略文件', 'Ignored files'),
    binary: tr('二进制文件', 'Binary files'),
    other: tr('其他', 'Other'),
  };
}

export function InspectionPlanDetails({ plan }: { plan: InspectionPlan }) {
  const { tr } = useI18n();
  const { authors, review } = plan;
  const excluded = useExclusionLabels();
  const verified = authors.status === 'verified' && !!authors.evidenceRef;
  const limits = plan.limitations.map(inspectionExplanation);
  if (!verified)
    limits.push(
      tr(
        '无法核实作者，审查独立性未知。',
        'Authorship is unverified. Review independence is unknown.',
      ),
    );
  if (!review)
    limits.push(
      tr(
        '未安排只读审查，本次范围仅含离线检查。',
        'No reviewer is assigned. This plan covers offline checks only.',
      ),
    );
  else if (
    authors.excludedIntegrations.includes(review.integrationId) ||
    authors.excludedFamilies.includes(review.family)
  )
    limits.push(
      tr(
        '审查工具或模型族与作者同源，无法认定为独立审查。',
        'The reviewer shares the author’s tool or model family. The review cannot count as independent.',
      ),
    );
  else if (!review.family || review.family === 'unknown' || !review.fingerprint)
    limits.push(
      tr(
        '审查工具的身份信息不完整，独立性未知。',
        'Reviewer identity is incomplete. Independence is unknown.',
      ),
    );
  if (plan.files.some((file) => file.binary))
    limits.push(tr('含二进制文件，检查覆盖受限。', 'Binary files limit inspection coverage.'));

  return (
    <div className={s.wrap}>
      <div className={s.columns}>
        <div>
          {plan.kind === 'selection' ? (
            <SelectionDetails plan={plan} />
          ) : (
            <>
              <h2>{tr('固定提交', 'Fixed commits')}</h2>
              <ul className={s.list}>
                {[plan.base, plan.source].map((commit, index) => (
                  <li key={index}>
                    <div>
                      <strong>
                        {index ? tr('来源分支', 'Source branch') : tr('比较基线', 'Base branch')} ·{' '}
                        <bdi>{commit.branch}</bdi>
                      </strong>
                      <code className={s.note}>{commit.commit}</code>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          <InspectionFiles files={plan.files} />
          <h3>{tr('不在本次检查范围内', 'Outside this inspection')}</h3>
          <ul className={s.exclusions}>
            {plan.excluded.map((item, index) => (
              <li key={index}>
                {excluded[item.kind]} · {inspectionExplanation(item.reason)}
              </li>
            ))}
            {!plan.excluded.length && plan.kind === 'selection' && (
              <li>
                {tr(
                  '未选版本和忽略文件不纳入。',
                  'Unselected versions and ignored files are excluded.',
                )}
              </li>
            )}
            {!plan.excluded.length && plan.kind === 'commit' && (
              <li>
                {tr(
                  '仅比较两个提交，不含本地未提交内容。',
                  'Only committed changes are compared. Local uncommitted content is excluded.',
                )}
              </li>
            )}
          </ul>
        </div>
        <section className={s.scope}>
          <h2>{tr('运行范围', 'Run scope')}</h2>
          <dl>
            <div>
              <dt>{tr('项目', 'Project')}</dt>
              <dd>{plan.projectId}</dd>
            </div>
            <div>
              <dt>{tr('离线检查', 'Offline checks')}</dt>
              <dd>
                v{plan.checkSetVersion} · {plan.checks.length}{' '}
                {tr('项', plan.checks.length === 1 ? 'check' : 'checks')}
                {plan.checks.map((check) => {
                  const title = inspectionCheckLabel(check);
                  return check.label && title !== check.label ? (
                    <details key={check.id}>
                      <summary>{title}</summary>
                      <code>{check.label}</code>
                    </details>
                  ) : (
                    <div key={check.id}>{title}</div>
                  );
                })}
              </dd>
            </div>
            <div>
              <dt>{tr('作者', 'Author')}</dt>
              <dd>{verified ? tr('已核实', 'Verified') : tr('未知', 'Unknown')}</dd>
            </div>
            <div>
              <dt>{tr('审查', 'Review')}</dt>
              <dd>
                {review ? (
                  <>
                    {review.integrationId} · {tr('只读', 'Read-only')}
                  </>
                ) : (
                  tr('未安排', 'None planned')
                )}
              </dd>
            </div>
            <div>
              <dt>{tr('写入', 'Writes')}</dt>
              <dd>{tr('仅隔离副本', 'Isolated copy only')}</dd>
            </div>
            <div>
              <dt>{tr('交付权限', 'Delivery rights')}</dt>
              <dd>{tr('无', 'None')}</dd>
            </div>
          </dl>
          {review && (
            <div className={a.callout}>
              <strong className={a.calloutTitle}>
                {tr('审查模型调用', 'Review model access')}
              </strong>
              {tr(
                '执行审查时，选定的内容会交给已配置的审查模型。',
                'When the review runs, the configured model receives the selected content.',
              )}
              {review.mayConsumeModelQuota &&
                tr('可能消耗模型额度。', ' This may use model quota.')}
            </div>
          )}
          {!!limits.length && (
            <div className={s.warning}>
              <strong className={a.calloutTitle}>{tr('检查受限', 'Limited inspection')}</strong>
              {[...new Set(limits)].map((limit, index) => (
                <span key={index}>{limit}</span>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
