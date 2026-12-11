// Covers real-Chrome end-to-end for the Web console (was tests/web.test.ts).
/**
 * End-to-end checks of the Web console in a real Chrome against the real service and a seeded store.
 * No model is called. Skipped when Chrome is not installed (set BATON_CHROME to point at it).
 */
import test from 'node:test';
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
import { scenario as deliveryFixture } from '../support/scenario.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import type { Principal } from '../../src/server/types.js';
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
  'opening the local loopback URL enters the console directly without a token form',
  options,
  async () => {
    await withFixture('busy', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.host.url);
      await page.getByRole('heading', { name: /今天交给 Baton 什么/ }).waitFor();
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
      await page.getByRole('button', { name: '手工填写契约' }).click();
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
test(
  'one sentence opens an editable draft and shows the coordinator availability after dispatch',
  options,
  async () => {
    await withFixture('empty', async (f) => {
      const context = await browser.newContext();
      const { page, problems } = await open(context);
      await page.goto(f.link());
      const goal = page.getByLabel('用一句话描述目标');
      await goal.fill('调查字幕导出');
      await goal.press('Enter');
      await page.waitForURL(/draft=/);
      await page.getByText('协调者暂时不可用', { exact: true }).waitFor();
      await page.getByRole('button', { name: '手工填写契约' }).first().waitFor();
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
    await page.getByRole('button', { name: '手工填写契约' }).click();
    const dialog = page.getByRole('dialog', { name: '确认任务' });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Agent', exact: true }).click();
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
      await page.getByRole('button', { name: 'Agent', exact: true }).click();
      await page.getByRole('heading', { name: 'Agent 舰队' }).waitFor();
      await page.getByRole('article').first().waitFor();
      assert.equal(new URL(page.url()).searchParams.get('view'), 'agents');
      await page.getByRole('button', { name: '设置' }).click();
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
test('mobile fleet adds a missing ACP command and removes the failed setup', options, async () => {
  await withFixture('empty', async (f) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    try {
      const { page, problems } = await open(context);
      await page.goto(f.link());
      await page.getByRole('button', { name: 'Agent', exact: true }).click();
      await page.getByRole('button', { name: '添加 ACP Agent' }).click();
      const dialog = page.getByRole('dialog', { name: '添加 ACP Agent' });
      await dialog.getByLabel('启动命令').fill('/baton-no-such-fleet-command');
      await dialog.getByLabel('独立审查').check();
      await dialog.getByLabel('名称（可选）', { exact: true }).fill('连接测试');
      await dialog.getByRole('button', { name: '保存并检查连接' }).click();
      const card = page.getByRole('article', { name: '连接测试' });
      await card.getByText('连接检查失败 · 命令未找到').waitFor();
      assert.equal(await card.getByText('声明支持 · 未验证 · 不派单').count(), 1);
      const bounds = await card.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
      await card.getByRole('button', { name: '移除 Agent' }).click();
      await card.getByRole('button', { name: '确认移除' }).click();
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
test(
  'onboarding wizard imports a repo end-to-end, resumes after reload, shows agent gate & quota notice, with zero CSP violations',
  options,
  async () => {
    await withFixture('onboarding', async (f) => {
      const context = await browser.newContext({ locale: 'zh-CN' });
      try {
        const { page, problems } = await open(context);
        await page.goto(f.link());

        // Step 1: opens automatically for wildcard owner with 0 projects, scans immediately without consent
        await page.getByRole('heading', { name: '选一个 Git 仓库' }).waitFor();
        const repoBtn = page.getByRole('button', { name: /demo-repo/ });
        await repoBtn.waitFor({ timeout: 10000 });
        await repoBtn.click();

        // Step 2: 项目设置 -> confirm once
        await page.getByRole('heading', { name: '项目设置' }).waitFor();
        const confirmBtn = page.getByRole('button', { name: '确认，开始准备' });
        await confirmBtn.waitFor();
        await page.waitForFunction(
          () => {
            const btns = Array.from(document.querySelectorAll('button'));
            const b = btns.find((el) => el.textContent?.includes('确认，开始准备'));
            return Boolean(b && !b.disabled);
          },
          undefined,
          { timeout: 10000 },
        );
        await confirmBtn.click();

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
        await page.getByRole('button', { name: '交代第一个任务' }).click();
        await page.getByRole('heading', { name: /今天交给 Baton 什么/ }).waitFor();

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
          .getByRole('heading', { name: /今天交给 Baton 什么/ })
          .waitFor({ timeout: 10000 });

        // Open SettingsView
        await page.getByRole('button', { name: '设置' }).click();
        await page.getByTestId('settings-view').waitFor();

        // Checks tab: candidate source, resolved command, confirmed version v1
        await page.getByText('来自 package.json').waitFor({ timeout: 10000 });
        await page.getByText('→ node -e "process.exit(0)"').waitFor();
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
        const blindBtn = blindCard.getByRole('button', { name: /宿主盲测/ });
        assert.equal(await blindBtn.isDisabled(), true);
        await page.getByTestId('blind-checks-prereq').waitFor();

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
    const h = deliveryFixture();
    const context = await browser.newContext({ locale: 'zh-CN' });
    let host: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      assert.equal(h.run().status, 'DONE');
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
      const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
      provision(h.dir, [{ id: owner.id, role: 'owner', projects: ['p'] }]);
      const app = new App(h.store, h.dir, h.factory, { auditDraw: () => 5 });
      const rpc = (name: string, args: Record<string, unknown>) =>
        app.dispatch(owner, name, args, 'command_center');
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
      for (let i = 0; i < 80 && rpc('tasks_get', { taskId }).task.status !== 'DONE'; i++)
        app.tick();
      const q = () => rpc('delivery_quality_get', { taskId });
      assert.equal(q().greenSampling.pending, 1);
      host = await serve(app);
      const { page, problems } = await open(context);
      await page.goto(host.createOpenLink(owner).url);
      await page.goto(host.url + '/?project=p&view=needs');
      await page.getByRole('link', { name: /全绿交付已抽中/ }).click();
      const card = page.getByRole('region', { name: '交付保证度声明' });
      await card.getByText(/darwin .*seatbelt/).waitFor();
      const sample = card
        .locator('details')
        .filter({ has: page.locator('summary', { hasText: '全绿抽检 · 人工深审' }) });
      await sample
        .getByLabel('独立复核的证据和理由')
        .fill('复核隔离仓库的乘法边界，结果符合契约。');
      await sample.getByRole('button', { name: '确认该范围未发现缺陷' }).click();
      await card.getByText(/owner.*未发现缺陷.*乘法边界/).waitFor();
      await page.reload();
      await page.getByText(/owner.*未发现缺陷.*乘法边界/).waitFor();
      assert.equal(q().greenSampling.completed, 1);
      await page.goto(host.url + '/?project=p&view=needs');
      await page.getByRole('heading', { name: '需要你', exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: /全绿交付已抽中/ }).count(), 0);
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
      const h = deliveryFixture('normal', { reviewers: false });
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
        const card = page.getByRole('article', { name: target.id, exact: true });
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
        }
        await page.reload();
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
        await confirmFixtureCheck(
          app,
          owner,
          'p',
          "/usr/local/bin/python3 -B -c 'from calc import add; assert add(1,0)==1'",
        );
        await page.goto(host.url + '/?project=p');
        await page.getByLabel('用一句话描述目标').fill('Fix addition');
        await page.getByRole('button', { name: '手工填写契约' }).click();
        const dialog = page.getByRole('dialog', { name: '确认任务' });
        await dialog.getByLabel('修改范围').fill('calc.py');
        await dialog.getByLabel(/验收条件/).fill('adds');
        const submitted = page.waitForResponse(
          (r) => r.request().postData()?.includes('"tasks_submit"') === true,
        );
        await dialog.getByRole('button', { name: '确认并启动' }).click();
        const reply = await submitted;
        assert.equal(reply.ok(), true);
        const task = await reply.json();
        let current = task;
        for (let step = 0; step < 80 && current.phase !== 'REVIEW'; step++) {
          app.tick();
          current = app.dispatch(owner, 'tasks_get', { taskId: task.id }, 'command_center').task;
        }
        assert.equal(current.phase, 'REVIEW');
        for (let tick = 0; tick < 3; tick++) app.tick();
        current = app.dispatch(owner, 'tasks_get', { taskId: task.id }, 'command_center').task;
        assert.equal(current.phase, 'REVIEW');
        assert.equal(current.status, 'QUEUED');
        assert.equal(current.activeRun, null);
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
          }
          await clickRoleProbe('重试独立审查', 'reviewer');
          await card.getByText('开发已通过｜独立审查已通过').waitFor();
          const added = allObservations(h.store, target.id).slice(before);
          assert.ok(added.every((o) => o.certification?.role === 'reviewer'));
          assert.equal(added.filter((o) => o.capability === 'probe_report').length, 3);
          assert.equal(registry.latest(target.id, 'check')!.id, developerProof);
          assert.equal(registry.get(target.id).fingerprint, target.fingerprint);

          // A failed developer check revokes only the developer role.
          registry.observe(target.id, 'check', 'fail', 'fixture:developer-check-failed');
          await page.reload();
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
      const card = page.getByRole('article', { name: 'author', exact: true });
      const [reply] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().postData()?.includes('"integrations_certify"') === true,
        ),
        card.getByRole('button', { name: '重测开发', exact: true }).click(),
      ]);
      assert.equal(reply.ok(), true);
      await app.integrations.drain();
      await page.reload();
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
      const card = page.getByRole('article', { name: target.id, exact: true });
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
      const qa = page
        .getByRole('article', { name: target.id, exact: true })
        .getByRole('group', { name: 'QA 撰写者', exact: true });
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
      }
      await qa.getByText('身份认证受阻', { exact: true }).waitFor();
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
            resolve('work/p0/venv/bin/python'),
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
      const qa = page
        .getByRole('article', { name: target.id, exact: true })
        .getByRole('group', { name: 'QA 撰写者', exact: true });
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
      }
      await certify('认证 QA 撰写者');
      assert.equal(
        registry.latest(target.id, 'qa_write_scope')?.certification?.reason,
        'qa_test_write_failed',
      );
      assert.equal(selectQaAuthorForTask(h.store, 'author').chosen, null);
      provider.enableWrites();
      await certify('重试 QA 撰写者');
      assert.equal(
        registry.latest(target.id, 'qa_write_scope')?.result,
        'pass',
        JSON.stringify(registry.latest(target.id, 'qa_write_scope')?.certification),
      );
      await page.reload();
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
          Object.values(job.sandboxEvidence?.writeDenied ?? {}).filter(Boolean).length,
          2,
        );
        assert.match(readFileSync(resolve(workspace, file), 'utf8'), /AC-1/);
        assert.deepEqual(job.sandbox?.acceptanceTestPaths, [file]);
        assert.equal(existsSync(resolve(workspace, 'tests/acceptance/unassigned.py')), false);
        const resumed = await promisify(execFile)(
          resolve('work/p0/venv/bin/python'),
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
