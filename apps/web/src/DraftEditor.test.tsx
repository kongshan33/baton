import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DraftContractCard } from './components/DraftContractCard';
import type { DraftViewData, Task } from './types';

function draft(fields: Partial<Task> = {}): DraftViewData {
  return {
    task: {
      id: 'one',
      projectId: 'p',
      goal: '修复播放',
      scope: '播放器',
      scopePaths: ['src/player.ts'],
      acceptance: ['可以连续播放', '切换时停止旧音源'],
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
      ...fields,
    },
    revision: 'a'.repeat(64),
    fieldSources: { goal: 'user', scope: 'imported', acceptance: 'defaulted' },
    modifiedFields: [],
    suggestions: [],
    openQuestion: null,
    openQuestions: [],
    inferredAnswer: null,
    assumptions: [],
    notes: [],
    decisions: [],
    rejectedAlternatives: [],
    importedDiscussion: null,
    importedDiscussions: [],
    coordinatorProgress: { status: 'ok', toolCalls: [] },
    developerPreference: null,
    startAvailability: {
      confirm: { available: false, reasons: [] },
      defaults: { available: false, reasons: [] },
    },
    messages: [],
    riskLevel: 'standard',
    invariants: [{ id: 'INV-1', text: '评分不变', source: 'coordinator', verifier: 'review' }],
    acceptanceItems: [
      { id: 'AC-1', text: '可以连续播放', verify: { kind: 'command', checkId: 'npm-test' } },
      { id: 'AC-2', text: '切换时停止旧音源', verify: { kind: 'review' } },
    ],
    interfaceSignatures: [],
    minReviewerIndependence: 'L2',
  };
}

function setup() {
  const props = {
    draft: draft(),
    manualEditOpen: true,
    busy: false,
    onToggleManualEdit: vi.fn(),
    onSaveManualEdit: vi.fn(async () => {}),
    onRebase: vi.fn(),
    onConfirmInvariant: vi.fn(async () => {}),
    onAcceptSuggestion: vi.fn(async () => {}),
  };
  const view = render(<DraftContractCard {...props} />);
  return { ...view, props, user: userEvent.setup() };
}

const save = () => screen.getByRole('button', { name: /保存契约字段/ });

