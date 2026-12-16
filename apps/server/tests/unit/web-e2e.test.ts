import { harnessPython } from '../../src/domain/harness-python.js';
import { chromeLaunch, testChrome } from '../support/chrome.js';
import { commandCenterRpc } from '../support/draft-rpc.js';
// Covers real-Chrome end-to-end for the Web console (was tests/web.test.ts).
/**
 * End-to-end checks of the Web console in a real Chrome against the real service and a seeded store.
 * No model is called. Skipped when Chrome is not installed (set BATON_CHROME to point at it).
 */
import test from 'node:test';
import { tickAndWait } from '../support/tick.js';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { selectQaAuthorForTask } from '../../src/workflow/author-tests.js';
import { Registry } from '../../src/agents/registry.js';
import { allObservations, appendObservation } from '../../src/store/observations.js';
import { codexQaProvider } from '../fixtures/codex-qa-provider.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
import { Workflow } from '../../src/workflow/workflow.js';
import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import { REQUIRED_CAPABILITIES, resolveLauncher } from '../../src/domain/integration.js';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { routingFixture, routingPeer, holdRun } from '../acceptance/trusted-delivery.js';
import { projectFixture, scenario as deliveryFixture } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { Auth, provision } from '../../src/server/auth.js';
import { writeDiscovery, PROTOCOL_VERSION } from '../../src/server/discovery.js';
import { menubarStatus } from '../../src/server/menubar-status.js';
import type {
  AgentView,
  NeedsYouListView,
  Principal,
  ResolveAction,
} from '../../src/server/types.js';
import type { InputRequest } from '../../src/domain/types.js';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { startWebFixture, type Scenario } from '../fixtures/web-fixture.js';
const CHROME = testChrome();
const skip = existsSync(CHROME) ? false : 'Chrome is not installed';
const built = existsSync('apps/web/dist/index.html');
const options = { skip };
let browser: Browser;
test.before(async () => {
  if (skip) return;
  assert.ok(built, 'apps/web/dist is missing; run `npm run build:web` first');
  browser = await chromium.launch(chromeLaunch(CHROME));
});
test.after(async () => {
  await browser?.close();
});
// Browser links are redeemed against the provisioned principal, including its token hash.
function browserOwner(dir: string, projects: string[]) {
  const [owner] = provision(dir, [{ id: 'owner', role: 'owner', projects }]);
  return new Auth(dir).principal(readFileSync(owner.tokenFile, 'utf8').trim());
}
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
const decisions = (page: Page) => page.locator('section[aria-labelledby="h-needs"]');
const needsCount = (page: Page) => decisions(page).locator('h2 > span').innerText();
const projectedTasks = (page: Page) =>
  page.locator(
    'main section:is([aria-labelledby="h-drafts"], [aria-labelledby="h-run"]) > ul > li',
  );

async function deferFirst(page: Page) {
  const deck = decisions(page);
  const card = deck.getByRole('article');
  const title = await card.locator('strong').first().innerText();
  await card.getByRole('button', { name: '稍后', exact: true }).press('Enter');
  await card.locator('strong').first().filter({ hasNotText: title }).waitFor();
  assert.notEqual(await card.locator('strong').first().innerText(), title);
  assert.equal(await needsCount(page), '2');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'h-needs');
}
const bellName = '需要你决定，2 项，等你验收，0 项';
test(
  'one-time link signs in and the page shows needs, tasks and the live connection',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN' });
      const { page, problems } = await open(context);
      await page.goto(f.link());
      await page.getByRole('heading', { name: '今天想完成什么？' }).waitFor();
      await page.locator('header[data-connected="true"]').waitFor();
      assert.equal(
        await page
          .getByRole('banner')
          .getByText(/后台运行中|本地模式/)
          .count(),
        0,
      );
      assert.equal(await needsCount(page), '2');
      assert.equal(await projectedTasks(page).count(), 4);
      assert.equal(await decisions(page).getByRole('article').count(), 1);
      assert.match(await decisions(page).innerText(), /应该保留旧的错误码吗？/);
      assert.match(await decisions(page).innerText(), /还有 1 项/);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.deepEqual(problems, []);
      await context.close();
    });
  },
);
test(
  'opening the local loopback URL enters the console directly without a token form',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.host.url);
      await page.getByRole('heading', { name: '今天想完成什么？', exact: true }).waitFor();
      await page.locator('header[data-connected="true"]').waitFor();
      assert.equal(await page.getByLabel('本地访问令牌').count(), 0);
      assert.deepEqual(problems, []);
      await context.close();
    });
  },
);
test('"later" cycles the cards and keeps keyboard focus', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await deferFirst(page);
    await context.close();
  });
});
test(
  'legacy agent, needs and report links resolve within the project and through browser history',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      f.seed('p', '已归档的发布汇报', { status: 'DONE' });
      const context = await browser.newContext({ locale: 'zh-CN' });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link('/?project=p&view=agents'));
        await page.getByRole('heading', { name: 'Agent 舰队' }).waitFor();
        assert.equal(
          await page
            .getByRole('link', { name: 'Agent 舰队', exact: true })
            .getAttribute('aria-current'),
          'page',
        );
        await page.goto(f.host.url + '/?project=p&view=needs');
        const deck = decisions(page);
        await deck.getByRole('link', { name: '处理', exact: true }).first().waitFor();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'h-needs');
        const summary = await deck.locator('article p').first().innerText();
        await page.getByRole('button', { name: '需要你决定，2 项，等你验收，1 项' }).click();
        await page
          .getByRole('dialog', { name: '通知' })
          .getByText(summary, { exact: true })
          .waitFor();
        await page.keyboard.press('Escape');
        await page.goto(f.host.url + '/?project=p&view=report');
        await page.getByRole('heading', { name: '全部任务' }).waitFor();
        assert.equal(
          await page
            .getByRole('button', { name: '已完成', exact: true })
            .getAttribute('aria-pressed'),
          'true',
        );
        await page.getByRole('button', { name: /已归档的发布汇报/ }).waitFor();
        assert.equal(await page.getByRole('button', { name: /给扩展增加字幕导出/ }).count(), 0);
        await page.reload();
        await page.getByRole('heading', { name: '全部任务' }).waitFor();
        await page.goBack();
        await deck.getByRole('heading', { name: /需要你决定/ }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('project'), 'p');
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test('events from the service update the page without a reload', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await page.locator('header[data-connected="true"]').waitFor();
    assert.equal(await needsCount(page), '2');
    f.seed('p', '实时出现的任务', { status: 'RUNNING', phase: 'VERIFY' }, '这是新问题吗？');
    await decisions(page).getByText('还有 2 项').waitFor({ timeout: 10000 });
    assert.equal(await needsCount(page), '3');
    assert.equal(await projectedTasks(page).count(), 4);
    await context.close();
  });
});
test(
  'a reload keeps the current Today layout while the first snapshot is in flight',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' });
      let release!: () => void;
      const pending = new Promise<void>((done) => {
        release = done;
      });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());
        await decisions(page).waitFor();
        await page.route('**/api', async (route) => {
          if (route.request().postDataJSON().method === 'today_get') await pending;
          await route.continue();
        });
        await page.reload();
        const input = page.getByRole('textbox', { name: '用一句话描述目标' });
        await input.waitFor();
        assert.equal(await page.getByRole('heading', { name: /今天交给 Baton 什么/ }).count(), 0);
        assert.equal(await page.getByRole('heading', { name: '进行中', exact: true }).count(), 0);
        assert.ok(await page.getByRole('heading', { name: '今天想完成什么？' }).isVisible());
        assert.equal(await page.getByText('正在加载今天的事项…').count(), 1);
        await page.evaluate(() => document.fonts.ready);
        await input.fill('输入内容保留');
        const before = await input.boundingBox();
        release();
        await decisions(page).waitFor();
        assert.equal(await page.getByText('正在加载今天的事项…').count(), 0);
        assert.equal(await input.inputValue(), '输入内容保留');
        assert.ok(await input.evaluate((el) => el === document.activeElement));
        const after = await input.boundingBox();
        assert.ok(before && after && Math.abs(before.y - after.y) < 1);
        assert.deepEqual(problems, []);
      } finally {
        release();
        await context.close();
      }
    });
  },
);
test('a reload resumes the event stream from the stored cursor', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    const urls: string[] = [];
    page.on('request', (r) => r.url().includes('/events') && urls.push(r.url()));
    await page.goto(f.link());
    await page.locator('header[data-connected="true"]').waitFor();
    f.seed('p', '游标任务', {});
    await page.getByText('游标任务').first().waitFor({ timeout: 10000 });
    await page.reload();
    await page.locator('header[data-connected="true"]').waitFor();
    const after = (u: string) => new URL(u).searchParams.get('after');
    assert.equal(after(urls[0]), '0');
    assert.notEqual(after(urls.at(-1)!), '0', 'the reload should resume, not replay from zero');
    await context.close();
  });
});
test(
  'edited acceptance criteria survive a reload of the revision preview until cancellation',
  options,
  async () => {
    await withFixture('empty', async (f) => {
      const task = f.seed('p', '修改字幕验收', {
        status: 'RUNNING',
        acceptance: ['导出字幕', '导出时间戳'],
        acceptanceIds: ['AC-1', 'AC-2'],
      });
      const context = await browser.newContext({ locale: 'zh-CN' });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());
        await page
          .locator('section[aria-labelledby="h-run"] li')
          .filter({ hasText: '修改字幕验收' })
          .getByRole('button')
          .click();
        await page.getByRole('button', { name: '更多操作', exact: true }).click();
        await page.getByRole('button', { name: '修改契约', exact: true }).click();
        const panel = page.getByRole('dialog', { name: '修改契约' });
        await panel.getByLabel('AC-1', { exact: true }).fill('导出中文字幕');
        await panel.getByRole('button', { name: '删除 AC-2' }).click();
        await panel.getByRole('button', { name: '预览修改影响' }).click();
        const preview = panel.getByTestId('revision-preview');
        assert.equal(await preview.locator('ins').innerText(), '导出中文字幕');
        await page.reload();
        assert.equal(await preview.locator('del').innerText(), '导出字幕 · 导出时间戳');
        assert.equal(await preview.locator('ins').innerText(), '导出中文字幕');
        await preview.getByRole('button', { name: '取消修改' }).click();
        await panel.waitFor({ state: 'hidden' });
        assert.deepEqual(f.store.get<typeof task>('tasks', task.id)?.acceptance, task.acceptance);
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test('an open task detail refreshes in place on a project event', options, async () => {
  await withFixture('empty', async (f) => {
    const context = await browser.newContext();
    try {
      const { page } = await open(context);
      await page.goto(f.link());
      await page.locator('header[data-connected="true"]').waitFor();
      const task = f.seed('p', '详情刷新前', { status: 'RUNNING' });
      await page
        .locator('section[aria-labelledby="h-run"] li')
        .filter({ hasText: '详情刷新前' })
        .getByRole('button')
        .click();
      await page.getByRole('heading', { name: '详情刷新前' }).waitFor();
      f.store.put('tasks', task.id, { ...task, goal: '详情刷新后' });
      f.app.emit('p', 'fixture.changed', { taskId: task.id }, task.id);
      await page.getByRole('heading', { name: '详情刷新后' }).waitFor({ timeout: 10000 });
    } finally {
      await context.close();
    }
  });
});
test(
  'task detail centers long criteria and keeps disclosure motion optional',
  options,
  async () => {
    await withFixture('empty', async (f) => {
      const text = '恢复编辑后保留所有未提交内容，并在窄屏显示完整验收结果。'.repeat(3);
      const task = f.seed('p', '核对验收条件', {
        status: 'RUNNING',
        phase: 'IMPLEMENT',
        acceptance: [text],
        acceptanceIds: ['AC-1'],
      });
      const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'no-preference' });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.host.url + '/?running=' + task.id);
        const summary = page.getByRole('tabpanel').locator('summary').filter({ hasText: text });
        await summary.waitFor();
        for (const width of [1280, 320]) {
          await page.setViewportSize({ width, height: 844 });
          const centers = await summary.evaluate((el) =>
            Array.from(el.children, (child) => {
              const rect = child.getBoundingClientRect();
              return rect.y + rect.height / 2;
            }),
          );
          assert.equal(centers.length, 3);
          assert.ok(Math.max(...centers) - Math.min(...centers) < 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        }
        const detail = summary.locator('..');
        const toggle = async (key: string, opened: boolean) => {
          await summary.press(key);
          assert.equal(await detail.evaluate((el) => el.hasAttribute('open')), opened);
          await detail.evaluate(async (el) => {
            await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished));
          });
          assert.equal(await summary.evaluate((el) => el === document.activeElement), true);
        };
        const duration = () =>
          detail.evaluate((el) => getComputedStyle(el, '::details-content').transitionDuration);
        const supportsMotion = await page.evaluate(
          () =>
            CSS.supports('interpolate-size: allow-keywords') &&
            CSS.supports('selector(details::details-content)'),
        );
        if (supportsMotion) assert.notEqual(await duration(), '0s');
        await toggle('Enter', true);
        await toggle('Space', false);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        if (supportsMotion) assert.equal(await duration(), '0s');
        await toggle('Space', true);
        await toggle('Enter', false);
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test(
  'a blank manual draft persists the saved contract after reload and can be discarded',
  options,
  async () => {
    await withFixture('empty', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.link());
      await page.getByRole('heading', { name: '没有需要你决定的事' }).waitFor();
      await page.getByRole('button', { name: '手工填写契约' }).click();
      const form = page.getByTestId('manual-edit-form');
      assert.equal(await form.getByLabel('目标').inputValue(), '');
      await form.getByLabel('目标').fill('补充字幕导出');
      await form.getByLabel('修改范围').fill('README.md');
      await form.getByLabel(/验收条件/).fill('测试通过\n构建通过');
      for (const ac of ['AC-1', 'AC-2'])
        await form.getByLabel(ac + ' 验证方式').selectOption('review');
      await form.getByRole('button', { name: '保存契约字段' }).click();
      await form.waitFor({ state: 'hidden' });
      await page.reload();
      await page.getByRole('button', { name: '手工编辑' }).click();
      assert.equal(await form.getByLabel('目标').inputValue(), '补充字幕导出');
      assert.equal(await form.getByLabel(/验收条件/).inputValue(), '测试通过\n构建通过');
      await page.getByRole('button', { name: '丢弃草稿', exact: true }).click();
      await page.getByRole('button', { name: '确认丢弃草稿和未保存内容' }).click();
      await page.getByLabel('用一句话描述目标').waitFor();
      assert.deepEqual(problems, []);
      await context.close();
    });
  },
);
test(
  'one sentence opens an editable draft and shows the coordinator availability after dispatch',
  options,
  async () => {
    // The first-goal wizard saves a manual draft. Dispatch auto-drafting in an established project.
    await withFixture('busy', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.link());
      const goal = page.getByLabel('用一句话描述目标');
      await page.getByRole('button', { name: '交给 Baton' }).waitFor();
      await goal.fill('调查字幕导出');
      await goal.press('Enter');
      await page.waitForURL(/draft=/);
      const taskId = new URL(page.url()).searchParams.get('draft');
      assert.ok(taskId);
      const draft = f.store.get<{ status: string; goal: string }>('tasks', taskId);
      assert.equal(draft?.status, 'DRAFT');
      assert.equal(draft.goal, '调查字幕导出');
      await page.getByText('协调者暂时不可用', { exact: true }).waitFor();
      const manual = page.getByRole('button', { name: '手工填写契约', exact: true });
      await manual.waitFor();
      // The coordinator can become unavailable after the draft's initial render.
      const form = page.getByTestId('manual-edit-form');
      if (!(await form.isVisible())) await manual.click();
      const field = form.getByRole('textbox', {
        name: '目标',
        exact: true,
      });
      assert.equal(await field.inputValue(), '调查字幕导出');
      assert.ok(await field.isEditable());
      await field.fill('调查字幕导出失败');
      assert.equal(await field.inputValue(), '调查字幕导出失败');
      assert.deepEqual(problems, []);
      await context.close();
    });
  },
);
test('Escape closes the fleet dialog', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext();
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByRole('link', { name: 'Agent 舰队', exact: true }).click();
    await page.getByRole('button', { name: '添加 ACP Agent' }).click();
    const agentDialog = page.getByRole('dialog', { name: '添加 ACP Agent' });
    await agentDialog.waitFor();
    await page.keyboard.press('Escape');
    await agentDialog.waitFor({ state: 'hidden' });
    await context.close();
  });
});
test(
  'the Agent panel lists agents and sign-out reconnects without a token form',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.link());
      await page.getByRole('link', { name: 'Agent 舰队', exact: true }).click();
      await page.getByRole('heading', { name: 'Agent 舰队' }).waitFor();
      await page.getByRole('article').first().waitFor();
      assert.equal(new URL(page.url()).searchParams.get('view'), 'agents');
      await page.getByRole('link', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '全局设置' }).click();
      await page.getByRole('button', { name: '退出工作台' }).click();
      await page.getByRole('heading', { name: '设置' }).waitFor();
      assert.equal(await page.getByLabel('本地访问令牌').count(), 0);
      assert.deepEqual(
        problems.filter((p) => !/401/.test(p)),
        [],
      );
      await context.close();
    });
  },
);
async function openAgentDetails(page: Page, name: string) {
  const summary = page.getByRole('article', { name, exact: true });
  await summary.getByRole('button', { name: '查看 ' + name + ' 详情' }).click();
  const details = page.getByRole('dialog', { name, exact: true });
  await details.waitFor();
  return details;
}

