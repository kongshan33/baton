import test from 'node:test';
import assert from 'node:assert/strict';
import { currentLocale, parseLocale, tr, withLocale } from '../../src/domain/i18n.js';
import { pushStatusLabel } from '../../src/git/push.js';
import { notificationTitle } from '../../src/server/notify.js';
import { retentionNotice } from '../../src/store/retention.js';

test('parseLocale normalizes zh-CN and en headers', () => {
  assert.equal(parseLocale(undefined), 'zh-CN');
  assert.equal(parseLocale(''), 'zh-CN');
  assert.equal(parseLocale('zh-CN'), 'zh-CN');
  assert.equal(parseLocale('en'), 'en');
  assert.equal(parseLocale('en-US'), 'en');
  assert.equal(parseLocale(['en-GB', 'zh-CN']), 'en');
});

test('withLocale scopes AsyncLocalStorage locale for server helpers', () => {
  assert.equal(currentLocale(), 'zh-CN');
  assert.equal(tr('中文', 'English'), '中文');
  assert.equal(notificationTitle('needs_you'), '需要你');
  assert.equal(
    pushStatusLabel({ state: 'merged', pushStatus: 'pushed', targetBranch: 'main' }),
    '已推送到 origin/main',
  );

  withLocale('en', () => {
    assert.equal(currentLocale(), 'en');
    assert.equal(tr('中文', 'English'), 'English');
    assert.equal(notificationTitle('needs_you'), 'Needs you');
    assert.equal(
      pushStatusLabel({ state: 'merged', pushStatus: 'pushed', targetBranch: 'main' }),
      'Pushed to origin/main',
    );
    const notice = retentionNotice(30, Date.UTC(2026, 0, 1));
    assert.match(notice.text, /30 days/);
    assert.match(notice.text, /2026-01-31/);
  });

  // Outside withLocale, defaults back to zh-CN.
  assert.equal(currentLocale(), 'zh-CN');
  const zhNotice = retentionNotice(30, Date.UTC(2026, 0, 1));
  assert.match(zhNotice.text, /30 天/);
});
