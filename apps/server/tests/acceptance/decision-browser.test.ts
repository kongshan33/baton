/** Standalone 41.4 browser checks. No production data, stubbed HTTP responses or human results. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { chromium, type Locator, type Page, type Response } from 'playwright-core';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Registry } from '../../src/agents/registry.js';
import type { CheckRun, DeliveryAssurance } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { provision } from '../../src/server/auth.js';
import { serve } from '../../src/server/server.js';
import type { NeedsYouItem } from '../../src/server/types.js';
import { holdRun, routingFixture, routingPeer } from './trusted-delivery.js';

const chrome =
  process.env.BATON_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const presentation = process.env.BATON_DECISION_SAMPLE;
type Sample = 'K4' | 'D9' | 'H7';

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
    assert.ok((await summary.innerText()).includes(card.assurance.candidateId.slice(0, 8)));
    if (sample === 'D9') {
      assert.match(await summary.innerText(), /原始证据已清除/);
      assert.match(await summary.innerText(), /AC-2/);
      assert.equal(card.canEnqueue, false);
      assert.equal(await enqueue(page).count(), 0);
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
      await summary.getByText(/原始证据已清除/).waitFor();
      await page
        .getByText(/候选验收证据已失效/)
        .first()
        .waitFor();
      assert.equal(await enqueue(page).count(), 0);
      assert.ok(await rework(page).isEnabled());
    }
    if (sample === 'H7') {
      const evidence = summary.getByRole('link', { name: /核对候选/ });
      await tabTo(page, evidence);
      await page.keyboard.press('Enter');
      await page.waitForURL(/#delivery-assurance$/);
      await page.locator('#delivery-assurance').waitFor();
      await page.reload();
      await page
        .getByTestId('decision-summary')
        .getByText(new RegExp(card.assurance.candidateId.slice(0, 8)))
        .first()
        .waitFor();
      assert.ok(await enqueue(page).isEnabled());
      assert.ok(await rework(page).isEnabled());
    }
  });
}

if (presentation) {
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
      assert.equal(await enqueue(page).count(), 0);
      await page
        .getByTestId('report-view')
        .getByText(/目标分支/)
        .first()
        .waitFor();
      await tabTo(page, rework(page));
      await page.keyboard.press('Enter');
      await page.getByPlaceholder('填写退回原因').waitFor();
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
            .getByText(/请刷新/)
            .first()
            .waitFor();
          const latest = await report(page, url, f.taskId);
          if (mode === 'R2') {
            assert.equal(latest.canEnqueue, false);
            assert.equal(latest.canRework, false);
            assert.equal((await enqueue(page).count()) + (await rework(page).count()), 0);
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
      await button(page, '确认退回').click();
      const response = await result;
      const sent = response.request().postDataJSON().params;
      assert.equal(response.status(), 409);
      assert.equal(sent.projectId, 'p');
      assert.equal(sent.taskId, taskId);
      for (const field of ['candidateId', 'specVersion', 'reportVersion']) {
        assert.ok(initial[field]);
        assert.equal(sent[field], initial[field]);
      }
      await page
        .getByRole('alert')
        .filter({ hasText: /原操作已过期/ })
        .waitFor();
      await page
        .getByText(/候选或验收版本不匹配/)
        .first()
        .waitFor();
      assert.equal((await rework(page).count()) + (await enqueue(page).count()), 0);
      await page.reload();
      await page
        .getByText(/候选或验收版本不匹配/)
        .first()
        .waitFor();
      assert.equal((await rework(page).count()) + (await enqueue(page).count()), 0);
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
      const bell = page.getByRole('button', { name: /需要你处理的事项，/ });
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
      const response = page.waitForResponse(responseFor('tasks_cancel'));
      await button(page, '确定取消').click();
      const receipt = await (await response).json();
      assert.equal(receipt.stopRequested, 'cancel');
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        await page
          .getByRole('status')
          .filter({ hasText: /已请求停止.*(等待停写确认|仍保留占用)/ })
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
