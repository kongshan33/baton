import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type { WizardCheckpoint, WizardFirstTrial, WizardPreparation } from '../types';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { closeOnBackdropClick } from './dialogUtils';
import d from './Dialog.module.css';
import s from './FirstProject.module.css';
import { digest, objectId } from './inspectionScope';
import { request } from './resolveRequest';
import { denied, readFirst } from './wizardFirst';
import type { ProjectJobItem, RepoSetupInfo, WizardDetectResult } from './OnboardingWizard';
import {
  CHECK_PRIVILEGE_NOTICE,
  NO_TEST_CHECK_WARNING,
  type ChecksGetResponse,
  type OpenCheckProposalView,
} from './SettingsView';

interface Trial {
  projectId: string;
  target: { branch: string; revision: string; manifestDigest: string };
  items: { id: string; key: string; resolvedCommand: string }[];
  confirmOnPass?: unknown;
}
interface Preview {
  diff: OpenCheckProposalView['diff'];
  relaxation: boolean;
  previewDigest: string;
}
type Decision = 'load' | 'branch' | 'detect' | 'trial' | 'preview' | 'confirm';
type Approval = {
  preparationDigest: string;
  trialIds: string[];
  params: {
    projectId: string;
    items: { key: string; required: true }[];
    baseVersion: number;
    previewDigest: string;
    idempotencyKey: string;
  };
};

export function canReadChecks(prep: WizardPreparation) {
  return !prep.requirements.some(
    ({ code }) => code === 'repo_unavailable' || code === 'offline_read_unavailable',
  );
}

function proposalFor(
  data: ChecksGetResponse,
  prep: WizardPreparation,
  shown?: OpenCheckProposalView,
) {
  const p = data.openProposal;
  if (
    !p ||
    data.proposalStale ||
    !data.targetBranch ||
    data.targetBranch !== prep.branch ||
    !p.id ||
    p.id !== prep.openProposalId ||
    p.revision !== prep.revision ||
    !objectId.test(p.revision) ||
    !digest.test(p.manifestDigest) ||
    data.currentVersion !== prep.checkSetVersion ||
    p.baseVersion !== (data.currentVersion ?? 0)
  )
    return null;
  const candidates = p.detection?.candidates;
  if (
    !Array.isArray(candidates) ||
    candidates.some((c) => !c.key || !c.command || !c.resolvedCommand) ||
    new Set(candidates.map((c) => c.key)).size !== candidates.length ||
    (shown &&
      (shown.manifestDigest !== p.manifestDigest ||
        JSON.stringify(shown.detection.candidates) !== JSON.stringify(candidates)))
  )
    return null;
  return p;
}

function trialFor(data: ChecksGetResponse, key: string, job?: Trial) {
  const expected = job?.items.find((i) => i.key === key);
  return data.trials.find((t) => t.item_key === key && (!job || expected?.id === t.id));
}
function passed(data: ChecksGetResponse, key: string, job?: Trial) {
  const t = trialFor(data, key, job);
  return !!t?.id && t.stale === false && t.result === 'pass' && t.cleanup_quiescent === 1;
}

