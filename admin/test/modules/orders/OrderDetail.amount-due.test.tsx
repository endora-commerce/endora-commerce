import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
let unmatchedPayments: object[] | undefined;
/** What is said of an order that more than one payment paid (#3807). */
let secondPayment: object | undefined;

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
  ...(secondPayment ? { secondPayment } : {}),
  ...(unmatchedPayments ? { unmatchedPayments } : {}),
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
    ...passthroughBundle('orders', ['amountDue.lowered', 'amountDue.due', 'overpayment.amount', 'overpayment.day', 'overpayment.record', 'overpayment.recorded', 'overpayment.returned', 'overpayment.withdraw.action', 'overpayment.withdraw.title', 'overpayment.withdraw.message', 'paidByHandToo.open', 'paidByHandToo.day', 'paidByHandToo.record', 'paidByHandToo.returned']).orders,
    'amountDue.beforePaid': 'lowered {lowered}, due {due} of {total}',
    'amountDue.overpaid': 'paid {paid}, owed {owed}',
    'secondPayment.owed': 'twice {paid} for {due}, owed {owed}',
    'secondPayment.after_refund': 'after the refund {paid}, owed {owed}',
    'secondPayment.after_cancellation': 'after the cancellation {paid}, owed {owed}',
    'unmatchedPayments.intro': 'reported:',
    'unmatchedPayments.row': 'money {amount}',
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
  unmatchedPayments = undefined;
  secondPayment = undefined;
  postSpy.mockResolvedValue({ data: orderWith('paid') });
});

const chooseOnlyTarget = async (): Promise<void> => {
  const dialog = await screen.findByRole('dialog', { name: 'orderDetail.statusChange.paymentTitle' });
  await userEvent.click(within(dialog).getByRole('radio'));
  const go = within(dialog).queryByRole('button', { name: /continue/ });
  if (go) await userEvent.click(go);
};

const plain = (element: HTMLElement): string => (element.textContent ?? '').replace(/\u00a0/g, ' ');

