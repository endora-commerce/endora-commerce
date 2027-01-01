import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Feature 085 (FR-024) — the payment-status control offers exactly the values
 * the platform accepts, and shows the one it does not. Since issue #1470
 * (DS-18) the control is a badge and a "Change…" dialog, not a select that
 * writes on `change`; payment status stays operator-editable with the
 * `payments` module present (owner decision DEC-11 — bank transfers).
 *
 * Two defects meet on this control. `POST /api/v1/admin/orders/:id/payment-status`
 * has only ever accepted `paid` and `refunded`, while the select offered a
 * hand-written four — so `awaiting_payment` and `deferred` were offered and
 * refused, and an operator who picked one got an error for choosing an option
 * the screen had shown them. And feature 085 makes `failed` reachable, which is
 * a value an operator must be able to *read* on an order and must never be able
 * to *set*: a payment fails at the gateway or it does not.
 *
 * So the two lists are now different things. What is settable is derived from
 * the contract the route parses, so it cannot drift from it again; what is
 * displayed is the order's own value, as a badge, whether or not it is
 * settable — and it is never offered as a target.
 *
 * Since issue #1574 what is offered *from* a given status is the server's own
 * transition graph (`paymentStatusTargets` in the contracts), so the dialog
 * cannot offer a move the route refuses with 409.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const deleteSpy = vi.fn();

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
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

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
  total: 10,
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

const ORDERS_BUNDLE = passthroughBundle('orders', [
  'refundMark.loadFailed',
  'refundMark.figure.received',
  'refundMark.figure.refunded',
  'refundMark.figure.keptDamages',
  'refundMark.figure.keptFees',
  'refundMark.figure.markAdds',
  'refundMark.warning.kept',
  'refundMark.warning.goodsKept',
  'refundMark.withdraw.action',
  'refundMark.withdraw.title',
  'refundMark.withdraw.message',
  'refundMark.otherPayment.action',
  'refundMark.otherPayment.title',
  'refundMark.otherPayment.message',
  'refundMark.otherPayment.confirm',
]);

const MARK = {
  currency: 'PLN',
  received: '100.00',
  refunded: '50.00',
  keptDamages: '10.00',
  keptFees: '0.00',
  markAdds: '50.00',
  goodsKept: true,
  withdrawable: false,
};
/** What `GET …/refund-mark` answers; `null` fails it. */
let mark: (typeof MARK & { otherPaymentByHand?: true }) | null = MARK;

function renderDetail(paymentStatus: string, permissions: string[] = ['*']): void {
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1/refund-mark') {
      return mark ? Promise.resolve({ data: mark }) : Promise.reject(new Error('down'));
    }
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

/** Opens the dialog and answers the values it offers. */
async function offered(): Promise<string[]> {
  await userEvent.click(await changeButton());
  const dialog = await screen.findByRole('dialog', { name: 'orderDetail.statusChange.paymentTitle' });
  return within(dialog)
    .getAllByRole('radio')
    .map((radio) => (radio as HTMLInputElement).value)
    .sort();
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  deleteSpy.mockReset();
  deleteSpy.mockResolvedValue({ data: orderWith('paid') });
  mark = MARK;
  postSpy.mockResolvedValue({ data: orderWith('paid') });
});

