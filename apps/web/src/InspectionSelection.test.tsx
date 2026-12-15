import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectionRow, plan, prepared, reported, sources } from './inspection-fixture';
import { httpError, installService, owner, renderApp, type Service } from './test-helpers';
import type { InspectionPlan, InspectionSelectionOptions, InspectionView } from './types';

const picker = '/?project=p&view=inspect';
const active = picker + '&inspectionRun=inspection%3Aone';
const flags = { ...sources, selectionEnabled: true, repairEnabled: true, branches: ['main'] };
const menu: InspectionSelectionOptions = {
  projectId: 'p',
  branch: 'main',
  head: plan.base.commit,
  choices: [
    { path: 'calc.py', version: 'index', digest: 'staged-hint' },
    { path: 'calc.py', version: 'worktree', digest: 'local-hint' },
    { path: 'new.txt', version: 'untracked', digest: 'new-hint' },
    { path: 'unused.txt', version: 'untracked', digest: 'unused-hint' },
  ],
  excluded: [{ kind: 'ignored', reason: 'ignored by repository' }],
};
const selection: InspectionPlan = {
  ...plan,
  kind: 'selection',
  source: { ...plan.base, tree: '5'.repeat(40) },
  files: [...plan.files, { path: 'new.txt', change: 'added', added: 1, removed: 0, binary: false }],
  authors: { status: 'unknown', evidenceRef: null, excludedFamilies: [], excludedIntegrations: [] },
  review: null,
  excluded: menu.excluded,
  selection: {
    head: menu.head,
    entries: [
      { ...menu.choices[1], mode: '100755', contentDigest: 'changed content digest' },
      { ...menu.choices[2], mode: '100644', contentDigest: 'new content digest' },
    ],
  },
};
const preview: InspectionView = {
  ...prepared,
  plan: selection,
  canRepair: false,
  repairReason: 'selection_only',
};
const target = { projectId: 'p', inspectionId: prepared.inspectionId };
function open(href = picker, handlers: Partial<Service['handlers']> = {}) {
  history.replaceState(null, '', href);
  const service = installService({
    identity: () => ({ ...owner, channelClass: 'local' }),
    inspection_sources: () => flags,
    inspection_selection_options: () => menu,
    inspection_prepare: () => ({
      ...target,
      command: 'prepare',
      version: 1,
      operationId: null,
      duplicate: false,
    }),
    inspection_get: () => preview,
    ...handlers,
  });
  renderApp();
  return (name: string) => service.calls.filter((c) => c.method === name).map((c) => c.params);
}
const button = (name: string) => screen.findByRole('button', { name });
async function workspace() {
  fireEvent.click(await screen.findByRole('radio', { name: '工作区选区' }));
}
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