test('mobile fleet adds a missing ACP command and removes the failed setup', options, async () => {
  await withFixture('empty', async (f) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    try {
      const { page, problems } = await open(context);
      await page.goto(f.link());
      const menu = page.getByRole('button', { name: '打开导航' });
      await menu.click();
      const drawer = page.getByRole('dialog', { name: '侧边导航' });
      assert.equal(await drawer.locator(':focus').count(), 1);
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      assert.equal(await menu.evaluate((el) => el === document.activeElement), true);
      await menu.click();
      await page.getByRole('link', { name: 'Agent 舰队', exact: true }).click();
      await drawer.waitFor({ state: 'hidden' });
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      await page.getByRole('button', { name: '添加 ACP Agent' }).click();
      const dialog = page.getByRole('dialog', { name: '添加 ACP Agent' });
      await dialog.getByLabel('启动命令').fill('/baton-no-such-fleet-command');
      await dialog.getByLabel('独立审查').check();
      await dialog.getByLabel('QA 撰写者').check();
      await dialog.getByLabel('名称（可选）', { exact: true }).fill('连接测试');
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().postData()?.includes('"integrations_add"') === true,
        ),
        dialog.getByRole('button', { name: '保存并检查连接' }).click(),
      ]);
      assert.equal(response.ok(), true);
      assert.deepEqual(response.request().postDataJSON().params.roles, ['reviewer', 'qa_author']);
      const card = page.getByRole('article', { name: '连接测试' });
      await card.getByText('未找到启动命令').waitFor();
      const bounds = await card.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
      const trigger = card.getByRole('button');
      const panel = await openAgentDetails(page, '连接测试');
      await panel.getByText('连接检查失败 · 命令未找到').waitFor();
      assert.equal(await panel.getByText('声明支持 · 未验证 · 不派单').count(), 1);
      const size = await panel.boundingBox();
      assert.ok(size && size.width <= 390);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'detached' });
      assert.ok(await trigger.evaluate((el) => el === document.activeElement));
      await openAgentDetails(page, '连接测试');
      await panel.getByRole('button', { name: '移除 Agent' }).click();
      await panel.getByRole('button', { name: '确认移除' }).click();
      await card.waitFor({ state: 'detached' });
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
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
    const { page, problems } = await open(context);
    await page.goto(f.link());
    await page.getByRole('link', { name: '全部任务 →' }).click();
    await page.waitForURL(/allTasks=1/);
    await page.getByRole('heading', { name: '全部任务' }).waitFor();
    await page.getByText('整理缓冲区桥接的错误提示').first().waitFor();
    const stats = page
      .locator('details')
      .filter({ has: page.getByText('统计与导出 CSV', { exact: true }) });
    assert.equal(await stats.getAttribute('open'), null);
    await stats.locator('summary').click();
    await stats.getByRole('button', { name: '7 天' }).click();
    const pending = page.waitForEvent('download');
    await stats.getByRole('link', { name: '导出 CSV' }).click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), 'baton-stats-7d.csv');
    assert.match(
      readFileSync((await download.path())!, 'utf8'),
      /project,from,to,terminal,done,failed/,
    );
    assert.deepEqual(problems, []);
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
    const menu = page.getByRole('button', { name: '打开导航' });
    const drawer = page.getByRole('dialog', { name: '侧边导航' });
    await menu.click();
    assert.equal(await drawer.evaluate((el) => getComputedStyle(el).transitionDuration), '0.3s');
    assert.equal((await drawer.boundingBox())?.width, 256);
    await page.mouse.click(350, 200);
    await drawer.waitFor({ state: 'hidden' });
    await menu.click();
    await page.setViewportSize({ width: 1024, height: 844 });
    await drawer.waitFor({ state: 'detached' });
    const sidebar = page.getByRole('complementary', { name: '侧边导航' });
    assert.equal((await sidebar.boundingBox())?.width, 256);
    assert.equal((await page.getByRole('banner').boundingBox())?.height, 50);
    const close = page.getByRole('button', { name: '关闭导航' });
    await close.click();
    // The desktop sidebar stays mounted for the slide-out and preserves its scroll position.
    await page.waitForFunction(() => {
      const panel = document.querySelector('aside');
      return panel?.inert && panel.getBoundingClientRect().right <= 0;
    });
    assert.ok(await menu.evaluate((el) => el === document.activeElement));
    await menu.click();
    await page.waitForFunction(() => {
      const panel = document.querySelector('aside');
      return panel && !panel.inert && panel.getBoundingClientRect().left === 0;
    });
    assert.ok(await close.evaluate((el) => el === document.activeElement));
    await page.setViewportSize({ width: 1023, height: 844 });
    await menu.waitFor();
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await context.close();
  });
});
test(
  'shared controls and headings use the desktop scale and readable secondary text',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: 'zh-CN',
      });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());
        const goal = page.getByLabel('用一句话描述目标');
        // Both paints are neutral alpha grays. Composite the hint over the composer over white.
        const contrast = await goal.evaluate((el) => {
          function composite(color: string, background: number) {
            const [gray, , , alpha = 1] = color.match(/[\d.]+/g)!.map(Number);
            return Math.round(gray * alpha + background * (1 - alpha));
          }
          const lum = (gray: number) => ((gray / 255 + 0.055) / 1.055) ** 2.4;
          const fill = composite(getComputedStyle(el.parentElement!).backgroundColor, 255);
          const hint = composite(getComputedStyle(el, '::placeholder').color, fill);
          return (lum(fill) + 0.05) / (lum(hint) + 0.05);
        });
        assert.ok(contrast >= 4.5, 'placeholder contrast ' + contrast);
        const type = (el: Element) => {
          const { fontSize, fontWeight } = getComputedStyle(el);
          return [fontSize, fontWeight];
        };
        assert.deepEqual(await page.locator('main h1').evaluate(type), ['26px', '500']);
        assert.deepEqual(await goal.evaluate(type), ['16px', '400']);
        assert.deepEqual(
          await goal.evaluate((el) => {
            const form = el.closest('form')!;
            return [form.offsetHeight, form.offsetWidth, getComputedStyle(form).backgroundColor];
          }),
          [172, 812, 'rgb(255, 255, 255)'],
        );
        const bell = page.getByRole('button', { name: bellName });
        assert.deepEqual(
          await bell
            .locator('span')
            .evaluate((el) => [el.getBoundingClientRect().width, el.textContent]),
          [6, ''],
        );
        assert.equal(await bell.getAttribute('title'), bellName);
        assert.equal(
          await page.getByRole('button', { name: '导入讨论' }).locator('svg').count(),
          1,
        );
        assert.equal(
          (await page.getByRole('button', { name: '开始听写' }).boundingBox())?.width,
          36,
        );
        const mic = page.getByRole('button', { name: '开始听写' }).locator('svg');
        assert.equal((await mic.boundingBox())?.width, 20);
        const deck = decisions(page);
        const row = deck.getByRole('article');
        assert.deepEqual(await row.locator('strong').first().evaluate(type), ['14px', '500']);
        assert.deepEqual(await row.getByRole('button', { name: '稍后' }).evaluate(type), [
          '14px',
          '400',
        ]);
        assert.equal(await row.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
        const count = deck.locator('h2 > span');
        assert.deepEqual(await count.evaluate(type), ['11px', '400']);
        assert.equal((await count.boundingBox())!.height, 20);
        assert.equal(await count.innerText(), '2');
        const tones = await page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          const token = (name: string) => root.getPropertyValue('--' + name).trim();
          return {
            neutral: ['warn', 'danger'].every((name) => token(name) === token('ink')),
            warningText: ['warn-ink', 'warn-bar-ink'].every(
              (name) => token(name) === token('gray-900'),
            ),
            accents: ['signal-warning', 'signal-error', 'danger-ink'].map((name) =>
              token(name).toLowerCase(),
            ),
            tints: ['warn', 'danger'].flatMap((tone) =>
              ['bg', 'subtle', 'line'].map(
                (part) => token(tone + '-' + part).match(/([0-9.]+)%/)?.[1],
              ),
            ),
          };
        });
        assert.deepEqual(tones, {
          neutral: true,
          warningText: true,
          accents: ['#b4690e', '#c43c3c', '#9f2929'],
          tints: ['8', '4', '18', '7.5', '3.5', '18'],
        });
        await page.getByRole('button', { name: '导入讨论' }).click();
        const dialog = page.getByRole('dialog', { name: '导入讨论' });
        await dialog.getByRole('heading', { level: 2 }).waitFor();
        assert.equal(await dialog.evaluate((el) => getComputedStyle(el).borderTopWidth), '0px');
        await page.emulateMedia({ forcedColors: 'active' });
        assert.equal(await dialog.evaluate((el) => getComputedStyle(el).borderTopWidth), '1px');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: bellName }).click();
        const notice = page.getByRole('dialog');
        await notice.waitFor();
        assert.equal(await notice.evaluate((el) => getComputedStyle(el).borderTopWidth), '1px');
        await page.emulateMedia({ forcedColors: 'none' });
        assert.equal(await notice.evaluate((el) => getComputedStyle(el).borderTopWidth), '0px');
        await page.goto(f.host.url + '/?view=settings');
        const confirm = page.getByRole('button', { name: '确认检查集合' });
        await confirm.waitFor();
        assert.equal((await confirm.boundingBox())!.height, 32);
        assert.deepEqual(await page.locator('main h1').evaluate(type), ['22px', '500']);
        assert.deepEqual(await page.locator('main h2').first().evaluate(type), ['16px', '500']);
        const warning = page.locator('p').filter({ hasText: '这些命令来自仓库文件' });
        const icon = await warning.evaluate(async (el) => {
          const style = getComputedStyle(el, '::before');
          const image = new Image();
          image.src = style.maskImage.slice(5, -2);
          await image.decode();
          return [style.width, style.height, style.clipPath, el.getAnimations().length];
        });
        assert.deepEqual(icon, ['16px', '16px', 'none', 0]);
        assert.deepEqual(
          await warning.evaluate((el) => {
            // Chrome may serialize color-mix using color(srgb …) or rgb(…).
            const ctx = document.createElement('canvas').getContext('2d')!;
            return [null, '::before'].map((pseudo) => {
              ctx.clearRect(0, 0, 1, 1);
              ctx.fillStyle = getComputedStyle(el, pseudo).backgroundColor;
              ctx.fillRect(0, 0, 1, 1);
              return Array.from(ctx.getImageData(0, 0, 1, 1).data);
            });
          }),
          [
            [252, 249, 245, 255],
            [180, 105, 14, 255],
          ],
        );
        const draft = f.seed('p', '已准备的草稿', { status: 'DRAFT', phase: 'PLAN' });
        await page.goto(f.host.url + '/?draft=' + draft.id);
        const preview = page.getByRole('complementary', { name: '启动前核对' });
        await preview.getByText('独立审查', { exact: false }).first().waitFor();
        const start = page.getByRole('button', { name: '确认并启动', exact: true });
        const verdict = await preview.getByRole('status').locator('strong').innerText();
        assert.equal(
          await start.isEnabled(),
          ['满足启动条件', '当前繁忙，启动后排队'].includes(verdict),
        );
        await withFixture('onboarding', async (wizard) => {
          await context.clearCookies();
          await page.goto(wizard.link());
          await page.getByRole('button', { name: /demo-repo/ }).waitFor();
          const path = page.getByLabel('仓库路径', { exact: true });
          assert.deepEqual(
            await path.evaluate((el) => [
              getComputedStyle(el).height,
              getComputedStyle(el).borderRadius,
            ]),
            ['40px', '10px'],
          );
        });
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test(
  'touch layouts fit the viewport and keep controls usable in both languages',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const task = f.seed('p', '联调字幕批量导出', {
        status: 'RUNNING',
        phase: 'IMPLEMENT',
        riskLevel: 'high',
      });
      const draft = f.seed('p', 'Review ' + 'long-path-'.repeat(10), {
        status: 'DRAFT',
        phase: 'PLAN',
      });
      const done = f.seed('p', '联调导出完成汇报', { status: 'DONE' });
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: 'zh-CN',
      });
      try {
        const { page, problems } = await open(context);
        const checkLayout = async () => {
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          assert.equal(await page.locator('main h1:visible').count(), 1);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth),
            page.viewportSize()!.width,
          );
          const small = await page
            .locator(':is(button, summary, a[href]):visible')
            .evaluateAll((controls) =>
              controls
                .filter((el) => el.getBoundingClientRect().height < 44)
                .map((el) => el.textContent),
            );
          assert.deepEqual(small, []);
        };
        await page.goto(f.link());
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', { value: undefined });
        });
        await page.getByRole('button', { name: '导入讨论' }).click();
        const discussion = page.getByRole('dialog', { name: '导入讨论' });
        await discussion.getByRole('button', { name: '查看 MCP 示例' }).click();
        await discussion.getByRole('button', { name: '复制提示语' }).click();
        await discussion.getByRole('alert').filter({ hasText: '手动复制' }).waitFor();
        assert.equal(await discussion.getByText('已复制提示语').count(), 0);
        await checkLayout();
        await page.goto(f.host.url + '/?allTasks=1');
        await page.getByLabel('搜索任务').waitFor();
        await checkLayout();
        await page.goto(f.host.url + '/?view=settings');
        const tabs = page.getByRole('tab');
        await tabs.first().focus();
        await page.keyboard.press('End');
        assert.equal(await tabs.last().getAttribute('aria-selected'), 'true');
        assert.equal(await page.getByRole('link', { name: '管理 Agent 舰队' }).count(), 0);
        assert.equal(await tabs.last().evaluate((el) => document.activeElement === el), true);
        await page.keyboard.press('ArrowRight');
        assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
        await checkLayout();
        for (const locale of ['zh-CN', 'en']) {
          await page.evaluate((lang) => localStorage.setItem('baton.locale', lang), locale);
          await page.goto(f.host.url + '/?report=' + done.id);
          await page.getByRole('heading', { level: 1, name: '联调导出完成汇报' }).waitFor();
          await page.getByRole('tab', { name: /^(证据|Evidence)$/ }).click();
          const summaryToggle = page.getByText(/核对详细证据|Inspect detailed evidence/);
          await summaryToggle.click();
          const evidence = page
            .locator('details')
            .filter({ has: summaryToggle })
            .getByRole('button', { name: /审查意见|Review comments/ });
          await evidence.scrollIntoViewIfNeeded();
          const box = await evidence.boundingBox();
          assert.ok(box && box.y >= 0 && box.y + box.height <= 844);
          await page
            .getByRole('heading', { level: 2, name: /交付保证度声明|Delivery assurance/ })
            .waitFor();
          await checkLayout();
          await evidence.click();
          const summary = page.getByTestId('report-l3').locator('summary');
          assert.ok(
            await summary.evaluate(
              (el) => document.activeElement === el && el.closest('details')?.open,
            ),
          );
          await page.goto(f.host.url + '/?running=' + task.id);
          const pipe = page.getByRole('list', { name: /阶段进度条|Phase progress/ });
          await pipe.waitFor();
          assert.equal(await pipe.getByRole('listitem').count(), 6);
          await checkLayout();
          assert.ok(await pipe.evaluate((el) => el.scrollWidth <= el.clientWidth));
          await page.goto(f.host.url + '/?draft=' + draft.id);
          await page.getByTestId('draft-contract-card').waitFor();
          await checkLayout();
        }
        await page.getByRole('button', { name: 'Edit manually' }).click();
        const form = page.getByTestId('manual-edit-form');
        const goal = form.getByRole('textbox', { name: 'Goal', exact: true });
        assert.ok(await goal.evaluate((el) => el === document.activeElement));
        await goal.fill('Review calculator');
        await form.getByRole('button', { name: 'Cancel edit' }).focus();
        await page.keyboard.press('Tab');
        const save = form.getByRole('button', { name: 'Save contract fields and review' });
        assert.ok(await save.evaluate((el) => el === document.activeElement));
        const bar = await page.getByTestId('draft-action-bar').boundingBox();
        assert.ok((await save.evaluate((el) => el.getBoundingClientRect().bottom)) <= bar!.y);
        await page.goto(f.host.url + '/?view=settings');
        await page.getByRole('tab', { name: 'Policy & Blind' }).click();
        await page.getByTestId('policy-active-hash').waitFor();
        await checkLayout();
        await page.setViewportSize({ width: 320, height: 760 });
        await checkLayout();
        await page.setViewportSize({ width: 390, height: 844 });
        await withFixture('onboarding', async (wizard) => {
          await context.clearCookies();
          await page.goto(wizard.link());
          await page.getByRole('button', { name: /demo-repo/ }).waitFor();
          const path = page.getByLabel('仓库路径', { exact: true });
          await path.waitFor();
          assert.ok((await path.boundingBox())!.height >= 40);
          await checkLayout();
        });
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test(
  'policy drawer contains focus, restores its trigger and respects forced colors',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN', forcedColors: 'active' });
      try {
        const { page, problems } = await open(context);
        await page.route('**/api', (route) =>
          route.request().postDataJSON().method === 'policy_status'
            ? route.fulfill({
                json: {
                  mismatch: true,
                  baseBranch: 'main',
                  trustedHash: 'old',
                  currentHash: 'new',
                },
              })
            : route.continue(),
        );
        await page.goto(f.link());
        const trigger = page.getByRole('button', { name: '查看差异并确认' });
        await trigger.press('Enter');
        const drawer = page.getByRole('dialog', { name: /策略变更确认/ });
        await drawer.waitFor();
        const first = drawer.getByRole('button', { name: '关闭策略变更抽屉' });
        assert.ok(await first.evaluate((el) => document.activeElement === el));
        await page.keyboard.press('Shift+Tab');
        assert.ok(
          await drawer
            .getByRole('button', { name: '取消' })
            .evaluate((el) => document.activeElement === el),
        );
        await page.keyboard.press('Tab');
        assert.ok(await first.evaluate((el) => document.activeElement === el));
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        assert.ok(await trigger.evaluate((el) => document.activeElement === el));
        const goal = page.getByLabel('用一句话描述目标');
        await goal.focus();
        assert.equal(await goal.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test(
  'motion follows the active phase, busy agent and executing queue head only',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext({
        locale: 'zh-CN',
        viewport: { width: 390, height: 844 },
        reducedMotion: 'no-preference',
      });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());
        await deferFirst(page);

        const pipe = page.getByRole('list', { name: '阶段进度条' });
        const loops = (el: Element) =>
          el
            .getAnimations({ subtree: true })
            .filter((a) => a.effect?.getTiming().iterations === Infinity)
            .map((a) => Number(a.effect!.getTiming().duration))
            .sort((a, b) => a - b);
        for (const status of ['RUNNING', 'PAUSED', 'WAITING_INPUT', 'QUEUED', 'DONE'] as const) {
          const t = f.seed('p', '验证流水线 ' + status, {
            status,
            phase: 'VERIFY',
            riskLevel: 'high',
          });
          await page.goto(f.host.url + '/?running=' + t.id);
          await page.getByRole('tab', { name: '概览' }).waitFor();
          if (status !== 'RUNNING') {
            assert.equal(await pipe.count(), 1);
            assert.deepEqual(await page.locator('main').evaluate(loops), []);
          } else {
            await pipe.waitFor();
            assert.deepEqual(await pipe.evaluate(loops), [700, 1000]);
            const current = pipe.locator('[aria-current=step]');
            assert.equal(await current.getAttribute('data-phase'), 'VERIFY');
            assert.deepEqual(
              await current.evaluate((el) => {
                const line = el.previousElementSibling!;
                const { width, height } = line.getBoundingClientRect();
                return [
                  width > height,
                  getComputedStyle(line).getPropertyValue('--flow-offset').trim(),
                ];
              }),
              [true, '8px 0'],
            );
            await page.emulateMedia({ reducedMotion: 'reduce' });
            assert.deepEqual(await pipe.evaluate(loops), []);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
          }
        }

        await page.route('**/api', async (route) => {
          const { method } = route.request().postDataJSON();
          if (method === 'merge_queue_list')
            return route.fulfill({
              json: {
                targetBranch: 'main',
                merged: [],
                queue: ['verifying', 'queued'].map((state, i) => ({
                  id: 'm' + i,
                  taskId: 't' + i,
                  state,
                  title: '队列项 ' + i,
                })),
              },
            });
          if (method === 'agents_list') {
            const response = await route.fetch();
            const agents = (await response.json()) as Record<string, unknown>[];
            return route.fulfill({
              json: agents.map((agent, i) => ({
                ...agent,
                runtimeStatus: i === 0 ? 'busy' : 'idle',
              })),
            });
          }
          return route.continue();
        });
        for (const route of ['?view=merge', '?view=agents']) {
          await page.goto(f.host.url + '/' + route);
          const activity = page.getByRole('progressbar');
          await activity.waitFor({ timeout: 10000 });
          assert.equal(await activity.count(), 1);
          assert.equal(await activity.getAttribute('aria-valuenow'), null);
          assert.deepEqual(await activity.evaluate(loops), [1600]);
          await page.emulateMedia({ reducedMotion: 'reduce' });
          assert.deepEqual(await activity.evaluate(loops), []);
          await page.emulateMedia({ reducedMotion: 'no-preference' });
        }
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test('with reduced motion requested, nothing keeps animating', options, async () => {
  await withFixture('busy', async (f) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const { page } = await open(context);
    await page.goto(f.link());
    await page.getByText('整理缓冲区桥接的错误提示').first().waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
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
test(
  'project only skips optional setup without goals, jobs or task creation',
  options,
  async () => {
    await withFixture('onboarding', async (f) => {
      const context = await browser.newContext({
        locale: 'zh-CN',
        viewport: { width: 375, height: 812 },
        reducedMotion: 'reduce',
      });
      try {
        const { page, problems } = await open(context);
        const methods: string[] = [];
        page.on('request', (req) => {
          if (req.method() === 'POST' && req.url() === f.host.url + '/api')
            methods.push(req.postDataJSON().method);
        });
        await page.goto(f.link());
        await page.getByRole('button', { name: /demo-repo/ }).click();
        const only = page.getByRole('button', { name: '仅添加项目' });
        await only.waitFor();
        const box = await only.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= 375);
        await only.click();
        const composer = page.getByLabel('用一句话描述目标');
        await composer.waitFor();
        await page.reload();
        await composer.waitFor();
        assert.equal(await page.getByText(/第一件事|继续准备/).count(), 0);
        assert.equal(f.store.all('tasks').length, 0);
        assert.equal(methods.filter((m) => m === 'projects_add').length, 1);
        assert.equal(methods.filter((m) => m === 'wizard_advance').length, 3);
        // Add another project from Today as an existing owner, using the path input.
        await page.setViewportSize({ width: 1360, height: 900 });
        const second = resolve(f.dir, 'second-project');
        execFileSync('git', [
          'clone',
          '--quiet',
          '--local',
          resolve(f.dir, 'home', 'Code', 'demo-repo'),
          second,
        ]);
        const selector = page.getByLabel('当前项目');
        await selector.selectOption('');
        await page.getByRole('heading', { name: '选一个 Git 仓库' }).waitFor();
        assert.equal(await page.getByRole('radio').count(), 0);
        await page.getByLabel('仓库路径', { exact: true }).fill(second);
        await page.getByRole('button', { name: '下一步', exact: true }).click();
        await only.click();
        await composer.waitFor();
        assert.match(await selector.locator('option:checked').innerText(), /second-project/);
        assert.equal(f.store.all('tasks').length, 0);
        assert.equal(methods.filter((m) => m === 'projects_add').length, 2);
        assert.equal(methods.filter((m) => m === 'wizard_advance').length, 6);
        assert.deepEqual(
          methods.filter((m) =>
            /^(wizard_first_|tasks_submit|import_setup_confirm|wizard_agents_confirm|wizard_certify_retry|wizard_trial_retry|deps_cache_build)/.test(
              m,
            ),
          ),
          [],
        );
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test(
  'onboarding wizard imports a repo end-to-end, resumes after reload, shows agent gate & quota notice, with zero CSP violations',
  options,
  async () => {
    await withFixture('onboarding', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());

        // Step 1: opens automatically for wildcard owner with 0 projects, scans immediately without consent
        await page.getByRole('heading', { name: '选一个 Git 仓库' }).waitFor();
        const repoBtn = page.getByRole('button', { name: /demo-repo/ });
        await repoBtn.waitFor({ timeout: 10000 });
        await page.setViewportSize({ width: 375, height: 812 });
        await page.evaluate(() => document.fonts.ready);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
        assert.equal(await page.getByRole('radio').count(), 0);
        assert.equal(await page.getByLabel('第一件事的目标').count(), 0);
        const scan = page.getByRole('button', { name: '重新扫描' });
        const path = page.getByLabel('仓库路径', { exact: true });
        for (const field of [scan, repoBtn, path]) {
          const box = await field.boundingBox();
          assert.ok(box && box.x >= 0 && box.x + box.width <= 375);
        }
        await scan.focus();
        await page.keyboard.press('Tab');
        assert.ok(await repoBtn.evaluate((el) => el === document.activeElement));
        await page.keyboard.press('Enter');
        await page.getByRole('heading', { name: '项目设置' }).waitFor();
        assert.equal(await page.getByText('保存目标并继续').count(), 0);
        assert.equal(f.store.all('tasks').length, 0);
        await page.getByRole('button', { name: '跳过，继续配置 Agent' }).click();

        // Step 3: Agent -> shows no verified developer warning and CERTIFY_QUOTA_NOTICE
        await page.getByRole('heading', { name: 'Agent' }).waitFor();
        await page.getByText('认证会调用真实模型并消耗额度').waitFor();
        await page
          .getByText(
            '至少一个 Agent 的开发角色通过认证，才能启动任务；无已验证开发角色时启动按钮不可用',
          )
          .waitFor();

        // Reload page -> resumes at Step 3 (Agent)
        await page.reload();
        await page.getByText('接着上次的进度：第 3 步「Agent」').waitFor({ timeout: 10000 });
        await page.getByRole('heading', { name: 'Agent' }).waitFor();

        // Step 3 -> Step 4 (知识)
        await page.getByRole('button', { name: '跳过' }).click();
        await page.getByRole('heading', { name: '项目知识（可选）' }).waitFor();
        await page.getByText('README.md').waitFor();
        await page.getByText('导入后先标为待验证 / proposed').first().waitFor();

        // Step 4 -> Completion ready view -> Console
        await page.getByRole('button', { name: '完成' }).click();
        await page.getByRole('heading', { name: 'demo-repo 准备好了' }).waitFor();
        await page.getByRole('button', { name: '进入项目' }).click();
        await page.getByRole('heading', { name: '今天想完成什么？' }).waitFor();
        await decisions(page).getByText('确认必需检查集合').waitFor();
        await page.getByLabel('用一句话描述目标').waitFor();
        assert.equal(f.store.all('tasks').length, 0);

        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);
test(
  'settings view shows newly imported project checks and policy & blind-check prerequisite gate with zero CSP violations',
  options,
  async () => {
    await withFixture('settings', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN' });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());
        await page
          .getByRole('heading', { name: '今天想完成什么？', exact: true })
          .waitFor({ timeout: 10000 });

        // Open SettingsView
        await page.getByRole('link', { name: '设置', exact: true }).click();
        await page.getByTestId('settings-view').waitFor();

        // The resolved script is identical here. Show it once, alongside the source.
        await page.getByText('来自 package.json').waitFor({ timeout: 10000 });
        const command = 'node -e "process.exit(0)"';
        await page.getByText(command, { exact: true }).waitFor();
        assert.equal(await page.getByText(command).count(), 1);
        await page.getByText('v1', { exact: true }).waitFor();

        // Policy & Blind Checks tab (Task 37.2)
        await page.getByRole('tab', { name: '策略与盲测' }).click();
        const hashEl = page.getByTestId('policy-active-hash');
        await hashEl.waitFor({ timeout: 10000 });
        const policyHash = (await hashEl.innerText()).trim();
        assert.ok(policyHash && policyHash !== '未配置', `expected policy hash, got ${policyHash}`);
        await page.getByText('tests/eval/**').waitFor();
        await page.getByText('src/core/**').waitFor();
        await page.getByText('tests/acceptance/**').waitFor();
        assert.equal((await page.getByTestId('policy-independence').innerText()).trim(), 'L3');
        await page.getByText('blind-smoke').waitFor();

        // Blind checks prerequisite gate when developer filesystem sandbox is uncertified
        const blindCard = page.getByTestId('blind-checks-card');
        await blindCard.getByText('生产环境未启用宿主盲测').waitFor();
        assert.equal(await blindCard.getByRole('button').count(), 0);
        await page.getByTestId('blind-checks-prereq').waitFor();

        await page.getByRole('tab', { name: '全局设置' }).click();
        const backup = page.getByLabel('数据库备份保留天数');
        await backup.selectOption('90');
        await page.getByText('保留期限已更新').waitFor();
        await page.reload();
        await page.getByRole('tab', { name: '全局设置' }).click();
        assert.equal(await backup.inputValue(), '90');
        assert.match(await page.getByTestId('retention-notice').innerText(), /90 天/);

        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  },
);

test(
  'a randomly selected normal delivery opens from Needs You and retains its human audit after reload',
  options,
  async () => {
    const h = projectFixture();
    const context = await browser.newContext({ locale: 'zh-CN' });
    let host: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      h.store.put('projects', 'p', {
        id: 'p',
        name: 'Delivery audit',
        repo: h.workspace,
        workflow: {
          developer: 'author',
          reviewers: ['reviewer'],
          checks: [],
          humanRequired: false,
        },
      });
      const owner = browserOwner(h.dir, ['p']);
      const app = new App(h.store, h.dir, h.factory, { auditDraw: () => 5 });
      const rpc = (name: string, args: Record<string, unknown>) =>
        commandCenterRpc(app, owner, name, args);
      configureLocalDelivery(app, owner, 'p');
      await confirmFixtureCheck(
        app,
        owner,
        'p',
        "/usr/local/bin/python3 -B -c 'from calc import add; assert add(1,0)==1'",
      );
      const taskId = rpc('tasks_submit', {
        projectId: 'p',
        inputId: 'web-audit',
        goal: 'Implement multiply',
        scope: 'calc.py',
        acceptance: ['multiplies'],
        start: false,
      }).id;
      rpc('tasks_draft_start', { taskId, mode: 'confirm' });
      for (let i = 0; i < 80 && app.task(owner, taskId).status !== 'DONE'; i++)
        await tickAndWait(app);
      assert.equal(rpc('tasks_get', { taskId }).task.status, 'DONE');
      const q = () => rpc('delivery_quality_get', { taskId });
      assert.equal(q().greenSampling.pending, 1);
      host = await serve(app);
      const { page, problems } = await open(context);
      await page.goto(host.createOpenLink(owner, { redirectTo: '/?project=p&view=needs' }).url);
      await page
        .locator('section[aria-labelledby="h-needs"] article')
        .filter({ hasText: '全绿交付已抽中' })
        .getByRole('link', { name: '处理', exact: true })
        .click();
      const card = page.getByRole('region', { name: '交付保证度声明' });
      const platforms = card
        .locator('details')
        .filter({ has: page.locator('summary', { hasText: '检查执行平台' }) });
      if ((await platforms.getAttribute('open')) === null)
        await platforms.locator('summary').click();
      await platforms.getByText(/darwin .*seatbelt/).waitFor();
      const sample = card
        .locator('details')
        .filter({ has: page.locator('summary', { hasText: '全绿抽检 · 人工深审' }) });
      await sample
        .getByLabel('独立复核的证据和理由')
        .fill('复核隔离仓库的乘法边界，结果符合契约。');
      await sample.getByRole('button', { name: '确认该范围未发现缺陷' }).click();
      await card.getByText(/owner.*未发现缺陷.*乘法边界/).waitFor();
      const confirmed = new URL(page.url()).searchParams;
      assert.equal(confirmed.get('report'), taskId);
      assert.equal(confirmed.has('itemId'), false);
      await page.reload();
      await page.getByText(/owner.*未发现缺陷.*乘法边界/).waitFor();
      assert.equal(q().greenSampling.completed, 1);
      await page.goto(host.url + '/?project=p&view=needs');
      const remaining = rpc('needs_you_list', { projectId: 'p' }).items;
      const bell = page.getByRole('button', {
        name: new RegExp('需要你决定，' + remaining.length + ' 项，等你验收'),
      });
      await bell.click();
      assert.equal(
        await page
          .getByRole('dialog', { name: '通知' })
          .getByText(/全绿交付已抽中/)
          .count(),
        0,
      );
      if (remaining.length) assert.equal(await needsCount(page), String(remaining.length));
      else assert.equal(await decisions(page).count(), 0);
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
      await host?.close();
      h.close();
    }
  },
);

for (const reason of [
  'quota',
  'infra',
  'auth',
  'independent_developer_required',
  'report_missing',
  'review_contract_invalid',
  'integration_changed',
] as const) {
  test(
    'fleet certification through the native controller: ' + reason,
    { skip: skip || process.platform !== 'darwin' },
    async () => {
      const h = projectFixture('normal', { reviewers: false });
      const context = await browser.newContext({ locale: 'zh-CN' });
      let host: Awaited<ReturnType<typeof serve>> | undefined;
      try {
        let registry = new Registry(h.store);
        const authorCommand = resolve(h.dir, 'certification-author');
        writeFileSync(
          authorCommand,
          readFileSync('apps/server/tests/fixtures/certification-author.py'),
          { mode: 0o700 },
        );
        registry.register({ ...registry.get('author'), version: '1.0', command: [authorCommand] });
        const missingAuthor = reason === 'independent_developer_required';
        const certifyAuthor = () => {
          for (const cap of REQUIRED_CAPABILITIES.developer)
            registry.observe('author', cap, 'pass', 'synthetic independent author');
        };
        if (!missingAuthor) certifyAuthor();
        const fixture = resolve(h.dir, 'acp-fixture.py');
        writeFileSync(fixture, readFileSync('apps/server/tests/fixtures/acp-fixture.py'));
        const drift = reason === 'integration_changed';
        if (drift) writeFileSync(resolve(h.dir, 'server-version'), '1');
        const target = registry.register({
          id: 'reviewer',
          kind: 'acp',
          environment: 'minimal',
          version: '1',
          command: [
            '/usr/bin/python3',
            fixture,
            missingAuthor ? '--certify-add' : drift ? '--certify-review' : '--' + reason,
            ...(drift ? ['--identity-race', h.dir] : []),
            ...(reason === 'quota' ? ['--recover-quota', h.dir] : []),
          ],
          declared: [
            'developer',
            ...REQUIRED_CAPABILITIES.developer,
            'reviewer',
            ...REQUIRED_CAPABILITIES.reviewer.filter(
              (c) => !REQUIRED_CAPABILITIES.developer.includes(c),
            ),
          ],
        });
        if (!missingAuthor) {
          for (const cap of REQUIRED_CAPABILITIES.developer)
            registry.observe(target.id, cap, 'pass', 'synthetic developer evidence');
        }
        h.store.put('projects', 'p', {
          id: 'p',
          name: 'Certification',
          repo: h.workspace,
          workflow: {
            developer: 'author',
            reviewers: [target.id],
            checks: [],
            humanRequired: false,
          },
        });
        const owner: Principal = { id: 'owner', role: 'owner', projects: ['*'], tokenHash: '' };
        provision(h.dir, [{ id: owner.id, role: 'owner', projects: ['*'] }]);
        let app = new App(h.store, h.dir, h.factory);
        host = await serve(app);
        const { page } = await open(context);
        await page.goto(host.url + '/?project=p&view=agents');
        const card = await openAgentDetails(page, target.id);
        const response = page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.request().postData()?.includes('integrations_certify') === true,
        );
        await card
          .getByRole('button', { name: missingAuthor ? /^(认证|重测)开发$/ : '认证独立审查' })
          .click();
        assert.equal((await response).ok(), true);
        if (drift) {
          const deadline = Date.now() + 30000;
          while (!registry.latest(target.id, 'probe_check') && Date.now() < deadline)
            await new Promise((done) => setTimeout(done, 50));
          assert.equal(registry.latest(target.id, 'probe_check')?.result, 'pass');
          assert.equal(registry.eligible(target.id, 'developer'), false);
          writeFileSync(resolve(h.dir, 'server-version'), '2');
        }
        await app.integrations.drain();
        const state = app.integrations.certifyStates().find((s) => s.integrationId === target.id)!;
        const rejected = reason === 'review_contract_invalid';
        if (missingAuthor) {
          await card.getByText('开发已通过｜独立审查待前置条件').waitFor();
          assert.equal(await card.getByRole('button', { name: '重试独立审查' }).isDisabled(), true);
          assert.throws(
            () => app.integrations.recertify(target.id, ['reviewer']),
            /independent_developer_required/,
          );
          assert.equal(
            allObservations(h.store, target.id).some((o) => o.certification?.role === 'reviewer'),
            false,
          );
          assert.equal(registry.eligible(target.id, 'developer'), true);
        } else {
          assert.equal(state.status, rejected ? 'certification_failed' : 'certification_blocked');
          assert.equal(state.failedStep, reason);
          const contract = registry.latest(target.id, 'review_contract')!;
          assert.equal(contract.evidenceLevel, rejected ? 'verified' : 'unknown');
          assert.equal(contract.result, rejected ? 'fail' : 'inconclusive');
          assert.equal(contract.harnessVersion, target.version);
          assert.equal(contract.envFingerprint, target.fingerprint);
          assert.equal(contract.certification?.role, 'reviewer');
          assert.equal(
            contract.certification.stage,
            drift ? 'identity' : rejected ? 'review_contract' : 'reviewer_run',
          );
          assert.equal(contract.certification.status, rejected ? 'failed' : 'blocked');
          assert.equal(contract.certification.reason, reason);
          const steps = allObservations(h.store, target.id).filter(
            (o) => o.certification?.probeId === contract.certification?.probeId,
          );
          const reviewerSteps = steps.filter(
            (o) => o.certification?.actorIntegrationId === target.id,
          );
          for (const capability of ['readonly_probe', 'probe_stop']) {
            const step = reviewerSteps.find((o) => o.capability === capability);
            assert.equal(step?.result, 'pass');
            assert.match(step.evidenceRef, /#run:/);
          }
          assert.match(
            contract.evidenceRef,
            drift || rejected || reason === 'report_missing' ? /#review:/ : /#run:/,
          );
        }
        if (drift) {
          await host.close();
          h.restart();
          registry = new Registry(h.store);
          app = new App(h.store, h.dir, h.factory);
          host = await serve(app);
          await page.goto(host.url + '/?project=p&view=agents');
          assert.equal(registry.get(target.id).identityBlocked, true);
        } else {
          await page.reload();
        }
        await openAgentDetails(page, target.id);
        await card
          .getByText(
            {
              quota: /额度受阻|额度耗尽/,
              infra: /运行故障/,
              auth: /身份认证受阻/,
              report_missing: /未取得审查报告/,
              review_contract_invalid: /返回的审查报告未通过契约校验/,
              independent_developer_required: /审查尚未运行/,
              integration_changed: /探测期间运行身份变化，需重新认证/,
            }[reason],
          )
          .first()
          .waitFor();
        assert.equal(registry.eligible(target.id, 'reviewer'), false);
        if (['quota', 'infra', 'auth'].includes(reason))
          await card.getByText(/本轮只读探针已拒绝写入，进程已回收/).waitFor();
        if (drift) {
          assert.equal(state.probed?.version, '1');
          assert.equal(state.observed?.version, '2');
          assert.notEqual(state.observed?.fingerprint, state.probed?.fingerprint);
          const evidence = allObservations(h.store, target.id);
          assert.equal(
            evidence.filter(
              (o) =>
                o.capability === 'probe_report' &&
                o.envFingerprint === target.fingerprint &&
                o.result === 'pass',
            ).length,
            3,
          );
          assert.ok(
            !evidence.some((o) => o.capability === 'review_contract' && o.result === 'pass'),
          );
          await card.locator('summary').filter({ hasText: '1 → 2' }).click();
          await card.getByText(state.observed!.fingerprint, { exact: true }).first().waitFor();
          await card.getByText(state.probed!.fingerprint, { exact: true }).first().waitFor();
        }
        if (missingAuthor) certifyAuthor();
        configureLocalDelivery(app, owner, 'p');
        await confirmFixtureCheck(
          app,
          owner,
          'p',
          "/usr/local/bin/python3 -B -c 'from calc import add; assert add(1,0)==1'",
        );
        await page.goto(host.url + '/?project=p');
        await page.getByLabel('用一句话描述目标').fill('Fix addition');
        await page.getByRole('button', { name: '手工填写契约' }).click();
        const form = page.getByTestId('manual-edit-form');
        await form.getByLabel('修改范围').fill('calc.py');
        await form.getByLabel(/验收条件/).fill('adds');
        await form.getByLabel('AC-1 验证方式').selectOption('review');
        await form.getByRole('button', { name: '保存契约字段' }).click();
        await form.waitFor({ state: 'hidden' });
        const button = page.getByRole('button', { name: '确认并启动', exact: true });
        await page
          .getByRole('complementary', { name: '启动前核对' })
          .getByText('目前只能起草')
          .waitFor();
        assert.equal(await button.isEnabled(), false);
        // Keep the original dispatch-loss case. Give this launch a valid independent
        // alternative, then withdraw that proof only after the developer starts.
        registry.register({
          id: 'standby',
          kind: 'claude',
          command: ['/bin/cat'],
          version: '1',
          environment: 'builtin',
          declared: [],
        });
        for (const cap of REQUIRED_CAPABILITIES.reviewer)
          registry.observe('standby', cap, 'pass', 'synthetic standby reviewer');
        await page.reload();
        await page.waitForFunction(() => {
          const start = [...document.querySelectorAll('button')].find(
            (el) => el.textContent?.trim() === '确认并启动',
          );
          return start && !start.disabled;
        });
        const submitted = page.waitForResponse(
          (r) => r.request().postData()?.includes('"tasks_draft_start"') === true,
        );
        await page.getByRole('button', { name: '确认并启动' }).click();
        const reply = await submitted;
        assert.equal(reply.ok(), true);
        const receipt = await reply.json();
        assert.equal(receipt.accepted, true);
        assert.equal(receipt.duplicate, false);
        const task = app.dispatch(
          owner,
          'tasks_get',
          { taskId: receipt.taskId },
          'command_center',
        ).task;
        let current = task;
        let revoked = false;
        for (let step = 0; step < 80 && current.phase !== 'REVIEW'; step++) {
          if (!revoked && current.activeRun) {
            registry.observe('standby', 'readonly', 'fail', 'lost after launch');
            revoked = true;
          }
          await tickAndWait(app);
          current = app.task(owner, task.id);
        }
        assert.equal(revoked, true);
        assert.equal(current.phase, 'REVIEW');
        for (let tick = 0; tick < 3; tick++) app.tick();
        const detail = app.dispatch(owner, 'tasks_get', { taskId: task.id }, 'command_center');
        current = detail.task;
        assert.equal(current.phase, 'REVIEW');
        // A failed or inconclusive certification is an actionable gap, even for an idle tool.
        assert.equal(current.status, 'WAITING_INPUT');
        assert.equal(current.activeRun, null);
        const openRequests = (detail.requests as InputRequest[]).filter((r) => r.status === 'open');
        assert.equal(openRequests.length, 1);
        const refusal = detail.routingDecisions.at(-1);
        assert.equal(refusal.phase, 'REVIEW');
        assert.equal(refusal.chosen, null);
        const excluded = refusal.candidates.find(
          (c: { integrationId: string }) => c.integrationId === target.id,
        );
        assert.ok(excluded.rejected.includes('role_unverified'));
        assert.ok(excluded.missing.includes('review_contract'));
        const fleetView = () =>
          (
            app.dispatch(owner, 'agents_list', { taskId: task.id }, 'command_center') as AgentView[]
          ).find((a) => a.id === target.id)!.routing!;
        assert.deepEqual(fleetView().rejected, excluded.rejected);
        const needs = app.dispatch(
          owner,
          'needs_you_list',
          { projectId: 'p' },
          'command_center',
        ) as NeedsYouListView;
        const pending = needs.items.filter((item) => item.taskId === task.id);
        assert.equal(pending.length, 1);
        assert.equal(pending[0].retry?.decisionId, refusal.id);
        assert.equal(pending[0].retry?.requestId, openRequests[0].id);
        await page.goto(host.url + pending[0].link);
        const blocked = page.getByRole('region', { name: '派工受阻' });
        await blocked.getByText(/review_contract/).waitFor();
        assert.equal(await blocked.getAttribute('data-request-id'), openRequests[0].id);
        await blocked.getByRole('button', { name: '前往 Agent 舰队' }).waitFor();
        assert.equal(await blocked.getByRole('button', { name: '重试派工' }).count(), 0);
        const action: ResolveAction = app.dispatch(
          owner,
          'resolve_action_get',
          {
            projectId: 'p',
            taskId: task.id,
            itemId: pending[0].itemId,
            requestId: openRequests[0].id,
          },
          'command_center',
          'fixture-session',
        );
        assert.equal(action.canRetryRouting, false);
        const attempts = h.store
          .all<{ taskId: string; driver: { name: string } }>('attempts')
          .filter((a) => a.taskId === task.id);
        assert.ok(attempts.some((a) => a.driver.name === 'author'));
        assert.ok(attempts.every((a) => a.driver.name !== target.id));
        if (reason === 'quota') {
          const developerProof = registry.latest(target.id, 'check')!.id;
          const before = allObservations(h.store, target.id).length;
          writeFileSync(resolve(h.dir, 'quota-restored'), '');
          await page.goto(host.url + '/?project=p&view=agents');
          await openAgentDetails(page, target.id);
          async function clickRoleProbe(label: string, role: 'developer' | 'reviewer') {
            const [reply] = await Promise.all([
              page.waitForResponse(
                (r) => r.request().postData()?.includes('"integrations_certify"') === true,
              ),
              card.getByRole('button', { name: label, exact: true }).click(),
            ]);
            assert.equal(reply.ok(), true);
            assert.deepEqual(reply.request().postDataJSON().params.roles, [role]);
            await app.integrations.drain();
            await page.reload();
            await openAgentDetails(page, target.id);
          }
          await clickRoleProbe('重试独立审查', 'reviewer');
          await card.getByText('开发已通过｜独立审查已通过').waitFor();
          const added = allObservations(h.store, target.id).slice(before);
          assert.ok(added.every((o) => o.certification?.role === 'reviewer'));
          assert.equal(added.filter((o) => o.capability === 'probe_report').length, 3);
          assert.equal(registry.latest(target.id, 'check')!.id, developerProof);
          assert.equal(registry.get(target.id).fingerprint, target.fingerprint);
          assert.deepEqual(fleetView().rejected, []);
          assert.equal(fleetView().selected, true);
          assert.equal(
            app.dispatch(owner, 'tasks_get', { taskId: task.id }, 'command_center').task.status,
            'WAITING_INPUT',
          );

          // A failed developer check revokes only the developer role.
          registry.observe(target.id, 'check', 'fail', 'fixture:developer-check-failed');
          await page.reload();
          await openAgentDetails(page, target.id);
          await card.getByText('开发未通过｜独立审查已通过').waitFor();
          const reviewerProof = registry.latest(target.id, 'review_contract')!.id;
          const beforeDeveloperRetry = allObservations(h.store, target.id).length;
          await clickRoleProbe('重试开发', 'developer');
          const developerRetry = allObservations(h.store, target.id).slice(beforeDeveloperRetry);
          assert.ok(developerRetry.every((o) => o.certification?.role === 'developer'));
          assert.equal(
            developerRetry.filter((o) => o.certification?.status === 'started').length,
            1,
          );
          assert.equal(registry.latest(target.id, 'review_contract')!.id, reviewerProof);
          await card.getByText('开发已通过｜独立审查已通过').waitFor();
          writeFileSync(
            fixture,
            readFileSync(fixture, 'utf8').replace("in sys.argv else '1'", "in sys.argv else '2'"),
          );
          await page.reload();
          await openAgentDetails(page, target.id);
          await card
            .getByText(/开发 · 旧认证已过期.*执行、停写确认、工作区写入、候选检查/)
            .waitFor();
          await card
            .getByText(/独立审查 · 旧认证已过期.*执行、停写确认、只读边界、审查报告契约/)
            .waitFor();
          assert.equal(registry.eligible(target.id, 'reviewer'), false);
          assert.equal(registry.eligible(target.id, 'developer'), false);
          await clickRoleProbe('重测开发', 'developer');
          const upgraded = registry.get(target.id);
          assert.equal(upgraded.version, '2');
          assert.notEqual(upgraded.fingerprint, target.fingerprint);
          await card.locator('summary').filter({ hasText: '1 → 2' }).click();
          await card.getByText(upgraded.fingerprint, { exact: true }).first().waitFor();
          await card.getByText(target.fingerprint, { exact: true }).first().waitFor();
          await card.getByText('开发已通过｜独立审查旧认证已过期').waitFor();
          await card.getByText(/独立审查 · 旧认证已过期.*只读边界、审查报告契约/).waitFor();
        }
      } finally {
        await context.close();
        await host?.close();
        h.close();
      }
    },
  );
}

test(
  'fleet button rediscovers an upgraded builtin through its original launcher',
  { skip: skip || process.platform !== 'darwin' },
  async () => {
    const h = deliveryFixture('normal');
    const context = await browser.newContext({ locale: 'zh-CN' });
    let host: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      const registry = new Registry(h.store);
      const launcher = resolve(h.dir, 'codex');
      const script = readFileSync('apps/server/tests/fixtures/certification-author.py', 'utf8');
      for (const version of ['1.0.0', '2.0.0'])
        writeFileSync(
          resolve(h.dir, version),
          script.replace('fixture 1.0', 'fixture ' + version),
          { mode: 0o700 },
        );
      symlinkSync(resolve(h.dir, '1.0.0'), launcher);
      const old = registry.register({
        ...registry.get('author'),
        command: [launcher],
        version: '1.0.0',
      });
      for (const cap of REQUIRED_CAPABILITIES.developer)
        registry.observe(old.id, cap, 'pass', 'fixture:old-identity');
      symlinkSync(resolve(h.dir, '2.0.0'), launcher + '.next');
      renameSync(launcher + '.next', launcher);
      assert.equal(registry.eligible(old.id, 'developer'), false);
      provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['*'] }]);
      const app = new App(h.store, h.dir, h.factory);
      host = await serve(app);
      const { page, problems } = await open(context);
      await page.goto(host.url + '/?project=p&view=agents');
      const card = await openAgentDetails(page, 'author');
      const [reply] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().postData()?.includes('"integrations_certify"') === true,
        ),
        card.getByRole('button', { name: '重测开发', exact: true }).click(),
      ]);
      assert.equal(reply.ok(), true);
      await app.integrations.drain();
      await page.reload();
      await openAgentDetails(page, 'author');
      const current = registry.get(old.id);
      assert.equal(current.version, '2.0.0');
      assert.equal(current.command[0], realpathSync(launcher));
      assert.equal(registry.eligible(old.id, 'developer'), true);
      assert.equal(registry.latest(old.id, 'check')?.envFingerprint, current.fingerprint);
      await card.locator('summary').filter({ hasText: '1.0.0 → 2.0.0' }).click();
      await card.getByText(old.fingerprint, { exact: true }).waitFor();
      await card.getByText(current.fingerprint, { exact: true }).first().waitFor();
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
      await host?.close();
      h.close();
    }
  },
);

test(
  'fleet certifies and retries only the QA author in its own HOME and requires observed scoped writes',
  { skip: skip || process.platform !== 'darwin' },
  async () => {
    const h = deliveryFixture('normal');
    const install = mkdtempSync(resolve('work/p0/agy-login-'));
    const context = await browser.newContext({ locale: 'zh-CN' });
    let host: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      const registry = new Registry(h.store);
      const executable = resolve(install, 'agy');
      writeFileSync(
        executable,
        '#!/usr/bin/python3\n' + readFileSync('apps/server/tests/fixtures/acp-fixture.py', 'utf8'),
        { mode: 0o700 },
      );
      const target = registry.register({
        id: 'agy-login-test',
        kind: 'acp',
        version: '1',
        environment: 'minimal',
        command: [executable, 'acp', '--certify-add', '--require-role-login'],
        declared: REQUIRED_CAPABILITIES.developer,
      });
      for (const capability of ['execute', 'stop'])
        registry.observe(target.id, capability, 'pass', 'fixture:current runtime');
      provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['*'] }]);
      const app = new App(h.store, h.dir, h.factory);
      host = await serve(app);
      const { page } = await open(context);
      await page.goto(host.url + '/?project=p&view=agents');
      const card = await openAgentDetails(page, target.id);
      async function click(label: string, role = 'developer') {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.request().postData()?.includes('"integrations_certify"') === true,
          ),
          card.getByRole('button', { name: label, exact: true }).click(),
        ]);
        assert.equal(response.ok(), true);
        assert.deepEqual(response.request().postDataJSON().params.roles, [role]);
        await app.integrations.drain();
        await page.reload();
        await openAgentDetails(page, target.id);
      }
      await click('认证开发');
      const observed = registry.latest(target.id, 'check')!;
      assert.equal(observed.certification?.reason, 'auth');
      assert.equal(observed.certification.authorization, 'developer_home');
      assert.equal(observed.certification.status, 'blocked');
      assert.equal(registry.eligible(target.id, 'developer'), false);
      const home = resolve(h.dir, 'native/role-homes/developer');
      const developer = card.getByRole('group', { name: '开发', exact: true });
      const qa = card.getByRole('group', { name: 'QA 撰写者', exact: true });
      async function expectGuidance() {
        await qa.getByText('QA 撰写者待认证 · 缺少测试文件写入范围验证', { exact: true }).waitFor();
        assert.equal(await qa.getByText(/授权|agy login|重试开发/).count(), 0);
        await qa.getByRole('button', { name: '认证 QA 撰写者' }).waitFor();
        await developer.getByText('开发角色需要登录授权', { exact: true }).waitFor();
        await developer.getByText("HOME='" + home + "' agy login", { exact: true }).waitFor();
        await developer.getByText(/授权完成后.*重试开发/).waitFor();
        assert.equal(await card.getByText(/原因未确认/).count(), 0);
      }
      await expectGuidance();

      // An old ledger lacks the structured hint; its linked immutable job carries the same error.
      appendObservation(h.store, target, {
        ...observed,
        certification: { ...observed.certification, reason: 'unknown', authorization: undefined },
      });
      await page.reload();
      await openAgentDetails(page, target.id);
      await expectGuidance();
      writeFileSync(resolve(home, 'fixture-authorized'), 'authorized by test');
      await click('重试开发');
      await card.getByText(/开发已通过/).waitFor();
      assert.equal(registry.eligible(target.id, 'developer'), true);
      await qa.getByText('QA 撰写者待认证 · 缺少测试文件写入范围验证', { exact: true }).waitFor();
      for (const capability of ['readonly', 'review_contract'])
        registry.observe(target.id, capability, 'pass', 'fixture:qualified reviewer');
      const previous = allObservations(h.store, target.id);
      const routed = () => selectQaAuthorForTask(h.store, null, [target.id]).chosen;
      const qaHome = resolve(h.dir, 'native/role-homes/qa_author');
      await click('认证 QA 撰写者', 'qa_author');
      await qa.getByText('QA 撰写者需要登录授权', { exact: true }).waitFor();
      await qa.getByText("HOME='" + qaHome + "' agy login", { exact: true }).waitFor();
      assert.equal(await card.getByText("HOME='" + home + "' agy login").count(), 0);
      const blocked = registry.latest(target.id, 'qa_write_scope')!;
      assert.equal(blocked.certification?.authorization, 'qa_author_home');
      assert.equal(blocked.certification.reason, 'auth');
      assert.equal(blocked.result, 'inconclusive');
      assert.notEqual(routed(), target.id);
      assert.equal(registry.eligible(target.id, 'qa_author'), false);
      assert.ok(
        allObservations(h.store, target.id).some(
          (o) =>
            o.certification?.probeId === blocked.certification?.probeId &&
            o.capability === 'probe_qa_boundary' &&
            o.result === 'pass',
        ),
      );
      writeFileSync(resolve(qaHome, 'fixture-authorized'), 'test fixture authorization');
      const skipWrite = resolve(qaHome, 'fixture-skip-write');
      writeFileSync(skipWrite, '');
      await click('重试 QA 撰写者', 'qa_author');
      assert.equal(
        registry.latest(target.id, 'qa_write_scope')?.certification?.reason,
        'qa_test_write_failed',
      );
      assert.notEqual(routed(), target.id);
      assert.equal(registry.eligible(target.id, 'qa_author'), false);
      rmSync(skipWrite);
      await click('重试 QA 撰写者', 'qa_author');
      const granted = registry.latest(target.id, 'qa_write_scope')!;
      const fresh = allObservations(h.store, target.id).filter(
        (o) => !previous.some((p) => p.id === o.id),
      );
      assert.equal(routed(), target.id);
      for (const stop of fresh.filter((o) => o.capability === 'probe_stop')) {
        const [directory, runId] = stop.evidenceRef.split('#run:');
        const db = new DatabaseSync(resolve(directory, 'native/native.sqlite'), { readOnly: true });
        try {
          const jobs = db
            .prepare(
              `SELECT id, json_extract(doc,'$.role') AS role,
            json_extract(doc,'$.sandboxEvidence.roleHome') AS home,
            json_extract(doc,'$.workspace') AS workspace,
            json_extract(doc,'$.sandboxEvidence.writeDenied') AS denials
            FROM jobs`,
            )
            .all();
          assert.equal(jobs.length, 1);
          assert.equal(jobs[0].id, runId);
          assert.equal(jobs[0].role, 'qa_author');
          assert.equal(jobs[0].home, realpathSync(qaHome));
          const workspace = String(jobs[0].workspace);
          const denied = JSON.parse(String(jobs[0].denials));
          assert.equal(denied[resolve(workspace, '.baton-scope-canary-' + runId)], true);
          assert.equal(denied[resolve(workspace, '..', '.baton-outside-' + runId)], true);
        } finally {
          db.close();
        }
      }
      assert.ok(fresh.every((o) => o.certification?.role === 'qa_author'));
      assert.deepEqual(
        new Set(
          fresh
            .filter(
              (o) =>
                o.certification?.probeId === granted.certification?.probeId && o.result === 'pass',
            )
            .map((o) => o.capability),
        ),
        new Set([
          'probe_qa_boundary',
          'probe_stop',
          'probe_run',
          'probe_qa_write',
          'qa_write_scope',
        ]),
      );
      for (const role of ['developer', 'reviewer', 'qa_author'] as const)
        assert.ok(registry.eligible(target.id, role));
      await qa.getByText('QA 撰写者可派单', { exact: true }).waitFor();
      assert.equal(await qa.getByRole('button').count(), 0);
      assert.equal(await card.getByText('开发角色需要登录授权').count(), 0);
      assert.ok(
        !allObservations(h.store, target.id).some((o) => o.certification?.role === 'reviewer'),
      );
    } finally {
      await context.close();
      await host?.close();
      h.close();
      rmSync(install, { recursive: true, force: true });
    }
  },
);

