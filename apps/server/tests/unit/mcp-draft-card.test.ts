import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { cardDocument, cardFragment, cardTool } from '../../src/cli/draft-card.js';
import { callMcpTool } from '../../src/cli/mcp.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';

const base = 'http://127.0.0.1:4111';
const projectId = 'p';
const user: Principal = {
  id: 'user.p',
  role: 'owner',
  identity: 'user',
  channelClass: 'mcp',
  projects: [projectId],
  tokenHash: '',
};

test('chat card reads only the exact authorized draft and cannot submit a checklist', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-card-'));
  const store = new Store(join(dir, 'test.db'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  class InertDriver extends FakeDriver {
    job() {
      return undefined;
    }
  }
  const app = new App(store, dir, () => new InertDriver(join(dir, 'fake.sqlite')));
  store.put('projects', projectId, {
    id: projectId,
    name: 'Shop',
    repo: dir,
    workflow: { developer: 'author', reviewers: [], checks: [], humanRequired: false },
  });
  const raw = {
    inputId: 'chat:1',
    projectId,
    title: 'Check checkout',
    goal: 'Private background',
    scope: ['private.ts'],
    acceptance: ['No duplicate orders', 'Show a receipt'],
    rejected_alternatives: [],
    open_questions: [],
    source: { harness: 'external', session_hint: '' },
  };
  const send = async (name: string, args: Record<string, unknown>) =>
    app.dispatch(user, name, args, 'mcp');
  const created = await callMcpTool(base, projectId, 'baton_propose_task', raw, send);
  assert.equal(created.isError, false);
  assert.ok(!JSON.stringify(created).includes('No duplicate'));
  const { handoff } = JSON.parse(created.content[0].text);
  const { taskId, revision } = handoff;
  const locator = { projectId, taskId, revision };
  const read = (p: Principal, args: Record<string, unknown> = locator) =>
    app.dispatch(p, cardTool, args, 'mcp');
  const task = app.task(user, taskId);
  const card = await callMcpTool(base, projectId, cardTool, locator, send);
  assert.equal(card.isError, false);
  assert.deepEqual(JSON.parse(card.content[0].text), { handoff });
  assert.deepEqual(card.structuredContent, {
    handoff,
    projectName: 'Shop',
    title: raw.title,
    acceptance: raw.acceptance,
  });
  assert.ok(!JSON.stringify(card).includes('Private background'));
  assert.ok(!JSON.stringify(card).includes('private.ts'));
  for (const denied of [
    { ...user, projects: ['other'] },
    { ...user, projects: ['*'] },
    { ...user, taskIds: [] },
    { ...user, identity: 'coordinator' as const },
    { ...user, identity: 'memory_reader' as const },
    { ...user, channelClass: 'local' as const },
  ])
    assert.throws(() => read(denied), { status: 403 });
  assert.throws(() => read(user, { ...locator, projectId: 'q' }), { status: 403 });
  assert.throws(() => read(user, { ...locator, taskId: 'other' }), { status: 403 });
  assert.throws(() => read(user, { ...locator, checked: [0] }), { status: 400 });
  assert.throws(() => read(user, { projectId, shortId: handoff.shortId }), { status: 400 });
  assert.throws(() => app.dispatch(user, cardTool, locator, 'command_center'), { status: 403 });
  assert.deepEqual(app.task(user, taskId), task);
  assert.equal(task.status, 'DRAFT');
  const fallback = await callMcpTool('https://example.invalid', projectId, cardTool, locator, send);
  assert.equal(fallback.structuredContent, undefined);
  assert.equal(JSON.parse(fallback.content[0].text).handoff.shortId, handoff.shortId);
  const forged = await callMcpTool(base, projectId, cardTool, locator, async () => ({
    ...read(user),
    handoff: { ...handoff, taskId: 'other' },
  }));
  assert.equal(forged.isError, true);
  assert.equal(forged.structuredContent, undefined);
  const next = await send('baton_propose_task', {
    ...raw,
    inputId: 'chat:2',
    draftRef: taskId,
    acceptance: ['Revised'],
  });
  assert.equal(next.taskId, taskId);
  assert.notEqual(next.handoff.revision, revision);
  assert.throws(() => read(user), { status: 409 });
  const fresh = { ...locator, revision: next.handoff.revision };
  assert.deepEqual(read(user, fresh).acceptance, app.task(user, taskId).acceptance);
  const failed = await callMcpTool(base, projectId, cardTool, locator, send);
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent, undefined);
  assert.ok(!JSON.stringify(failed).includes(raw.title));
  app.dispatch(user, 'tasks_cancel', { taskId }, 'mcp');
  const after = await send('baton_task_status', { projectId, taskId });
  assert.throws(() => read(user, { ...locator, revision: after.handoff.revision }), {
    status: 409,
  });
  assert.equal(store.all('tasks').length, 1);
  for (const table of ['attempts', 'authorizations', 'merge_entries'])
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM ' + table).get()?.n, 0);
});

