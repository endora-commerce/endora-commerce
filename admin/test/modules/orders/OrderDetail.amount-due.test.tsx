import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3757 — settled returns of an unpaid order lowered what the customer has
 * to pay: the order says so, and says how much has to arrive before it is
 * marked as paid.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const deleteSpy = vi.fn();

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
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

/** What the order's returns left to pay. */
let amountDue: Record<string, unknown> | undefined;

const orderWith = (paymentStatus: string): Record<string, unknown> => ({
  id: 'o1',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'on_hold',
  paymentStatus,
  deliveryAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  billingAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  deliveryMethod: { code: 'dm', name: { en: 'DM' }, cost: 0 },
  paymentMethod: { code: 'pm', name: { en: 'PM' }, kind: 'gateway' },
  items: [],
  subtotal: 10,
  taxTotal: 0,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 300,
  ...(amountDue ? { amountDue } : {}),
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-05-22T12:00:00Z',
});

const BUNDLE = passthroughBundle('core', [
  'orderDetail.fields.paymentStatus',
  'orderDetail.paymentStatus.awaiting_payment',
  'orderDetail.paymentStatus.paid',
  'orderDetail.paymentStatus.failed',
  'orderDetail.paymentStatus.deferred',
  'orderDetail.paymentStatus.refunded',
  'orderDetail.statusChange.paymentTitle',
  'orderDetail.statusChange.paymentConsequence',
  'orderDetail.statusChange.paymentConsequenceRefunded',
  'orderDetail.statusChange.noPermission',
  'common.statusChange.noTransitions',
  'common.statusChange.change',
  'common.statusChange.continue',
  'common.statusChange.confirm',
]);

const ORDERS_BUNDLE = {
  orders: {
    ...passthroughBundle('orders', ['amountDue.lowered', 'amountDue.due']).orders,
    'amountDue.beforePaid': 'lowered {lowered}, due {due} of {total}',
    'amountDue.overpaid': 'paid {paid}, owed {owed}',
  },
};

function renderDetail(paymentStatus: string, permissions: string[] = ['*']): void {
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1') return Promise.resolve({ data: orderWith(paymentStatus) });
    if (path === '/api/v1/admin/orders/statuses') {
      return Promise.resolve({
        data: {
          statuses: [{ code: 'on_hold', name: { en: 'On Hold' }, isTerminal: false }],
          transitions: [],
        },
      });
    }
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/o1']}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['orders', 'payments'] }) },
    ),
    { ...BUNDLE, ...ORDERS_BUNDLE },
  );
}

/**
 * `findByRole` is the wait, and there is deliberately no `waitFor` around it.
 * Nesting one async utility inside another does not compose their budgets: the
 * outer loop skips every tick while its callback's promise is still pending, so
 * the outer wrapper gets exactly one attempt inside a deadline it shares with
 * the inner one.
 */
async function changeButton(): Promise<HTMLElement> {
  return screen.findByRole('button', { name: 'common.statusChange.change orderDetail.fields.paymentStatus' });
}


beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  deleteSpy.mockReset();
  amountDue = undefined;
  postSpy.mockResolvedValue({ data: orderWith('paid') });
});

const plain = (element: HTMLElement): string => (element.textContent ?? '').replace(/\u00a0/g, ' ');

describe('OrderDetail — returns lowered what is left to pay (#3757)', () => {
  it('shows the amount to pay under the total, and before the order is marked as paid', async () => {
    amountDue = { lowered: 100, due: 200 };
    renderDetail('awaiting_payment');
    expect(plain((await screen.findByText('amountDue.due')).closest('tr')!)).toMatch(/200[.,]00/);
    expect(plain(screen.getByText('amountDue.lowered').closest('tr')!)).toMatch(/−.*100[.,]00/);
    await userEvent.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: 'orderDetail.statusChange.paymentTitle' });
    await userEvent.click(within(dialog).getByRole('radio'));
    const go = within(dialog).queryByRole('button', { name: /continue/ });
    if (go) await userEvent.click(go);
    expect(plain(await screen.findByText(/^lowered /))).toMatch(/lowered .*100[.,]00.*due .*200[.,]00.* of .*300[.,]00/);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says what is owed to a customer who paid the full total', async () => {
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 300, owed: 100 } };
    renderDetail('paid');
    expect(plain(await screen.findByText(/^paid .*owed/))).toMatch(/paid .*300[.,]00.*owed .*100[.,]00/);
  });

  it('shows nothing of it on any other order', async () => {
    renderDetail('awaiting_payment');
    await changeButton();
    expect(screen.queryByText('amountDue.due')).toBeNull();
  });
});
