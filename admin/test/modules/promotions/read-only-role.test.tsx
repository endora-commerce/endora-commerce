import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import promotionsEn from '../../../../packages/modules/promotions/i18n/en.json';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** A role with `promotions:read` alone sees promotions and rules, and no control the server would refuse. */
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...a: unknown[]) => api.get(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { PromotionEditPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionEditPage');
const { PromotionRulesPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionRulesPage');

const EN = shippedCoreBundle('en').core!;
const ID = '00000000-0000-4000-8000-00000000p001';
const PROMOTION = {
  id: ID, name: 'Summer sale', description: null, code: null, isActive: true, priority: 0, stopFurther: false, validFrom: null, validUntil: null, minCartSubtotal: null, organizationId: null, customerGroupId: null, productId: null, categoryId: null, criteria: [],
  action: { type: 'percentage_off_cart', percent: 10 }, rule: { kind: 'all' }, ruleId: null,
  usageLimitGlobal: null, usageLimitPerOrganization: null, usageLimitPerCustomer: null,
};
const COUPON = { id: 'c1', code: 'SUMMER1', limitScope: 'per_coupon', isActive: true };
const RULE = { id: 'r1', name: 'Big carts', description: null, definition: { kind: 'all' } };

function render(page: ReactNode, at: string, permissions: string[]): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/promotions/:id" element={page} />
          <Route path="/promotion-rules" element={page} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['promotions'] }), contributions: [] },
    ),
    { core: EN, promotions: promotionsEn },
  );
}

const button = (key: string): HTMLElement | null => screen.queryByRole('button', { name: EN[key]! });

beforeEach(() => {
  api.get.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path === `/api/v1/admin/promotions/${ID}`) return { data: PROMOTION };
    if (path.includes('/coupons')) return { data: [COUPON] };
    if (path.includes('/promotion-rules')) return { data: [RULE] };
    return { data: [] };
  });
});

describe('promotions for a role that may only read', () => {
  it('shows the promotion with its fields locked and nothing to save, add or generate', async () => {
    render(<PromotionEditPage />, `/promotions/${ID}`, ['promotions:read']);
    expect(await screen.findByDisplayValue('Summer sale')).toBeDisabled();
    expect(screen.getByText(promotionsEn['readOnly.promotion'])).toBeInTheDocument();
    expect(await screen.findByText('SUMMER1')).toBeInTheDocument();
    for (const key of ['promotions.edit.save', 'promotions.coupons.add', 'promotions.generator.generate', 'promotions.coupons.activate']) {
      expect(button(key)).toBeNull();
    }
  });

  it('keeps every control for a role that may write', async () => {
    render(<PromotionEditPage />, `/promotions/${ID}`, ['promotions:read', 'promotions:write']);
    expect(await screen.findByDisplayValue('Summer sale')).toBeEnabled();
    await screen.findByText('SUMMER1');
    for (const key of ['promotions.edit.save', 'promotions.generator.generate', 'promotions.coupons.activate']) {
      expect(button(key)).not.toBeNull();
    }
    expect(screen.queryByText(promotionsEn['readOnly.promotion'])).toBeNull();
  });

  it('opens a saved rule to look at, without Save or Delete', async () => {
    render(<PromotionRulesPage />, '/promotion-rules', ['promotions:read']);
    await userEvent.click(await screen.findByRole('button', { name: promotionsEn['readOnly.view'] }));
    expect(screen.getByDisplayValue('Big carts')).toBeDisabled();
    expect(button('common.action.save')).toBeNull();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
  });
});
