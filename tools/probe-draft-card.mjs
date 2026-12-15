// Run manually from the repository root after npm run build. No model turn or existing account.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { cardProbeCommand } from './host-sandbox.mjs';
import { App } from '../apps/server/dist/server/app.js';
import { Store } from '../apps/server/dist/store/store.js';
import { Auth, provision } from '../apps/server/dist/server/auth.js';
import { serve } from '../apps/server/dist/server/server.js';
import { cardFragment } from '../apps/server/dist/cli/draft-card.js';

const projectId = 'baton-card';
const proposal = {
  inputId: 'card-sample-1',
  projectId,
  title: '修复录音无法再次播放的问题',
  goal: '检查录音回放行为',
  scope: ['player.ts'],
  acceptance: [
    '录音播完后，再点播放能从头听。',
    '切换录音时，上一段立即停止。',
    '连续点击播放，声音不会重叠。',
  ],
  open_questions: [],
  rejected_alternatives: [],
  source: { harness: 'external', session_hint: '' },
};

async function verifyView(host, owner, snapshot) {
  const browser = await chromium.launch({
    executablePath:
      process.env.BATON_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  try {
    const ctx = await browser.newContext({
      locale: 'zh-CN',
      viewport: { width: 375, height: 812 },
    });
    ctx.setDefaultTimeout(10000);
    const login = await ctx.newPage();
    await login.goto(host.createOpenLink(owner).url);
    await login.locator('header[data-connected="true"]').waitFor();
    const page = await ctx.newPage();
    await page.setContent(cardFragment(snapshot));
    assert.equal(await page.locator('h2').innerText(), proposal.title);
    const toggle = page.getByRole('button', { name: '查看草稿' });
    await toggle.click();
    for (const item of proposal.acceptance)
      await page.getByRole('checkbox', { name: item, exact: true }).check();
    await page.getByRole('button', { name: '收起草稿' }).click();
    assert.equal(await page.locator('[data-count]').innerText(), '已核对 3/3');
    await toggle.click();
    assert.equal(await page.locator('input:checked').count(), 3);
    console.log('Chrome', browser.version(), 'rendered the chat fragment, 3/3 after reopening');
    const [web] = await Promise.all([
      ctx.waitForEvent('page'),
      page.getByRole('link', { name: '在 Web 核对' }).click(),
    ]);
    const card = web.getByTestId('draft-contract-card');
    await card.waitFor();
    assert.equal(web.url(), snapshot.handoff.url);
    for (const item of proposal.acceptance) assert.ok((await card.textContent()).includes(item));
    console.log('Web opened the same version with all three criteria');
  } finally {
    await browser.close();
  }
}

async function viaCodex(dir, repo, host, tokenFile) {
  const [binary, ...args] = cardProbeCommand();
  const home = join(dir, 'codex');
  mkdirSync(home);
  const env = { HOME: dir, CODEX_HOME: home, PATH: process.env.PATH, LANG: 'en_US.UTF-8' };
  console.log(execFileSync('codex', ['--version'], { cwd: repo, env, encoding: 'utf8' }).trim());
  const v = JSON.stringify;
  const adapter = resolve('apps/server/dist/cli/mcp.js');
  const server = 'baton_card';
  const config = 'mcp_servers.' + server;
  const codex = spawn(
    binary,
    [
      ...args,
      '-c',
      config + '.command=' + v(process.execPath),
      '-c',
      config + '.args=' + v([adapter, host.url, tokenFile]),
      '-c',
      'analytics.enabled=false',
      '-c',
      'features.apps=false',
    ],
    { cwd: repo, env, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const pending = new Map();
  let seq = 0;
  const send = (x) => codex.stdin.write(JSON.stringify(x) + '\n');
  function request(method, params) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(method + ' timeout'));
      }, 30000);
      pending.set(id, (reply) => {
        clearTimeout(timer);
        pending.delete(id);
        if (reply.error) reject(Error(method + ' ' + reply.error.code));
        else resolve(reply.result);
      });
      send({ id, method, params });
    });
  }
  codex.stderr.resume();
  createInterface({ input: codex.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method) {
      if (message.id != null)
        send({ id: message.id, error: { code: -32601, message: 'no approval available' } });
      return;
    }
    pending.get(message.id)?.(message);
  });
  const done = new Promise((resolve) => codex.once('close', resolve));
  function abort() {
    for (const cb of pending.values()) cb({ error: { code: 'client unavailable' } });
  }
  codex.on('error', abort);
  codex.stdin.on('error', abort);
  codex.on('close', abort);
  try {
    const init = await request('initialize', {
      clientInfo: { name: 'baton_card_probe', title: 'Baton card probe', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
    console.log('initialize', !!init);
    const threadId = (
      await request('thread/start', {
        cwd: repo,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        ephemeral: true,
      })
    ).thread.id;
    console.log('ephemeral thread', !!threadId);
    let reg;
    for (let i = 0; i < 10; i++) {
      const { data } = await request('mcpServerStatus/list', {
        threadId,
        serverName: server,
        detail: 'full',
      });
      reg = data.find((r) => r.name === server);
      if (reg?.tools?.baton_draft_card) break;
      await wait(300);
    }
    assert.ok(reg?.tools?.baton_propose_task && reg.tools.baton_task_status);
    assert.ok(reg.tools.baton_draft_card?.annotations?.readOnlyHint);
    assert.ok(
      reg.resources?.some((r) => r.uri === reg.tools.baton_draft_card._meta.ui.resourceUri),
    );
    const uri = reg?.tools?.baton_draft_card?._meta?.ui?.resourceUri;
    assert.equal(uri, 'ui://baton/draft-card-v1.html');
    const read = await request('mcpServer/resource/read', { threadId, server, uri });
    assert.equal(read.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(read.contents[0].text.includes('查看草稿'));
    console.log('resource ok', uri);
    const invoke = (tool, args) =>
      request('mcpServer/tool/call', { threadId, server, tool, arguments: args });

    function checked(result) {
      assert.ok(!result.isError, 'MCP call failed');
      return JSON.parse(result.content[0].text);
    }
    const receipt = checked(await invoke('baton_propose_task', proposal));
    const { taskId, revision } = receipt.handoff;
    assert.equal(receipt.status, 'DRAFT');
    console.log('proposal', receipt.status, receipt.summary.acceptanceCount);
    const replay = checked(
      await invoke('baton_task_status', {
        projectId,
        source: 'proposal',
        inputId: proposal.inputId,
      }),
    );
    assert.deepEqual(replay.handoff, receipt.handoff);
    const result = await invoke('baton_draft_card', { projectId, taskId, revision });
    assert.deepEqual(checked(result).handoff, receipt.handoff);
    const snapshot = result.structuredContent;
    assert.deepEqual(snapshot.acceptance, proposal.acceptance);
    assert.equal(snapshot.title, proposal.title);
    assert.deepEqual(snapshot.handoff, receipt.handoff);
    console.log('read by original input, structured card matched', snapshot.handoff.shortId);
    const denied = await invoke('baton_draft_card', {
      projectId,
      taskId,
      revision: '0'.repeat(64),
    });
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent, undefined);
    assert.ok(!JSON.stringify(denied).includes(proposal.title));
    console.log('stale rejected');

    return snapshot;
  } finally {
    codex.stdin.end();
    const timer = setTimeout(() => codex.kill('SIGTERM'), 3000);
    const force = setTimeout(() => codex.kill('SIGKILL'), 6000);
    await done;
    clearTimeout(timer);
    clearTimeout(force);
  }
}

process.umask(0o077);
mkdirSync(resolve('work/p0'), { recursive: true });
const dir = mkdtempSync(resolve('work/p0/draft-card-'));
let store, host;
try {
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  const state = join(dir, 'state');
  mkdirSync(state);
  store = new Store(join(state, 'db.sqlite'));
  store.put('projects', projectId, {
    id: projectId,
    name: 'Baton · 隔离验证',
    repo,
    workflow: { developer: 'author', reviewers: [], checks: [], humanRequired: false },
  });
  const [chat, local] = provision(state, [
    { id: 'chat', projects: [projectId], role: 'owner', identity: 'user', channelClass: 'mcp' },
    { id: 'owner', projects: [projectId], role: 'owner', identity: 'user', channelClass: 'local' },
  ]);
  const app = new App(store, state, () => {
    throw Error('no driver permitted');
  });
  host = await serve(app);

  const snapshot = await viaCodex(dir, repo, host, chat.tokenFile);
  const owner = new Auth(state).principal(readFileSync(local.tokenFile, 'utf8').trim());
  const before = store.all('tasks');
  await verifyView(host, owner, snapshot);
  assert.deepEqual(store.all('tasks'), before);
  assert.equal(store.all('tasks').length, 1);
  assert.equal(store.all('tasks')[0].status, 'DRAFT');
  for (const table of ['authorizations', 'attempts', 'merge_entries'])
    assert.equal(store.db.prepare('select count(*) as n from ' + table).get().n, 0);
  console.log('DRAFT, no authorization, attempts or queue writes');
} catch (error) {
  // Never print a browser trace or a URL with a one-time sign-in code.
  console.error(
    error.message
      .split('\n')[0]
      .replaceAll(dir, '[fixture]')
      .replace(/https?:\/\/\S+/g, '[URL]')
      .slice(0, 160),
  );
  process.exitCode = 1;
} finally {
  await host?.close();
  store?.close();
  rmSync(dir, { recursive: true, force: true });
}