describe('OrderDetail — returns lowered what is left to pay (#3757)', () => {
  it('stops asking for it once the order is paid (#3765)', async () => {
    amountDue = { lowered: 100, due: 200 };
    renderDetail('paid');
    await changeButton();
    expect(screen.queryByText('amountDue.due')).toBeNull();
  });

  it('shows the amount to pay under the total, and before the order is marked as paid', async () => {
    amountDue = { lowered: 100, due: 200 };
    renderDetail('awaiting_payment');
    expect(plain((await screen.findByText('amountDue.due')).closest('tr')!)).toMatch(/200[.,]00/);
    expect(plain(screen.getByText('amountDue.lowered').closest('tr')!)).toMatch(/−.*100[.,]00/);
    await userEvent.click(await changeButton());
    await chooseOnlyTarget();
    expect(plain(await screen.findByText(/^lowered /))).toMatch(/lowered .*100[.,]00.*due .*200[.,]00.* of .*300[.,]00/);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says, before the order is marked as paid, what a provider reported that was not booked (#3765)', async () => {
    unmatchedPayments = [
      { amount: '40.00', currency: 'PLN', reportedAt: '2026-12-28T10:00:00.000Z' },
      { amount: null, currency: 'EUR', reportedAt: '2026-12-29T10:00:00.000Z' },
    ];
    renderDetail('awaiting_payment');
    await userEvent.click(await changeButton());
    await chooseOnlyTarget();
    expect(await screen.findByText('money 40.00 PLN')).toBeInTheDocument();
    expect(screen.getByText('money EUR')).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says what is owed to a customer who paid the full total', async () => {
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 300, owed: 100 } };
    renderDetail('paid');
    expect(plain(await screen.findByText(/^paid .*owed/))).toMatch(/paid .*300[.,]00.*owed .*100[.,]00/);
  });

  it('records the difference as given back, prefilled with what is owed, and withdraws the record (#3765)', async () => {
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 300, owed: 60 }, overpaymentReturns: [{ id: 'r1', amount: 40, returnedOn: '2026-12-28' }] };
    renderDetail('paid');
    const amount = await screen.findByLabelText('overpayment.amount');
    expect(amount).toHaveValue('60');
    fireEvent.change(screen.getByLabelText('overpayment.day'), { target: { value: '12/29/2026' } });
    fireEvent.blur(screen.getByLabelText('overpayment.day'));
    await userEvent.click(screen.getByRole('button', { name: 'overpayment.record' }));
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/overpayment-returns', { amount: 60, returnedOn: '2026-12-29' });
    expect(await screen.findByText('overpayment.recorded')).toBeInTheDocument();

    const box = screen.getByText('overpayment.returned').closest('[tabindex="-1"]');
    await waitFor(() => expect(box).toHaveFocus());

    deleteSpy.mockResolvedValue({ data: orderWith('paid') });
    await userEvent.click(screen.getByRole('button', { name: /^overpayment\.withdraw\.action/ }));
    const dialog = await screen.findByRole('dialog', { name: 'overpayment.withdraw.title' });
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 300, owed: 100 } };
    await userEvent.click(within(dialog).getByRole('button', { name: 'overpayment.withdraw.action' }));
    expect(deleteSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/overpayment-returns/r1');
    await waitFor(() => expect(box).toHaveFocus());
  });

  it('takes an amount typed with a comma, and sends none that it cannot read or that is more than owed (#3765)', async () => {
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 300, owed: 60 } };
    renderDetail('paid');
    const amount = await screen.findByLabelText('overpayment.amount');
    fireEvent.change(screen.getByLabelText('overpayment.day'), { target: { value: '12/29/2026' } });
    fireEvent.blur(screen.getByLabelText('overpayment.day'));
    const record = () => userEvent.click(screen.getByRole('button', { name: 'overpayment.record' }));
    for (const refused of ['1o', '', '60,01', '0', '10,505']) {
      fireEvent.change(amount, { target: { value: refused } });
      await record();
      expect(postSpy, refused).not.toHaveBeenCalled();
    }
    fireEvent.change(amount, { target: { value: '10,50' } });
    await record();
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/overpayment-returns', { amount: 10.5, returnedOn: '2026-12-29' });
  });

  it('only shows the record to a reader', async () => {
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 300, owed: 60 }, overpaymentReturns: [{ id: 'r1', amount: 40, returnedOn: '2026-12-28' }] };
    renderDetail('paid', ['orders:read']);
    expect(await screen.findByText('overpayment.returned')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^overpayment/ })).toBeNull();
  });

  it('says that more than one payment came in, and records what was given back by hand (#3807)', async () => {
    secondPayment = { paid: 600, due: 300, owed: 300 };
    renderDetail('paid');
    const said = await screen.findByText(/^twice/);
    expect(plain(said)).toMatch(/^twice .*600.* for .*300.*, owed .*300/);
    expect(screen.getByLabelText('overpayment.amount')).toHaveValue('300');
  });

  it('shows each sum once when a return lowered the amount as well, with one form for both (#3807)', async () => {
    const overpaymentReturns = [{ id: 'r1', amount: 40, returnedOn: '2026-12-28' }];
    amountDue = { lowered: 100, due: 200, overpaid: { paid: 600, owed: 60 }, overpaymentReturned: 40, overpaymentReturns };
    secondPayment = { paid: 600, due: 200, owed: 300, returns: overpaymentReturns };
    renderDetail('paid');
    expect(await screen.findAllByText(/^paid /)).toHaveLength(1);
    expect(screen.getAllByText(/^twice/)).toHaveLength(1);
    expect(screen.getAllByText('overpayment.returned')).toHaveLength(1);
    expect(screen.getAllByLabelText('overpayment.amount')).toHaveLength(1);
    expect(screen.getByLabelText('overpayment.amount')).toHaveValue('360');
  });

  it('shows nothing of it on any other order', async () => {
    renderDetail('awaiting_payment');
    await changeButton();
    expect(screen.queryByText('amountDue.due')).toBeNull();
  });

  it.each([
    ['refund', 'refunded', 'after the refund PLN 300.00, owed PLN 200.00'],
    ['cancellation', 'paid', 'after the cancellation PLN 300.00, owed PLN 200.00'],
  ])('says what arrived after the %s, and takes its return by hand (#3807)', async (receivedAfter, paymentStatus, said) => {
    secondPayment = { paid: 300, due: 0, owed: 200, receivedAfter };
    renderDetail(paymentStatus);
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.getByLabelText(/overpayment\.amount/)).toHaveValue('200');
  });

  it('says that the order was paid by hand and through the gateway, and records the day alone (#3952)', async () => {
    secondPayment = { paid: 300, due: 300, byHand: { paid: 300, state: 'open' } };
    renderDetail('paid');
    expect(await screen.findByText('paidByHandToo.open')).toBeInTheDocument();
    expect(screen.queryByLabelText('overpayment.amount')).toBeNull();
    fireEvent.change(screen.getByLabelText('paidByHandToo.day'), { target: { value: '2026-12-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'paidByHandToo.record' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/extra-payment-returns', { returnedOn: '2026-12-30' }));
  });

  it('lists the recorded return with its withdrawal, and asks for nothing more (#3952)', async () => {
    secondPayment = { paid: 300, due: 300, byHand: { paid: 300, state: 'returned', returns: [{ id: 'r1', returnedOn: '2026-12-30' }] } };
    renderDetail('paid');
    expect(await screen.findByText('paidByHandToo.returned')).toBeInTheDocument();
    expect(screen.queryByText('paidByHandToo.open')).toBeNull();
    expect(screen.queryByLabelText('paidByHandToo.day')).toBeNull();
    expect(screen.getByRole('button', { name: /overpayment\.withdraw\.action/ })).toBeInTheDocument();
  });

  it('only tells it to a reader who may not change the order (#3952)', async () => {
    secondPayment = { paid: 300, due: 300, byHand: { paid: 300, state: 'open' } };
    renderDetail('paid', ['orders:read']);
    expect(await screen.findByText('paidByHandToo.open')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'paidByHandToo.record' })).toBeNull();
  });
});