describe('Draft contract review and explicit editing', () => {
  it('stages risk, paths and verification together without any writes on blur', async () => {
    const { props, user } = setup();
    expect(screen.getByLabelText('目标')).toHaveFocus();
    expect(save()).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: '高风险' }));
    await user.type(screen.getByLabelText(/允许修改的路径/), '{Enter}src/audio.ts');
    await user.selectOptions(screen.getByLabelText('AC-1 验证方式'), 'acceptance_test');
    await user.type(screen.getByLabelText('边界情况'), '空音频');
    await user.type(screen.getByLabelText(/验收测试文件/), 'tests/a.ts{Enter}tests/b.ts');
    await user.tab();
    expect(props.onSaveManualEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId('draft-edit-diff')).toHaveTextContent('空音频');
    await user.click(save());
    expect(props.onSaveManualEdit).toHaveBeenCalledOnce();
    expect(props.onSaveManualEdit).toHaveBeenCalledWith({
      riskLevel: 'high',
      scope: '播放器',
      scopePaths: ['src/player.ts', 'src/audio.ts'],
      acceptanceItems: [
        {
          id: 'AC-1',
          text: '可以连续播放',
          verify: {
            kind: 'acceptance_test',
            testTag: 'AC-1',
            cases: { boundary: '空音频', counterexample: '', errorPath: '' },
            oracleFiles: ['tests/a.ts', 'tests/b.ts'],
          },
        },
        props.draft.acceptanceItems[1],
      ],
    });
  });

  it('keeps local input after a rejected save and rebases only edited fields on explicit review', async () => {
    const { props, user, rerender } = setup();
    await user.type(screen.getByLabelText('目标'), '卡顿');
    await user.click(save());
    const next = { ...draft({ goal: '核对播放', scope: '仅限音频' }), revision: 'b'.repeat(64) };
    rerender(<DraftContractCard {...props} draft={next} stale />);
    expect(screen.getByLabelText('目标')).toHaveValue('修复播放卡顿');
    expect(save()).toBeDisabled();
    const diff = screen.getByTestId('draft-edit-diff');
    expect(diff).toHaveTextContent('最新值 · 核对播放');
    expect(diff).toHaveTextContent('本地修改 · 修复播放卡顿');
    expect(diff).toHaveTextContent('最新值 · 仅限音频');
    await user.click(screen.getByRole('button', { name: /已核对/ }));
    expect(props.onRebase).toHaveBeenCalledOnce();
    expect(props.onSaveManualEdit).toHaveBeenCalledOnce();
    rerender(<DraftContractCard {...props} draft={next} />);
    expect(screen.getByLabelText('修改范围')).toHaveValue('仅限音频');
    await user.click(save());
    expect(props.onSaveManualEdit).toHaveBeenLastCalledWith({ goal: '修复播放卡顿' });
  });

  it('blocks saving a refetched version, restores on cancel and never confirms an invariant implicitly', async () => {
    const { props, user, rerender } = setup();
    await user.type(screen.getByLabelText(/必须保留/), '保留录音');
    await user.click(screen.getByText('完整契约和来源'));
    expect(screen.getByRole('button', { name: '确认纳入硬门禁' })).toBeDisabled();
    const latest = { ...draft({ goal: '确认改动' }), revision: 'c'.repeat(64) };
    rerender(<DraftContractCard {...props} draft={latest} />);
    expect(save()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '取消编辑' }));
    expect(props.onToggleManualEdit).toHaveBeenCalledOnce();
    expect(props.onSaveManualEdit).not.toHaveBeenCalled();
    rerender(<DraftContractCard {...props} draft={latest} manualEditOpen={false} />);
    expect(screen.getByRole('button', { name: '手工编辑' })).toHaveFocus();
    rerender(<DraftContractCard {...props} draft={latest} />);
    expect(screen.getByLabelText('目标')).toHaveValue('确认改动');
    expect(screen.getByLabelText(/必须保留/)).toHaveValue('');
    expect(save()).toBeDisabled();
    await user.type(screen.getByLabelText(/必须保留/), '保留录音');
    await user.click(save());
    expect(props.onSaveManualEdit).toHaveBeenCalledOnce();
    expect(props.onSaveManualEdit).toHaveBeenCalledWith({
      invariants: [
        latest.invariants[0],
        { id: 'INV-2', text: '保留录音', source: 'user', verifier: 'review' },
      ],
    });
    expect(props.onConfirmInvariant).not.toHaveBeenCalled();
  });

  it('retains the original verification method after moving a criterion', async () => {
    const { props, user } = setup();
    const criteria = within(screen.getByTestId('manual-edit-form')).getByLabelText(/验收条件/);
    fireEvent.change(criteria, { target: { value: '切换时停止旧音源\n可以连续播放' } });
    expect(screen.getByLabelText('AC-1 验证方式')).toHaveValue('review');
    await user.click(save());
    expect(props.onSaveManualEdit).toHaveBeenCalledOnce();
    expect(props.onSaveManualEdit).toHaveBeenCalledWith({
      acceptance: ['切换时停止旧音源', '可以连续播放'],
      acceptanceItems: [
        { ...props.draft.acceptanceItems[1], id: 'AC-1' },
        { ...props.draft.acceptanceItems[0], id: 'AC-2' },
      ],
    });
  });

  it('shows the underlying field, source reference and message separately from a model summary', async () => {
    const { props, user, rerender } = setup();
    rerender(
      <DraftContractCard
        {...props}
        manualEditOpen={false}
        draft={{
          ...props.draft,
          summary: [{ field: 'goal', source: 'coordinator', text: '摘要', ref: 'goal[0]' }],
          messages: [{ seq: 1, text: '原始需求', author: 'user', at: 1000 }],
        }}
      />,
    );
    await user.click(screen.getByText('完整契约和来源'));
    await user.click(screen.getByText('逐项核对摘要来源'));
    await user.click(screen.getByText('核对草稿对话原文'));
    expect(screen.getByText('修复播放')).toBeVisible();
    expect(screen.getByText('摘要')).toBeVisible();
    expect(screen.getByText(/goal\[0\]/)).toBeVisible();
    expect(screen.getByText('原始需求')).toBeVisible();
    expect(props.onSaveManualEdit).not.toHaveBeenCalled();
  });

  it('handles projected MCP metadata and shows only the current blocking question', async () => {
    const { props, user, rerender } = setup();
    const current = { id: 'q-1', blocking: true, state: 'open', prompt: '当前要确认的行为' };
    const projection = {
      ...props.draft,
      importedDiscussions: [{ submitter: 'Codex', title: '播放讨论' }],
      decisions: [{ option: '新建播放器', reason: '会丢失进度' }],
      notes: [{ id: 'n', text: '保留现有控件', source: 'imported' }],
      openQuestion: current,
      openQuestions: [current, { ...current, id: 'q-2', prompt: '等待下一次确认' }],
    } as unknown as DraftViewData;
    rerender(<DraftContractCard {...props} manualEditOpen={false} draft={projection} />);
    await user.click(screen.getByText('完整契约和来源'));
    expect(screen.getByTestId('imported-discussion')).toHaveTextContent('Codex · 播放讨论');
    expect(screen.getByText('新建播放器')).toBeVisible();
    expect(screen.getByText(/会丢失进度/)).toBeVisible();
    expect(screen.getByText('当前要确认的行为')).toBeVisible();
    expect(screen.queryByText('等待下一次确认')).not.toBeInTheDocument();
  });
});

it('does not resave normalized whitespace or carry a hidden high-risk preference', async () => {
  const { user, props } = setup();
  await user.type(screen.getByLabelText('目标'), '  ');
  await user.type(screen.getByLabelText(/验收条件/), '{Enter}');
  expect(save()).toBeDisabled();
  await user.click(screen.getByRole('radio', { name: '高风险' }));
  await user.click(screen.getByRole('checkbox', { name: '编写验收测试' }));
  await user.click(screen.getByRole('radio', { name: '标准风险' }));
  expect(save()).toBeDisabled();
  expect(props.onSaveManualEdit).not.toHaveBeenCalled();
});