describe('42.6.2 explicit versions in an inspection', () => {
  it('uses only the selected full versions under one HEAD and asks again before running', async () => {
    let current = preview;
    const calls = open(picker, {
      inspection_get: () => current,
      inspection_start: () => {
        current = {
          ...preview,
          state: 'queued',
          version: 2,
          execution: 'pending',
          operationId: 'op',
          canStart: false,
        };
        return { ...target, command: 'start', version: 2, operationId: 'op', duplicate: false };
      },
    });
    await workspace();
    const file = within(await screen.findByRole('group', { name: 'calc.py' }));
    expect(calls('inspection_selection_options')).toEqual([{ projectId: 'p' }]);
    expect(file.getByRole('radio', { name: '不纳入' })).toBeChecked();
    expect(screen.getByText(/ignored by repository/)).toBeVisible();
    expect(await button('预览改动')).toBeDisabled();
    const staged = file.getByRole('radio', { name: '暂存版本' });
    fireEvent.click(staged);
    fireEvent.click(file.getByRole('radio', { name: '工作树版本' }));
    expect(staged).not.toBeChecked();
    const untracked = within(screen.getByRole('group', { name: 'new.txt' })).getByRole('checkbox');
    expect(untracked).not.toBeChecked();
    fireEvent.click(untracked);
    fireEvent.click(await button('预览改动'));
    const start = await button('确认并开始检查');
    expect(calls('inspection_prepare')).toEqual([
      {
        projectId: 'p',
        baseBranch: 'main',
        sourceBranch: 'main',
        idempotencyKey: expect.any(String),
        workspace: { head: menu.head, entries: [menu.choices[1], menu.choices[2]] },
      },
    ]);
    expect(calls('inspection_start')).toEqual([]);
    expect(screen.getByText(selection.source.tree)).toBeVisible();
    expect(screen.getByText('工作树版本 · 100755')).toBeVisible();
    expect(screen.queryByText(/unused\.txt|staged-hint|提交已有失败证据/)).toBeNull();
    fireEvent.click(start);
    expect(await screen.findByText('检查正在排队')).toBeVisible();
    expect(calls('inspection_start')).toEqual([
      {
        ...target,
        version: 1,
        snapshotDigest: preview.snapshotDigest,
        idempotencyKey: expect.any(String),
      },
    ]);
  });

  it('leaves the original branch comparison alone when selection is unavailable', async () => {
    const calls = open(picker, { inspection_sources: () => sources });
    expect(await screen.findByRole('combobox', { name: '来源分支' })).toBeVisible();
    expect(screen.queryByRole('radio', { name: '工作区选区' })).toBeNull();
    expect(calls('inspection_selection_options')).toEqual([]);
  });
  it.each([
    { ...menu, projectId: 'q' },
    { ...menu, branch: 'unlisted' },
    { ...menu, head: '' },
    { ...menu, excluded: undefined },
    { ...menu, choices: [menu.choices[0], menu.choices[0]] },
    { ...menu, choices: [{ ...menu.choices[0], digest: '' }] },
    { ...menu, choices: [{ ...menu.choices[0], path: '../outside' }] },
  ])('rejects an unbound or incomplete menu %#', async (options) => {
    const calls = open(picker, { inspection_selection_options: () => options });
    await workspace();
    expect(await screen.findByText(/无法准备这次检查/)).toBeVisible();
    expect(calls('inspection_prepare')).toEqual([]);
  });

  it('discards old choices on a rejected preview and reopens an empty selection', async () => {
    const calls = open(picker, {
      inspection_prepare: () => {
        throw httpError(409, 'changed');
      },
    });
    await workspace();
    fireEvent.click(await screen.findByRole('radio', { name: '暂存版本' }));
    fireEvent.click(await button('预览改动'));
    fireEvent.click(await button('重新核对'));
    await workspace();
    expect(await screen.findByRole('radio', { name: '暂存版本' })).not.toBeChecked();
    expect(calls('inspection_prepare')).toHaveLength(1);
    expect(calls('inspection_selection_options')).toHaveLength(2);
  });

  it.each([
    undefined,
    { ...selection.selection, head: '9'.repeat(40) },
    {
      ...selection.selection,
      entries: [...selection.selection!.entries, selection.selection!.entries[0]],
    },
    { ...selection.selection, entries: [selection.selection!.entries[0]] },
  ])('does not authorize an incomplete or mismatched manifest %#', async (manifest) => {
    const calls = open(active, {
      inspection_get: () => ({ ...preview, plan: { ...selection, selection: manifest } }),
    });
    expect(await screen.findByText(/检查记录已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认并开始检查' })).toBeNull();
    expect(calls('inspection_start')).toEqual([]);
  });

  it('shows deletion, both rename endpoints and missing binary coverage without adding files', async () => {
    const entries = [
      { ...menu.choices[1], previousPath: 'before.py', mode: '100644', contentDigest: 'abc' },
      { path: 'gone.txt', version: 'index', mode: null, contentDigest: null, digest: 'deleted' },
    ];
    open(active, {
      inspection_get: () => ({
        ...preview,
        plan: {
          ...selection,
          selection: { head: menu.head, entries },
          files: [
            { ...plan.files[0], change: 'renamed', previousPath: 'before.py', binary: true },
            { path: 'gone.txt', change: 'deleted', binary: false, added: 0, removed: 1 },
          ],
        },
      }),
    });
    expect(await screen.findByText('暂存版本 · 删除')).toBeVisible();
    expect(screen.getByRole('list', { name: '变更文件' })).toHaveTextContent('before.py → calc.py');
    expect(document.body).toHaveTextContent('二进制文件，检查覆盖受限');
  });

  it('allows an explicit rename deletion after its destination, independent of manifest order', async () => {
    open(active, {
      inspection_get: () => ({
        ...preview,
        plan: {
          ...selection,
          selection: {
            head: menu.head,
            entries: [
              { ...selection.selection!.entries[0], previousPath: 'old.py' },
              {
                path: 'old.py',
                version: 'index',
                mode: null,
                contentDigest: null,
                digest: 'deleted',
              },
            ],
          },
          files: [{ ...plan.files[0], change: 'renamed', previousPath: 'old.py' }],
        },
      }),
    });
    expect(await button('确认并开始检查')).toBeEnabled();
    expect(screen.getByRole('list', { name: '变更文件' })).toHaveTextContent('old.py → calc.py');
  });

  it.each(['current', 'changed', 'unknown'])(
    'keeps a %s selection read-only even with a spurious repair flag',
    async (freshness) => {
      const calls = open(inspectionRow.path, {
        inspection_get: () => ({
          ...reported,
          freshness,
          plan: selection,
          canRepair: true,
          repairReason: null,
          report: {
            ...reported.report,
            conclusion: 'findings',
            checks: [{ id: 'test', outcome: 'failed', reason: 'check_failed', evidenceRef: null }],
          },
        }),
      });
      await screen.findByText('只读报告没有合并权限');
      if (freshness !== 'current') expect(screen.getByText(/原工作区选区/)).toBeVisible();
      fireEvent.click(screen.getByText('查看所选改动与证据'));
      expect(screen.getByText(selection.source.tree)).toBeVisible();
      expect(screen.queryByRole('button', { name: '帮我修好' })).toBeNull();
      fireEvent.click(await button('重新选择改动'));
      await workspace();
      await waitFor(() => expect(screen.getByRole('radio', { name: '不纳入' })).toBeChecked());
      expect(calls('inspection_get')).toEqual([
        { ...target, reportVersion: reported.reportVersion },
      ]);
      for (const method of [
        'inspection_start',
        'inspection_prepare',
        'today_view_set',
        'inspection_repair_draft',
      ])
        expect(calls(method)).toEqual([]);
    },
  );
});
