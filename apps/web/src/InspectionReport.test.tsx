import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InspectionReport } from './components/InspectionReport';
import { plan, report, reported } from './inspection-fixture';
import type { InspectionView } from './types';

function open(overrides: Partial<InspectionView> = {}) {
  const onReselect = vi.fn();
  const read = vi.fn();
  render(
    <InspectionReport
      view={{ ...reported, ...overrides }}
      onReselect={onReselect}
      readControl={
        <button type="button" onClick={read}>
          标为已阅
        </button>
      }
    />,
  );
  return { read, onReselect, user: userEvent.setup() };
}

describe('42.6.1 fixed-commit read-only report', () => {
  it('explains a skipped offline check once and keeps the full definition in evidence', async () => {
    const label = 'test · test · ' + 'd'.repeat(64);
    const { user } = open({
      plan: { ...plan, checks: [{ id: 'test', label }] },
      report: {
        ...report,
        conclusion: 'limited',
        checks: [
          { id: 'test', outcome: 'not_run', evidenceRef: null, reason: 'sandbox_unavailable' },
        ],
        limitations: ['test · sandbox_unavailable'],
      },
    });
    expect(screen.getByText('test · test')).toBeVisible();
    expect(screen.getByText(/未运行 · 无法确认离线隔离/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/sandbox_unavailable|独立审查通过/);
    await user.click(screen.getByText('查看所选改动与证据'));
    expect(screen.getByText(label)).toBeVisible();
  });

  it('keeps a clean result read-only, with the exact commits and evidence behind the summary', async () => {
    const { read, onReselect, user } = open();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('本次检查未发现问题');
    expect(screen.getAllByText('只读检查')[0]).toBeVisible();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '概览',
      '执行记录',
      '证据',
      '任务信息',
    ]);
    expect(screen.getByText('只读报告没有合并权限')).toBeVisible();
    expect(screen.getByText(/独立审查通过/)).toBeVisible();
    expect(screen.getByText('Unit tests')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: '标为已阅' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '重新选择改动' })).toBeEnabled();
    await user.click(screen.getByRole('tab', { name: '执行记录' }));
    expect(screen.getByText('检查报告已更新', { selector: 'span' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: '任务信息' }));
    expect(screen.getByText('检查来源')).toBeVisible();
    expect(document.body).not.toHaveTextContent(/签收|入队|推送|帮我修好|DONE/);
    await user.click(screen.getByText('查看所选改动与证据'));
    expect(screen.getByRole('list', { name: '变更文件' })).toHaveTextContent('calc.py');
    for (const text of [
      plan.base.commit,
      plan.source.commit,
      report.snapshotDigest,
      report.reportVersion,
      'synthetic:author',
      'synthetic:test',
      'synthetic:review',
      'synthetic:report',
    ]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    expect(read).not.toHaveBeenCalled();
    expect(onReselect).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '标为已阅' }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(onReselect).not.toHaveBeenCalled();
  });

  it.each(['changed', 'unknown'] as const)(
    'retains only the original evidence and allows reselection when freshness is %s',
    async (freshness) => {
      const { onReselect, read, user } = open({
        freshness,
        report: {
          ...report,
          conclusion: 'findings',
          checks: [{ ...report.checks[0], outcome: 'failed', reason: 'Unexpected return value' }],
          findings: [
            {
              path: 'calc.py',
              line: 17,
              summary: 'Incorrect sign',
              reproduction: 'Multiply two negative values',
            },
          ],
        },
      });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
        freshness === 'changed' ? '来源已有新改动' : '来源状态未知',
      );
      expect(screen.getByRole('status')).toHaveTextContent('仅供历史参考');
      expect(screen.getByText(/原报告 · 发现 1 个问题/)).toBeVisible();
      expect(screen.getByText(/未通过.*Unexpected return value/)).toBeVisible();
      expect(screen.getByText('calc.py · 17')).toBeVisible();
      expect(screen.getByText('Multiply two negative values')).toBeVisible();
      expect(onReselect).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: '重新选择改动' }));
      expect(onReselect).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'author unknown',
      { plan: { ...plan, authors: { ...plan.authors, status: 'unknown' } } },
      '作者证据不足',
    ],
    [
      'author proof absent',
      { plan: { ...plan, authors: { ...plan.authors, evidenceRef: null } } },
      '作者证据不足',
    ],
    [
      'same family',
      { report: { ...report, review: { ...report.review, independence: 'same_family' } } },
      '审查不独立',
    ],
    [
      'review evidence absent',
      { report: { ...report, review: { ...report.review, evidenceRef: null } } },
      '无法证明审查独立性',
    ],
    [
      'review unavailable',
      {
        plan: { ...plan, review: null },
        report: {
          ...report,
          conclusion: 'limited',
          review: {
            ...report.review,
            outcome: 'not_run',
            independence: 'unknown',
            evidenceRef: null,
            reason: 'No reviewer available',
          },
        },
      },
      '未运行 · No reviewer available',
    ],
    ['check absent', { report: { ...report, checks: [] } }, '缺少检查记录'],
    [
      'check proof absent',
      { report: { ...report, checks: [{ ...report.checks[0], evidenceRef: null }] } },
      '缺少检查证据',
    ],
    [
      'check skipped',
      {
        report: {
          ...report,
          checks: [
            {
              ...report.checks[0],
              outcome: 'not_run',
              evidenceRef: null,
              reason: 'Offline dependency missing',
            },
          ],
        },
      },
      '未运行 · Offline dependency missing',
    ],
    ['binary', { plan: { ...plan, files: [{ ...plan.files[0], binary: true }] } }, '二进制文件'],
    [
      'server limit',
      {
        report: { ...report, conclusion: 'limited', limitations: ['Device coverage unavailable'] },
      },
      'Device coverage unavailable',
    ],
  ] satisfies [string, Partial<InspectionView>, string][])(
    'does not claim an independent pass for %s',
    (_, changes, expected) => {
      open(changes);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('检查结果受限');
      expect(document.body).toHaveTextContent(expected);
      expect(document.body).not.toHaveTextContent(/独立审查通过|本次检查未发现问题/);
    },
  );

  it.each([
    { clearedAt: 30 },
    { reportVersion: 'changed' },
    { snapshotDigest: 'changed' },
    { inspectionId: 'inspection:other' },
    { projectId: 'q' },
  ] satisfies Partial<InspectionView>[])(
    'withholds old details and read controls for %j',
    (changes) => {
      open(changes);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
        changes.clearedAt ? '证据已清理' : '无法核对原报告',
      );
      expect(document.body).not.toHaveTextContent(
        /Unit tests|calc.py|synthetic:|标为已阅|独立审查通过/,
      );
      expect(screen.getByRole('button', { name: '重新选择改动' })).toBeEnabled();
    },
  );
});
