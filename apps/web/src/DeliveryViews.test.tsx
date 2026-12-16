// Covers Tasks 29.4 (ReportView), 29.5 (MergeQueueView), and 37.4 (v0.8 incremental fields).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MergeQueueView, type MergeQueueData } from './components/MergeQueueView';
import {
  ReportView,
  type ReportEvidenceCategory,
  type TaskReportData,
} from './components/ReportView';
import { installService, project } from './test-helpers';
import { reportFixture } from './report-fixture';

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const sampleTrailers = {
  taskId: 't-101',
  policyHash: 'sha256:abcdef1234567890',
  gatesPassed: ['GATE_1_BOUNDARY', 'GATE_2_SEMANTIC', 'GATE_3_SANDBOX_TEST'],
  reviewedBy: 'claude (L3)',
  treeHash: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  evidenceDigest: 'sha256:9988776655443322',
};

const baseReport = (patch: Partial<TaskReportData> = {}): TaskReportData => ({
  taskId: 't-101',
  title: '修复登录超时后不跳转',
  specVersion: 1,
  candidateId: 'c-81b2',
  l0: '可以合并：检查 12/12 通过，独立审查通过',
  l1Tags: [
    { id: 'checks', label: '检查', value: '12/12', tone: 'ok', targetCategory: 'checks' },
    { id: 'review', label: '独立审查', value: '通过', tone: 'ok', targetCategory: 'review' },
    { id: 'diff', label: '改动', value: '3 个文件', tone: 'neutral', targetCategory: 'diff' },
  ],
  deviations: [],
  expandedByDefault: false,
  coordinatorSummary: '修复了会话超时后回跳路径丢失的问题，数字以事实为准。',
  l2Phases: [
    { phase: '整理', actor: '协调者', duration: '1 分钟', summary: '契约 v1 已授权' },
    { phase: '开发', actor: 'Codex', duration: '6 分钟', summary: '候选 c-81b2' },
    { phase: '审查', actor: 'Claude Code', duration: '3 分钟', summary: '通过' },
    { phase: '门禁', actor: '系统', duration: '<1 分钟', summary: '通过' },
  ],
  durationLabel: '10 分钟',
  usageLabel: '28k tokens',
  canEnqueue: true,
  canRework: false,
  reportVersion: 'r1',
  commitMessage: 'fix(auth): return to previous page after timeout\n\nPreserve returnTo query.',
  commitTargetBranch: 'main',
  commitRemote: 'origin',
  autoPush: true,
  ...patch,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ReportView (Tasks 29.4 & 37.4)', () => {
  it('opens a sampled completion, shows stream gaps and records the human audit', async () => {
    let reason = '';
    const audit = { kind: 'sample', ref: 't-101', label: '', candidateId: 'c-81b2' };
    const service = installService({
      tasks_get: () => ({ task: { id: 't-101', projectId: 'p', status: 'DONE', specVersion: 1 } }),
      merge_queue_list: () => ({
        queue: [],
        merged: [{ id: 'merge-1', taskId: 't-101', state: 'merged', pushStatus: 'pushed' }],
      }),
      task_report_get: () =>
        baseReport({
          assurance: {
            specVersion: 1,
            candidateId: 'c-81b2',
            acceptance: [],
            checkLimits: [],
            waivers: [],
            waiverHistoryIncomplete: false,
            escapedDefects: { affected: 0, merged: 1, rate: 0 },
            baselineInventoryKnown: true,
            acceptedBaselines: [
              {
                check: 'suite',
                version: 2,
                accepted: ['legacy'],
                observed: ['legacy'],
                runId: 'receipt-7',
              },
            ],
            executionPlatforms: [
              {
                os: 'darwin',
                arch: 'arm64',
                release: '24.6.0',
                runner: 'seatbelt',
                check: 'suite',
                runId: 'receipt-7',
              },
            ],
          },
        }),
      delivery_quality_get: () => ({
        targets: [
          {
            kind: 'escape_path',
            ref: '["merge-1","calc.py"]',
            candidateId: 'candidate-1',
            label: 'calc.py',
            escapeEvidence: 'merge-sha · ci_failure/19',
            decision: { outcome: 'causal', reason: 'negative cartons regressed', actor: 'owner' },
          },
          {
            kind: 'gate',
            ref: 'bound',
            candidateId: 'c-81b2',
            gateLevel: 'GATE_1_BOUNDARY',
            gateStatus: 'PASS',
            gatePassed: true,
            label: 'gate1.scope_boundary',
          },
          {
            kind: 'gate',
            ref: 'old',
            candidateId: 'old-candidate',
            gateLevel: 'GATE_1_BOUNDARY',
            gateStatus: 'FAIL',
            label: 'gate1.secrets',
          },
          {
            kind: 'gate',
            ref: 'expired',
            candidateId: 'c-81b2',
            gateLevel: 'GATE_2_SEMANTIC',
            invalidated: true,
            gateStatus: 'PASS',
            label: 'gate2.semantic',
          },
          {
            ...audit,
            ...(reason ? { decision: { outcome: 'defect', reason, actor: 'owner' } } : {}),
          },
        ],
        waiverUsage: { used: 1, assessedDone: 4, unknownDone: 1 },
        falseBlockRate: { hits: 0, total: 0, rate: null },
        reviewMissRate: { hits: 1, total: 2, rate: 0.5 },
        interventions: { perDoneTask: 1 },
        greenSampling: {
          percent: 10,
          eligible: 12,
          selected: 1,
          completed: reason ? 1 : 0,
          pending: reason ? 0 : 1,
          findings: reason ? 1 : 0,
        },
        stream: { status: 'gap', highest: 3, contiguous: 1, pendingAttribution: 2, stale: false },
      }),
      delivery_audit: (a) => {
        reason = String(a.reason);
        return {};
      },
    });
    renderWithQuery(<ReportView canWrite taskId="t-101" project={project} />);
    const area = await screen.findByRole('region', { name: '交付保证度声明' });
    expect(area).toHaveTextContent('legacy');
    expect(area).toHaveTextContent('darwin 24.6.0 / arm64');
    const form = await within(area).findByRole('region', { name: '交付质量与复核' });
    const cause = within(form).getByText('复核逃逸缺陷致因路径 · calc.py').closest('details')!;
    expect(cause).toHaveAttribute('open');
    expect(within(cause).getByText(/negative cartons regressed/)).toBeVisible();
    expect(within(cause).getByText('merge-sha · ci_failure/19')).toBeVisible();
    const history = screen.getByTestId('project-history');
    expect(area).not.toContainElement(history);
    expect(history).not.toHaveAttribute('open');
    await userEvent.setup().click(within(history).getByText('项目历史'));
    expect(history).toHaveTextContent('缺少第 2 号，源端已到 3');
    expect(history).toHaveTextContent('1/4 (25.0%)');
    expect(history).toHaveTextContent('无样本');
    const sample = within(form).getByText('全绿抽检 · 人工深审').closest('details')!;
    expect(sample).toHaveAttribute('open');
    const save = within(sample).getByRole('button', { name: '确认该范围存在缺陷' });
    expect(save).toBeDisabled();
    const user = userEvent.setup();
    await user.type(within(sample).getByLabelText('独立复核的证据和理由'), '边界用例未被覆盖');
    await user.click(save);
    await waitFor(() => expect(form).toHaveTextContent('owner · 发现缺陷 · 边界用例未被覆盖'));
    const audits = screen.getByTestId('receipt-audits');
    expect(audits).not.toHaveAttribute('open');
    await user.click(within(audits).getByText('复核检查与审查结论'));
    const current = within(audits).getByText('边界与防作弊');
    await user.click(current);
    const currentGroup = current.closest('details')!;
    expect(currentGroup).toHaveAttribute('open');
    expect(currentGroup).toHaveTextContent('改动范围');
    expect(currentGroup).not.toHaveTextContent('密钥泄漏');
    const prior = within(audits).getByText('往期或已失效的记录').closest('details')!;
    expect(prior).toHaveTextContent('密钥泄漏');
    expect(prior).toHaveTextContent('行为一致性');
    expect(prior).not.toHaveAttribute('open');
    expect(service.calls.filter((c) => c.method === 'delivery_audit')).toHaveLength(1);
  });
  it('collapses L1 as "未记录偏差" when zero deviations and expands on click', async () => {
    installService();
    const user = userEvent.setup();
    renderWithQuery(<ReportView canWrite taskId="t-101" project={project} report={baseReport()} />);

    expect(screen.getByTestId('report-l0')).toHaveTextContent(
      '可以合并：检查 12/12 通过，独立审查通过',
    );
    const collapsed = screen.getByTestId('report-l1-collapsed');
    expect(collapsed).toHaveTextContent('未记录偏差');
    expect(screen.queryByTestId('report-l1-expanded')).not.toBeInTheDocument();

    await user.click(collapsed);
    expect(screen.getByTestId('report-l1-expanded')).toBeInTheDocument();
    expect(screen.getByTestId('report-coordinator-summary')).toHaveTextContent('摘要');
  });

  it('shows execution, review-only ACs, exclusions, applied waivers and the observed rate on opening a DONE report', async () => {
    installService();
    const report = baseReport({
      ...reportFixture(),
      deviations: ['遗漏一项检查'],
      enqueueDisabledReason: '先核对候选版本',
      assurance: {
        candidateId: 'c-81b2',
        specVersion: 1,
        acceptance: [
          {
            id: 'AC-1',
            text: '加零',
            basis: 'execution',
            sourceRef: 'check:1',
            pair: {
              acId: 'AC-1',
              tag: 'zero',
              title: 'zero',
              baseRunId: 'base-run',
              candidateRunId: 'candidate-run',
              oracleHash: 'oracle',
              environmentHash: 'env',
              outcome: 'baseline_green',
            },
          },
          { id: 'AC-2', text: '乘法', basis: 'review', sourceRef: 'review:2' },
        ],
        changeTrace: [
          {
            hunk: 'frozen-hunk',
            file: 'settings.py',
            line: 4,
            target: 'M-1',
            reason: '重命名局部计数器',
          },
        ],
        checkLimits: [
          { id: 'test:live', reason: '需联网' },
          { id: 'blind_checks', reason: '契约未绑定盲测' },
        ],
        waivers: [{ id: 'w1', ruleId: 'protected', file: 'calc.py', reason: '授权改动' }],
        waiverHistoryIncomplete: false,
        escapedDefects: { affected: 1, merged: 4, rate: 0.25 },
      },
    });
    renderWithQuery(<ReportView canWrite taskId="t-101" project={project} report={report} />);
    const declaration = screen.getByRole('region', { name: '交付保证度声明' });
    const enqueue = screen.getByRole('button', { name: '加入合并队列' });
    expect(enqueue).toBeDisabled();
    const order = [
      screen.getByRole('heading', { level: 1, name: report.title }),
      screen.getByTestId('report-l0'),
      screen.getByText('先核对候选版本'),
      enqueue,
      screen.getByTestId('decision-summary'),
      screen.getByTestId('report-deviations'),
      declaration,
      within(declaration).getByText(/盲测 · 契约未绑定盲测/),
      screen.getByTestId('project-history'),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    const limits = within(declaration).getByText('检查范围与限制');
    expect(limits.closest('details')).not.toHaveAttribute('open');
    await userEvent.setup().click(limits);
    const identifier = within(declaration).getByText('blind_checks');
    expect(identifier).not.toBeVisible();
    expect(within(declaration).getByText('test:live')).toBeVisible();
    await userEvent.setup().click(within(declaration).getByText('查看检查标识'));
    expect(identifier).toBeVisible();
    expect(declaration).toHaveTextContent('基线与候选同绿（兼容性）');
    expect(declaration).toHaveTextContent('base-run → candidate-run');
    for (const text of [
      'settings.py:4',
      'M-1',
      '重命名局部计数器',
      '有执行证据',
      '仅审查确认',
      'check:1',
      'test:live',
      '需联网',
      '授权改动',
      'w1',
    ])
      expect(declaration).toHaveTextContent(text);
    expect(screen.getByTestId('project-history')).toHaveTextContent('1/4');
    expect(screen.getByTestId('project-history')).toHaveTextContent('25.0%');
  });

  it('keeps candidate outcomes separate and maps behavior only to its own attributed lines', async () => {
    installService();
    const report = baseReport({
      reviewerIndependence: 'L2',
      checkResults: [
        { id: 'unit', status: 'pass', sourceRef: 'check:1' },
        { id: 'lint', status: 'fail', sourceRef: 'check:2' },
        { id: 'legacy', status: 'baseline', sourceRef: 'check:3' },
        { id: 'purged', status: 'unknown', sourceRef: null },
      ],
      assurance: {
        specVersion: 1,
        candidateId: 'c-81b2',
        checkLimits: [],
        waivers: [],
        waiverHistoryIncomplete: false,
        escapedDefects: { affected: 0, merged: 0, rate: null },
        acceptance: [
          { id: 'AC-1', text: '保留回跳路径', basis: 'review', sourceRef: 'review:1' },
          { id: 'AC-2', text: '拒绝外部地址', basis: 'unknown', sourceRef: null },
          { id: 'AC-3', text: '会话失效后要求登录', basis: 'execution', sourceRef: 'check:1' },
        ],
        changeTrace: [
          { hunk: 'a', target: 'AC-1', file: 'src/router.ts', line: 8, reason: '保存本地路径' },
          { hunk: 'b', target: 'AC-1', file: 'src/login.ts', line: 27, reason: '恢复路径' },
          { hunk: 'c', target: 'AC-3', file: 'src/session.ts', line: 4, reason: '校验登录状态' },
        ],
      },
    });
    renderWithQuery(<ReportView project={project} taskId="t-101" report={report} />);
    const results = screen.getByTestId('report-overview');
    expect(within(results).getAllByText('缺少证据')).toHaveLength(3);
    const acceptance = within(results).getByTestId('report-results');
    expect(acceptance.querySelector('summary')).toHaveTextContent('拒绝外部地址');
    expect(acceptance.querySelector('summary')).toHaveTextContent('AC-2');
    expect(acceptance.querySelector('summary')).toHaveTextContent('缺少依据');
    for (const text of [
      '通过 1',
      '未通过 1 · lint',
      '已接受的失败 1 · legacy',
      '缺少回执 1 · purged',
    ])
      expect(results).toHaveTextContent(text);
    await userEvent.setup().click(screen.getByRole('tab', { name: '证据' }));
    const focus = screen.getByTestId('report-review-focus');
    await userEvent.setup().click(within(focus).getByText('人工审查重点'));
    expect(focus).toHaveTextContent('未证实模型族不同');
    const rows = within(focus).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('拒绝外部地址');
    expect(rows[0]).toHaveTextContent('未定位到文件');
    expect(rows[0]).not.toHaveTextContent('src/');
    expect(rows[1]).toHaveTextContent('保留回跳路径');
    expect(rows[1]).toHaveTextContent('src/router.ts:8');
    expect(rows[1]).toHaveTextContent('src/login.ts:27');
    expect(rows[1]).not.toHaveTextContent('src/session.ts:4');
    expect(rows[2]).toHaveTextContent('src/session.ts:4');
    const proof = within(screen.getByRole('region', { name: '交付保证度声明' })).getByText(
      /恢复路径/,
    );
    expect(proof).not.toBeVisible();
    await userEvent.setup().click(within(proof.closest('details')!).getByText('查看依据'));
    expect(proof).toBeVisible();
    expect(proof).toHaveTextContent('src/login.ts:27');
    expect(screen.getByTestId('report-l3')).not.toHaveAttribute('open');
  });

  it('separates three current gate outcomes and drills into only the selected evidence', async () => {
    installService();
    const report = baseReport({
      gates: [
        {
          gateLevel: 'GATE_1_BOUNDARY',
          status: 'WAIVED',
          rules: [
            {
              ruleId: 'gate1.protected_paths',
              sourceRef: 'gate-check:g1',
              status: 'WAIVED',
              flaky: false,
              locations: [{ file: 'src/auth.ts', line: 9 }],
            },
          ],
        },
        {
          gateLevel: 'GATE_2_SEMANTIC',
          status: 'FAIL',
          rules: [
            {
              ruleId: 'gate2.semantic',
              sourceRef: 'gate-check:g2',
              status: 'FAIL',
              flaky: false,
              locations: [{ file: 'src/auth.ts', line: 15 }],
            },
          ],
        },
        { gateLevel: 'GATE_3_SANDBOX_TEST', status: 'MISSING', rules: [] },
      ],
    });
    renderWithQuery(<ReportView project={project} taskId="t-101" report={report} />);
    const rows = screen
      .getByRole('group', { name: '三道门禁' })
      .querySelectorAll<HTMLDetailsElement>(':scope > details');
    expect(rows.length).toBe(3);
    expect(rows[0]).toHaveTextContent(/边界与防作弊.*有豁免/);
    expect(rows[1]).toHaveTextContent(/语义与契约.*未通过/);
    expect(rows[2]).toHaveTextContent(/沙箱测试.*缺少证据/);
    expect(rows[1]).toHaveTextContent('src/auth.ts:15');
    const user = userEvent.setup();
    // Chromium covers native Enter/Space activation. jsdom only toggles details on click.
    const trigger = rows[1].querySelector('summary')!;
    await user.click(trigger);
    expect(rows[1]).toHaveAttribute('open');
    expect(rows[0]).not.toHaveAttribute('open');
    const rule = within(rows[1]).getByText('行为一致性');
    expect(rule).toBeVisible();
    expect(within(rows[1]).getByText('src/auth.ts:15')).toBeVisible();
    const receipt = within(rows[1]).getByText('gate-check:g2');
    expect(receipt).not.toBeVisible();
    await user.click(rule);
    expect(receipt).toBeVisible();
    expect(within(rows[0]).getByText('gate-check:g1')).not.toBeVisible();
    await user.click(trigger);
    expect(rows[1]).not.toHaveAttribute('open');
    await user.click(screen.getByRole('tab', { name: '证据' }));
    expect(screen.getByTestId('report-review-focus')).toHaveTextContent('src/auth.ts:15');
    expect(screen.getByTestId('report-l3')).not.toHaveAttribute('open');
  });

  it('auto-expands L1 with deviation styling when deviations, waivers, or WARN/flaky exist', () => {
    installService();
    const report = baseReport({
      l1Tags: [
        { id: 'checks', label: '检查', value: '12/12', tone: 'ok' },
        { id: 'repair', label: '偏差 · 修复', value: '1 轮', tone: 'warn', deviation: true },
      ],
      deviations: ['修复 1 轮：审查发现 F-1 跳回丢查询参数'],
      expandedByDefault: true,
      reviewerIndependence: 'L3',
      minReviewerIndependence: 'L2',
      acceptanceTraceability: {
        total: 2,
        covered: 2,
        items: [
          {
            id: 'AC-1',
            text: '超时后跳转登录页',
            verifyKind: 'acceptance_test',
            status: 'pass',
          },
          { id: 'AC-2', text: '重新登录后回跳', verifyKind: 'command', status: 'pass' },
        ],
      },
      waivers: [
        {
          id: 'w-1',
          ruleId: 'protected_path',
          file: 'src/auth/policy.ts',
          hunkHash: 'abcdef123456',
          reason: '需要新增回跳白名单校验',
        },
      ],
      gateWarnings: [
        {
          ruleId: 'unit-auth',
          kind: 'flaky',
          summary: '首次超时，重跑通过',
          rerunOutcomes: ['FAIL', 'PASS'],
        },
        {
          ruleId: 'mock-in-src',
          kind: 'WARN',
          summary: '发现测试替身 helper',
        },
      ],
      redlines: [
        {
          id: 'no_scope_creep',
          verdict: 'pass',
          evidence: '仅修改认证目录内 3 个文件',
          file: 'src/auth/redirect.ts',
          line: 42,
        },
        {
          id: 'no_hardcoding_or_fake',
          verdict: 'pass',
          evidence: '无硬编码返回值',
          file: 'src/auth/session.ts',
          line: 18,
        },
        {
          id: 'minimal_diff',
          verdict: 'pass',
          evidence: '变更精简',
          file: 'src/auth/redirect.ts',
          line: 55,
        },
        {
          id: 'resource_and_concurrency_safety',
          verdict: 'fail',
          evidence: '并发刷新可能触发竞态',
          file: 'src/auth/session.ts',
          line: 88,
        },
      ],
      trailers: sampleTrailers,
      hookModifiedFiles: ['src/auth/redirect.ts', 'src/auth/session.ts'],
    });

    renderWithQuery(<ReportView canWrite taskId="t-101" project={project} report={report} />);

    // Auto-expanded L1 + deviation styling
    const l1 = screen.getByTestId('report-l1-expanded');
    expect(l1).toBeInTheDocument();
    expect(l1.querySelector('[data-deviation="true"]')).toBeInTheDocument();
    expect(screen.getByTestId('report-deviations')).toHaveTextContent('修复 1 轮');

    fireEvent.click(screen.getByRole('tab', { name: '证据' }));
    // Hook-modified files
    expect(screen.getByTestId('report-hook-files')).toHaveTextContent('src/auth/redirect.ts');

    // v0.8 Traceability matrix coverage
    expect(screen.getByTestId('report-traceability')).toHaveTextContent('覆盖率 2/2（100%）');

    // v0.8 Reviewer independence L3
    expect(screen.getByTestId('report-independence-badge')).toHaveTextContent('L3 · 异构模型族');

    // v0.8 Waivers & WARN/flaky
    const waiversBox = screen.getByTestId('report-waivers-warnings');
    expect(waiversBox).toHaveTextContent('豁免');
    expect(waiversBox).toHaveTextContent('重跑有波动');
    expect(waiversBox).toHaveTextContent('有警告');

    // v0.8 Review 4 redlines with file:line
    const redlines = screen.getByTestId('report-redlines');
    expect(redlines).toHaveTextContent('src/auth/redirect.ts:42');
    expect(redlines).toHaveTextContent('src/auth/session.ts:88');
    expect(redlines).toHaveTextContent('不通过');

    // v0.8 6-trailer preview
    const trailers = screen.getByTestId('report-trailers');
    expect(trailers).toHaveTextContent('Baton-Task: t-101');
    expect(trailers).toHaveTextContent('Baton-Policy-Hash: sha256:abcdef1234567890');
    expect(trailers).toHaveTextContent('Baton-Gates-Passed: GATE_1_BOUNDARY');
    expect(trailers).toHaveTextContent('Baton-Reviewed-By: claude (L3)');
    expect(trailers).toHaveTextContent('Baton-Tree-Hash: 4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect(trailers).toHaveTextContent('Baton-Evidence-Digest: sha256:9988776655443322');
  });

  it('lazy-loads L3 only on expand and supports per-category error + retry', async () => {
    installService();
    let eventsAttempts = 0;
    const loader = vi.fn(async (_taskId: string, cat: ReportEvidenceCategory) => {
      if (cat === 'events') {
        eventsAttempts += 1;
        if (eventsAttempts === 1) throw new Error('事件流读取超时');
        return '22:14:02 gate.passed c-81b2';
      }
      return `content-for-${cat}`;
    });

    const user = userEvent.setup();
    renderWithQuery(
      <ReportView
        canWrite
        taskId="t-101"
        project={project}
        report={baseReport()}
        onLoadEvidence={loader}
      />,
    );

    // Not loaded on initial mount
    expect(loader).not.toHaveBeenCalled();

    // Clicking "查看证据" opens L3 and loads 'diff'
    await user.click(screen.getByRole('button', { name: '查看证据' }));
    await waitFor(() => expect(loader).toHaveBeenCalledWith('t-101', 'diff'));
    expect(await screen.findByText('content-for-diff')).toBeInTheDocument();

    // Switch to 'events' -> first call fails -> shows reason + retry button
    await user.click(screen.getByRole('tab', { name: '事件' }));
    const errBox = await screen.findByTestId('report-l3-error');
    expect(errBox).toHaveTextContent('事件流读取超时');

    // Retry 'events' -> succeeds
    await user.click(within(errBox).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('22:14:02 gate.passed c-81b2')).toBeInTheDocument();

    // Switching back to 'diff' uses cache (still 1 call for diff)
    await user.click(screen.getByRole('tab', { name: '差异' }));
    expect(screen.getByText('content-for-diff')).toBeInTheDocument();
    expect(loader.mock.calls.filter(([, c]) => c === 'diff')).toHaveLength(1);

    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: '事件', selected: true })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: '事件' })).toHaveTextContent('gate.passed');
    expect(eventsAttempts).toBe(2);
  });

  it('only labels a candidate ready when explicit permission is present', () => {
    installService();
    const report = baseReport({
      ...reportFixture(),
      l0Parts: { result: '已完成', evidence: '检查 1/1', action: '核对候选' },
    });
    renderWithQuery(<ReportView canWrite taskId="t-101" project={project} report={report} />);
    expect(screen.getByTestId('report-l0')).toHaveTextContent('已完成，尚未合并');
    expect(screen.getByRole('button', { name: '加入合并队列' })).toBeEnabled();
  });

  it('edits commit message inline and submits merge_enqueue', async () => {
    const service = installService({
      merge_enqueue: () => ({ id: 'me-1', state: 'queued' }),
      task_report_get: () =>
        baseReport({
          ...reportFixture(
            { reportVersion: 'r2' },
            {
              disposition: {
                accepted: null,
                enqueued: { entryId: 'me-1', state: 'queued', at: 1 },
                returned: null,
                delivery: null,
              },
            },
          ),
          canEnqueue: false,
          canRework: false,
        }),
    });
    const user = userEvent.setup();
    renderWithQuery(
      <ReportView
        canWrite
        taskId="t-101"
        project={project}
        report={baseReport({ ...reportFixture(), canRework: false })}
      />,
    );

    expect(screen.getByRole('button', { name: '退回修复' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '加入合并队列' }));
    expect(screen.getByText('确认交付目标')).toBeVisible();
    expect(service.calls.some((c) => c.method === 'merge_enqueue')).toBe(false);
    await user.click(screen.getByRole('button', { name: '查看/编辑提交说明' }));
    const textarea = screen.getByLabelText('提交说明');
    await user.clear(textarea);
    await user.type(textarea, 'fix(auth): keep redirect query after relogin');

    expect(service.calls.some((c) => c.method === 'merge_enqueue')).toBe(false);
    await user.click(screen.getByRole('button', { name: '确认入队' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual(
        expect.objectContaining({
          method: 'merge_enqueue',
          params: expect.objectContaining({
            projectId: 'p',
            taskId: 't-101',
            candidateId: 'c-81b2',
            specVersion: 1,
            reportVersion: 'r1',
            resultVersion: 'result-1',
            idempotencyKey: expect.stringMatching(/^merge_enqueue-/),
            commitMessage: 'fix(auth): keep redirect query after relogin',
          }),
        }),
      ),
    );
    expect(await screen.findByTestId('report-enqueued-banner')).toBeInTheDocument();
  });

  it('shows squash commit hash, signing/push status, reverted link, and purged evidence notice', async () => {
    installService();
    const onOpenTask = vi.fn();
    const loader = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(
      <ReportView
        taskId="t-101"
        project={project}
        report={baseReport({
          canEnqueue: false,
          squashCommitHash: '5d71c0b',
          signingStatus: 'signed',
          pushStatus: 'pushed',
          reverted: true,
          revertedByTaskId: 't-revert-9',
          revertCommitHash: '9a8b7c6',
          evidencePurged: true,
          evidencePurgedAt: '2026-12-01',
        })}
        onOpenTask={onOpenTask}
        onLoadEvidence={loader}
      />,
    );

    await user.click(screen.getByRole('tab', { name: '证据' }));
    const meta = screen.getByTestId('report-delivery-meta');
    expect(meta).toHaveTextContent('5d71c0b');
    expect(meta).toHaveTextContent('已签名');
    expect(meta).toHaveTextContent('已推送到 origin/main');

    expect(screen.getByTestId('report-reverted-badge')).toHaveTextContent('已撤销');
    const revertBanner = screen.getByTestId('report-revert-banner');
    expect(revertBanner).toHaveTextContent('9a8b7c6');
    await user.click(within(revertBanner).getByRole('button', { name: /查看撤销任务 t-revert-9/ }));
    expect(onOpenTask).toHaveBeenCalledWith('t-revert-9');

    expect(screen.getByTestId('report-purged-badge')).toHaveTextContent('证据已过期清除');
    expect(screen.getByTestId('report-purged-notice')).toHaveTextContent('2026-12-01');
    expect(screen.getByTestId('report-l3-purged')).toHaveTextContent('证据已过期清除');
    expect(loader).not.toHaveBeenCalled();
  });

  it('explains exhausted attempts after a repair without labeling it as a timeout', async () => {
    const summary = '已用完 6 次执行额度，未能启动修复后复审';
    installService({
      tasks_get: () => ({
        task: {
          id: 't-101',
          projectId: 'p',
          status: 'FAILED',
          phase: 'REVIEW',
          specVersion: 1,
          error: 'attempt or time budget exhausted',
        },
        progress: { summary, failure: true },
        activity: [
          { at: 2, label: '改动检查全部通过（4/4）' },
          { at: 1, label: '修复已结束' },
        ],
      }),
      task_report_get: () => baseReport({ l0: '已失败', canEnqueue: false }),
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    expect(await screen.findByText(summary)).toBeVisible();
    expect(screen.getByText('修复已结束 · 改动检查全部通过（4/4）')).toBeVisible();
    expect(screen.queryByText(/审查超时/)).toBeNull();
  });
  it('localizes exhausted budgets without inventing an attempt count and preserves the original error', async () => {
    const error = 'attempt or time budget exhausted';
    installService({
      tasks_get: () => ({
        task: {
          id: 't-101',
          projectId: 'p',
          status: 'FAILED',
          phase: 'REVIEW',
          specVersion: 1,
          error,
        },
      }),
      task_report_get: () => baseReport({ l0: '已失败', canEnqueue: false }),
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    expect(await screen.findByText('执行次数或时间预算已用完')).toBeVisible();
    expect(screen.queryByText(error)).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: '证据' }));
    await user.click(screen.getByText('原始错误'));
    expect(screen.getByText(error)).toBeVisible();
  });
  it('shows the bound timeout reason above collapsed stop evidence on failed reports', async () => {
    installService({
      tasks_get: () => ({
        task: {
          id: 't-101',
          projectId: 'p',
          status: 'FAILED',
          phase: 'REVIEW',
          specVersion: 1,
          error: 'infrastructure retry budget exhausted: review execution failed',
        },
        reviewTimeoutRetries: 1,
        execution: {
          action: 'launch',
          state: 'stopped',
          stopConfirmed: true,
          operationId: 'op-secret',
          attemptId: 'attempt-secret',
          allowedActions: [],
        },
      }),
      task_report_get: () => baseReport({ l0: '已失败', canEnqueue: false }),
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    expect(await screen.findByText('审查超时，已重试 1 次')).toBeVisible();
    expect(screen.queryByText(/审查阶段执行失败/)).toBeNull();
    expect(screen.queryByRole('button', { name: '重新审查' })).toBeNull();
    expect(screen.getByText(/本次操作已确认停写/)).not.toBeVisible();
    expect(screen.getByText('op-secret')).not.toBeVisible();
    await userEvent.setup().click(screen.getByText('停写确认回执'));
    expect(screen.getByText(/本次操作已确认停写/)).toBeVisible();
  });
  it('offers an attempt extension from the failed report without auto-submitting', async () => {
    const add = vi.fn();
    installService({
      tasks_get: () => ({
        task: { id: 't-101', projectId: 'p', status: 'FAILED', phase: 'REVIEW', specVersion: 1 },
        attemptExtension: { revision: 'bound', remainingMs: 43000 },
      }),
      task_report_get: () => baseReport({ l0: '已失败', canEnqueue: false }),
      task_attempt_extend: add,
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '核对追加条件' }));
    expect(screen.getByRole('button', { name: '确认追加 1 次并继续' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: '同意追加本次执行' }));
    expect(screen.getByRole('button', { name: '确认追加 1 次并继续' })).toBeEnabled();
    expect(screen.getByText(/剩余不足 1 分钟/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(add).not.toHaveBeenCalled();
  });
  it('links directly to the running task after a confirmed manual review retry', async () => {
    const retry = vi.fn(() => ({ taskId: 't-101', status: 'QUEUED' }));
    const service = installService({
      tasks_get: () => ({
        task: { id: 't-101', projectId: 'p', status: 'FAILED', phase: 'REVIEW', specVersion: 1 },
        reviewTimeoutRetries: 1,
        reviewRetry: { revision: 'v7', limitMs: 720_000 },
      }),
      task_report_get: () => baseReport({ l0: '已失败', canEnqueue: false }),
      task_review_retry: retry,
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    const button = await screen.findByRole('button', { name: '重新审查' });
    expect(screen.getByText('审查超时，已重试 1 次')).toBeVisible();
    await userEvent.setup().click(button);
    expect(screen.getByText(/最多 12 分钟/)).toBeVisible();
    expect(retry).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole('button', { name: '确认重新排队' }));
    expect(retry).toHaveBeenCalledExactlyOnceWith({ taskId: 't-101', revision: 'v7' });
    expect(await screen.findByRole('link', { name: '查看任务进度' })).toHaveAttribute(
      'href',
      '/?project=p&running=t-101',
    );
    expect(screen.getByText('重新审查已排队。')).toBeVisible();
    expect(screen.queryByRole('button', { name: '重新审查' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'tasks_get')).toHaveLength(2);
  });

  it('never confirms a mismatched receipt and drops the withdrawn offer', async () => {
    const task = { id: 't-101', projectId: 'p', status: 'FAILED', phase: 'REVIEW', specVersion: 1 };
    const service = installService({
      tasks_get: () => ({ task, reviewRetry: { revision: 'v8', limitMs: 1_800_000 } }),
      task_report_get: () => baseReport({ l0: '已失败', canEnqueue: false }),
      task_review_retry: () => ({ taskId: 'other', status: 'QUEUED' }),
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    const button = await screen.findByRole('button', { name: '重新审查' });
    service.handlers.tasks_get = () => ({ task });
    await userEvent.setup().click(button);
    const confirm = screen.getByRole('button', { name: '确认重新排队' });
    await userEvent.setup().click(confirm);
    await waitFor(() => expect(confirm).not.toBeInTheDocument());
    expect(screen.getByText(/无法确认是否已排队/)).toBeVisible();
    expect(screen.queryByRole('link', { name: '查看任务进度' })).toBeNull();
  });

  it('normalizes and renders a live server ReportCard payload from task_report_get', async () => {
    const user = userEvent.setup();
    const loadEvidence = vi.fn(async () => 'check receipt');
    installService({
      tasks_get: () => ({ task: { title: '核对候选分支', status: 'DONE' } }),
      task_report_get: () => ({
        taskId: 't-live-1',
        l0: '已完成 · 检查 4/4 · 可入队合并',
        l1: [
          { label: '检查', value: '4/4', sourceRef: 'check:c-1', deviation: false },
          { label: '修复轮', value: '1', sourceRef: 'attempt:a-2', deviation: true },
        ],
        l1Summary: '存在偏差',
        expandedByDefault: true,
        deviations: [
          {
            kind: 'repair_rounds',
            label: '修复 1 轮',
            detail: '审查发现边界条件缺失',
            sourceRef: 'attempt:a-2',
          },
        ],
        l2: [
          {
            phase: 'IMPLEMENT',
            executor: 'codex',
            durationMs: 120000,
            outcome: '候选 c-live-1',
            sourceRef: 'attempt:a-1',
          },
        ],
        l3: [],
        summary: { label: '摘要', text: '服务端生成的协调者摘要。' },
        evidencePurged: false,
        evidencePurgedNotice: null,
        v08: {
          acceptanceTraceability: {
            total: 2,
            verified: 2,
            coverage: 1,
            items: [
              { id: 'AC-1', status: 'pass', sourceRef: 'check:c-1' },
              { id: 'AC-2', status: 'pass', sourceRef: 'review:r-1' },
            ],
          },
          reviewerIndependenceLevel: 'L3',
          waivers: [
            {
              id: 'w-live',
              ruleId: 'protected_path',
              file: 'src/core/auth.ts',
              hunkHash: '1234567890abcdef',
              reason: '允许调整守卫逻辑',
            },
          ],
          warnAndFlaky: [
            {
              ruleId: 'unit-flaky',
              status: 'PASS',
              flaky: true,
              summary: '重试后通过',
              sourceRef: 'gc:1',
            },
          ],
          redlines: [
            {
              id: 'no_scope_creep',
              verdict: 'pass',
              evidence: '改动严格限定在范围内',
              location: 'src/core/auth.ts:77',
              sourceRef: 'review:r-1',
            },
          ],
          trailerPreview: [
            'Baton-Task: t-live-1',
            'Baton-Policy-Hash: sha256:livehash',
            'Baton-Gates-Passed: GATE_1_BOUNDARY,GATE_2_SEMANTIC,GATE_3_SANDBOX_TEST',
            'Baton-Reviewed-By: claude (L3)',
            'Baton-Tree-Hash: 1122334455',
            'Baton-Evidence-Digest: sha256:digest',
          ].join('\n'),
        },
      }),
    });

    renderWithQuery(
      <ReportView canWrite taskId="t-live-1" project={project} onLoadEvidence={loadEvidence} />,
    );

    await waitFor(() => expect(screen.getByTestId('report-l0')).toHaveTextContent('已完成'));
    expect(screen.getByTestId('report-l0')).not.toHaveTextContent('可入队合并');
    expect(screen.getByTestId('report-l1-expanded')).toBeInTheDocument();
    expect(screen.getByTestId('report-deviations')).toHaveTextContent('修复 1 轮');
    expect(screen.getByTestId('report-coordinator-summary')).toHaveTextContent(
      '服务端生成的协调者摘要。',
    );
    await user.click(screen.getByRole('tab', { name: '证据' }));
    expect(screen.getByTestId('report-traceability')).toHaveTextContent('覆盖率 2/2（100%）');
    expect(screen.getByTestId('report-independence-badge')).toHaveTextContent('L3 · 异构模型族');
    expect(screen.getByTestId('report-waivers-warnings')).toHaveTextContent('protected_path');
    expect(screen.getByTestId('report-waivers-warnings')).toHaveTextContent('重跑有波动');
    expect(screen.getByTestId('report-redlines')).toHaveTextContent('src/core/auth.ts:77');
    expect(screen.getByTestId('report-trailers')).toHaveTextContent('Baton-Task: t-live-1');
    await user.click(screen.getByRole('tab', { name: '执行记录' }));
    expect(screen.getByTestId('report-l2')).toHaveTextContent('IMPLEMENT');
    await user.click(screen.getByRole('tab', { name: '概览' }));
    expect(await screen.findByRole('heading', { level: 1, name: '核对候选分支' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '加入合并队列' })).not.toBeInTheDocument();
    expect(loadEvidence).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByTestId('report-l1-expanded')).getByRole('button', { name: /检查/ }),
    );
    expect(await screen.findByText('check receipt')).toBeVisible();
    expect(loadEvidence).toHaveBeenCalledWith('t-live-1', 'checks');
    expect(screen.getByTestId('report-l3').querySelector('summary')).toHaveFocus();
  });

  it('keeps raw hashes collapsed by default and collapses duplicate assurance on clean decision reports', async () => {
    installService();
    const user = userEvent.setup();
    const report = baseReport({
      ...reportFixture(),
      assurance: {
        candidateId: 'c-81b2',
        specVersion: 1,
        acceptance: [
          { id: 'AC-1', text: '超时后跳转登录页', basis: 'execution', sourceRef: 'check:1' },
        ],
        checkLimits: [],
        waivers: [],
        waiverHistoryIncomplete: false,
        escapedDefects: { affected: 0, merged: 1, rate: 0 },
      },
    });
    renderWithQuery(<ReportView canWrite taskId="t-101" project={project} report={report} />);

    // Clean branch name without refs/heads/ or commit hash
    expect(screen.getByText('main')).toBeVisible();
    expect(screen.queryByText(/refs\/heads\/main/)).toBeNull();
    expect(screen.queryByText('aaaaaaaa')).toBeNull();
    expect(screen.getByRole('button', { name: '候选 c-81b2' })).toBeVisible();
    expect(screen.queryByText('review-1')).not.toBeVisible();

    // Duplicate delivery assurance starts collapsed on clean decision reports
    const assuranceRegion = screen.getByRole('region', { name: '交付保证度声明' });
    const assuranceToggle = within(assuranceRegion).getByRole('button', {
      name: /交付保证度声明/,
    });
    expect(assuranceToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(assuranceRegion).queryByText('完成候选')).toBeNull();

    // Expanding detailed evidence reveals technical hashes and IDs
    await user.click(screen.getByRole('tab', { name: '证据' }));
    const detailed = screen.getByText('核对详细证据').closest('details')!;
    await user.click(screen.getByText('核对详细证据'));
    expect(within(detailed).getByText('c-81b2')).toBeVisible();
    expect(within(detailed).getByText('review-1')).toBeVisible();
    expect(within(detailed).getByText(/refs\/heads\/main · aaaaaaaa/)).toBeVisible();
  });

  it('omits empty deviation toggles on failed reports so the failure reason stands alone', async () => {
    installService({
      tasks_get: () => ({
        task: {
          id: 't-101',
          projectId: 'p',
          status: 'FAILED',
          phase: 'IMPLEMENT',
          specVersion: 1,
          error: 'developer execution failed',
        },
      }),
      task_report_get: () =>
        baseReport({
          l0: '已失败',
          l1Tags: [],
          deviations: [],
          coordinatorSummary: null,
          canEnqueue: false,
        }),
    });
    renderWithQuery(<ReportView taskId="t-101" project={project} />);
    expect(await screen.findByText('开发阶段执行失败')).toBeVisible();
    expect(screen.queryByTestId('report-l1-collapsed')).toBeNull();
  });
});

describe('MergeQueueView (Tasks 29.5 & 37.4)', () => {
  const sampleQueueData = (): MergeQueueData => ({
    targetBranch: 'main',
    missionPrompt: { currentTitle: '导出 CSV', nextTitle: '导出 Excel' },
    enqueueRejections: [
      { taskId: 't-blocked', taskTitle: '重构缓存层', reason: '前置任务未合并，无法入队' },
    ],
    queue: [
      {
        id: 'me-1',
        taskId: 't-1',
        title: '修复登录超时',
        state: 'waiting_clean_worktree',
        worktreePath: '/Users/river/Documents/Baton',
        suggestedBranch: 'baton/fix-login-timeout',
        blockingReasons: [
          { kind: 'dirty_tracked', paths: ['README.md', 'src/app.ts'] },
          { kind: 'path_collision', paths: ['dist/out.js'] },
          { kind: 'in_progress_operation', operations: ['rebase'] },
        ],
        policyRecheck: {
          status: 'mismatch',
          policyHash: 'sha256:111122223333',
          reason: 'base 策略已更新，需要重新信任',
        },
      },
      {
        id: 'me-2',
        taskId: 't-2',
        title: '导出 CSV',
        state: 'signing_wait',
        signingReason: 'SSH Agent 尚未解锁',
        nextMissionTaskTitle: '导出 Excel',
        policyRecheck: { status: 'passed', policyHash: 'sha256:abcdef123456' },
        trailers: sampleTrailers,
      },
      {
        id: 'me-3',
        taskId: 't-3',
        title: '清理日志格式',
        state: 'message_wait',
        commitMessage: 'Bad commit header',
        messageHookError: 'commit-msg 钩子要求 Conventional Commits 格式',
      },
      {
        id: 'me-4',
        taskId: 't-4',
        title: '优化索引查询',
        state: 'pushing',
        remoteName: 'origin',
      },
    ],
    merged: [
      {
        id: 'me-10',
        taskId: 't-10',
        title: '统一搜索分页参数',
        state: 'merged',
        mergedAt: '21:52',
        commitHash: '5d71c0b',
        files: ['src/search/index.ts', 'src/search/paging.ts'],
        signingStatus: 'signed',
        pushStatus: 'failed',
        pushError: 'origin/main 拒绝 non-fast-forward',
        overlappingLaterMerges: [{ title: '搜索排序', files: ['src/search/index.ts'] }],
        trailers: sampleTrailers,
        policyRecheck: { status: 'passed', policyHash: 'sha256:abcdef123456' },
      },
      {
        id: 'me-11',
        taskId: 't-11',
        title: '补齐审计日志',
        state: 'merged',
        mergedAt: '21:30',
        commitHash: '3f9e2a1',
        files: ['src/audit/log.ts'],
        signingStatus: 'signed',
        pushStatus: 'unpushed',
      },
    ],
  });

  it('does not estimate completion or animate an entry behind a blocked head', () => {
    installService();
    const data = sampleQueueData();
    data.queue[1].state = 'verifying';
    renderWithQuery(<MergeQueueView canWrite project={project} data={data} />);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByText('检查中')).toBeVisible();
  });
  it('renders all queue states, mission prompt, enqueue rejections, policy re-check, and 6 Baton-* trailers', () => {
    installService();
    renderWithQuery(
      <MergeQueueView canWrite project={project} data={sampleQueueData()} entryId="me-4" />,
    );
    expect(screen.getByTestId('merge-entry-me-4')).toHaveFocus();

    // Sequential mission prompt & enqueue rejection reasons
    expect(screen.getByTestId('mission-sequential-prompt')).toHaveTextContent(
      '合并「导出 CSV」以启动「导出 Excel」',
    );
    expect(screen.getByTestId('enqueue-rejections')).toHaveTextContent('重构缓存层');
    expect(screen.getByTestId('enqueue-rejections')).toHaveTextContent('前置任务未合并');

    // waiting_clean_worktree blocking reasons
    const waitBox = screen.getByTestId('worktree-wait-me-1');
    expect(waitBox).toHaveTextContent('README.md');
    expect(waitBox).toHaveTextContent('dist/out.js');
    expect(waitBox).toHaveTextContent('rebase');

    // signing_wait
    expect(screen.getByTestId('signing-wait-me-2')).toHaveTextContent('等待签名解锁');
    expect(screen.getByTestId('signing-wait-me-2')).toHaveTextContent('SSH Agent 尚未解锁');

    // message_wait
    expect(screen.getByTestId('message-wait-me-3')).toHaveTextContent('commit-msg 钩子');

    // Neither a state name nor an absent execution snapshot grants merge_cancel.
    const pushingRow = screen.getByTestId('merge-entry-me-4');
    expect(within(pushingRow).queryByRole('button', { name: /移出|请求取消/ })).toBeNull();

    // v0.8 policy re-check & full 6 Baton-* trailers
    const rechecks = screen.getAllByTestId('merge-policy-recheck');
    expect(rechecks[0]).toHaveTextContent('策略哈希不一致');
    expect(rechecks[1]).toHaveTextContent('策略复核通过');

    const trailers = screen.getAllByTestId('merge-trailers')[0];
    expect(trailers).toHaveTextContent('Baton-Task: t-101');
    expect(trailers).toHaveTextContent('Baton-Policy-Hash: sha256:abcdef1234567890');
    expect(trailers).toHaveTextContent('Baton-Gates-Passed: GATE_1_BOUNDARY');
    expect(trailers).toHaveTextContent('Baton-Reviewed-By: claude (L3)');
    expect(trailers).toHaveTextContent('Baton-Tree-Hash: 4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect(trailers).toHaveTextContent('Baton-Evidence-Digest: sha256:9988776655443322');
  });

  it('handles branch redirect, signing retry, commit_message_resolve, push/retry-push, revert confirmation, and older merges link', async () => {
    const service = installService({
      merge_redirect_branch: () => ({ ok: true }),
      merge_process_next: ({ entryId, autoPush }) =>
        autoPush ? { id: entryId, pushStatus: 'pushed' } : { ok: true },
      commit_message_resolve: () => ({ ok: true }),
      merge_revert: () => ({ ok: true }),
    });
    const onOpenOlderMerges = vi.fn();
    const user = userEvent.setup();

    renderWithQuery(
      <MergeQueueView
        canWrite
        project={project}
        data={sampleQueueData()}
        onOpenOlderMerges={onOpenOlderMerges}
      />,
    );

    // 1. Redirect waiting_clean_worktree to separate branch
    const waitBox = screen.getByTestId('worktree-wait-me-1');
    await user.click(within(waitBox).getByRole('button', { name: '合并到单独分支，不动 main' }));
    const branchForm = screen.getByTestId('branch-redirect-form-me-1');
    await user.click(within(branchForm).getByRole('button', { name: '确认分支' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'merge_redirect_branch',
        params: { entryId: 'me-1', newBranch: 'baton/fix-login-timeout' },
      }),
    );

    // 2. Retry signing
    await user.click(
      within(screen.getByTestId('signing-wait-me-2')).getByRole('button', { name: '重试签名' }),
    );
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'merge_process_next',
        params: { entryId: 'me-2', requireSigning: true },
      }),
    );

    // 3. Resolve message_wait -> commit_message_resolve
    const msgBox = screen.getByTestId('message-wait-me-3');
    await user.click(within(msgBox).getByRole('button', { name: '编辑提交说明' }));
    const msgInput = within(msgBox).getByLabelText('编辑提交说明');
    await user.clear(msgInput);
    await user.type(msgInput, 'chore(log): clean up legacy log format');
    await user.click(within(msgBox).getByRole('button', { name: '保存并继续' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual(
        expect.objectContaining({
          method: 'commit_message_resolve',
          params: expect.objectContaining({
            entryId: 'me-3',
            text: 'chore(log): clean up legacy log format',
          }),
        }),
      ),
    );

    // 4. Merged push failed -> 重试推送
    const failedPushBox = screen.getByTestId('push-failed-me-10');
    expect(failedPushBox).toHaveTextContent('已合并 · 推送失败');
    await user.click(within(failedPushBox).getByRole('button', { name: '重试推送' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'merge_process_next',
        params: { entryId: 'me-10', autoPush: true },
      }),
    );

    // 5. Merged unpushed -> 推送
    const unpushedBox = screen.getByTestId('unpushed-me-11');
    await user.click(within(unpushedBox).getByRole('button', { name: '推送' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'merge_process_next',
        params: { entryId: 'me-11', autoPush: true },
      }),
    );

    // 6. Revert merge confirmation dialog & confirm
    const mergedRow = screen.getByTestId('merged-entry-me-10');
    await user.click(within(mergedRow).getByRole('button', { name: '撤销合并' }));
    const revertDialog = screen.getByTestId('revert-confirm-me-10');
    expect(revertDialog).toHaveTextContent('src/search/index.ts');
    expect(revertDialog).toHaveTextContent('搜索排序');
    expect(revertDialog).toHaveTextContent('外部副作用');
    await user.click(within(revertDialog).getByRole('button', { name: '创建撤销任务' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'merge_revert',
        params: { entryId: 'me-10', taskId: 't-10', idempotencyKey: 'revert-me-10' },
      }),
    );

    // 7. Older merges link
    await user.click(screen.getByRole('button', { name: '更早的合并 →' }));
    expect(onOpenOlderMerges).toHaveBeenCalledTimes(1);
  });
});

describe('41.4.4 delivery decisions', () => {
  const row = { id: 'merge-1', taskId: 't', state: 'merged' as const, title: '修复导出' };
  const notice = {
    projectId: 'p',
    taskId: 't',
    itemId: 'task:t',
    projectName: 'Libitu',
    kind: 'local_sync_pending',
    summary: '本地同步',
    noticeSummary: '本地同步',
    createdAt: 1,
    link: '/?project=p&view=merge&entry=merge-1',
  };
  const live = {
    taskId: 't',
    l0: '已完成 · 可合并',
    l0Parts: { result: '已完成', evidence: '检查 2/2', action: '可合并' },
    l1: [],
    expandedByDefault: true,
    deviations: [{ kind: 'repair', label: '修复', detail: '修复一轮', sourceRef: null }],
    l2: [],
    summary: null,
    evidencePurged: false,
    assurance: {
      candidateId: 'candidate-current',
      specVersion: 1,
      acceptance: [{ id: 'AC-3', text: '边界', basis: 'unknown', sourceRef: null }],
      checkLimits: [{ id: 'blind_checks', reason: '未绑定' }],
      waivers: [],
      waiverHistoryIncomplete: true,
      escapedDefects: { affected: 0, merged: 0, rate: null },
    },
  };
  const handlers = {
    tasks_get: () => ({ task: { id: 't', projectId: 'p', status: 'DONE', specVersion: 1 } }),
    task_report_get: () => live,
  };
  it.each([
    ['failed', false, '已合并 · 推送失败'],
    ['unpushed', false, '本地已合并 · 未推送'],
    ['pushed', false, '已合并 · 已推送'],
    ['pushed', true, '本地待同步'],
  ] as const)(
    'shows the actual merge and evidence on first read (%s, sync pending %s)',
    async (pushStatus, pending, label) => {
      const service = installService({
        ...handlers,
        merge_queue_list: () => ({
          queue: [],
          merged: [
            { ...row, pushStatus, pushError: pushStatus === 'failed' ? '远端拒绝' : undefined },
          ],
        }),
      });
      const open = vi.fn();
      renderWithQuery(
        <ReportView
          project={project}
          taskId="t"
          canWrite
          needs={pending ? [notice] : []}
          onOpenMergeQueue={open}
        />,
      );
      await waitFor(() => expect(screen.getByTestId('report-l0')).toHaveTextContent(label));
      const summary = screen.getByTestId('decision-summary');
      expect(summary).toHaveTextContent('修复一轮');
      expect(summary).toHaveTextContent('AC-3');
      expect(summary).toHaveTextContent('检查限制 1 项');
      expect(summary).toHaveTextContent('豁免记录不完整');
      expect(summary).toHaveTextContent('独立性未知');
      if (pushStatus === 'failed') expect(summary).toHaveTextContent('远端拒绝');
      if (pending) expect(summary).toHaveTextContent('远端已收到提交');
      expect(within(summary).getByRole('link')).toHaveAttribute('href', '#delivery-assurance');
      expect(screen.getByRole('region', { name: '交付保证度声明' })).toHaveTextContent(
        'candidate-current',
      );
      expect(screen.getByTestId('report-l0')).not.toHaveTextContent('可合并');
      expect(screen.queryByRole('button', { name: '加入合并队列' })).toBeNull();
      await userEvent.setup().click(screen.getByRole('button', { name: '查看合并条目' }));
      expect(open).toHaveBeenCalledWith('merge-1');
      expect(service.calls.map((c) => c.method).sort()).toEqual([
        'delivery_quality_get',
        'merge_queue_list',
        'task_report_get',
        'tasks_get',
      ]);
    },
  );

  it.each([
    [false, '完成未合并'],
    [true, '已合并 · 推送状态未知'],
    [undefined, '合并状态未知'],
  ] as const)('checks paged history outside the queue window (%s)', async (merged, label) => {
    installService({
      ...handlers,
      merge_queue_list: () => ({ queue: [], merged: [] }),
      tasks_list: ({ cursor }) =>
        cursor
          ? { rows: merged == null ? [] : [{ taskId: 't', merged }], nextCursor: null }
          : { rows: [], nextCursor: 'older' },
    });
    renderWithQuery(<ReportView project={project} taskId="t" canWrite />);
    await waitFor(() => expect(screen.getByTestId('report-l0')).toHaveTextContent(label));
    expect(screen.queryByRole('button', { name: '加入合并队列' })).toBeNull();
    if (merged === false)
      expect(screen.getByTestId('decision-summary')).toHaveTextContent('未确认入队权限');
    else expect(screen.getByTestId('decision-summary')).not.toHaveTextContent('未确认入队权限');
  });

  it.each(['pushing', 'pushed'])(
    'waits for queue confirmation after a %s response',
    async (receipt) => {
      let pushing = false;
      const service = installService({
        merge_queue_list: () => ({
          targetBranch: 'main',
          queue: [],
          merged: [{ ...row, pushStatus: pushing ? 'pushing' : 'failed' }],
        }),
        merge_process_next: () => {
          pushing = true;
          return { id: row.id, pushStatus: receipt };
        },
      });
      renderWithQuery(<MergeQueueView project={project} canWrite />);
      await userEvent.setup().click(await screen.findByRole('button', { name: '重试推送' }));
      expect(await screen.findByText('已合并 · 推送中')).toBeVisible();
      expect(screen.queryByText('服务已确认推送。')).toBeNull();
      expect(screen.queryByText(/已推送到/)).toBeNull();
      expect(screen.queryByText(/尚未确认推送成功/)).toBeNull();
      expect(service.calls.filter((c) => c.method === 'merge_queue_list').length).toBeGreaterThan(
        1,
      );
    },
  );

  it('does not describe an HTTP success with a failed push as delivered', async () => {
    installService({
      merge_process_next: () => ({ id: row.id, pushStatus: 'failed', pushError: '远端已推进' }),
    });
    renderWithQuery(
      <MergeQueueView
        project={project}
        canWrite
        data={{ queue: [], merged: [{ ...row, pushStatus: 'failed' }], targetBranch: 'main' }}
      />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: '重试推送' }));
    expect(
      await within(screen.getByTestId('merged-entry-merge-1')).findByRole('alert'),
    ).toHaveTextContent('推送仍失败，本地提交已保留。 远端已推进');
    expect(screen.queryByText('服务已确认推送。')).toBeNull();
  });
  it('does not push a synchronized remote again when the local copy is pending', () => {
    renderWithQuery(
      <MergeQueueView
        project={project}
        canWrite
        needs={[notice]}
        data={{ queue: [], merged: [{ ...row, pushStatus: 'pushed' }], targetBranch: 'main' }}
      />,
    );
    expect(screen.getByTestId('merged-entry-merge-1')).toHaveTextContent('本地待同步');
    expect(screen.queryByRole('button', { name: /推送/ })).toBeNull();
  });
  it('withholds queue actions when the selected entry belongs to a different task', () => {
    const service = installService();
    renderWithQuery(
      <MergeQueueView
        project={project}
        originTaskId="previous"
        entryId={row.id}
        canWrite
        data={{ queue: [], merged: [{ ...row, pushStatus: 'failed' }], targetBranch: 'main' }}
      />,
    );
    expect(screen.getByText(/原条目已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /推送|撤销合并/ })).toBeNull();
    expect(service.calls).toHaveLength(0);
  });

  it('keeps writes out of a read-only queue', () => {
    renderWithQuery(
      <MergeQueueView
        project={project}
        data={{
          queue: [
            {
              ...row,
              state: 'queued',
              canCancel: true,
              cancelDisabledReason: null,
              execution: null,
            },
          ],
          merged: [{ ...row, id: 'other', pushStatus: 'failed' }],
          targetBranch: 'main',
        }}
      />,
    );
    expect(screen.getByText(/当前仅可查看/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /移出|推送|撤销合并|请求取消/ })).toBeNull();
  });
  it('removes an explicitly authorized queued entry with no execution record', async () => {
    let removed = false;
    const service = installService({
      merge_queue_list: () => ({
        queue: removed
          ? []
          : [
              {
                ...row,
                state: 'queued',
                execution: null,
                canCancel: true,
                cancelDisabledReason: null,
              },
            ],
        merged: [],
        targetBranch: 'main',
      }),
      merge_cancel: () => {
        removed = true;
        return { cancelled: true, entry: { id: row.id } };
      },
    });
    renderWithQuery(<MergeQueueView project={project} canWrite />);
    await userEvent.setup().click(await screen.findByRole('button', { name: '移出队列' }));
    expect(service.calls.some((c) => c.method === 'merge_cancel')).toBe(false);
    await userEvent.setup().click(screen.getByRole('button', { name: '确认移出' }));
    expect(await screen.findByText('当前没有排队中的任务。')).toBeVisible();
    expect(service.calls.filter((c) => c.method === 'merge_cancel')).toEqual([
      { method: 'merge_cancel', params: { entryId: row.id } },
    ]);
  });

  it('requires a queue grant and, for live operations, a matching allowed action', () => {
    const entry = { ...row, state: 'queued' as const, execution: null };
    const running = {
      operationId: 'op',
      attemptId: 'a1',
      executor: 'git',
      action: 'hooks',
      state: 'running',
      stopRequested: false,
      stopConfirmed: false,
    } as const;
    renderWithQuery(
      <MergeQueueView
        project={project}
        canWrite
        data={{
          targetBranch: 'main',
          merged: [],
          queue: [
            entry,
            {
              ...entry,
              id: 'denied',
              canCancel: false,
              cancelDisabledReason: 'command_center_required',
            },
            {
              ...entry,
              id: 'busy',
              canCancel: true,
              execution: { ...running, allowedActions: [] },
            },
            {
              ...entry,
              id: 'stale',
              canCancel: false,
              cancelDisabledReason: 'protected_state',
              execution: { ...running, allowedActions: ['merge_cancel'] },
            },
          ],
        }}
      />,
    );
    expect(screen.getByText('仅限用户在指挥台移出')).toBeVisible();
    expect(screen.getByText('当前操作期间不可移出')).toBeVisible();
    expect(screen.queryByRole('button', { name: /请求取消|移出/ })).toBeNull();
  });

  it.each([false, true])(
    'waits for a stop when a worker starts before cancellation (initially running: %s)',
    async (started) => {
      let requested = false;
      const service = installService({
        merge_queue_list: () => ({
          queue: [
            {
              ...row,
              state: 'rebasing',
              canCancel: !requested,
              cancelDisabledReason: requested ? 'stop_requested' : null,
              execution:
                started || requested
                  ? {
                      operationId: 'op',
                      attemptId: 'a1',
                      executor: 'git',
                      action: 'replay',
                      state: requested ? 'unknown' : 'running',
                      stopRequested: requested,
                      stopConfirmed: false,
                      allowedActions: requested ? [] : ['merge_cancel'],
                    }
                  : null,
            },
          ],
          merged: [],
          targetBranch: 'main',
        }),
        merge_cancel: () => {
          requested = true;
          return { cancelled: false, stopRequested: true, entry: { id: row.id } };
        },
      });
      renderWithQuery(<MergeQueueView project={project} canWrite />);
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: started ? '请求取消' : '移出队列' }));
      expect(service.calls.some((c) => c.method === 'merge_cancel')).toBe(false);
      await userEvent.setup().click(screen.getByRole('button', { name: '确认移出' }));
      expect(await screen.findByText(/仍保留占用/)).toBeVisible();
      expect(screen.getByText('取消已受理，等待停写确认。')).toBeVisible();
      expect(screen.queryByText(/已确认停写/)).toBeNull();
      expect(screen.queryByText('已移出队列')).toBeNull();
      expect(screen.queryByRole('button', { name: /请求取消|移出/ })).toBeNull();
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(service.calls.filter((c) => c.method === 'merge_cancel')).toEqual([
        { method: 'merge_cancel', params: { entryId: row.id } },
      ]);
    },
  );
});
