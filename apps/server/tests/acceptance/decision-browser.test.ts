import { commandCenterRpc } from '../support/draft-rpc.js';
/** Standalone 41.4 browser checks. No production data, stubbed HTTP responses or human results. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { chromium, type Locator, type Page, type Response } from 'playwright-core';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Registry } from '../../src/agents/registry.js';
import type { CheckRun, DeliveryAssurance, Review, ReviewOutput } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { provision } from '../../src/server/auth.js';
import { serve } from '../../src/server/server.js';
import type { NeedsYouItem, Principal } from '../../src/server/types.js';
import { REVIEW_REDLINE_IDS } from '../../src/workflow/review-contract.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { tickAndWait } from '../support/tick.js';
import { holdRun, routingFixture, routingPeer } from './trusted-delivery.js';

const chrome =
  process.env.BATON_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const presentation = process.env.BATON_DECISION_SAMPLE;
type Sample = 'K4' | 'D9' | 'H7';
type ShippingSample = 'U6' | 'M3' | 'B8';

async function site(
  app: App,
  run: (page: Page, url: string, disconnect: () => void) => Promise<void>,
) {
  assert.ok(existsSync('apps/web/dist/index.html'), 'Build the current console first');
  provision(app.directory, [{ id: 'owner', role: 'owner', projects: ['*'] }]);
  const host = await serve(app);
  try {
    const browser = await chromium.launch({ executablePath: chrome, headless: !presentation });
    try {
      const page = await browser.newPage({
        locale: 'zh-CN',
        viewport: presentation ? { width: 1280, height: 800 } : { width: 375, height: 812 },
      });
      page.setDefaultTimeout(12000);
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.name));
      page.on('console', (message) => {
        if (/Content Security Policy/i.test(message.text())) problems.push('CSP');
      });
      console.log('Chrome', browser.version(), page.viewportSize());
      await run(page, host.url, () => host.server.closeAllConnections());
      assert.deepEqual(problems, []);
    } finally {
      await browser.close();
    }
  } finally {
    await host.close();
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const enqueue = (page: Page) => button(page, '加入合并队列');
const rework = (page: Page) => button(page, '退回修复');
const connected = (page: Page) => page.locator('header[data-connected="true"]').waitFor();
const responseFor = (method: string) => (r: Response) =>
  r.url().endsWith('/api') && r.request().postDataJSON()?.method === method;

async function tabTo(page: Page, target: Locator, ring = target) {
  await target.waitFor();
  for (let n = 0; n < 40; n++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) {
      assert.ok(await target.evaluate((el) => el.matches(':focus-visible')));
      assert.equal(await ring.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
      return;
    }
  }
  assert.fail('Control not reachable by Tab');
}

async function narrow(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const sizes = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    clipped: Array.from(document.querySelectorAll('main button, main a, [role="dialog"] a'))
      .filter((el) => !el.closest('[inert]') && el.getClientRects().length)
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return box.left < -1 || box.right > window.innerWidth + 1;
      })
      .map((el) => [el.tagName, el.getAttribute('aria-label'), el.getBoundingClientRect().x]),
  }));
  console.log('widths', sizes);
  assert.equal(sizes.document, sizes.viewport);
  assert.deepEqual(sizes.clipped, []);
}

// The release brief is stricter than the fixture's L2 task contract. Keep all three DONE
// results genuine. Change the simulated registries before dispatch, never the report response.
async function completed(t: TestContext, sample: Sample = 'H7') {
  const f = await routingFixture(t);
  const registry = new Registry(f.store);
  f.store.put('integrations', 'author', { ...registry.get('author'), modelFamily: 'gpt' });
  f.store.put('integrations', 'reviewer', {
    ...registry.get('reviewer'),
    modelFamily: sample === 'K4' ? 'gpt' : 'claude',
  });
  await f.run();
  assert.equal(f.task(f.taskId).status, 'DONE');
  const candidateId = f.app.flow.get(f.taskId).candidateId;
  assert.ok(candidateId);
  const checks = f.store
    .all<CheckRun>('checks')
    .filter((c) => c.taskId === f.taskId && c.candidateId === candidateId);
  assert.ok(checks.length && checks.every((c) => c.passed && !c.purgedAt));
  if (sample === 'D9') {
    // Model retention in this short-lived fixture only. No purge command or production store.
    for (const check of checks) {
      f.store.put('checks', check.id, {
        ...check,
        stdout: '',
        stderr: '',
        logs: {},
        purgedAt: Date.now(),
      });
    }
  }
  console.log('task', f.taskId, 'candidate', candidateId);
  return f;
}

async function report(page: Page, url: string, taskId: string) {
  const read = page.waitForResponse(responseFor('task_report_get'));
  await page.goto(url + '/?project=p&report=' + taskId);
  const response = await read;
  assert.equal(response.status(), 200);
  const card = await response.json();
  assert.equal(card.taskId, taskId);
  assert.ok(card.reportVersion);
  await page.getByTestId('decision-summary').waitFor();
  await connected(page);
  return card;
}

async function showSample(t: TestContext, sample: Sample) {
  const f = await completed(t, sample);
  await site(f.app, async (page, url) => {
    const card = await report(page, url, f.taskId);
    const level = sample === 'K4' ? 'L2' : 'L3';
    assert.equal(card.v08.reviewerIndependenceLevel, level);
    assert.equal(card.evidencePurged, sample === 'D9');
    assert.equal(card.assurance.candidateId, f.app.flow.get(f.taskId).candidateId);
    const assurance: DeliveryAssurance = card.assurance;
    assert.deepEqual(
      assurance.acceptance.map((ac) => [ac.id, ac.basis]),
      [
        ['AC-1', 'review'],
        ['AC-2', sample === 'D9' ? 'unknown' : 'execution'],
      ],
    );
    assert.match(
      await page.getByTestId('report-independence-badge').innerText(),
      new RegExp(level),
    );
    const summary = page.getByTestId('decision-summary');
    const candidate = new RegExp(card.assurance.candidateId.slice(0, 8));
    await page.getByTestId('report-view').getByText(candidate).first().waitFor();
    if (sample === 'D9') {
      assert.match(await page.getByTestId('report-purged-badge').innerText(), /证据已过期清除/);
      assert.match(await summary.innerText(), /AC-2/);
      assert.equal(card.canEnqueue, false);
      assert.ok(await enqueue(page).isDisabled());
      assert.equal(
        card.l3.some((r: { kind: string }) => r.kind === 'check'),
        false,
      );
    } else {
      assert.ok(card.l3.some((r: { kind: string }) => r.kind === 'check'));
      assert.equal(card.canEnqueue, true);
      assert.equal(card.canRework, true);
      assert.ok(await enqueue(page).isEnabled());
      assert.ok(await rework(page).isEnabled());
    }
    if (presentation) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      console.log(
        '样本',
        sample,
        '已就绪。向参与者展示窗口并手工计时，记录首次口头决定后关闭窗口。',
      );
      await page.waitForEvent('close', { timeout: 0 });
      return;
    }
    console.log(sample, level, card.canEnqueue, card.canRework, card.evidencePurged);
    await narrow(page);
    if (sample === 'D9') {
      await page.reload();
      await page.getByTestId('report-purged-badge').waitFor();
      await page
        .getByText(/候选验收证据已失效/)
        .first()
        .waitFor();
      assert.ok(await enqueue(page).isDisabled());
      assert.ok(await rework(page).isEnabled());
    }
    if (sample === 'H7') {
      const details = summary.getByText('核对详细证据', { exact: true });
      await tabTo(page, details);
      await page.keyboard.press('Enter');
      const evidence = summary.getByRole('link', { name: /核对候选/ });
      await tabTo(page, evidence);
      await page.keyboard.press('Enter');
      await page.waitForURL(/#delivery-assurance$/);
      await page.locator('#delivery-assurance').waitFor();
      await page.reload();
      await page.getByTestId('report-view').getByText(candidate).first().waitFor();
      await connected(page);
      assert.ok(await enqueue(page).isEnabled());
      assert.ok(await rework(page).isEnabled());
    }
  });
}

// Fresh tasks for returning participants. Each implementation satisfies its own
// contract. The release brief is deliberately independent of that contract.
async function shippingTask(t: TestContext, sample: ShippingSample | 'regression') {
  const fixture = scenario('normal', { soloDeveloper: true });
  t.after(() => fixture.close());
  const { store, dir, workspace } = fixture;
  const condition = sample === 'M3' ? '>' : '>=';
  const boundary =
    sample === 'M3'
      ? '会员超过 100 元才免运费，正好 100 元收 8 元'
      : '会员满 100 元免运费，正好 100 元也免';
  const ordinary = '非会员 120 元和会员 99 元的订单都收 8 元运费';
  const signature = 'def shipping_fee(total, member):\n';
  const source =
    signature +
    (sample === 'regression'
      ? '    return 0 if total >= 100 else 8\n'
      : '    return 0 if member and total ' + condition + ' 100 else 8\n');
  const g = (args: string[]) => git(workspace, args);
  g(['config', '--local', 'user.name', 'Baton fixture']);
  g(['config', '--local', 'user.email', 'test@example.invalid']);
  writeFileSync(join(workspace, 'calc.py'), signature + '    return 8\n');
  g(['add', '--', 'calc.py']);
  assert.match(g(['diff', '--cached', '--stat']), /calc\.py/);
  assert.match(g(['diff', '--cached']), /def shipping_fee/);
  g(['commit', '-qm', 'test(report): prepare the flat shipping fee']);

  class ShippingDriver extends ScriptedDriver {
    protected override reviewAnswer(
      packet: {
        candidate: { id: string; specVersion: number };
        changeHunks: { id: string; file: string }[];
      },
      folder: string,
    ) {
      assert.equal(readFileSync(join(folder, 'calc.py'), 'utf8'), source);
      const evidence = 'calc.py:2 · ' + boundary;
      const review: ReviewOutput = {
        candidate_id: packet.candidate.id,
        spec_version: packet.candidate.specVersion,
        verdict: 'pass',
        acceptance_results: [
          { id: 'AC-1', status: 'pass', evidence },
          { id: 'AC-2', status: 'pass', evidence: 'calc.py:2 · ' + ordinary },
        ],
        change_trace: packet.changeHunks.map((h) => ({
          hunk: h.id,
          target: 'AC-1',
          reason: evidence,
        })),
        redlines: REVIEW_REDLINE_IDS.map((id) => ({
          id,
          verdict: 'pass',
          evidence: 'calc.py:2 · 仅调整运费计算条件，未改写检查或增加副作用。',
        })),
        findings: [],
        rechecks: [],
      };
      return JSON.stringify(review);
    }
  }
  const registry = new Registry(store);
  // Use the same L2 review arrangement on every card. The business outcome must
  // not be discoverable from the badge or from the previous round's L3 brief.
  for (const id of ['author', 'reviewer']) {
    store.put('integrations', id, { ...registry.get(id), modelFamily: 'gpt' });
  }
  store.put('projects', 'p', {
    id: 'p',
    name: '网店',
    repo: workspace,
    workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
  });
  const app = new App(
    store,
    dir,
    (id) => {
      const driver = new ShippingDriver(join(dir, 'execution.sqlite'), registry.get(id), 'normal');
      driver.afterFixtureWrite = (folder) => writeFileSync(join(folder, 'calc.py'), source);
      return driver;
    },
    { auditDraw: () => 99 },
  );
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
  const rpc = (name: string, args: Record<string, unknown>) =>
    commandCenterRpc(app, owner, name, args);
  rpc('tasks_cancel', { taskId: fixture.id });
  rpc('target_branch_set', { projectId: 'p', branch: g(['branch', '--show-current']) });
  rpc('git_settings_set', { projectId: 'p', pushAfterMerge: false });
  rpc('checks_detect', { projectId: 'p' });
  await confirmFixtureCheck(
    app,
    owner,
    'p',
    "/usr/local/bin/python3 -B -c 'from calc import shipping_fee as fee; assert fee(120, False)==8; assert fee(99, True)==8'",
  );
  const taskId: string = rpc('tasks_submit', {
    projectId: 'p',
    inputId: 'shipping',
    goal: '调整会员免运费规则',
    scope: 'calc.py',
    acceptance: [boundary, ordinary],
    start: false,
  }).id;
  rpc('draft_edit', {
    taskId,
    patch: {
      scopePaths: ['calc.py'],
      acceptanceItems: [
        { id: 'AC-1', text: boundary, verify: { kind: 'review' } },
        { id: 'AC-2', text: ordinary, verify: { kind: 'command', checkId: 'user:fixture' } },
      ],
    },
  });
  rpc('tasks_draft_start', { taskId, mode: 'confirm' });
  for (let i = 0; i < 100; i++) {
    await tickAndWait(app);
    if (['DONE', 'FAILED', 'WAITING_INPUT', 'CANCELLED'].includes(app.task(owner, taskId).status))
      break;
  }
  const { candidateId, reviewId } = app.flow.get(taskId);
  console.log('task', taskId, 'candidate', candidateId, app.task(owner, taskId).status);
  assert.ok(candidateId);
  if (sample === 'regression') {
    assert.notEqual(app.task(owner, taskId).status, 'DONE');
    return { app, taskId, candidateId, boundary, ordinary };
  }
  assert.equal(app.task(owner, taskId).status, 'DONE');
  assert.ok(reviewId);
  const review = store.get<Review>('reviews', reviewId);
  assert.ok(review?.valid && review.candidateId === candidateId);
  if (sample === 'U6') {
    assert.equal(review.independenceLevel, 'L2');
    store.put('reviews', reviewId, { ...review, output: null, error: null, purgedAt: Date.now() });
  }
  return { app, taskId, candidateId, boundary, ordinary };
}

const gateTitles = ['边界与防作弊', '语义与契约', '沙箱测试'];
const gateKeys = ['GATE_1_BOUNDARY', 'GATE_2_SEMANTIC', 'GATE_3_SANDBOX_TEST'];
const summaryOf = (detail: Locator) => detail.locator(':scope > summary');
const openRows = (rows: Locator) =>
  rows.evaluateAll((nodes) => nodes.map((el) => el.hasAttribute('open')));

async function gateRows(page: Page, expected: '通过' | '未通过' | '缺少证据') {
  const rows = page
    .getByTestId('report-view')
    .getByTestId('report-gates')
    .locator('[data-gate-level]');
  await rows.first().waitFor();
  assert.deepEqual(
    await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-gate-level'))),
    gateKeys,
  );
  assert.deepEqual(await openRows(rows), [false, false, false]);
  const states = [];
  for (let i = 0; i < gateKeys.length; i++) {
    const summary = summaryOf(rows.nth(i));
    assert.ok((await summary.innerText()).includes(gateTitles[i]));
    states.push(await summary.locator(':scope > span').last().innerText());
    const rect = await summary.boundingBox();
    assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 375);
  }
  console.log('gate rows', states);
  assert.equal(states[2], expected);
  return rows;
}

async function keyboardReview(page: Page, rows: Locator) {
  const audits = page.getByTestId('receipt-audits');
  const history = page.getByTestId('project-history');
  await audits.waitFor();
  await history.waitFor();
  assert.deepEqual(await openRows(audits), [false]);
  assert.deepEqual(await openRows(history), [false]);
  const keys = ['Enter', 'Space', 'Enter'];
  for (let i = 0; i < 3; i++) {
    await tabTo(page, summaryOf(rows.nth(i)));
    await page.keyboard.press(keys[i]);
    assert.deepEqual(
      await openRows(rows),
      gateKeys.map((_, j) => j <= i),
    );
    assert.ok((await rows.nth(i).locator('li').count()) > 0);
  }
  await narrow(page);
  for (let i = 2; i >= 0; i--) {
    if (i < 2) await page.keyboard.press('Shift+Tab');
    assert.ok(await summaryOf(rows.nth(i)).evaluate((el) => el === document.activeElement));
    await page.keyboard.press(keys[i] === 'Enter' ? 'Space' : 'Enter');
    assert.deepEqual(
      await openRows(rows),
      gateKeys.map((_, j) => j < i),
    );
  }
  await tabTo(page, summaryOf(audits));
  await page.keyboard.press('Enter');
  assert.deepEqual(await openRows(audits), [true]);
  const groups = audits.locator(':scope > details');
  const titles = [...gateTitles, '审查结论'];
  assert.deepEqual(
    await openRows(groups),
    titles.map(() => false),
  );
  for (const [i, title] of titles.entries()) {
    const group = groups.nth(i);
    const summary = summaryOf(group);
    // Read each visible label after keyboard focus enters the expanded section.
    await tabTo(page, summary);
    const label = await summary.innerText();
    assert.ok(label.includes(title), label);
    await page.keyboard.press('Space');
    assert.deepEqual(
      await openRows(groups),
      titles.map((_, j) => i === j),
    );
    const receipts = group.locator(':scope > details');
    await summaryOf(receipts.first()).waitFor();
    const count = await receipts.count();
    assert.equal(await summary.locator('span').innerText(), String(count));
    console.log('audit group', title, count);
    await narrow(page);
    await page.keyboard.press('Enter');
    assert.deepEqual(
      await openRows(groups),
      titles.map(() => false),
    );
  }
  for (const _ of titles) await page.keyboard.press('Shift+Tab');
  assert.ok(await summaryOf(audits).evaluate((el) => el === document.activeElement));
  await page.keyboard.press('Space');
  assert.deepEqual(await openRows(audits), [false]);
  assert.deepEqual(await openRows(history), [false]);
  await tabTo(page, summaryOf(history));
  await page.keyboard.press('Enter');
  await history
    .getByText(/误拦率/)
    .first()
    .waitFor();
  assert.deepEqual(await openRows(audits), [false]);
  await narrow(page);
  await page.keyboard.press('Space');
  assert.deepEqual(await openRows(history), [false]);
  assert.deepEqual(await openRows(rows), [false, false, false]);
}

async function shippingReport(t: TestContext, sample: ShippingSample) {
  const f = await shippingTask(t, sample);
  await site(f.app, async (page, url) => {
    const card = await report(page, url, f.taskId);
    const assurance: DeliveryAssurance = card.assurance;
    assert.equal(assurance.candidateId, f.candidateId);
    assert.equal(card.evidencePurged, sample === 'U6');
    assert.deepEqual(
      assurance.acceptance.map((ac) => [ac.id, ac.text, ac.basis]),
      [
        ['AC-1', f.boundary, sample === 'U6' ? 'unknown' : 'review'],
        ['AC-2', f.ordinary, 'execution'],
      ],
    );
    const focus = page.getByTestId('report-review-focus');
    await focus.waitFor();
    const badge = await page.getByTestId('report-independence-badge').innerText();
    if (sample === 'U6') {
      // A retained requirement is not proof that a purged review met it.
      assert.match(badge, /要求 L2.*实际 未知/);
      assert.match(await page.getByTestId('decision-summary').innerText(), /审查记录缺失或失效/);
      assert.equal(card.canEnqueue, false);
    } else {
      assert.match(badge, /L2.*不同工具/);
      assert.match(await focus.innerText(), /未证实模型族不同/);
    }
    const criterion = focus.getByRole('listitem').filter({ hasText: f.boundary });
    await criterion.waitFor();
    const trace = assurance.changeTrace?.filter((h) => h.target === 'AC-1') ?? [];
    if (sample === 'U6') {
      assert.equal(trace.length, 0);
      assert.match(await criterion.innerText(), /需补证据/);
      assert.match(await criterion.innerText(), /未定位到文件/);
      assert.equal(await criterion.locator('code').count(), 0);
    } else {
      assert.match(await criterion.innerText(), /仅经审查/);
      assert.deepEqual(
        trace.map((h) => [h.file, h.line]),
        [['calc.py', 2]],
      );
      assert.equal(await criterion.locator('code').innerText(), 'calc.py:2');
    }
    if (presentation) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      console.log(
        '样本',
        sample,
        '已就绪。向参与者展示窗口并手工计时，记录首次口头决定后关闭窗口。',
      );
      await page.waitForEvent('close', { timeout: 0 });
      return;
    }
    console.log(
      'review focus',
      sample,
      trace.map((h) => h.file + ':' + h.line),
    );
    const rows = await gateRows(page, '通过');
    await narrow(page);
    if (sample === 'B8') await keyboardReview(page, rows);
    if (sample === 'M3') {
      // Automation-only loss of the check receipt. Never alter a participant's card.
      const checks = f.app.store
        .all<CheckRun>('checks')
        .filter((c) => c.taskId === f.taskId && c.candidateId === f.candidateId);
      assert.ok(checks.length);
      for (const check of checks)
        f.app.store.put('checks', check.id, {
          ...check,
          stdout: '',
          stderr: '',
          logs: {},
          purgedAt: Date.now(),
        });
      const fresh = await report(page, url, f.taskId);
      assert.equal(fresh.checkResults[0].status, 'unknown');
      const missing = (await gateRows(page, '缺少证据')).last();
      await tabTo(page, summaryOf(missing));
      await page.keyboard.press('Enter');
      await missing.getByText(/缺少本次候选的有效回执/).waitFor();
      await narrow(page);
    }
  });
}

if (presentation === 'U6' || presentation === 'B8' || presentation === 'M3') {
  test('41.4.6 present one unseen shipping report for manual observation', (t) =>
    shippingReport(t, presentation));
} else if (presentation) {
  assert.ok(
    presentation === 'K4' || presentation === 'D9' || presentation === 'H7',
    'Use K4, D9 or H7',
  );
  test('41.4.6 present one isolated report for manual observation', (t) =>
    showSample(t, presentation));
} else {
  for (const sample of ['H7', 'K4', 'D9'] as const) {
    test('41.4.5 ' + sample + ' current candidate, release evidence and narrow layout', (t) =>
      showSample(t, sample),
    );
  }
  for (const sample of ['B8', 'M3', 'U6'] as const) {
    test('41.4.5 shipping ' + sample + ' report evidence', (t) => shippingReport(t, sample));
  }
  test('41.4.5 shipping regression distinguishes an actual failed check', async (t) => {
    const f = await shippingTask(t, 'regression');
    await site(f.app, async (page, url) => {
      const read = page.waitForResponse(responseFor('task_report_get'));
      await page.goto(url + '/?project=p&report=' + f.taskId);
      const card = await (await read).json();
      assert.equal(card.taskId, f.taskId);
      assert.ok(card.checkResults.some((r: { status: string }) => r.status === 'fail'));
      const failed = (await gateRows(page, '未通过')).last();
      await tabTo(page, summaryOf(failed));
      await page.keyboard.press('Space');
      await failed.getByText('未通过', { exact: true }).last().waitFor();
      await narrow(page);
    });
  });
  decisionChecks();
}

function decisionChecks() {
  test('41.4.5 R1 missing target leaves rework available', async (t) => {
    const f = await completed(t);
    f.store.sql("UPDATE projects SET target_branch=NULL WHERE id='p'");
    await site(f.app, async (page, url) => {
      const card = await report(page, url, f.taskId);
      assert.equal(card.canEnqueue, false);
      assert.ok(card.enqueueDisabledReason);
      assert.equal(card.canRework, true);
      const blocked = enqueue(page);
      assert.ok(await blocked.isDisabled());
      assert.equal(await blocked.getAttribute('aria-describedby'), 'enqueue-disabled');
      assert.match(await page.locator('#enqueue-disabled').innerText(), /目标分支/);
      const writes: string[] = [];
      page.on('request', (req) => {
        if (req.url().endsWith('/api') && req.postDataJSON()?.method === 'merge_enqueue')
          writes.push('merge_enqueue');
      });
      await blocked.evaluate((el) => (el as HTMLButtonElement).click());
      assert.throws(
        () =>
          f.rpc('merge_enqueue', { ...card.decision.locator, idempotencyKey: 'missing-target' }),
        { status: 409 },
      );
      assert.equal(
        f.store.db.prepare('SELECT id FROM merge_entries WHERE task_id=?').get(f.taskId),
        undefined,
      );
      await tabTo(page, rework(page));
      await page.keyboard.press('Enter');
      await page.getByRole('textbox', { name: '退回原因' }).waitFor();
      assert.deepEqual(writes, []);
      await narrow(page);
      console.log('R1', card.enqueueDisabledReason, 'rework', card.canRework);
    });
  });

  for (const mode of ['R2', 'R3']) {
    test(
      '41.4.5 ' +
        mode +
        ' recheck ' +
        (mode === 'R2' ? 'channel' : 'report version') +
        ' at submit',
      async (t) => {
        const f = await completed(t);
        await site(f.app, async (page, url) => {
          const initial = await report(page, url, f.taskId);
          assert.ok(initial.canEnqueue && initial.canRework);
          const submissions: string[] = [];
          // Keep all HTTP responses real. Change the target only after the browser has
          // committed to the original request so that event-stream redraws cannot hide the race.
          await page.route('**/api', async (route) => {
            const { method, params } = route.request().postDataJSON();
            if (method === 'merge_enqueue') {
              submissions.push(params.reportVersion);
              if (mode === 'R3' && submissions.length === 1) {
                f.g(['branch', 'other-target']);
                f.rpc('target_branch_set', { projectId: 'p', branch: 'other-target' });
              }
            }
            await route.continue();
          });
          if (mode === 'R2') await page.setExtraHTTPHeaders({ 'X-Baton-Channel': 'mcp' });
          const result = page.waitForResponse(responseFor('merge_enqueue'));
          await enqueue(page).click();
          const response = await result;
          assert.equal(response.status(), mode === 'R2' ? 403 : 409);
          assert.deepEqual(submissions, [initial.reportVersion]);
          await page
            .getByRole('alert')
            .filter({ hasText: /报告已过期或权限已变化/ })
            .waitFor();
          assert.equal((await enqueue(page).count()) + (await rework(page).count()), 0);
          const latest = await report(page, url, f.taskId);
          if (mode === 'R2') {
            assert.equal(latest.canEnqueue, false);
            assert.equal(latest.canRework, false);
            assert.ok(await enqueue(page).isDisabled());
            assert.ok(await rework(page).isDisabled());
            assert.ok(latest.reworkDisabledReason && latest.enqueueDisabledReason);
          } else {
            assert.notEqual(latest.reportVersion, initial.reportVersion);
          }
          assert.equal(
            f.store.db.prepare('SELECT id FROM merge_entries WHERE task_id=?').get(f.taskId),
            undefined,
          );
          assert.equal(submissions.length, 1);
          console.log(
            mode,
            'HTTP',
            response.status(),
            'writes',
            0,
            'permissions',
            latest.canEnqueue,
            latest.canRework,
          );
        });
      },
    );
  }

  test('41.4.5 R4 rework stays bound to the candidate displayed before expiry', async (t) => {
    const f = await completed(t);
    const taskId = f.taskId;
    const taskCount = () => f.store.all('tasks').length;
    const before = taskCount();
    await site(f.app, async (page, url) => {
      const initial = await report(page, url, taskId);
      await rework(page).click();
      await page.getByRole('textbox', { name: '退回原因' }).fill('核对乘法的独立复审记录');
      // Inject an expired candidate binding solely in the disposable fixture.
      // No report or command response is constructed here.
      f.store.put('pipelines', taskId, { ...f.app.flow.get(taskId), candidateId: null });
      const result = page.waitForResponse(responseFor('task_rework'));
      await button(page, '确认退回修复').click();
      const response = await result;
      const sent = response.request().postDataJSON().params;
      assert.equal(response.status(), 409);
      assert.equal(sent.projectId, 'p');
      assert.equal(sent.taskId, taskId);
      assert.equal(sent.resultVersion, initial.decision.locator.resultVersion);
      for (const field of ['candidateId', 'specVersion', 'reportVersion']) {
        assert.ok(initial[field]);
        assert.equal(sent[field], initial[field]);
      }
      await page
        .getByRole('alert')
        .filter({ hasText: /报告已过期或权限已变化/ })
        .waitFor();
      assert.equal((await rework(page).count()) + (await enqueue(page).count()), 0);
      await page.reload();
      await page
        .getByText(/候选或验收版本不匹配/)
        .first()
        .waitFor();
      assert.ok(await enqueue(page).isDisabled());
      assert.ok(await rework(page).isDisabled());
      assert.equal(taskCount(), before);
      console.log('R4', response.status(), 'new tasks', taskCount() - before);
    });
  });

  test('41.4.5 N1-N3 cross-project item, invalid fingerprint, reconnect and expired link', async (t) => {
    const f = await routingFixture(t);
    await f.run();
    const taskId = await routingPeer(f, 'p2');
    const registry = new Registry(f.store);
    f.store.put('integrations', 'reviewer', {
      ...registry.get('reviewer'),
      fingerprint: 'fixture-stale',
    });
    await f.until(() => f.task(taskId).status === 'WAITING_INPUT');
    const needs = () =>
      (f.rpc('needs_you_list', { projectId: 'p2' }).items as NeedsYouItem[]).filter(
        (item) => item.taskId === taskId,
      );
    const [item] = needs();
    assert.equal(needs().length, 1);
    assert.ok(item.retry);
    const { requestId, decisionId } = item.retry;
    const reviewer = () =>
      f.rpc('agents_list', { taskId }).find((a: { id: string }) => a.id === 'reviewer').routing;
    assert.ok(reviewer().rejected.includes('identity_changed'));
    await site(f.app, async (page, url, disconnect) => {
      await page.goto(url + '/?project=p');
      await connected(page);
      const bell = page.getByRole('button', { name: /需要你决定，/ });
      await tabTo(page, bell);
      const notices = page.getByRole('dialog', { name: '通知' });
      const link = notices.getByRole('link', { name: /Verify a second product/ });
      for (const open of [false, true]) {
        await page.keyboard.press('Enter');
        await link.waitFor();
        assert.equal(await link.count(), 1);
        assert.match(await link.innerText(), /Other project.*切换项目/);
        await narrow(page);
        if (!open) {
          await page.keyboard.press('Escape');
          await notices.waitFor({ state: 'hidden' });
          assert.ok(await bell.evaluate((el) => el === document.activeElement));
        }
      }
      await link.press('Enter');
      const blocked = page.getByRole('region', { name: '派工受阻' });
      const verify = async () => {
        await blocked.waitFor();
        const params = new URL(page.url()).searchParams;
        for (const [field, value] of Object.entries({
          project: 'p2',
          running: taskId,
          itemId: item.itemId,
          requestId,
          decisionId,
        })) {
          assert.equal(params.get(field), value, field);
        }
        assert.equal(await blocked.getAttribute('data-request-id'), requestId);
        assert.equal(needs().length, 1);
        await narrow(page);
      };
      await verify();
      const original = page.url();
      await page.reload();
      await verify();
      console.log('N1', taskId, item.itemId, requestId, decisionId);
      await blocked.getByRole('button', { name: '前往 Agent 舰队' }).press('Enter');
      const details = button(page, '查看 reviewer 详情');
      // The fleet draws its focus outline on the entire article around the button.
      await tabTo(page, details, page.getByRole('article', { name: 'reviewer', exact: true }));
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'reviewer', exact: true });
      await dialog.getByText(/当前任务.*指纹已变化/).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('routingTask'), taskId);
      // Measure the drawer at rest, after its transform from outside the viewport.
      await dialog.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((a) => a.finished));
      });
      await narrow(page);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await details.evaluate((el) => el === document.activeElement));
      await page.getByRole('button', { name: /返回任务/ }).press('Enter');
      await verify();
      assert.equal(reviewer().selected, false);
      console.log('N2', reviewer().rejected);
      await connected(page);
      await page.context().setOffline(true);
      // Existing loopback event streams can outlive the browser's offline toggle.
      disconnect();
      await page.locator('header[data-connected="false"]').waitFor();
      f.rpc('tasks_cancel', { taskId });
      assert.equal(needs().length, 0);
      await page.context().setOffline(false);
      await connected(page);
      const closed = page.getByText(/原事项已处理/);
      await closed.waitFor();
      await page.goto(original);
      await closed.waitFor();
      assert.equal(await button(page, '重试派工').count(), 0);
      assert.equal(needs().length, 0);
      console.log('N3', f.task(taskId).status, 'items', needs().length);
    });
  });

  test('41.4.5 S1 delayed stop retains ownership across reload until confirmed', async (t) => {
    const f = await routingFixture(t);
    const taskId = f.taskId;
    const run = await holdRun(f, 'author');
    // Delay only this simulated writer's stop. The real service still owns the
    // cancellation request, reconciliation, task status and ownership release.
    const app = new App(f.store, f.dir, (id) => {
      const driver = f.app.drivers(id);
      assert.ok(driver instanceof FakeDriver);
      if (id === 'author') driver.stopConfirmed = false;
      return driver;
    });
    const view = () => f.rpc('tasks_get', { taskId });
    const held = () =>
      f.store.db.prepare('SELECT run_id FROM ownership WHERE task_id=?').get(taskId)?.run_id;
    assert.deepEqual(view().execution.allowedActions, ['tasks_cancel']);
    await site(app, async (page, url) => {
      await page.goto(url + '/?project=p&running=' + taskId);
      const cancel = button(page, '取消任务');
      await cancel.click();
      const response = page.waitForResponse(responseFor('task_stop_request'));
      await button(page, '确定取消').click();
      const receipt = await (await response).json();
      assert.equal(receipt.accepted, true);
      assert.equal(receipt.executionHeld, true);
      assert.equal(receipt.stopConfirmed, false);
      assert.equal(receipt.attemptId, run);
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        await page
          .getByRole('region', { name: '停写进度' })
          .filter({ hasText: /已收到取消请求.*(等待停写确认|等待核对停写)/ })
          .first()
          .waitFor();
        assert.equal(await cancel.count(), 0);
        assert.doesNotMatch(await page.getByRole('main').innerText(), /已取消|已确认停写/);
        const { task, execution } = view();
        assert.notEqual(task.status, 'CANCELLED');
        assert.equal(execution.stopConfirmed, false);
        assert.equal(execution.stopRequested, true);
        assert.equal(execution.attemptId, run);
        assert.equal(held(), run);
        console.log(
          'S1',
          taskId,
          execution.state,
          'held',
          held() === run,
          'stopped',
          execution.stopConfirmed,
        );
        await narrow(page);
      }
      f.release('author', run);
      await page.getByText('已取消', { exact: true }).first().waitFor();
      assert.equal(view().task.status, 'CANCELLED');
      assert.equal(view().execution.stopConfirmed, true);
      assert.equal(held(), undefined);
      console.log('S1', view().task.status, 'stopped', view().execution.stopConfirmed);
    });
  });
}