describe('OrderDetail — the payment-status control (085 FR-024, #1470)', () => {
  it('renders no select that could write on change', async () => {
    renderDetail('awaiting_payment');
    await changeButton();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  /**
   * Issue #1574 — the dialog offers exactly the server's targets, from the
   * contracts' `paymentStatusTargets(current, 'operator')`: an unpaid order may
   * be marked paid, a paid one refunded, and a refunded one nothing.
   */
  it.each([
    ['awaiting_payment', ['paid']],
    ['failed', ['paid']],
    ['deferred', ['paid']],
    ['paid', ['refunded']],
  ] as const)('offers from %s exactly what the server accepts (#1574)', async (current, targets) => {
    renderDetail(current);
    expect(await offered()).toEqual([...targets]);
  });

  /**
   * The value the settlement ingress writes and no operator may. It has to be
   * on the screen — an operator reading an order needs to see that its payment
   * failed — and it must never be offered, because a payment does not become
   * failed by somebody saying so.
   */
  it('shows a failed payment without offering it as something to set', async () => {
    renderDetail('failed');
    expect(await screen.findByText('orderDetail.paymentStatus.failed')).toBeInTheDocument();
    expect(await offered()).toEqual(['paid']);
  });

  /**
   * `awaiting_payment` and `deferred` are still shown when the order is in one
   * of them, and never offered.
   */
  it('shows an unsettable current value rather than dropping it', async () => {
    for (const current of ['awaiting_payment', 'deferred']) {
      renderDetail(current);
      expect(await screen.findByText(`orderDetail.paymentStatus.${current}`)).toBeInTheDocument();
      expect(await offered()).toEqual(['paid']);
      cleanup();
    }
  });

  it('offers nothing from refunded, and says so (#1574)', async () => {
    renderDetail('refunded');
    const button = await changeButton();
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('common.statusChange.noTransitions');
  });

  it('keeps the dialog open with the server\'s translated refusal (#1574)', async () => {
    postSpy.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED',
          message: 'Tylko opłacone zamówienie można oznaczyć jako zwrócone.',
          details: { code: 'payment_not_paid', from: 'paid', to: 'refunded' },
        },
      }),
    );
    renderDetail('paid');
    await userEvent.click(await changeButton());
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'orderDetail.paymentStatus.refunded' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.continue' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.confirm' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'Tylko opłacone zamówienie można oznaczyć jako zwrócone.',
      ),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('warns that marking refunded moves no money (#1574)', async () => {
    renderDetail('paid');
    await userEvent.click(await changeButton());
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'orderDetail.paymentStatus.refunded' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.continue' }));
    // The consequence is appended to the confirm step's summary sentence.
    expect(dialog).toHaveTextContent('orderDetail.statusChange.paymentConsequenceRefunded');
    expect(dialog).not.toHaveTextContent(/paymentConsequence(?!Refunded)/);
  });

  it('keeps the bank-transfer sentence for marking paid', async () => {
    renderDetail('awaiting_payment');
    await userEvent.click(await changeButton());
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'orderDetail.paymentStatus.paid' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.continue' }));
    expect(dialog).toHaveTextContent(/orderDetail\.statusChange\.paymentConsequence(?!Refunded)/);
    expect(dialog).not.toHaveTextContent('paymentConsequenceRefunded');
  });

  it('writes only after the confirm step (DEC-11: a bank transfer marked paid by hand)', async () => {
    renderDetail('awaiting_payment');
    await userEvent.click(await changeButton());
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'orderDetail.paymentStatus.paid' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.continue' }));
    expect(postSpy).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.confirm' }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/payment-status', { to: 'paid' }),
    );
  });

  /** Issue #2904 — what the mark says is read before it is set. */
  async function confirmStep(): Promise<HTMLElement> {
    renderDetail('paid');
    await userEvent.click(await changeButton());
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.continue' }));
    return dialog;
  }

  it('shows the figures and what was kept before the mark is confirmed (#2904)', async () => {
    const dialog = await confirmStep();
    const received = await within(dialog).findByText('refundMark.figure.received');
    expect(received.parentElement).toHaveTextContent(/100[.,]00/);
    expect(within(dialog).getByText('refundMark.figure.refunded').parentElement).toHaveTextContent(/50[.,]00/);
    expect(within(dialog).getByText('refundMark.figure.keptDamages').parentElement).toHaveTextContent(/10[.,]00/);
    expect(within(dialog).queryByText('refundMark.figure.keptFees')).not.toBeInTheDocument();
    expect(within(dialog).getByText('refundMark.figure.markAdds').parentElement).toHaveTextContent(/50[.,]00/);
    expect(within(dialog).getByText('refundMark.warning.kept')).toBeInTheDocument();
    expect(within(dialog).getByText('refundMark.warning.goodsKept')).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('warns of nothing where nothing was kept or sent (#2904)', async () => {
    mark = { ...MARK, keptDamages: '0.00', goodsKept: false };
    const dialog = await confirmStep();
    await within(dialog).findByText('refundMark.figure.received');
    expect(dialog).not.toHaveTextContent('refundMark.warning');
  });

  it('says the figures could not be loaded, and reads them again on request (#2904)', async () => {
    mark = null;
    const dialog = await confirmStep();
    expect(await within(dialog).findByText('refundMark.loadFailed')).toBeInTheDocument();
    mark = MARK;
    await userEvent.click(within(dialog).getByRole('button', { name: /retry/i }));
    expect(await within(dialog).findByText('refundMark.figure.received')).toBeInTheDocument();
  });

  it('withdraws a mark set by hand, after a question (#2904)', async () => {
    mark = { ...MARK, withdrawable: true };
    renderDetail('refunded');
    await userEvent.click(await screen.findByRole('button', { name: 'refundMark.withdraw.action' }));
    const dialog = await screen.findByRole('dialog', { name: 'refundMark.withdraw.title' });
    expect(deleteSpy).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'refundMark.withdraw.action' }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/refund-mark'));
  });

  it('asks whether the payment marked by hand is still here, once the gateway gave its own back (#3952)', async () => {
    mark = { ...MARK, withdrawable: true, otherPaymentByHand: true };
    renderDetail('refunded');
    await userEvent.click(await screen.findByRole('button', { name: 'refundMark.otherPayment.action' }));
    const dialog = await screen.findByRole('dialog', { name: 'refundMark.otherPayment.title' });
    expect(within(dialog).getByText('refundMark.otherPayment.message')).toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'refundMark.otherPayment.confirm' }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/refund-mark'));
  });

  it('offers no withdrawal of a refund a payment recorded, nor without orders:write (#2904)', async () => {
    renderDetail('refunded');
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/refund-mark'));
    expect(screen.queryByRole('button', { name: 'refundMark.withdraw.action' })).not.toBeInTheDocument();
    cleanup();
    getSpy.mockClear();
    mark = { ...MARK, withdrawable: true };
    renderDetail('refunded', ['orders:read']);
    await changeButton();
    expect(getSpy).not.toHaveBeenCalledWith('/api/v1/admin/orders/o1/refund-mark');
    expect(screen.queryByRole('button', { name: 'refundMark.withdraw.action' })).not.toBeInTheDocument();
  });

  it('disables the change and says why without orders:write', async () => {
    renderDetail('awaiting_payment', ['orders:read']);
    const button = await changeButton();
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('orderDetail.statusChange.noPermission');
  });
});
