import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { summed } from './return-detail-fixture';

/**
 * Issue #3757 — a return of an order with no recorded payment: the form warns,
 * asks what becomes of the money, and offers a payment method only for money
 * that did arrive.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { asksForSum, previewAnswer } = await import('./return-detail-fixture');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) =>
        asksForSum(args[0]) ? Promise.resolve({ data: previewAnswer(args[1], { unpaid: true }) }) : api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const SETTLE = 'returns.detail.settlement.settle';

const METHOD = 'returns.detail.settlement.paymentMethodId';
const LOWERED = 'detail.paymentMissing.amount_due_lowered';
const ARRIVED = 'detail.paymentMissing.payment_received';
const BUNDLE = {
  core: {
    ...passthroughBundle('core', ['returns.detail.settlement.title', METHOD, 'returns.detail.settlement.maxPaid', 'returns.detail.resolution.refund', 'returns.detail.resolution.credit', SETTLE, 'returns.detail.settlement.done', 'returns.detail.actionFailed']).core,
  },
  returns: {
    ...passthroughBundle('returns', ['warning', 'legend', 'amount_due_lowered', 'payment_received', 'payment_received.hint', 'onlyRefund', 'choose', 'max', 'label', 'done', 'unfinished', 'anew', 'anew.hint'].map((key) => `detail.paymentMissing.${key}`)).returns,
    'detail.paymentMissing.amount_due_lowered.hint': 'lower by {amount}',
    'detail.refundUnconfirmed.back': 'detail.refundUnconfirmed.back',
    'detail.paymentMissing.owed': 'owed',
    'detail.paymentMissing.owedLink': 'detail.paymentMissing.owedLink',
    'detail.paymentMissing.statedReceived': 'settled as paid for by {reference}',
    'detail.paymentMissing.unmatched': 'reported:',
    'detail.paymentMissing.unmatchedRow': 'money {amount}',
  },
};

const RECEIVED = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'received',
  statusLabel: 'Received',
  totalRefundAmount: 12.3,
  currency: 'PLN',
  submittedAt: '2026-12-01T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: false,
  resolutionType: null,
  rejectionReason: null,
  comments: [],
  correctiveInvoice: null,
  items: [
    {
      id: 'it1',
      orderItemId: '00000000-0000-4000-8000-000000000004',
      productId: '00000000-0000-4000-8000-000000000005',
      productName: 'Widget',
      quantity: 1,
      reasonId: '00000000-0000-4000-8000-000000000006',
      description: null,
      defaultRefundAmount: 12.3,
      approvedRefundAmount: 12.3,
    },
  ],
};

const PREFILL = {
  currency: 'PLN',
  resolutionOptions: ['refund', 'credit', 'replacement', 'repair'],
  items: [{ returnCaseItemId: 'it1', productName: 'Widget', quantity: 1, defaultRefundAmount: 12.3, approvedRefundAmount: 12.3 }],
};

function stub(detail: Record<string, unknown>, ...prefills: Array<Record<string, unknown>>): void {
  let read = 0;
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: detail });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/r1/settlement') {
      const prefill = prefills[Math.min(read, prefills.length - 1)];
      read += 1;
      return Promise.resolve({ data: prefill });
    }
    return Promise.resolve({ data: [] });
  });
}

function render(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['returns:read', 'returns:write'] }), presence: modulePresence({ present: ['returns'] }) },
    ),
    BUNDLE,
  );
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

const TRANSFER = '00000000-0000-4000-8000-0000000000dd';
const UNPAID = { ...PREFILL, defaultRefundPaymentMethodId: TRANSFER, paymentNotRecorded: true };
const text = (pattern: RegExp) => screen.findByText((content) => pattern.test(content.replace(/\u00a0/g, ' ')));
const settle = async () => {
  await summed();
  await userEvent.click(screen.getByRole('button', { name: SETTLE }));
};

describe('ReturnDetail — a return of an order with no recorded payment (#3757)', () => {
  it('starts from paying nothing out, without a payment method', async () => {
    stub(RECEIVED, UNPAID);
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    expect(await screen.findByText('detail.paymentMissing.warning')).toBeInTheDocument();
    expect(screen.getByText('detail.paymentMissing.max')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: LOWERED })).toBeChecked();
    expect(await text(/lower by .*12[.,]30/)).toBeInTheDocument();
    expect(screen.queryByLabelText(METHOD)).toBeNull();
    await settle();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ resolutionType: 'refund', paymentNotRecorded: 'amount_due_lowered' });
    expect(api.post.mock.calls[0]![1]).not.toHaveProperty('refundPaymentMethodId');
  });

  it('asks for the method once the money did arrive', async () => {
    stub(RECEIVED, UNPAID);
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    await userEvent.click(await screen.findByRole('radio', { name: ARRIVED }));
    expect(screen.getByLabelText(METHOD)).toBeInTheDocument();
    await settle();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ paymentNotRecorded: 'payment_received', refundPaymentMethodId: TRANSFER });
  });

  it('gives a credit only for money that did arrive', async () => {
    stub(RECEIVED, UNPAID);
    api.post.mockResolvedValue({ data: { resolutionType: 'credit' } });
    render();
    await userEvent.click(await screen.findByRole('radio', { name: 'returns.detail.resolution.credit' }));
    // What a refund starts from does not stand for the credit.
    expect(screen.getByRole('radio', { name: /amount_due_lowered/ })).toBeDisabled();
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('detail.paymentMissing.choose');
    expect(screen.getByRole('radio', { name: ARRIVED })).toHaveFocus();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('radio', { name: ARRIVED }));
    await settle();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ resolutionType: 'credit', paymentNotRecorded: 'payment_received' });
  });

  it('offers only the payout once another return of the order was settled as paid for, and says why (#3765)', async () => {
    stub(RECEIVED, { ...UNPAID, paymentStatedReceivedBy: 'RMA-7' });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    expect(await screen.findByRole('radio', { name: ARRIVED })).toBeChecked();
    const lowers = screen.getByRole('radio', { name: /amount_due_lowered/ });
    expect(lowers).toBeDisabled();
    expect(lowers).toHaveAccessibleName(/settled as paid for by RMA-7/);
    await settle();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ paymentNotRecorded: 'payment_received', refundPaymentMethodId: TRANSFER });
  });

  it('lists the money a provider reported that was not booked (#3765)', async () => {
    stub(RECEIVED, { ...UNPAID, unmatchedPayments: [{ amount: '40.00', currency: 'PLN', reportedAt: '2026-12-28T10:00:00.000Z' }] });
    render();
    expect(await screen.findByText('money 40.00 PLN')).toBeInTheDocument();
  });

  it('asks nothing of an order that is paid', async () => {
    stub(RECEIVED, { ...PREFILL, defaultRefundPaymentMethodId: TRANSFER });
    render();
    expect(await screen.findByLabelText(METHOD)).toBeInTheDocument();
    expect(screen.queryByText('detail.paymentMissing.warning')).toBeNull();
  });

  it('says of an unfinished settlement that no money goes out', async () => {
    const decision = {
      resolutionType: 'refund',
      refundPaymentMethodId: null,
      createCorrectiveInvoice: true,
      decidedAt: '2026-12-29T10:00:00Z',
      items: [{ returnCaseItemId: 'it1', approvedRefundAmount: 12.3 }],
      deliveryRefundAmount: 0,
      surchargeRefundAmount: 0,
      totalRefundAmount: 12.3,
      moneyState: 'moved',
      lowersAmountDue: true,
    };
    stub(RECEIVED, { ...UNPAID, decision });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    expect(await screen.findByText('detail.paymentMissing.unfinished')).toBeInTheDocument();
    expect(screen.getByText('detail.paymentMissing.done')).toBeInTheDocument();

    // No money has moved, so the operator may still say that it did arrive.
    await userEvent.click(screen.getByRole('button', { name: 'detail.paymentMissing.anew' }));
    expect(screen.getByRole('radio', { name: /returns\.detail\.resolution\.refund/ })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'detail.refundUnconfirmed.back' }));
    expect(screen.getByText('detail.paymentMissing.unfinished').closest('#unfinished-settlement')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'detail.paymentMissing.anew' }));
    await userEvent.click(screen.getByRole('radio', { name: ARRIVED }));
    await settle();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ paymentNotRecorded: 'payment_received', refundPaymentMethodId: TRANSFER });
  });

  it('shows on the settled case what was lowered, and sends to the order for what is owed (#3765)', async () => {
    stub({ ...RECEIVED, statusCode: 'resolved', resolutionType: 'refund', amountDueLowered: 12.3, orderId: 'o9', owedAfterPayment: true }, PREFILL);
    render();
    const label = await screen.findByText('detail.paymentMissing.label');
    expect(label.nextElementSibling).toHaveTextContent(/^PLN\s12[.,]30/);
    expect(screen.getByRole('link', { name: 'detail.paymentMissing.owedLink' })).toHaveAttribute('href', '/orders/o9');
  });
});
