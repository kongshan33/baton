import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { draftModeAvailable, DraftSummary, hasDraftAssessment } from './components/DraftSummary';
import { draftAssessment, project } from './test-helpers';
import type { DraftViewData } from './types';

function savedDraft(): DraftViewData & ReturnType<typeof draftAssessment> {
  return {
    ...draftAssessment(),
    task: {
      id: 'task-1',
      projectId: project.id,
      title: '修复播放器',
      goal: '录音结束后可以再次播放',
      scope: '播放和音源切换',
      scopePaths: ['src/player.ts'],
      acceptance: ['播放结束后再次点击从头播放', '切换音源不串音'],
      workspace: '',
      status: 'DRAFT',
      phase: 'PLAN',
      version: 1,
      specVersion: 1,
      authorization: { version: 0, source: 'draft', workspaces: [], actions: [] },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 600000,
      phaseMs: 300000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    },
    fieldSources: { goal: 'user', scope: 'imported', acceptance: 'coordinator' },
    modifiedFields: [],
    suggestions: [],
    openQuestion: null,
    openQuestions: [],
    inferredAnswer: null,
    assumptions: [{ id: 'a1', taskId: 'task-1', text: '沿用音频格式', editable: true }],
    notes: [],
    decisions: [],
    rejectedAlternatives: [],
    importedDiscussion: null,
    importedDiscussions: [],
    coordinatorProgress: { status: 'ok', toolCalls: [] },
    developerPreference: null,
    startAvailability: {
      confirm: { available: true, reasons: [] },
      defaults: { available: false, reasons: [] },
    },
    messages: [],
    riskLevel: 'high',
    invariants: [],
    acceptanceItems: [],
    interfaceSignatures: [],
    minReviewerIndependence: 'L2',
  };
}

