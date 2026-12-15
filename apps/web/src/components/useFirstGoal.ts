import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { tr } from '../i18n';
import type {
  WizardFirstCommand,
  WizardFirstInput,
  WizardFirstReceipt,
  WizardFirstView,
} from '../types';
import type { ProjectJobItem, WizardGetResult } from './OnboardingWizard';
import { denied, firstBinding, readFirst, unknownWizard } from './wizardFirst';
import { request } from './resolveRequest';

interface Snapshot {
  view: WizardFirstView;
  wizard: WizardGetResult | null;
  jobs: ProjectJobItem[] | null;
}
const sameInput = (a: WizardFirstInput, b: WizardFirstInput) =>
  a.intent === b.intent && a.goal === b.goal;

async function optional<T>(promise: Promise<T>) {
  try {
    return await promise;
  } catch (error) {
    if (denied(error)) throw error;
    return null;
  }
}

// One request at a time for one mounted project. Reconciliation is always
// read-only. Only the user can replay the exact command with its original key.
export function useFirstGoal(projectId: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [legacy, setLegacy] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<WizardFirstCommand>();
  const [input, setInput] = useState<WizardFirstInput>({ intent: 'complete', goal: '' });
  const [conflict, setConflict] = useState(false);
  const [ack, setAck] = useState<WizardFirstCommand['action']>();
  const [editing, setEditing] = useState(false);
  const dirty = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const cp = snapshot?.view.saved.checkpoint;

  function denyAccess() {
    setForbidden(true);
    setSnapshot(undefined);
    setRetry(undefined);
    setError(
      tr(
        '无法核对项目权限。请由本地所有者重新打开。',
        'Access unavailable. Reopen as local owner.',
      ),
    );
  }

  function edit(next: WizardFirstInput) {
    dirty.current = true;
    setInput(next);
    setEditing(true);
    setAck(undefined);
  }

  async function sync(command?: WizardFirstCommand, initial = false) {
    if (controller.current || forbidden) return;
    const current = new AbortController();
    const { signal } = current;
    controller.current = current;
    setBusy(true);
    setError('');
    let received: WizardFirstReceipt | undefined;
    let rejection: unknown;
    try {
      if (command) {
        setAck(undefined);
        try {
          const result = await request<WizardFirstReceipt>('wizard_first_set', command, signal);
          if (
            result?.projectId !== projectId ||
            !Number.isSafeInteger(result.revision) ||
            result.revision < command.expectedRevision + (command.action === 'activate' ? 0 : 1) ||
            typeof result.duplicate !== 'boolean'
          )
            throw Error('Unconfirmed receipt');
          received = result;
        } catch (error) {
          if (denied(error)) throw error;
          if (error instanceof ApiError && error.status < 500 && error.status !== 408)
            rejection = error;
        }
        if (signal.aborted) return;
        setRetry(rejection ? undefined : command);
      }
      let view: WizardFirstView;
      try {
        view = await readFirst(projectId, signal);
      } catch (error) {
        if (initial && unknownWizard(error)) {
          if (!signal.aborted) setLegacy(true);
          return;
        }
        throw error;
      }
      if (signal.aborted) return;
      // Bookmarks can restore an existing handoff, never start a new first-goal flow.
      if (!cp && view.saved.status === 'empty') {
        setLegacy(true);
        return;
      }
      const next = view.saved.checkpoint;
      if (view.saved.status === 'unsupported') {
        setRetry(undefined);
        setSnapshot({ view, wizard: null, jobs: null });
        return;
      }
      if (cp && (!next || cp.inputId !== next.inputId || next.revision < cp.revision))
        throw new ApiError('Stale checkpoint', 409);
      const [wizard, jobs] = await Promise.all([
        optional(request<WizardGetResult>('wizard_get', { projectId }, signal)),
        optional(request<ProjectJobItem[]>('project_jobs_list', { projectId }, signal)),
      ]);
      if (signal.aborted) return;
      if (wizard && wizard.projectId !== projectId) throw new ApiError('Wrong project', 409);
      setSnapshot({
        view,
        wizard,
        jobs: Array.isArray(jobs) ? jobs.filter((j) => j.projectId === projectId) : null,
      });
      const agreed =
        command &&
        received &&
        next &&
        next.revision === received.revision &&
        ('input' in command
          ? sameInput(next, command.input) &&
            next.state === (command.action === 'skip' ? 'skipped' : 'editing')
          : cp &&
            sameInput(next, cp) &&
            (command.action === 'activate'
              ? !next.destination
              : cp.intent === 'complete'
                ? next.destination?.kind === 'draft'
                : next.destination?.kind === 'changes'));
      if (agreed) {
        dirty.current = false;
        setEditing(false);
        setConflict(false);
        setAck(command.action);
        setRetry(undefined);
      } else if (command) {
        if (rejection || received) setRetry(undefined);
        if (rejection instanceof ApiError && [400, 422].includes(rejection.status))
          setError(
            tr(
              '无法保存。请移除密钥、敏感内容或无效字符后重试。',
              'Remove secrets, sensitive content or invalid characters and try again.',
            ),
          );
        else if (rejection || received) {
          setConflict(true);
          setError(
            tr(
              '版本、检测依据或可用权限已变化。请核对当前记录，未重新提交。',
              'Version, detection or permissions changed. Review the current record. Nothing was resubmitted.',
            ),
          );
        } else
          setError(
            tr(
              '未收到有效回执，已重读当前进度。只有按原请求重试才会再次提交。',
              'Receipt unconfirmed. Progress reloaded. Only an explicit retry will resend the original request.',
            ),
          );
      } else if (dirty.current && next && (!cp || next.revision !== cp.revision)) {
        setConflict(true);
      }
      if (next && !dirty.current) setInput({ goal: next.goal, intent: next.intent });
      if (!dirty.current) setEditing(false);
    } catch (error) {
      if (signal.aborted) return;
      if (denied(error)) {
        denyAccess();
      } else {
        setSnapshot(undefined);
        setError(
          tr(
            '无法核对当前目标或准备状态。请重读原项目，没有自动重发。',
            'Cannot verify the current goal or preparation. Reload the project. Nothing was resubmitted.',
          ),
        );
      }
    } finally {
      if (!signal.aborted) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void sync(undefined, true);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, []);
  const refresh = () => sync();
  const writable =
    !!snapshot &&
    snapshot.view.canFill &&
    snapshot.view.saved.status !== 'unsupported' &&
    !cp?.destination;
  const blocked = busy || !!retry || conflict || !writable;
  function save(action: 'save' | 'skip') {
    if (blocked || input.goal.length > 8192) return;
    void sync({
      projectId,
      action,
      expectedRevision: cp?.revision ?? 0,
      idempotencyKey: crypto.randomUUID(),
      input,
    });
  }
  function advance(action: 'activate' | 'continue') {
    const binding = snapshot && firstBinding(snapshot.view);
    if (blocked || !binding || !cp || editing || dirty.current) return;
    if (action === 'continue' && cp.intent !== 'inspect' && !cp.goal.trim()) return;
    void sync({ projectId, action, ...binding, idempotencyKey: crypto.randomUUID() });
  }
  function reconcile(keep: boolean) {
    if (!snapshot || busy) return;
    setError('');
    setAck(undefined);
    setConflict(false);
    if (!cp || (keep && !cp.destination)) {
      edit(input);
      return;
    }
    dirty.current = false;
    setInput({ intent: cp.intent, goal: cp.goal });
    setEditing(false);
  }
  return {
    snapshot,
    legacy,
    busy,
    error,
    conflict,
    ack,
    editing,
    input,
    dirty,
    edit,
    save,
    advance,
    reconcile,
    refresh,
    forbidden,
    denyAccess,
    blocked,
    writable,
    retry: retry && snapshot ? () => void sync(retry) : undefined,
  };
}
