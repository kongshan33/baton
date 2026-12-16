// Covers Task 37.1: Global topbar policy-change banner & policy diff confirmation drawer (R33.2).
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpError, installService, renderApp, type Service } from './test-helpers';

let service: Service;

beforeEach(() => {
  vi.stubGlobal('location', {
    pathname: '/',
    search: '',
    reload: vi.fn(),
    assign: vi.fn(),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('policy-change banner and diff drawer (Task 37.1, R33.2)', () => {
  it('hides the banner when base policy hash matches trusted snapshot', async () => {
    service = installService({
      policy_status: () => ({
        mismatch: false,
        baseBranch: 'main',
        trustedHash: 'aaa111222333444',
        currentHash: 'aaa111222333444',
      }),
    });
    renderApp();
    await screen.findByRole('heading', { name: /今天交给 Baton 什么/ });
    expect(screen.queryByTestId('policy-banner')).not.toBeInTheDocument();
  });

  it('shows mismatch alert banner, opens diff drawer, and trusts policy via high-risk confirm', async () => {
    let trusted = false;
    service = installService({
      policy_status: () =>
        trusted
          ? {
              mismatch: false,
              baseBranch: 'main',
              trustedHash: 'new999888777666',
              currentHash: 'new999888777666',
            }
          : {
              mismatch: true,
              baseBranch: 'main',
              trustedHash: 'old111222333444',
              currentHash: 'new999888777666',
              diff: ' {\n-  "minReviewerIndependence": "L1"\n+  "minReviewerIndependence": "L2"\n }',
            },
      policy_trust: () => {
        trusted = true;
        return { ok: true };
      },
    });
    const user = userEvent.setup();
    renderApp();

    const banner = await screen.findByTestId('policy-banner');
    expect(banner).toHaveTextContent('.baton/policy.json');
    expect(banner).toHaveTextContent('old111222333 → new999888777');

    await user.click(within(banner).getByRole('button', { name: '查看差异并确认' }));

    const drawer = await screen.findByRole('dialog', { name: /策略变更确认/ });
    expect(within(drawer).getByText('old111222333444')).toBeInTheDocument();
    expect(within(drawer).getByText('new999888777666')).toBeInTheDocument();
    expect(within(drawer).getByTestId('policy-diff')).toHaveTextContent(
      '"minReviewerIndependence": "L2"',
    );

    await user.click(within(drawer).getByRole('button', { name: '信任并应用' }));

    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'policy_trust',
        params: { projectId: 'p', policyHash: 'new999888777666' },
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('policy-banner')).not.toBeInTheDocument());
  });

  it('keeps drawer open and shows error when policy_trust fails', async () => {
    service = installService({
      policy_status: () => ({
        mismatch: true,
        baseBranch: 'main',
        trustedHash: null,
        currentHash: 'abc123456789000',
        currentPolicy: '{\n  "requireApprovalOnNewDeps": true\n}',
      }),
      policy_trust: () => {
        throw httpError(403, '仅允许指挥台确认策略变更');
      },
    });
    const user = userEvent.setup();
    renderApp();

    const banner = await screen.findByTestId('policy-banner');
    await user.click(within(banner).getByRole('button', { name: '查看差异并确认' }));
    const drawer = await screen.findByRole('dialog', { name: /策略变更确认/ });
    await user.click(within(drawer).getByRole('button', { name: '信任并应用' }));

    expect(await within(drawer).findByText('仅允许指挥台确认策略变更')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /策略变更确认/ })).toBeInTheDocument();

    // Backdrop click closes the drawer when not busy.
    fireEvent.click(drawer);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /策略变更确认/ })).not.toBeInTheDocument(),
    );
  });
});
