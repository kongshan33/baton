// Covers real-Chrome end-to-end for the Web console (was tests/web.test.ts).
/**
 * End-to-end checks of the Web console in a real Chrome against the real service and a seeded store.
 * No model is called. Skipped when Chrome is not installed (set BATON_CHROME to point at it).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { startWebFixture, type Scenario } from '../fixtures/web-fixture.js';
const CHROME =
  process.env.BATON_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const skip = existsSync(CHROME) ? false : 'Chrome is not installed';
const built = existsSync('apps/web/dist/index.html');
const options = { skip };
let browser: Browser;
test.before(async () => {
  if (skip) return;
  assert.ok(built, 'apps/web/dist is missing; run `npm run build:web` first');
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});
test.after(async () => {
  await browser?.close();
});
/** Opens a page that records every CSP violation and uncaught page error. */
async function open(context: BrowserContext) {
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) problems.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => problems.push('page error: ' + e.message));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error('Content Security Policy violation: ' + e.violatedDirective),
    );
  });
  return { page, problems };
}
async function withFixture(
  scenario: Scenario,
  fn: (f: Awaited<ReturnType<typeof startWebFixture>>) => Promise<void>,
) {
  const f = await startWebFixture(scenario);
  try {
    await fn(f);
  } finally {
    await f.close();
  }
}
const needsCount = (page: Page) =>
  page.locator('section[aria-labelledby="h-needs"] h2 + span').innerText();
