import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SettingsView } from './components/SettingsView';
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, getLocale, resetLocale, setLocale, tr } from './i18n';
import { installService, owner, project, renderApp } from './test-helpers';

describe('i18n locale store and Settings language switcher', () => {
  it('defaults to zh-CN, switches to en, persists in localStorage, and updates document', () => {
    expect(getLocale()).toBe(DEFAULT_LOCALE);
    expect(tr('设置', 'Settings')).toBe('设置');

    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Today · Baton Command Center');
    expect(tr('设置', 'Settings')).toBe('Settings');

    resetLocale();
    expect(getLocale()).toBe('zh-CN');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe('今天 · Baton 任务工作台');
  });

  it('switches SettingsView between Chinese and English in Global Settings', async () => {
    const user = userEvent.setup();
    installService({
      notification_rules_get: () => ({
        needs_you: { in_app: true, desktop: true },
        completed: { in_app: true, desktop: false },
        failed: { in_app: true, desktop: true },
        info: { in_app: true, desktop: false },
      }),
      retention_get: () => ({
        days: { conversation: 90, log: 30, evidence: 180, knowledge: null, backup: 30 },
      }),
    });

    render(
      <SettingsView
        project={project}
        identity={{
          ...owner,
          role: 'owner',
          identity: 'user',
          via: 'command_center',
          channelClass: 'local',
        }}
        initialSection="global"
        onBack={() => {}}
      />,
    );

    expect(screen.getByRole('heading', { name: '设置 · Libitu' })).toBeInTheDocument();
    expect(screen.getByTestId('language-settings-card')).toBeInTheDocument();
    const zhBtn = screen.getByRole('button', { name: '简体中文' });
    const enBtn = screen.getByRole('button', { name: 'English' });
    expect(zhBtn).toHaveAttribute('aria-pressed', 'true');
    expect(enBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(enBtn);

    expect(enBtn).toHaveAttribute('aria-pressed', 'true');
    expect(zhBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('heading', { name: 'Settings · Libitu' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Global' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(5);
    expect(screen.getByRole('heading', { name: 'Notification Matrix' })).toBeInTheDocument();
    expect(screen.getByText('Language switched to English')).toBeInTheDocument();

    await user.click(zhBtn);

    expect(zhBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: '设置 · Libitu' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '全局设置' })).toBeInTheDocument();
    expect(screen.getByText('已切换为简体中文')).toBeInTheDocument();
  });

  it('updates the full Console UI immediately when switching language in Settings', async () => {
    const user = userEvent.setup();
    installService({
      notification_rules_get: () => ({
        needs_you: { in_app: true, desktop: true },
        completed: { in_app: true, desktop: false },
        failed: { in_app: true, desktop: true },
        info: { in_app: true, desktop: false },
      }),
      retention_get: () => ({
        days: { conversation: 90, log: 30, evidence: 180, knowledge: null, backup: 30 },
      }),
      checks_get: () => ({
        currentVersion: 1,
        items: [],
        targetBranch: 'main',
        openProposal: null,
        trials: [],
      }),
      policy_status: () => ({ mismatch: false, baseBranch: 'main' }),
    });

    renderApp();

    // Starts in Chinese
    await waitFor(() => expect(screen.getByRole('link', { name: '设置' })).toBeInTheDocument());
    await user.click(screen.getByRole('link', { name: '设置' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '全局设置' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: '全局设置' }));

    // Switch to English
    await user.click(screen.getByRole('button', { name: 'English' }));

    // Navigation and settings immediately reflect English.
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Today' })).toBeInTheDocument();
    expect(screen.queryByText('Local Mode')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Manage Agent Fleet' })).not.toBeInTheDocument();

    // Return to Today view and verify English copy
    await user.click(screen.getByRole('link', { name: 'Today' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Hand to Baton' })).toBeInTheDocument(),
    );
    expect(screen.getByRole('heading', { name: 'Needs You' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'In Progress' })).toBeInTheDocument();
  });
});