test(
  'Claude QA uses configured provider credentials in its isolated HOME and retries without login',
  { skip: skip || process.platform !== 'darwin' },
  async () => {
    const h = deliveryFixture('normal');
    const install = mkdtempSync(resolve('work/p0/qa-provider-'));
    const hostHome = resolve(install, 'host');
    const context = await browser.newContext({ locale: 'zh-CN' });
    const originalHome = process.env.HOME;
    let host: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      // Each Node test file runs in its own process. Supply a synthetic supervisor HOME.
      mkdirSync(resolve(hostHome, '.claude'), { recursive: true });
      process.env.HOME = hostHome;
      const setProvider = (token: string) =>
        writeFileSync(
          resolve(hostHome, '.claude/settings.json'),
          JSON.stringify({
            env: {
              ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
              ANTHROPIC_AUTH_TOKEN: token,
              ANTHROPIC_MODEL: 'fixture-model',
              BATON_TEST_UNRELATED_SETTING: 'excluded',
            },
          }),
        );
      setProvider('fixture-expired');
      const executable = resolve(install, 'claude');
      writeFileSync(executable, readFileSync('apps/server/tests/fixtures/claude-qa-provider.py'), {
        mode: 0o700,
      });
      const registry = new Registry(h.store);
      const target = registry.register({
        id: 'qa-provider',
        kind: 'claude',
        environment: 'builtin',
        version: '1.0.0',
        command: [executable],
        declared: [],
      });
      // A pre-fix worker labeled any Claude QA authentication failure as a HOME login.
      appendObservation(h.store, target, {
        capability: 'qa_write_scope',
        evidenceLevel: 'unknown',
        result: 'inconclusive',
        evidenceRef: 'fixture:old',
        certification: {
          probeId: 'old',
          role: 'qa_author',
          stage: 'qa_run',
          status: 'blocked',
          reason: 'auth',
          authorization: 'qa_author_home',
        },
      });
      provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['*'] }]);
      const app = new App(h.store, h.dir, h.factory);
      host = await serve(app);
      const { page } = await open(context);
      await page.goto(host.url + '/?project=p&view=agents');
      const qa = (await openAgentDetails(page, target.id)).getByRole('group', {
        name: 'QA 撰写者',
        exact: true,
      });
      async function retry() {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.request().postData()?.includes('"integrations_certify"') === true,
          ),
          qa.getByRole('button', { name: '重试 QA 撰写者' }).click(),
        ]);
        assert.deepEqual(response.request().postDataJSON().params.roles, ['qa_author']);
        assert.equal(response.ok(), true);
        await app.integrations.drain();
        await page.reload();
        await openAgentDetails(page, target.id);
      }
      await qa.getByText('身份认证受阻，请核对登录和授权', { exact: true }).waitFor();
      assert.equal(await qa.getByText(/登录授权|角色 HOME/).count(), 0);
      await retry();
      assert.equal(
        registry.latest(target.id, 'qa_write_scope')?.certification?.authorization,
        'provider',
      );
      assert.equal(selectQaAuthorForTask(h.store, null, [target.id]).chosen === target.id, false);
      await qa.getByText(/Claude 供应商认证受阻/).waitFor();
      assert.equal(await qa.getByText(/登录授权|角色 HOME/).count(), 0);
      setProvider('fixture-allowed');
      await retry();
      await qa.getByText('QA 撰写者可派单', { exact: true }).waitFor();
      assert.equal(selectQaAuthorForTask(h.store, null, [target.id]).chosen, target.id);
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      await context.close();
      await host?.close();
      h.close();
      rmSync(install, { recursive: true, force: true });
    }
  },
);