const chrome =
  process.env.BATON_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test(
  'chat snapshot and MCP Apps iframe support keyboard, undo, restoration and revision isolation',
  { skip: existsSync(chrome) ? false : 'Chrome unavailable' },
  async (t) => {
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
    // Give the sandboxed srcdoc a normal embedding origin without contacting a server.
    await page.route(base + '/host', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
    );
    await page.goto(base + '/host');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => errors.push(request.method()));
    const data = (projectId = 'p', taskId = 'task-1', revision = 'a'.repeat(64)) => ({
      projectName: 'Sample project',
      title: '</script><img src=x>' + '长标题'.repeat(10),
      handoff: {
        state: 'DRAFT',
        shortId: 'D00D',
        projectId,
        taskId,
        revision,
        url: base + '/?' + new URLSearchParams({ project: projectId, handoff: taskId, revision }),
      },
      acceptance: ['Same text', 'Same text', '<b>Not markup</b>'],
    });
    const snapshot = data();
    const fragment = cardFragment(snapshot);
    assert.ok(!fragment.includes(snapshot.title));
    assert.throws(() =>
      cardFragment({ ...snapshot, handoff: { ...snapshot.handoff, url: base + '/open' } }),
    );
    assert.ok(!cardDocument().includes(snapshot.title));
    await page.setContent(
      '<script>window.openai={setWidgetState:async s=>window.saved=s}</script>' + fragment,
    );
    const toggle = page.getByRole('button', { name: '查看草稿' });
    const checks = page.getByRole('checkbox');
    assert.equal(await checks.count(), 0);
    assert.equal(await page.locator('h2').innerText(), snapshot.title);
    assert.equal(await page.locator('a').getAttribute('href'), snapshot.handoff.url);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    assert.equal(await checks.count(), 3);
    assert.equal(await checks.first().isChecked(), true);
    await checks.nth(1).check();
    await checks.nth(2).check();
    assert.equal(await page.locator('output').innerText(), '已核对 3/3');
    await checks.nth(1).uncheck();
    await page.getByRole('button', { name: '收起草稿' }).click();
    assert.equal(await page.locator('[data-count]').innerText(), '已核对 2/3');
    await toggle.click();
    assert.equal(await checks.nth(1).isChecked(), false);
    assert.equal(await page.locator('img').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    const state = await page.evaluate(
      () => (window as unknown as { saved: { modelContent: { checked: string[] } } }).saved,
    );
    assert.deepEqual(state.modelContent.checked, ['AC-1', 'AC-3']);
    for (const card of [
      snapshot,
      data('q'),
      data('p', 'task-2'),
      data('p', 'task-1', 'b'.repeat(64)),
    ]) {
      await page.setContent(
        '<script>window.openai={widgetState:' +
          JSON.stringify(state) +
          '}</script>' +
          cardFragment(card),
      );
      assert.equal(await page.locator('input:checked').count(), card === snapshot ? 2 : 0);
      assert.equal(
        await page.locator('button[aria-expanded]').getAttribute('aria-expanded'),
        card === snapshot ? 'true' : 'false',
      );
    }
    await page.setViewportSize({ width: 736, height: 800 });
    await page.setContent(
      '<iframe title="host" sandbox="allow-scripts" style="width:100%;height:700px;border:0"></iframe>',
    );
    await page.evaluate(
      ({ html, card }) => {
        const frame = document.querySelector('iframe')!;
        window.addEventListener('message', (event) => {
          if (event.source !== frame.contentWindow) return;
          const send = (message: object) =>
            frame.contentWindow!.postMessage({ jsonrpc: '2.0', ...message }, '*');
          if (event.data?.method === 'ui/initialize')
            send({
              id: event.data.id,
              result: { hostCapabilities: {}, hostContext: { theme: 'dark' } },
            });
          if (event.data?.method === 'ui/notifications/initialized') {
            send({ method: 'ui/notifications/tool-input', params: { arguments: card.handoff } });
            send({ method: 'ui/notifications/tool-result', params: { structuredContent: card } });
          }
        });
        frame.srcdoc = html;
      },
      { html: cardDocument(), card: snapshot },
    );
    const frame = page.frameLocator('iframe');
    await frame.getByRole('button', { name: '查看草稿' }).click();
    await frame.getByRole('checkbox').last().check();
    assert.equal(await frame.locator('output').innerText(), '已核对 1/3');
    assert.equal(
      await frame.locator('article').evaluate((el) => getComputedStyle(el).colorScheme),
      'dark',
    );
    // No openLinks and no allow-popups. Native anchors can fail silently here.
    await frame.getByRole('link', { name: '在 Web 核对' }).click();
    await frame.getByRole('button', { name: '复制链接' }).click();
    const address = frame.getByRole('textbox', { name: '本版草稿链接' });
    assert.equal(await address.inputValue(), snapshot.handoff.url);
    assert.equal(await frame.locator('output').innerText(), '已核对 1/3');
    await page.evaluate(
      (card) =>
        document.querySelector('iframe')!.contentWindow!.postMessage(
          {
            jsonrpc: '2.0',
            method: 'ui/notifications/tool-result',
            params: { structuredContent: card },
          },
          '*',
        ),
      data('q'),
    );
    await frame.locator('article').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('input').count(), 0);
    assert.equal(await frame.locator('textarea').inputValue(), '');
    assert.equal(await frame.locator('a').getAttribute('href'), null);
    assert.deepEqual(errors, []);
  },
);

