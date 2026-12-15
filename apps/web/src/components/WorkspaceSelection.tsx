import { useState } from 'react';
import { useI18n } from '../i18n';
import type {
  InspectionChoice,
  InspectionPlan,
  InspectionSelectionOptions,
  InspectionWorkspace,
} from '../types';
import { inspectionExplanation } from './inspectionText';
import b from '../styles/button.module.css';
import s from './InspectionPlan.module.css';

function useVersions() {
  const { tr } = useI18n();
  return {
    index: tr('暂存版本', 'Staged version'),
    worktree: tr('工作树版本', 'Working tree version'),
    untracked: tr('未跟踪文件', 'Untracked file'),
  };
}

export function WorkspaceSelection({
  menu,
  busy,
  onPrepare,
  exclusions,
}: {
  menu: InspectionSelectionOptions;
  busy: boolean;
  onPrepare: (base: string, source: string, workspace: InspectionWorkspace) => void;
  exclusions: Record<InspectionPlan['excluded'][number]['kind'], string>;
}) {
  const { tr } = useI18n();
  const versions = useVersions();
  const [selected, setSelected] = useState(new Map<string, InspectionChoice>());
  const paths = new Map<string, InspectionChoice[]>();
  for (const choice of menu.choices) {
    const group = paths.get(choice.path);
    if (group) group.push(choice);
    else paths.set(choice.path, [choice]);
  }
  const entries = menu.choices.filter((choice) => selected.get(choice.path) === choice);
  function choose(choice: InspectionChoice, include: boolean) {
    const next = new Map(selected);
    if (include) next.set(choice.path, choice);
    else next.delete(choice.path);
    setSelected(next);
  }
  return (
    <form
      className={s.wrap}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && entries.length)
          onPrepare(menu.branch, menu.branch, {
            head: menu.head,
            entries: entries.map(({ path, version, digest }) => ({ path, version, digest })),
          });
      }}
    >
      <div className={s.columns}>
        <section>
          <h2>{tr('选择文件版本', 'Choose file versions')}</h2>
          <p className={s.note}>
            {tr(
              '同一路径只取一个版本。未跟踪文件须逐项选入，忽略文件不纳入。',
              'Choose one version per path. Select untracked files individually. Ignored files are excluded.',
            )}
          </p>
          {!paths.size && (
            <p role="status" className={s.warning}>
              {tr('没有可安全选入的改动。', 'No eligible changes to select.')}
            </p>
          )}
          {[...paths].map(([path, choices], i) => (
            <fieldset key={path} disabled={busy} className={s.choices}>
              <legend>
                <bdi>{path}</bdi>
              </legend>
              {choices.length > 1 && (
                <label>
                  <input
                    type="radio"
                    name={'file-' + i}
                    checked={!selected.has(path)}
                    onChange={() => choose(choices[0], false)}
                  />
                  {tr('不纳入', 'Exclude')}
                </label>
              )}
              {choices.map((choice) => (
                <label key={choice.version}>
                  <input
                    type={choices.length > 1 ? 'radio' : 'checkbox'}
                    name={'file-' + i}
                    checked={selected.get(path) === choice}
                    onChange={(event) => choose(choice, event.currentTarget.checked)}
                  />
                  {versions[choice.version]}
                </label>
              ))}
            </fieldset>
          ))}
        </section>
        <aside className={s.scope}>
          <h2>{tr('比较基线', 'Comparison baseline')}</h2>
          <div>
            <bdi>{menu.branch}</bdi>
            <code className={s.hash}>{menu.head}</code>
          </div>
          <p className={s.note}>
            {tr(
              '仅用所选版本合成只读快照。预览后核对差异、排除项和运行范围，再决定是否开始检查。',
              'Only selected versions enter the read-only snapshot. Preview the changes, exclusions and scope before starting.',
            )}
          </p>
          {!!menu.excluded.length && (
            <ul className={s.exclusions}>
              {menu.excluded.map((item, i) => (
                <li key={i}>
                  {exclusions[item.kind]} · {inspectionExplanation(item.reason)}
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
      <div className={s.actions}>
        <span>
          {tr('已选', 'Selected')} · {entries.length}
        </span>
        <button type="submit" className={b.primary} disabled={busy || !entries.length}>
          {busy ? tr('正在准备预览…', 'Preparing preview…') : tr('预览改动', 'Preview changes')}
        </button>
      </div>
    </form>
  );
}

export function SelectionDetails({ plan }: { plan: InspectionPlan }) {
  const { tr } = useI18n();
  const versions = useVersions();
  if (!plan.selection) return null;
  return (
    <div className={s.manifest}>
      <h3>
        {tr('工作区选区', 'Workspace selection')} · <bdi>{plan.base.branch}</bdi>
      </h3>
      <p>
        {tr('基线提交', 'Baseline commit')}
        <code className={s.hash}>{plan.selection.head}</code>
      </p>
      <p>
        {tr('合成快照树', 'Combined snapshot tree')}
        <code className={s.hash}>{plan.source.tree}</code>
      </p>
      <ul className={s.list}>
        {plan.selection.entries.map((entry) => (
          <li key={entry.path}>
            <div>
              <strong>
                {entry.previousPath && (
                  <>
                    <bdi>{entry.previousPath}</bdi> →{' '}
                  </>
                )}
                <bdi>{entry.path}</bdi>
              </strong>
              <div className={s.note}>
                {versions[entry.version]} · {entry.mode ?? tr('删除', 'Deleted')}
              </div>
              {entry.contentDigest && (
                <details>
                  <summary>{tr('内容摘要', 'Content digest')}</summary>
                  <code>{entry.contentDigest}</code>
                </details>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
