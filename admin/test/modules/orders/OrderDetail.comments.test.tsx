import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { shippedModuleBundle } from '../../helpers/core-bundle';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

const getSpy = vi.fn();
const postSpy = vi.fn();

/**
 * `OrderDetail` resolves the payments tab's visibility through
 * `useSurfaceVisibility`, which reads the auth and module-presence contexts.
 * This file is about neither, so both are stubbed permissive; the gate itself is
 * covered in `OrderDetail.payments-tab-gating.test.tsx`.
 */


// **Re-keyed by feature 091's Phase 4 batch 15, and this is the trap batch 14
// found by sweeping rather than by running.** The mock named the admin's own
// path while the subject was under `admin/src`; the subject is inside a module
// package now and resolves `@endora-commerce/admin-kit/lib`, of which the old
// path is only a re-export shim — so the old spelling intercepts nothing and
// vitest reports that by making the mock **inert** rather than by failing.
// `tsc` cannot see it: both specifiers compile.
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const ORDER = {
  id: 'o1',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'new',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  billingAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  deliveryMethod: { code: 'dm', name: { en: 'DM' }, cost: 0 },
  paymentMethod: { code: 'pm', name: { en: 'PM' }, kind: 'bank_transfer' },
  items: [],
  subtotal: 10,
  taxTotal: 0,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 10,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-05-22T12:00:00Z',
};

const BUNDLE = passthroughBundle('core', [
  'orderDetail.tabs.comments',
  'orderDetail.comments.add',
  'orderDetail.comments.customerVisible',
  'orderDetail.comments.notify',
  'orderDetail.comments.internal',
  'orderDetail.reorder.action',
  'orderDetail.cloneToQuote.action',
  'common.action.more',
]);
// The comment box's label is the orders module's own copy (#1475).
const ORDERS_BUNDLE = shippedModuleBundle('orders', 'en');

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1') return Promise.resolve({ data: ORDER });
    if (path === '/api/v1/admin/orders/statuses') {
      return Promise.resolve({ data: { statuses: [{ code: 'new', name: { en: 'New' }, isTerminal: false }], transitions: [] } });
    }
    if (path === '/api/v1/admin/orders/o1/comments') {
      return Promise.resolve({
        data: [
          { id: 'c1', body: 'internal note', isCustomerVisible: false, notifyCustomer: false, authorAdminUserId: 'a1', authorCustomerAccountId: null, createdAt: '2026-05-22T12:30:00Z' },
        ],
      });
    }
    return Promise.resolve({ data: [] });
  });
  postSpy.mockResolvedValue({ data: { id: 'c2' } });
});

function renderDetail(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/o1']}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['orders', 'payments', 'quote_requests'] }) },
    ),
    { ...BUNDLE, ...ORDERS_BUNDLE },
  );
}

describe('OrderDetail — comments', () => {
  it('renders existing comments and marks internal ones', async () => {
    renderDetail();
    await userEvent.click(await screen.findByText('orderDetail.tabs.comments'));
    await waitFor(() => expect(screen.getByText('internal note')).toBeInTheDocument());
    expect(screen.getByText('orderDetail.comments.internal')).toBeInTheDocument();
  });

  it('lists the comments as rows divided by a rule, not as a bordered box each (#1498, SALES-13)', async () => {
    renderDetail();
    await userEvent.click(await screen.findByText('orderDetail.tabs.comments'));
    const item = await screen.findByTestId('order-comment');
    expect(item.className.split(/\s+/)).not.toContain('border');
    expect(item.className.split(/\s+/)).not.toContain('rounded-md');
    expect(item.parentElement!.className.split(/\s+/)).toContain('divide-y');
  });

  it('posts a comment with the chosen visibility/notify flags', async () => {
    renderDetail();
    await userEvent.click(await screen.findByText('orderDetail.tabs.comments'));
    await waitFor(() => expect(screen.getByText('internal note')).toBeInTheDocument());
    await userEvent.type(screen.getByRole('textbox', { name: 'Add a comment' }), 'please pay your invoice');
    // Toggle notify on (customer-visible defaults to checked).
    await userEvent.click(screen.getByLabelText('orderDetail.comments.notify'));
    await userEvent.click(screen.getByText('orderDetail.comments.add'));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/comments', {
        body: 'please pay your invoice',
        isCustomerVisible: true,
        notifyCustomer: true,
      }),
    );
  });

  it('reorder and clone-to-quote actions hit their endpoints', async () => {
    postSpy.mockResolvedValue({ data: { unavailableItems: [], quoteRequestId: 'q1' } });
    renderDetail();
    // Both live in the header's "More" menu since #1497 (SALES-12).
    const more = await screen.findByRole('button', { name: 'common.action.more' });
    await userEvent.click(more);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'orderDetail.reorder.action' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/reorder', {}));
    await waitFor(() => expect(more).toBeEnabled());
    await userEvent.click(more);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'orderDetail.cloneToQuote.action' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/clone-to-quote', {}));
  });
});