test(
  'draft links use host APIs and recover from refusal or silence without opening a second tab',
  { skip: existsSync(chrome) ? false : 'Chrome unavailable' },
  async (t) => {
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route(base + '/host', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
    );
    await page.goto(base + '/host');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => errors.push(request.method()));
    page.on('popup', () => errors.push('popup'));
    const revision = 'f'.repeat(64);
    const url = base + '/?project=p&handoff=task-1&revision=' + revision;
    const card = {
      projectName: 'Sample project',
      title: 'Sample draft',
      acceptance: ['Inspect'],
      handoff: { projectId, taskId: 'task-1', shortId: '1234', state: 'DRAFT', revision, url },
    };
    await page.setContent(
      '<script>window.openai={openExternal:args=>{window.openArgs=args;return new Promise(()=>{})}};' +
        'Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.copied=text}})</script>' +
        cardFragment(card),
    );
    await page.getByRole('button', { name: '在 Web 核对' }).click();
    await page.getByRole('button', { name: '复制链接' }).click();
    assert.deepEqual(await page.evaluate('[window.openArgs,window.copied]'), [
      { href: url, redirectUrl: false },
      url,
    ]);

    await page.setContent('<iframe sandbox="allow-scripts"></iframe>');
    await page.evaluate(
      ({ html, card }) => {
        const frame = document.querySelector('iframe')!;
        const send = (message: object) =>
          frame.contentWindow!.postMessage({ jsonrpc: '2.0', ...message }, '*');
        window.addEventListener('message', (event) => {
          if (event.source !== frame.contentWindow) return;
          const { method, id, params } = event.data;
          if (method === 'ui/initialize')
            send({ id, result: { hostCapabilities: { openLinks: {} } } });
          if (method === 'ui/notifications/initialized')
            send({ method: 'ui/notifications/tool-result', params: { structuredContent: card } });
          if (method === 'ui/open-link') {
            document.body.dataset.url = params.url;
            document.body.dataset.id = String(id);
            if (id === 2) send({ id, error: { code: -32000, message: 'denied' } });
            if (id === 3) send({ id, result: {} });
          }
        });
        frame.srcdoc = html;
      },
      { html: cardDocument(), card },
    );
    const frame = page.frameLocator('iframe');
    const open = frame.getByRole('button', { name: '在 Web 核对' });
    const copy = frame.getByRole('button', { name: '复制链接' });
    const fallback = frame.getByText(/若未打开/);
    await open.click();
    await fallback.waitFor();
    assert.equal(await page.locator('body').getAttribute('data-url'), url);
    await open.click();
    await page.locator('body[data-id="3"]').waitFor({ state: 'attached' });
    assert.ok(await copy.isVisible());
    await open.click();
    assert.ok(await copy.isVisible());
    await fallback.waitFor();
    assert.equal(await page.locator('body').getAttribute('data-id'), '4');
    await page.evaluate(
      (card) =>
        document.querySelector('iframe')!.contentWindow!.postMessage(
          {
            jsonrpc: '2.0',
            method: 'ui/notifications/tool-result',
            params: { structuredContent: card },
          },
          '*',
        ),
      { ...card, handoff: { ...card.handoff, url: url + '&start=1' } },
    );
    await open.waitFor({ state: 'hidden' });
    assert.equal(await copy.isVisible(), false);
    assert.equal(await frame.locator('a').getAttribute('href'), null);
    assert.deepEqual(errors, []);
  },
);
