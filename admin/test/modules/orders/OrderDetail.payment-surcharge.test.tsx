import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { formatMoney } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import orders from '../../../../packages/modules/orders/i18n/en.json';

/** Issue #3253 — the order's surcharge has a row, so the rows add up to the total. */
const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: {
    get: (...args: unknown[]) => getSpy(...args),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const ADDRESS = { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' };
const ORDER = {
  id: 'o1',
  businessId: '1001',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'new',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: ADDRESS,
  billingAddress: ADDRESS,
  deliveryMethod: { code: 'dm', name: 'DM', cost: 0 },
  paymentMethod: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
  itemGroups: [],
  items: [],
  subtotal: 47.46,
  taxTotal: 10.92,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 62.88,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-10-20T12:00:00Z',
};

async function totals(extra: Record<string, unknown>): Promise<string[]> {
  getSpy.mockImplementation((path: string) =>
    Promise.resolve({
      data:
        path === '/api/v1/admin/orders/o1'
          ? { ...ORDER, ...extra }
          : path === '/api/v1/admin/orders/statuses'
            ? { statuses: [{ code: 'new', name: { en: 'New' }, isTerminal: false }], transitions: [] }
            : [],
    }),
  );
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/o1']}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['orders', 'payments'] }) },
    ),
    { core, orders },
  );
  const subtotal = await screen.findByText(core['orderDetail.totals.subtotal'], { selector: 'th' });
  return [...subtotal.closest('tfoot')!.querySelectorAll('tr')].map((row) => row.textContent!.replace(/\s/g, ' '));
}

beforeEach(() => {
  getSpy.mockReset();
});

describe('OrderDetail — the payment surcharge', () => {
  it('shows it between the delivery and the total', async () => {
    const amount = formatMoney(4.5, 'PLN', 'en').replace(/\s/g, ' ');
    expect((await totals({ paymentSurcharge: 4.5 })).at(2)).toBe(`Payment surcharge net${amount}`);
  });

  it.each([{ paymentSurcharge: 0 }, {}])('shows no row without one (%o)', async (extra) => {
    expect((await totals(extra)).join()).not.toContain('Payment surcharge');
  });
});