test(
  'one-time link signs in and the page shows needs, tasks and the live connection',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN' });
      const { page, problems } = await open(context);
      await page.goto(f.link());
      await page.getByRole('heading', { name: /今天交给 Baton 什么/ }).waitFor();
      await page.getByText('后台运行中').waitFor();
      assert.equal(await needsCount(page), '3');
      assert.equal(await page.locator('ul > li').count(), 6);
      assert.match(await page.locator('article').innerText(), /整理缓冲区桥接的错误提示/);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.deepEqual(problems, []);
      await context.close();
    });
  },
);
test(
  'the token form signs in when no link is used, and a wrong token is refused',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.host.url);
      await page.getByRole('heading', { name: '连接本地工作台' }).waitFor();
      await page.getByLabel('本地访问令牌').fill('not-the-token');
      await page.getByRole('button', { name: '连接工作台' }).click();
      await page
        .getByRole('alert')
        .filter({ hasText: /credential|invalid|authentication/i })
        .waitFor();
      await page.getByLabel('本地访问令牌').fill(f.token);
      await page.getByRole('button', { name: '连接工作台' }).click();
      await page.getByRole('heading', { name: /今天交给 Baton 什么/ }).waitFor();
      assert.deepEqual(
        problems.filter((p) => !/401|403/.test(p)),
        [],
      );
      await context.close();
    });
  },
);
test('"later" cycles the cards and keeps keyboard focus', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    const card = page.locator('article');
    await card.waitFor();
    const first = await card.locator('b').innerText();
    await page.getByRole('button', { name: '稍后' }).focus();
    await page.keyboard.press('Enter');
    assert.notEqual(await card.locator('b').innerText(), first);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), '稍后');
    await context.close();
  });
});
test('events from the service update the page without a reload', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByText('后台运行中').waitFor();
    assert.equal(await needsCount(page), '3');
    f.seed('p', '实时出现的任务', { status: 'RUNNING', phase: 'VERIFY' }, '这是新问题吗？');
    await page.getByText('实时出现的任务').first().waitFor({ timeout: 10000 });
    assert.equal(await needsCount(page), '4');
    assert.equal(await page.getByText('7 个任务').count(), 1);
    await context.close();
  });
});
test('a reload resumes the event stream from the stored cursor', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    const urls: string[] = [];
    page.on('request', (r) => r.url().includes('/events') && urls.push(r.url()));
    await page.goto(f.link());
    await page.getByText('后台运行中').waitFor();
    f.seed('p', '游标任务', {});
    await page.getByText('游标任务').first().waitFor({ timeout: 10000 });
    await page.reload();
    await page.getByText('后台运行中').waitFor();
    const after = (u: string) => new URL(u).searchParams.get('after');
    assert.equal(after(urls[0]), '0');
    assert.notEqual(after(urls.at(-1)!), '0', 'the reload should resume, not replay from zero');
    await context.close();
  });
});
test(
  'submitting a task through the dialog creates it and shows it in the list',
  options,
  async () => {
    await withFixture('empty', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.link());
      await page.getByText('没有进行中的任务。').waitFor();
      await page.getByLabel('用一句话描述目标').fill('补充字幕导出');
      await page.getByRole('button', { name: '交给 Baton' }).click();
      const dialog = page.getByRole('dialog', { name: '确认任务' });
      await dialog.waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute('name')),
        'scope',
      );
      await dialog.getByLabel('修改范围').fill('apps/extension');
      await dialog.getByLabel(/验收条件/).fill('测试通过\n构建通过');
      await dialog.getByRole('button', { name: '确认并启动' }).click();
      await page.getByText('已提交任务「补充字幕导出」。').waitFor();
      await page.locator('ul > li', { hasText: '补充字幕导出' }).waitFor({ timeout: 10000 });
      assert.equal(await dialog.isVisible(), false);
      assert.equal(await page.getByLabel('用一句话描述目标').inputValue(), '');
      assert.deepEqual(problems, []);
      await context.close();
    });
  },
);
test('Escape closes the confirmation dialog and the panels', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByLabel('用一句话描述目标').fill('任意目标');
    await page.getByRole('button', { name: '交给 Baton' }).click();
    const dialog = page.getByRole('dialog', { name: '确认任务' });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Agent', exact: true }).click();
    const agentDialog = page.getByRole('dialog', { name: '项目 Agent' });
    await agentDialog.waitFor();
    await page.keyboard.press('Escape');
    await agentDialog.waitFor({ state: 'hidden' });
    await context.close();
  });
});
test('the Agent panel lists agents and sign-out returns to the login form', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page, problems } = await open(context);
    await page.goto(f.link());
    await page.getByRole('button', { name: 'Agent', exact: true }).click();
    await page.getByRole('dialog', { name: '项目 Agent' }).waitFor();
    await page.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '设置' }).click();
    await page.getByRole('tab', { name: '全局设置' }).click();
    await page.getByRole('button', { name: '退出工作台' }).click();
    await page.getByRole('heading', { name: '连接本地工作台' }).waitFor();
    assert.deepEqual(
      problems.filter((p) => !/401/.test(p)),
      [],
    );
    await context.close();
  });
});
test('a project switch loads that project', options, async () => {
  await withFixture('multi', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByText('Alpha：正在推进').first().waitFor();
    assert.equal(await page.getByText('Beta：等待处理').count(), 0);
    await page.getByLabel('当前项目').selectOption('beta');
    await page.waitForURL(/project=beta/);
    await page.getByText('Beta：等待处理').first().waitFor();
    assert.equal(await page.getByText('Alpha：正在推进').count(), 0);
    await context.close();
  });
});
test('all tasks link opens the in-page AllTasksView for the project', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByRole('link', { name: '全部任务 →' }).click();
    await page.waitForURL(/allTasks=1/);
    await page.getByRole('heading', { name: '全部任务' }).waitFor();
    await page.getByText('整理缓冲区桥接的错误提示').first().waitFor();
    assert.match(await page.title(), /Baton/);
    await context.close();
  });
});
test('the mobile layout has no horizontal scrolling', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByText('整理缓冲区桥接的错误提示').first().waitFor();
    const { scroll, inner } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
    }));
    assert.ok(scroll <= inner, `page is ${scroll}px wide in a ${inner}px viewport`);
    await context.close();
  });
});
test('with reduced motion requested, nothing keeps animating', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByText('整理缓冲区桥接的错误提示').first().waitFor();
    await page.waitForTimeout(200);
    const running = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === 'running' &&
              (a.effect?.getComputedTiming().iterations ?? 1) === Infinity,
          ).length,
    );
    assert.equal(running, 0);
    await context.close();
  });
});
