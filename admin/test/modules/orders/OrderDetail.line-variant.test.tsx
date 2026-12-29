import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import orders from '../../../../packages/modules/orders/i18n/en.json';

/** Issue #3558 — the operator sees which variant was ordered, by its label and its own SKU. */
const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const ADDRESS = { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' };
const LINE = {
  id: 'l1',
  productId: 'p1',
  productSnapshot: { sku: 'SHIRT', name: 'Shirt', primaryAssetUrl: null },
  variantSnapshot: null,
  quantity: 1,
  unitPrice: 10,
  taxRate: 0.23,
  lineTotal: 12.3,
};

async function lineText(extra: Record<string, unknown>): Promise<string> {
  const order = {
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
    items: [{ ...LINE, ...extra }],
    subtotal: 10,
    taxTotal: 2.3,
    discountTotal: 0,
    deliveryTotal: 0,
    total: 12.3,
    currency: 'PLN',
    customerNote: null,
    placedAt: '2026-10-20T12:00:00Z',
  };
  getSpy.mockImplementation((path: string) =>
    Promise.resolve({
      data: path === '/api/v1/admin/orders/o1' ? order : path === '/api/v1/admin/orders/statuses' ? { statuses: [], transitions: [] } : [],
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
  return (await screen.findByRole('link', { name: 'Shirt' })).closest('td')!.textContent!;
}

describe('OrderDetail — the variant of a line', () => {
  it('shows the label and the variant’s SKU the order recorded', async () => {
    expect(await lineText({ variantSnapshot: { sku: 'SHIRT-RED', label: 'Colour: Red' } })).toBe('ShirtSHIRT-REDColour: Red');
  });

  it('shows the present ones, marked as such, on an order that recorded none', async () => {
    expect(await lineText({ variantCurrent: { sku: 'SHIRT-RED', label: 'Colour: Red' } })).toBe(
      'ShirtSHIRTVariant: Colour: Red (SKU SHIRT-RED). Present details: the order did not record them.',
    );
  });

  it('says that the variant was deleted', async () => {
    expect(await lineText({ variantCurrent: null })).toContain(orders['orderDetail.items.variantDeleted']);
  });

  it('says nothing more about a product without variants', async () => {
    expect(await lineText({})).toBe('ShirtSHIRT');
  });
});