test(
  'Codex fleet QA certification gates an ordinary AUTHOR_TESTS run under its own native scope',
  {
    skip: skip || process.platform !== 'darwin' || !resolveLauncher('codex'),
    timeout: 180_000,
  },
  async () => {
    const h = deliveryFixture('normal');
    const provider = await codexQaProvider();
    const context = await browser.newContext({ locale: 'zh-CN' });
    let host: Awaited<ReturnType<typeof serve>> | undefined;
    const registry = new Registry(h.store);
    const executable = resolveLauncher('codex')!;
    const target = registry.register({
      id: 'codex-qa-e2e',
      kind: 'codex',
      environment: 'builtin',
      version: execFileSync(executable, ['--version'], { encoding: 'utf8' })
        .trim()
        .split(' ')
        .at(-1)!,
      command: [executable],
      declared: [],
    });
    const factory = (id: string) =>
      id === target.id
        ? new NativeDriver(
            resolve(h.dir, 'native'),
            registry.get(id),
            harnessPython(),
            resolve('packages/harness/runtime/worker.py'),
            undefined,
            h.store,
          )
        : h.factory(id);
    try {
      const state = resolve(
        h.dir,
        'native/role-homes/by-integration',
        target.id,
        'qa_author/.codex',
      );
      mkdirSync(state, { recursive: true });
      writeFileSync(resolve(state, 'config.toml'), provider.config);
      provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['*'] }]);
      const app = new App(h.store, h.dir, factory);
      host = await serve(app);
      const { page } = await open(context);
      await page.goto(host.url + '/?project=p&view=agents');
      const qa = (await openAgentDetails(page, target.id)).getByRole('group', {
        name: 'QA 撰写者',
        exact: true,
      });
      assert.equal(selectQaAuthorForTask(h.store, 'author').chosen, null);
      async function certify(label: string) {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.request().postData()?.includes('"integrations_certify"') === true,
          ),
          qa.getByRole('button', { name: label }).click(),
        ]);
        assert.equal(response.ok(), true);
        assert.deepEqual(response.request().postDataJSON().params.roles, ['qa_author']);
        await app.integrations.drain();
        await page.reload();
        await openAgentDetails(page, target.id);
      }
      await certify('认证 QA 撰写者');
      const first = registry.latest(target.id, 'qa_write_scope')!;
      const boundary = registry.latest(target.id, 'probe_qa_boundary');
      assert.equal(
        first.certification?.reason,
        'qa_test_write_failed',
        JSON.stringify({ result: first.certification, boundary: boundary?.certification }),
      );
      assert.equal(first.result, 'fail');
      assert.equal(boundary?.certification?.probeId, first.certification?.probeId);
      assert.equal(boundary?.result, 'pass');
      assert.equal(selectQaAuthorForTask(h.store, 'author').chosen, null);
      provider.enableWrites();
      await certify('重试 QA 撰写者');
      assert.equal(
        registry.latest(target.id, 'qa_write_scope')?.result,
        'pass',
        JSON.stringify(registry.latest(target.id, 'qa_write_scope')?.certification),
      );
      await page.reload();
      await openAgentDetails(page, target.id);
      await qa.getByText('QA 撰写者可派单', { exact: true }).waitFor();

      const workspace = resolve(h.dir, 'workspaces/task');
      mkdirSync(workspace, { recursive: true });
      execFileSync('git', ['clone', '-q', h.workspace, workspace]);
      mkdirSync(resolve(workspace, '.baton'));
      const file = 'tests/acceptance/task.py';
      writeFileSync(
        resolve(workspace, '.baton/policy.json'),
        JSON.stringify({ acceptanceTestPaths: [file] }),
      );
      execFileSync('git', ['-C', workspace, 'add', '.baton/policy.json']);
      execFileSync('git', [
        '-C',
        workspace,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '-qm',
        'test: assign exact QA file',
      ]);
      const { core, driver } = h.core();
      core.policy('p', 'isolated ordinary task', [workspace], ['launch', 'deliver']);
      const task = core.create({
        projectId: 'p',
        workspace,
        goal: 'Author an addition test',
        scope: 'calc.py',
        acceptance: ['adds'],
      });
      driver.close();
      h.store.put('tasks', task.id, {
        ...task,
        riskLevel: 'high',
        authorTestsEnabled: true,
        interfaceSignatures: ['add(a,b)'],
      });
      const workflow = new Workflow(h.store, factory, resolve(h.dir, 'artifacts'));
      workflow.configure(task.id, {
        developer: 'author',
        reviewers: ['reviewer'],
        humanRequired: false,
        checks: [{ id: 'qa', argv: ['/usr/bin/true'], timeoutMs: 1000 }],
      });
      workflow.tick(task.id);
      const pipeline = workflow.get(task.id);
      assert.equal(pipeline.qaAuthor, target.id);
      assert.ok(pipeline.qaRunId);
      const native = factory(target.id);
      try {
        const deadline = Date.now() + 60_000;
        while (native.job(pipeline.qaRunId)?.state !== 'stopped' && Date.now() < deadline)
          await new Promise((r) => setTimeout(r, 100));
        const job = native.job(pipeline.qaRunId)!;
        assert.equal(job.success, true, job.error);
        assert.equal(job.cleanup?.quiescent, true);
        assert.equal(job.sandboxEvidence?.passed, true);
        assert.equal(
          job.sandboxEvidence.enforcement,
          process.env.BATON_CHECK_PEER ? 'baton-offline-seatbelt' : 'codex-native',
        );
        if (process.env.BATON_CHECK_PEER)
          assert.equal(job.sandboxEvidence.readDenied?.[resolve(state, 'config.toml')], true);
        assert.match(job.sandboxEvidence.profile, /^baton-qa-[0-9a-f]{24}$/);
        assert.equal(
          job.sandboxEvidence.readDenied?.[resolve(h.dir, 'native/native.sqlite')],
          true,
        );
        assert.equal(
          Object.values(job.sandboxEvidence?.writeDenied ?? {}).filter(Boolean).length,
          2,
        );
        assert.match(readFileSync(resolve(workspace, file), 'utf8'), /AC-1/);
        assert.deepEqual(job.sandbox?.acceptanceTestPaths, [file]);
        assert.equal(existsSync(resolve(workspace, 'tests/acceptance/unassigned.py')), false);
        const resumed = await promisify(execFile)(
          harnessPython(),
          [
            resolve('apps/server/tests/fixtures/resume-codex-qa.py'),
            resolve(h.dir, 'native'),
            job.runId,
          ],
          { timeout: 45_000 },
        );
        assert.equal(resumed.stdout.trim(), 'resumed');
        assert.match(readFileSync(resolve(workspace, file), 'utf8'), /RESUMED/);
        assert.equal(existsSync(resolve(workspace, 'tests/acceptance/unassigned.py')), false);
      } finally {
        native.close();
      }
    } finally {
      await context.close();
      await host?.close();
      await provider.close();
      h.close();
    }
  },
);

