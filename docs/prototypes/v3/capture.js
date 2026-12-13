async (page) => {
  // Run from the local v3 preview with empty desktop/ and mobile/ export directories.
  const base = page
    .url()
    .split(/[?#]/)[0]
    .replace(/[^/]*$/, '');
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(base))
    throw Error('Open the v3 preview at http://127.0.0.1:<port>/ first.');
  const errors = [],
    issues = [],
    totals = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [mode, width, height] of [
    ['desktop', 1440, 900],
    ['mobile', 390, 844],
    ['small', 320, 720],
    ['tablet', 1024, 768],
  ]) {
    const keep = mode === 'desktop' || mode === 'mobile';
    await page.setViewportSize({ width, height });
    await page.goto(base + 'walkthrough.html?export=1&width=' + width + '#01');
    const list = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#jump option'), (el) => el.value.padStart(2, '0')),
    );
    const more = await page.evaluate(() => extras);
    if (list.length !== 36 || more.length !== 12) throw Error('Check the screen inventory');
    const go = async (key) => {
      await page.goto(base + 'walkthrough.html?export=1&width=' + width + '#' + key);
      await page.waitForFunction((k) => document.title.startsWith(k), key, { timeout: 5000 });
    };
    const check = async (file) => {
      const status = await page.evaluate(() => {
        const overflow = Array.from(
          document.querySelectorAll(
            '#stage button,#stage .row,#stage .box,#stage .actions,#stage main,#stage .segments,#stage .track,dialog[open]',
          ),
        )
          .filter((el) => el.clientWidth && el.scrollWidth - el.clientWidth > 2)
          .map((el) => el.outerHTML.slice(0, 66));
        return {
          width: document.documentElement.scrollWidth,
          overflow,
          length: document.querySelector('#stage').innerText.length,
        };
      });
      if (status.width > width || status.overflow.length || status.length < 20)
        issues.push([width, file, status]);
      if (keep)
        await page.screenshot({
          path: mode + '/' + file + '.png',
          fullPage: !(await page.locator('dialog[open]').count()),
          animations: 'disabled',
        });
    };
    for (const key of list) {
      await go(key);
      await check(key);
    }
    for (const info of more) {
      const key = String(info.id).padStart(2, '0');
      await go(key);
      const b = (act) => page.locator('#stage [data-act="' + act + '"]');
      if (info.key === 'selection') await page.locator('input[value="tree"]').check();
      else if (info.key === 'retry') {
        await page.locator('input[name="resume"]').uncheck();
        await b('certify').click();
      } else if (info.key === 'contract' || info.key === 'evidence') {
        for (const summary of await page.locator('#stage summary').all()) await summary.click();
      } else await b(info.key === 'trial' ? 'setup' : info.key).click();
      if (!['selection', 'contract', 'evidence'].includes(info.key)) {
        await page.locator('dialog[open]').waitFor({ timeout: 3000 });
      } else await page.evaluate(() => scrollTo(0, 0));
      await check(key + '-' + info.key);
      if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
    }
    totals.push([width, list.length + more.length]);
  }
  if (errors.length || issues.length) throw new Error(JSON.stringify({ errors, issues }));
  return totals;
}
