import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import { adminSession, withSession } from '../../helpers/render-with-session';

/** Issue #3808 — the page sends what was typed, and does not save a condition the builder refuses. */
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  apiClient: api,
}));

import PromotionRulesPage from '../../../../packages/modules/promotions/src/admin/pages/PromotionRulesPage';

describe('PromotionRulesPage: typed values', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ data: [] });
    api.post.mockResolvedValue({ data: {} });
  });

  it('saves 500,50 as 500.5, and refuses text that is no number', async () => {
    renderWithI18n(
      withSession(<PromotionRulesPage />, { session: adminSession({ permissions: ['*'] }) }),
      shippedCoreBundle('en'),
    );
    await userEvent.type(screen.getByLabelText(/name/i), 'From 500.50');
    await userEvent.click(screen.getByRole('button', { name: /add condition/i }));
    const value = screen.getByRole('textbox', { name: 'Value' });
    const save = screen.getByRole('button', { name: /save/i });

    await userEvent.clear(value);
    await userEvent.type(value, '500 zl');
    await userEvent.click(save);
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByText('Correct the highlighted condition before you save.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(value));

    await userEvent.clear(value);
    await userEvent.type(value, '500,50');
    await userEvent.click(save);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ definition: { op: 'gte', values: [500.5] } });
  });
});