export function FirstChecks({
  setup,
  checkpoint,
  onDenied,
  preparation: prep,
  jobs,
  onRefresh,
  onBusy,
}: {
  setup: RepoSetupInfo;
  checkpoint: WizardCheckpoint;
  onDenied: () => void;
  preparation: WizardPreparation;
  jobs?: ProjectJobItem[] | null;
  onRefresh: () => Promise<void>;
  onBusy: (busy: boolean) => void;
}) {
  const { projectId } = prep;
  const { tr } = useI18n();
  const titleId = useId();
  const [branch, setBranch] = useState(setup.ambiguous ? '' : (setup.branch ?? ''));
  const [data, setData] = useState<ChecksGetResponse>();
  const [keys, setKeys] = useState<string[]>([]);
  const [job, setJob] = useState<Trial>();
  const [decision, setDecision] = useState<Decision>();
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Approval>();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const controller = useRef<AbortController | null>(null);
  const proposal = data && proposalFor(data, prep);
  const selected = proposal?.detection.candidates.filter((c) => keys.includes(c.key)) ?? [];
  const working = jobs?.some(
    (j) =>
      (j.kind === 'trial' || j.kind === 'detect') &&
      (j.state === 'running' || j.state === 'queued'),
  );
  const waiting = job?.items.some((i) => !data || !trialFor(data, i.key, job));
  const busy = !!decision || working || !!waiting || !!error;
  const ready = data && !!selected.length && selected.every((c) => passed(data, c.key, job));

  async function run(action: Decision) {
    if (controller.current || (action !== 'load' && busy)) return;
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;
    const read = () => request<ChecksGetResponse>('checks_get', { projectId }, signal);
    setDecision(action);
    if (action !== 'load') onBusy(true);
    setError('');
    try {
      if (action === 'load') {
        const fresh = await read();
        if (signal.aborted) return;
        if (!Array.isArray(fresh?.trials)) throw Error();
        if (job && (!proposal || !proposalFor(fresh, prep, proposal))) throw Error();
        setData(fresh);
        return;
      }
      const latest = await readFirst(projectId, signal);
      if (signal.aborted) return;
      const cp = latest.saved.checkpoint;
      const currentPrep = latest.preparation;
      if (currentPrep && !canReadChecks(currentPrep)) {
        await onRefresh();
        return;
      }
      // Only the exact trial results verified below can justify a new digest
      // at preview. Confirmation is pinned to the digest shown for review.
      const reviewingJob = action === 'preview' && !!job;
      const expectedDigest = action === 'confirm' ? preview?.preparationDigest : prep.digest;
      if (
        !cp ||
        cp.inputId !== checkpoint.inputId ||
        cp.revision !== checkpoint.revision ||
        cp.intent !== checkpoint.intent ||
        cp.goal !== checkpoint.goal ||
        cp.state !== checkpoint.state ||
        cp.destination?.kind !== checkpoint.destination?.kind ||
        (cp.destination?.kind === 'inspection' &&
          (checkpoint.destination?.kind !== 'inspection' ||
            cp.destination.inspectionId !== checkpoint.destination.inspectionId)) ||
        !currentPrep ||
        currentPrep.branch !== prep.branch ||
        currentPrep.revision !== prep.revision ||
        currentPrep.checkSetVersion !== prep.checkSetVersion ||
        currentPrep.openProposalId !== prep.openProposalId ||
        (!reviewingJob && currentPrep.digest !== expectedDigest)
      )
        throw Error();
      if (action === 'branch') {
        if (!setup.branches.includes(branch)) return;
        const receipt = await request<{ branch: string }>(
          'target_branch_set',
          { projectId, branch },
          signal,
        );
        if (receipt?.branch !== branch) throw Error();
      } else if (action === 'detect') {
        if (!branch || branch !== data?.targetBranch) return;
        const result = await request<WizardDetectResult>(
          'wizard_detect',
          { projectId, branch },
          signal,
        );
        if (result?.branch !== branch || !result.proposal?.id) throw Error();
      } else {
        if (!proposal || !data || !selected.length) return;
        const fresh = await read();
        if (signal.aborted) return;
        if (!proposalFor(fresh, currentPrep, proposal) || branch !== currentPrep.branch)
          throw Error();
        if (action === 'trial') {
          const params: WizardFirstTrial = {
            projectId,
            wizard: {
              expectedRevision: checkpoint.revision,
              preparationDigest: prep.digest,
              proposalId: proposal.id,
            },
            items: selected.map(({ key, resolvedCommand }) => ({ key, command: resolvedCommand })),
          };
          const trial = await request<Trial>('checks_trial', params, signal);
          if (signal.aborted) return;
          if (
            trial?.projectId !== projectId ||
            trial.confirmOnPass ||
            trial.target.branch !== branch ||
            trial.target.revision !== proposal.revision ||
            trial.target.manifestDigest !== proposal.manifestDigest ||
            trial.items.length !== selected.length ||
            new Set(trial.items.map((i) => i.id)).size !== trial.items.length ||
            !selected.every((c) =>
              trial.items.some(
                (i) =>
                  i.id &&
                  i.key === c.key &&
                  i.resolvedCommand === c.resolvedCommand &&
                  !fresh.trials.some((t) => t.id === i.id),
              ),
            )
          )
            throw Error();
          setJob(trial);
          const after = await read();
          if (signal.aborted) return;
          if (!proposalFor(after, prep, proposal)) throw Error();
          setData(after);
          return;
        }
        if (!ready) throw Error();
        const trialIds = selected.map(({ key }) => {
          const result = trialFor(fresh, key, job);
          if (!result || !passed(fresh, key, job) || result.id !== trialFor(data, key, job)?.id)
            throw Error();
          return result.id;
        });
        if (action === 'preview') {
          const items = selected.map(({ key }) => ({ key, required: true as const }));
          const baseVersion = proposal.baseVersion;
          const { previewDigest, relaxation, diff } = await request<Preview>(
            'checks_get',
            { projectId, baseVersion, items },
            signal,
          );
          if (signal.aborted) return;
          if (
            typeof previewDigest !== 'string' ||
            !digest.test(previewDigest) ||
            relaxation !== false ||
            diff.removed.length ||
            ![...diff.added, ...diff.changed.map((c) => c.after)].every(
              (c) =>
                c.required &&
                selected.some(
                  (item) => item.key === c.key && item.resolvedCommand === c.resolvedCommand,
                ),
            )
          )
            throw Error();
          setPreview({
            preparationDigest: currentPrep.digest,
            trialIds,
            params: {
              projectId,
              items,
              baseVersion,
              previewDigest,
              idempotencyKey: crypto.randomUUID(),
            },
          });
          return;
        }
        if (
          !preview ||
          trialIds.length !== preview.trialIds.length ||
          trialIds.some(
            (id, i) =>
              id !== preview.trialIds[i] || selected[i].key !== preview.params.items[i].key,
          )
        )
          throw Error();
        const receipt = await request<{ version: number }>(
          'checks_confirm',
          preview.params,
          signal,
        );
        if (!Number.isSafeInteger(receipt?.version)) throw Error();
      }
      if (!signal.aborted) await onRefresh();
    } catch (e) {
      if (signal.aborted) return;
      if (denied(e)) return onDenied();
      dialog.current?.close();
      if (action !== 'preview' && action !== 'confirm') {
        setData(undefined);
        setJob(undefined);
        setKeys([]);
      }
      setError(
        tr(
          '未确认结果。请刷新进度，核对基线、提案和试跑。调整已有检查请前往检查设置。',
          'Result unconfirmed. Refresh and review the baseline, proposal and trials. Use Settings for changes to existing checks.',
        ),
      );
    } finally {
      if (!signal.aborted) {
        controller.current = null;
        setDecision(undefined);
        onBusy(false);
      }
    }
  }
  useEffect(() => {
    if (preview) dialog.current?.showModal();
  }, [preview]);
  useEffect(() => {
    void run('load');
    return () => {
      controller.current?.abort();
      controller.current = null;
      onBusy(false);
    };
  }, []);
  useEffect(() => {
    if (!job || !waiting) return;
    const interval = setInterval(() => void run('load'), 3000);
    const timeout = setTimeout(() => {
      clearInterval(interval);
      setError(
        tr(
          '尚未收到本次试跑的全部结果。请刷新进度，不会自动重试。',
          'Still waiting for trial results. Refresh progress. No automatic retry.',
        ),
      );
    }, 60000);
    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [job, waiting]);

  return (
    <section className={s.card}>
      <h2>{tr('检查基线与命令', 'Baseline and commands')}</h2>
      {decision && (
        <p role="status">
          {decision === 'trial'
            ? tr('正在确认试跑回执…', 'Checking trial receipt…')
            : tr('正在核对检查配置…', 'Checking setup…')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <div>
            {data.targetBranch ?? tr('未设置基线', 'No baseline')} · <code>{prep.revision}</code> ·{' '}
            {data.currentVersion === null
              ? tr('尚未批准检查集', 'No approved checks')
              : 'v' + data.currentVersion}
          </div>
          {!proposal &&
            data.items?.map((item) => (
              <div key={item.key}>
                <code>{item.resolvedCommand}</code> ·{' '}
                {item.required ? tr('必需', 'Required') : tr('可选', 'Optional')}
              </div>
            ))}
          <p>
            {tr(
              '设置基线会更改项目目标分支，不会授权交付、合并或推送。',
              'This changes the project target branch. Delivery, merge and push require separate permission.',
            )}
          </p>
          <label className={f.field}>
            {tr('检查基线分支', 'Baseline branch')}
            <select
              value={branch}
              disabled={busy}
              onChange={(e) => {
                setBranch(e.target.value);
                setKeys([]);
              }}
            >
              <option value="">{tr('请选择分支', 'Choose a branch')}</option>
              {setup.branches.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          {branch && branch === data.targetBranch ? (
            <button
              type="button"
              className={b.secondary}
              disabled={busy}
              onClick={() => void run('detect')}
            >
              {tr('读取检查提案', 'Detect proposed checks')}
            </button>
          ) : (
            <button
              type="button"
              className={b.secondary}
              disabled={busy || !branch}
              onClick={() => void run('branch')}
            >
              {tr('确认设置检查基线', 'Set baseline branch')}
            </button>
          )}
          {data.openProposal && !proposal && (
            <p>
              {tr('提案与准备依据不一致，需要重新检测。', 'The proposal changed. Detect again.')}
            </p>
          )}
          {proposal && branch === data.targetBranch && (
            <>
              <p>
                {tr(
                  CHECK_PRIVILEGE_NOTICE,
                  'These commands come from the repository and run with your user privileges.',
                )}{' '}
                {tr(
                  '仅离线试跑所选命令。纳入项目检查需要另行确认。',
                  'Only selected commands run offline. Approval is separate.',
                )}
              </p>
              {proposal.detection.warnings?.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
              {selected.length > 0 &&
                !selected.some((c) => c.use === 'test' || c.covers?.includes('test')) && (
                  <p role="status">
                    {tr(NO_TEST_CHECK_WARNING, 'The gate only checks builds and static analysis.')}
                  </p>
                )}
              {proposal.detection.candidates.map((c) => {
                const t = trialFor(data, c.key, job);
                return (
                  <label key={c.key} className={s.command}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={keys.includes(c.key)}
                      onChange={(e) =>
                        setKeys(
                          e.target.checked ? [...keys, c.key] : keys.filter((k) => k !== c.key),
                        )
                      }
                    />
                    <span>
                      <code>{c.command}</code>
                      {c.command !== c.resolvedCommand && <code>{c.resolvedCommand}</code>}
                      <small>
                        {c.source} · {c.use} ·{' '}
                        {t
                          ? passed(data, c.key, job)
                            ? tr('试跑通过', 'Passed')
                            : t.stale
                              ? tr('结果已失效', 'Outdated')
                              : tr('未通过或清理未确认', 'Failed or cleanup pending') +
                                ' · ' +
                                t.result
                          : tr('等待试跑结果', 'No trial result')}
                      </small>
                    </span>
                  </label>
                );
              })}
              {waiting && <p role="status">{tr('正在等待本次试跑…', 'Waiting for this trial…')}</p>}
              <div className={s.actions}>
                <button
                  type="button"
                  className={b.secondary}
                  disabled={busy || !selected.length}
                  onClick={() => void run('trial')}
                >
                  {tr('确认并试跑所选命令', 'Run selected commands')}
                </button>
                <button
                  type="button"
                  className={b.primary}
                  ref={opener}
                  aria-haspopup="dialog"
                  disabled={busy || !ready}
                  onClick={() => void run('preview')}
                >
                  {tr('核对试跑结果', 'Review trial results')}
                </button>
              </div>
            </>
          )}
        </>
      )}
      <dialog
        className={cx(f.surface, d.dialog)}
        ref={dialog}
        aria-labelledby={titleId}
        onCancel={(e) => {
          if (decision) e.preventDefault();
        }}
        onClick={(e) => {
          if (!decision) closeOnBackdropClick(e, () => dialog.current?.close());
        }}
        onClose={() => {
          setPreview(undefined);
          opener.current?.focus();
        }}
      >
        {preview && (
          <div className={s.page}>
            <h2 id={titleId}>{tr('确认纳入这些检查？', 'Approve these checks?')}</h2>
            <p>
              {branch} · {prep.revision} · v{preview.params.baseVersion}
            </p>
            {selected.map((c) => (
              <div key={c.key}>
                <code>{c.resolvedCommand}</code> ·{' '}
                {tr('试跑通过，设为必需', 'Passed, make required')}
              </div>
            ))}
            <p>
              {tr(
                '这会更新项目检查集，不会启动任务。',
                'This updates the project check set. No task starts.',
              )}
            </p>
            <div className={s.actions}>
              <button
                type="button"
                className={b.secondary}
                disabled={busy}
                onClick={() => dialog.current?.close()}
              >
                {tr('返回核对', 'Back')}
              </button>
              <button
                type="button"
                className={b.primary}
                disabled={busy || !ready}
                onClick={() => void run('confirm')}
              >
                {tr('确认检查并继续', 'Approve checks and continue')}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
