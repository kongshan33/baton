/**
 * Screenshots of the Today page for visual comparison, taken with the locally installed Chrome.
 *
 *   node apps/server/build/tests/live/web-shots.js <output-dir>
 *
 * Runs the seeded web fixture in-process, so no model is called. Never part of `npm test`.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startWebFixture, type Scenario } from '../fixtures/web-fixture.js';
const CHROME =
  process.env.BATON_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const out = resolve(process.argv[2] ?? 'work/web/shots');
mkdirSync(out, { recursive: true });
/** Reduced motion (honoured by the page's own media query) keeps the CSP intact and freezes animation. */
async function settle(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(250);
}
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  for (const scenario of ['busy', 'empty', 'multi'] as Scenario[]) {
    const f = await startWebFixture(scenario);
    try {
      for (const [name, viewport] of [
        ['desktop', { width: 1280, height: 900 }],
        ['mobile', { width: 390, height: 844 }],
      ] as const) {
        const context = await browser.newContext({
          viewport,
          locale: 'zh-CN',
          timezoneId: 'Asia/Shanghai',
        });
        const page = await context.newPage();
        const violations: string[] = [];
        page.on('console', (m) => {
          if (/Content Security Policy/i.test(m.text())) violations.push(m.text().slice(0, 160));
        });
        // The greeting depends on the hour; pin the clock so screenshots are comparable.
        await page.clock.install({ time: new Date('2026-11-21T10:00:00+08:00') });
        await page.goto(f.link());
        await page.waitForSelector('#h-needs');
        await page.waitForSelector('text=后台运行中', { state: 'attached' });
        await settle(page);
        await page.screenshot({ path: resolve(out, `${scenario}-${name}.png`), fullPage: true });
        if (scenario === 'busy' && name === 'desktop') {
          await page.fill('input[aria-label="用一句话描述目标"]', '给扩展增加字幕导出');
          await page.click('button:has-text("交给 Baton")');
          await settle(page);
          await page.screenshot({ path: resolve(out, 'busy-dialog.png') });
        }
        if (violations.length) throw new Error('CSP violations: ' + violations.join(' | '));
        await context.close();
      }
      // Unauthenticated: the login form.
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      if (scenario === 'busy') {
        await page.goto(f.host.url);
        await page.waitForSelector('text=连接本地工作台');
        await settle(page);
        await page.screenshot({ path: resolve(out, 'login.png') });
      }
      await context.close();
    } finally {
      await f.close();
    }
  }
  console.log('screenshots written to ' + out);
} finally {
  await browser.close();
}