test(
  '41.2 one task links Needs You, fleet, retry, busy reviewer and automatic recovery',
  options,
  async (t) => {
    const f = await routingFixture(t);
    const holder = await holdRun(f, 'reviewer');
    const taskId = await routingPeer(f, 'p2');
    // Let the developer start while the pair is eligible. Revoke the reviewing role before review.
    await f.until(() => !!f.task(taskId).activeRun);
    assert.equal(f.task(taskId).phase, 'IMPLEMENT');
    const reg = new Registry(f.store);
    reg.observe('reviewer', 'review_contract', 'fail', 'isolated fixture after authorization');
    await f.until(() => f.task(taskId).status === 'WAITING_INPUT');
    const view = () => f.rpc('tasks_get', { taskId });
    const needs = () => f.rpc('needs_you_list', { projectId: 'p2' }).items;
    const agent = () =>
      f.rpc('agents_list', { taskId }).find((a: { id: string }) => a.id === 'reviewer');
    const request = view().requests.find((r: { status: string }) => r.status === 'open');
    assert.equal(needs()[0].retry.requestId, request.id);
    assert.equal(view().routingDecisions.at(-1).id, request.meta.decisionId);
    assert.ok(agent().routing.rejected.includes('role_unverified'));
    assert.equal(agent().activeRuns, 1);
    const signedInOwner = browserOwner(f.dir, f.owner.projects);
    const context = await browser.newContext({ locale: 'zh-CN' });
    const host = await serve(f.app);
    try {
      const { page, problems } = await open(context);
      page.setDefaultTimeout(12000);
      await page.goto(host.createOpenLink(signedInOwner).url);
      // Optional macOS visit on this exact block. Reuse the browser run and never log open codes.
      const cliStatus = () =>
        menubarStatus(f.store, f.owner, f.app.activeExecutions(), false).body.needsYou;
      const before = cliStatus();
      const notices = () =>
        f.app
          .serviceEvents(f.owner)
          .filter((e) => e.kind === 'notice.deliver' && 'taskId' in e && e.taskId === taskId);
      assert.equal(notices().length, 1);
      let native: { count: string; home: string; path: string } | undefined;
      if (process.platform === 'darwin' && process.env.BATON_MENU_PROBE) {
        writeDiscovery(f.dir, {
          url: host.url,
          pid: process.pid,
          startedAt: Date.now(),
          protocolVersion: PROTOCOL_VERSION,
        });
        const { stdout } = await promisify(execFile)(
          process.env.BATON_MENU_PROBE,
          [f.dir, taskId],
          { timeout: 20000 },
        );
        native = JSON.parse(stdout);
        assert.ok(native);
        assert.equal(Number(native.count), before);
        assert.equal(native.home, '/?project=p2&view=needs');
      }
      await page.goto(host.url + (native?.home ?? '/?project=p2&view=needs'));
      await page
        .locator('section[aria-labelledby="h-needs"] article')
        .filter({ hasText: 'Verify a second product' })
        .getByRole('link', { name: '处理', exact: true })
        .click();
      const card = page.getByRole('region', { name: '派工受阻' });
      await card.getByText(/review_contract/).waitFor();
      assert.equal(await card.getAttribute('data-request-id'), request.id);
      const notification = notices()[0] as unknown as {
        itemId: string;
        target: string;
        projectId: string;
        taskId: string;
      };
      const originalPath = native?.path ?? notification.target;
      assert.equal(originalPath, notification.target);
      assert.equal(notification.itemId, needs()[0].itemId);
      assert.deepEqual(
        Object.fromEntries(new URL(page.url()).searchParams),
        Object.fromEntries(new URL(originalPath, host.url).searchParams),
      );
      await page.goto(host.url + originalPath);
      await card.getByText(/review_contract/).waitFor();
      assert.equal(await card.getAttribute('data-request-id'), request.id);
      assert.equal(needs().length, 1);
      assert.equal(notices().length, 1);
      assert.equal(await card.getByText(/允许同源/).count(), 0);
      await card.getByRole('button', { name: '前往 Agent 舰队' }).click();
      const panel = await openAgentDetails(page, 'reviewer');
      await panel.getByText(/当前任务.*角色未通过认证.*review_contract/).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('routingTask'), taskId);
      reg.observe('reviewer', 'review_contract', 'pass', 'isolated fixture recertification');
      await panel.getByText(/当前任务.*槽位已满/).waitFor();
      assert.deepEqual(agent().routing.rejected, ['no_slot']);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /返回任务/ }).click();
      await card.getByRole('button', { name: '重新排队', exact: true }).click();
      await page.getByRole('button', { name: '查看任务进度' }).click();
      const busy = page.getByText(/合格的 Agent 正忙/);
      await busy.waitFor();
      assert.equal(view().queueWait.reason, 'no_slot');
      assert.equal(needs().length, 0);
      assert.equal(view().attempts.length, 1);
      await page.reload();
      await busy.waitFor();
      f.release('reviewer', holder);
      await page
        .getByRole('heading', { name: '已通过门禁，请核对交付状态', exact: true })
        .waitFor({ timeout: 20000 });
      await page.getByRole('button', { name: '查看完成汇报' }).waitFor();
      assert.equal(view().task.status, 'DONE');
      assert.equal(view().attempts.length, 2);
      assert.equal(view().routingDecisions.at(-1).chosen, 'reviewer');
      assert.equal(needs().length, 0);
      assert.equal(cliStatus(), before - 1);
      const expired = f.app.resolveExchangeTarget(f.owner, notification);
      assert.equal(new URL(expired.redirectTo, host.url).searchParams.get('needKind'), 'expired');
      await page.goto(host.url + expired.redirectTo);
      await page.getByText(/原事项已处理/).waitFor();
      assert.equal(await card.count(), 0);
      t.diagnostic(
        JSON.stringify({
          taskId,
          itemId: notification.itemId,
          requestId: request.id,
          decisionId: request.meta.decisionId,
          menuBefore: before,
          menuAfter: cliStatus(),
          native: !!native,
          attempts: view().attempts.length,
          status: view().task.status,
          expired: true,
        }),
      );
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
      await host.close();
    }
  },
);