describe('draft confirmation and preflight (42.3.2)', () => {
  it('keeps saved business fields authoritative and distinguishes allowed paths from estimates', async () => {
    const user = userEvent.setup();
    const draft = savedDraft();
    draft.summary.push(
      { field: 'goal', text: '过时的目标', source: 'coordinator', ref: 'goal' },
      { field: 'scopePaths', text: 'src/**', source: 'coordinator', ref: 'scopePaths[0]' },
      { field: 'excluded', text: '不改录音采集', source: 'imported', ref: 'scope' },
      { field: 'expectedFiles', text: 'tests/playback.ts', source: 'coordinator', ref: 'estimate' },
    );
    render(<DraftSummary draft={draft} project={project} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('修复播放器');
    expect(screen.getByText(draft.task.goal)).toBeVisible();
    expect(screen.queryByText('过时的目标')).not.toBeInTheDocument();
    expect(screen.getByText('不改录音采集')).toBeVisible();
    expect(screen.getByText('沿用音频格式')).toBeVisible();
    for (const text of draft.task.acceptance) expect(screen.getByText(text)).toBeVisible();
    const preflight = within(screen.getByRole('complementary', { name: '启动前核对' }));
    expect(preflight.getByText('高风险')).toBeVisible();
    expect(preflight.getByText('本次无需 QA')).toBeVisible();
    expect(preflight.getByText('main · 仅本地合并')).toBeVisible();
    expect(preflight.getByRole('status')).toHaveTextContent('满足启动条件');

    await user.click(screen.getByRole('button', { name: '查看路径' }));
    const dialog = screen.getByRole('dialog', { name: '本次允许的路径' });
    const [allowed, expected] = within(dialog).getAllByRole('list');
    expect(allowed).toHaveTextContent('src/player.ts');
    expect(allowed).not.toHaveTextContent('src/**');
    expect(allowed).not.toHaveTextContent('tests/playback.ts');
    expect(expected).toHaveTextContent('tests/playback.ts');
    expect(expected).toHaveTextContent('协调者整理');
    await user.click(within(dialog).getByRole('button', { name: '知道了' }));
    expect(dialog).not.toHaveAttribute('open');

    // Backdrop click also closes the allowed-paths modal.
    await user.click(screen.getByRole('button', { name: '查看路径' }));
    expect(dialog).toHaveAttribute('open');
    fireEvent.click(dialog);
    expect(dialog).not.toHaveAttribute('open');
  });

  it('allows capacity to queue, but directs a missing reviewer to the fleet without following an arbitrary link', async () => {
    const user = userEvent.setup();
    const draft = savedDraft();
    const onRepair = vi.fn();
    const capacity = draft.readiness.find((item) => item.gate === 'capacity')!;
    Object.assign(capacity, { state: 'busy', code: 'no_slot', text: '可排队' });
    draft.startFacts.pushAfterMerge = true;
    draft.startFacts.pushRemote = 'origin';
    const { rerender } = render(
      <DraftSummary draft={draft} project={project} onRepair={onRepair} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('启动后排队');
    expect(screen.getByRole('complementary')).toHaveTextContent('main · 合并后推送到 origin');
    const reviewer = draft.readiness.find((item) => item.gate === 'reviewer')!;
    Object.assign(reviewer, {
      state: 'missing',
      code: 'no_independent_reviewer',
      text: '缺少独立审查者',
      link: 'https://example.com/',
      blocks: ['confirm', 'defaults'],
    });
    rerender(<DraftSummary draft={draft} project={project} onRepair={onRepair} />);
    expect(screen.getByRole('status')).toHaveTextContent('目前只能起草');
    expect(screen.getByRole('complementary')).not.toHaveTextContent('可排队');
    expect(screen.getByText('缺少独立审查者')).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(onRepair).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '核对审查资格' }));
    expect(onRepair).toHaveBeenCalledWith('agents');
  });

  it('rechecks the mode, eligibility for defaults and the local unsaved or stale state on every render', () => {
    const draft = savedDraft();
    draft.startAvailability.defaults.available = true;
    draft.readiness.find((item) => item.gate === 'contract')!.blocks = ['confirm'];
    const { rerender } = render(<DraftSummary draft={draft} project={project} />);
    expect(screen.getByRole('status')).toHaveTextContent('目前只能起草');
    rerender(<DraftSummary draft={draft} project={project} allowDefaults />);
    expect(screen.getByRole('status')).toHaveTextContent('仅满足按默认启动的条件');
    rerender(<DraftSummary draft={draft} project={project} allowDefaults disableStart />);
    expect(screen.getByRole('status')).toHaveTextContent('暂不能按此版本启动');
  });

  it('does not infer omitted checks, targets or project readiness', () => {
    const draft = savedDraft();
    expect(hasDraftAssessment(draft)).toBe(true);
    for (const gate of draft.readiness) {
      expect(
        hasDraftAssessment({
          ...draft,
          readiness: draft.readiness.filter((item) => item !== gate),
        }),
      ).toBe(false);
    }
    expect(hasDraftAssessment({ ...draft, summary: undefined })).toBe(false);
    expect(
      hasDraftAssessment({ ...draft, startFacts: { ...draft.startFacts, projectId: 'other' } }),
    ).toBe(false);
    expect(
      hasDraftAssessment({ ...draft, startFacts: { ...draft.startFacts, intent: 'inspect' } }),
    ).toBe(false);
    draft.task.scopePaths = [];
    render(
      <DraftSummary
        draft={{ ...draft, startFacts: undefined }}
        project={{ ...project, targetBranch: 'fallback' }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('预检不完整');
    expect(screen.getByRole('complementary')).not.toHaveTextContent('fallback');
    expect(screen.getByText('允许的路径未知，未设置路径限制。')).toBeVisible();
  });

  it('rejects malformed previews and unresolved blocking questions even when confirm says available', () => {
    const draft = savedDraft();
    expect(draftModeAvailable(draft, 'confirm')).toBe(true);
    expect(draftModeAvailable(draft, 'defaults')).toBe(false);
    const malformed = savedDraft();
    Object.assign(malformed.readiness[0], { blocks: 'confirm' });
    expect(draftModeAvailable(malformed, 'confirm')).toBe(false);
    expect(draftModeAvailable(malformed, 'defaults')).toBe(false);
    Object.assign(draft.startAvailability.confirm, { available: 'true' });
    expect(draftModeAvailable(draft, 'confirm')).toBe(false);
    draft.startAvailability.confirm.available = true;
    draft.openQuestions.push({
      id: 'q',
      taskId: draft.task.id,
      text: '能否扩大写入？',
      options: [],
      blocking: true,
      state: 'open',
      specVersion: 1,
      createdAt: 0,
    });
    expect(draftModeAvailable(draft, 'confirm')).toBe(false);
  });

  it('keeps approval and unknown states visible with a project-scoped repair route', async () => {
    const draft = savedDraft();
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    Object.assign(draft.readiness.find((item) => item.gate === 'policy')!, {
      state: 'approval_required',
      text: '策略有变化',
      link: '/?project=other&view=agents',
      blocks: ['confirm', 'defaults'],
    });
    Object.assign(draft.readiness.find((item) => item.gate === 'target')!, {
      state: 'unknown',
      text: '无法核对分支',
      blocks: ['confirm', 'defaults'],
    });
    render(<DraftSummary draft={draft} project={project} onNavigate={onNavigate} />);
    expect(screen.getByRole('complementary')).toHaveTextContent('待批准 · 策略有变化');
    expect(screen.getByRole('complementary')).toHaveTextContent('未知 · 无法核对分支');
    const [branch, policy] = screen.getAllByRole('link', { name: '前往项目设置' });
    expect(branch).toHaveAttribute('href', '/?project=p&view=settings&section=git');
    await user.click(policy);
    expect(onNavigate).toHaveBeenCalledWith('/?project=p&view=settings&section=policy');
  });
});
