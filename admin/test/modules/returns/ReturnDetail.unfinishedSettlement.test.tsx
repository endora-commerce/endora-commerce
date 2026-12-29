import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { summed } from './return-detail-fixture';

/**
 * Issue #2903 — a settlement that was started and not finished: the case page
 * shows what it decided, read-only, and offers only to finish it. When the
 * gateway's answer is not known it says that the refund may already have gone
 * out.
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
        asksForSum(args[0]) ? Promise.resolve({ data: previewAnswer(args[1]) }) : api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const SETTLE = 'returns.detail.settlement.settle';
const FINISH = 'detail.unfinishedSettlement.finish';
const MAY_HAVE_GONE_OUT = 'detail.unfinishedSettlement.unknown.refund';

const BUNDLE = {
  ...passthroughBundle('core', [
    'returns.detail.settlement.title',
    'returns.detail.settlement.paymentMethodId',
    'returns.detail.resolution.refund',
    SETTLE,
    'returns.detail.settlement.done',
    'returns.detail.actionFailed',
  ]),
  ...passthroughBundle('returns', [
    FINISH,
    MAY_HAVE_GONE_OUT,
    'detail.unfinishedSettlement.moved.refund',
    'detail.unfinishedSettlement.not_recorded.refund',
    'detail.deduction.damages',
    'detail.earlierAttempt.unknown',
    'detail.earlierAttempt.confirm',
    'detail.earlierAttempt.correctionIssued',
    'detail.refundUnconfirmed.settleAnew',
    'detail.refundUnconfirmed.confirm',
    'detail.refundUnconfirmed.back',
    'detail.takeBack.open',
    'detail.takeBack.effect',
    'detail.takeBack.debt',
    'detail.takeBack.risk',
    'detail.takeBack.submit',
    'detail.takeBack.done',
    'detail.closedRefund.reason',
    'detail.closedRefund.reasonMissing',
    'detail.refundUnconfirmed.notMade.partly_reported',
    'detail.refundUnconfirmed.otherStatedMade',
    'detail.refundUnconfirmed.notMade.corrected',
    'detail.refundUnconfirmed.notMade.invoices_off',
    'detail.refundMade.check',
    'detail.refundMade.open',
    'detail.refundMade.reference',
    'detail.refundMade.date',
    'detail.refundMade.finish',
    'detail.refundMade.checkbox',
    'detail.refundMade.missing',
  ]),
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

const DECISION = {
  decidedAt: '2026-12-25T10:00:00.000Z',
  resolutionType: 'refund',
  refundPaymentMethodId: '00000000-0000-4000-8000-0000000000aa',
  createCorrectiveInvoice: true,
  totalRefundAmount: 10,
  deliveryRefundAmount: 0,
  surchargeRefundAmount: 0,
  items: [{ returnCaseItemId: 'it1', approvedRefundAmount: 10, deduction: { kind: 'damages', amount: 2.3, reason: 'Scratched' } }],
  moneyState: 'unknown',
};

describe('ReturnDetail — a settlement started and not finished (#2903)', () => {
  it('shows the decision without a form, warns that the refund may have gone out, and sends it back to finish', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();

    expect(await screen.findByText(MAY_HAVE_GONE_OUT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SETTLE })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /approvedFor/ })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: FINISH }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/returns/r1/settlement', {
      resolutionType: 'refund',
      refundPaymentMethodId: DECISION.refundPaymentMethodId,
      lines: [{ returnCaseItemId: 'it1', approvedRefundAmount: 10, deductionKind: 'damages' }],
      deliveryRefundAmount: 0,
      surchargeRefundAmount: 0,
      createCorrectiveInvoice: true,
    });
  });

  it.each(['moved', 'not_recorded'])('says what is known of the money: %s', async (moneyState) => {
    stub(RECEIVED, { ...PREFILL, decision: { ...DECISION, moneyState } });
    render();
    expect(await screen.findByText(`detail.unfinishedSettlement.${moneyState}.refund`)).toBeInTheDocument();
    expect(screen.queryByText(MAY_HAVE_GONE_OUT)).toBeNull();
  });

  it('shows why finishing was refused, and lets it be tried again', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION });
    api.post.mockRejectedValue(new ApiError(502, { error: { code: 'INTERNAL', message: 'The gateway did not answer.', requestId: 'r' } } as never));
    render();
    await userEvent.click(await screen.findByRole('button', { name: FINISH }));
    expect(await screen.findByText('The gateway did not answer.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: FINISH })).toBeEnabled();
  });

  const UNCONFIRMED = { amount: 100, reported: 0, notMade: 'allowed' };
  const OPEN_MADE = 'detail.refundMade.open';

  it('finishes with the provider\'s reference and date once the operator says that the refund was made', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION, refundUnconfirmed: UNCONFIRMED });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    await userEvent.click(await screen.findByRole('button', { name: OPEN_MADE }));
    const send = screen.getByRole('button', { name: 'detail.refundMade.finish' });
    await userEvent.click(send);
    expect(await screen.findByText('detail.refundMade.missing')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('detail.refundMade.reference'), ' re_1 ');
    await userEvent.type(screen.getByLabelText('detail.refundMade.date'), '2026-01-15');
    await userEvent.click(send);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ resolutionType: 'refund', refundMade: { reference: 're_1', date: '2026-01-15' } });
  });

  it.each(['partly_reported', 'corrected', 'invoices_off'])('says why "not made" cannot be stated (%s), and still offers "made"', async (notMade) => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION, refundUnconfirmed: { ...UNCONFIRMED, notMade } });
    render();
    expect(await screen.findByText(`detail.refundUnconfirmed.notMade.${notMade}`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: OPEN_MADE })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'detail.refundUnconfirmed.settleAnew' })).toBeNull();
  });

  it('warns beside "not made" when another refund of the payment is known only by the operator\'s word', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION, refundUnconfirmed: { ...UNCONFIRMED, otherStatedMade: true } });
    render();
    expect(await screen.findByText('detail.refundUnconfirmed.otherStatedMade')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'detail.refundUnconfirmed.settleAnew' }));
    expect(screen.getByText('detail.refundUnconfirmed.otherStatedMade')).toBeInTheDocument();
  });

  it('takes the same word on the form of a case that stored no decision', async () => {
    stub(RECEIVED, { ...PREFILL, refundUnconfirmed: UNCONFIRMED });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'detail.refundMade.checkbox' }));
    await userEvent.type(screen.getByLabelText('detail.refundMade.reference'), 're_2');
    await userEvent.type(screen.getByLabelText('detail.refundMade.date'), '2026-01-15');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ refundMade: { reference: 're_2', date: '2026-01-15' } });
    expect(api.post.mock.calls[0]![1]).not.toHaveProperty('refundNotMade');
  });

  it('settles an unconfirmed refund another way only once the operator says that it was not made', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION, refundUnconfirmed: UNCONFIRMED });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    const anew = 'detail.refundUnconfirmed.settleAnew';
    await userEvent.click(await screen.findByRole('button', { name: anew }));
    expect(screen.queryByRole('button', { name: FINISH })).toBeNull();
    expect(screen.getByRole('button', { name: SETTLE })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'detail.refundUnconfirmed.back' }));
    await userEvent.click(screen.getByRole('button', { name: anew }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'detail.refundUnconfirmed.confirm' }));
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ refundNotMade: true });
  });

  // Issue #3342 — the settlement is taken back, and the case is not settled now.
  it('takes the settlement back with a reason, says what that does, and offers the form again', async () => {
    const decided = { ...PREFILL, decision: { ...DECISION, creditDebt: { lowered: 7, rest: 5.3 } }, refundUnconfirmed: UNCONFIRMED };
    stub(RECEIVED, decided, PREFILL);
    api.post.mockResolvedValue({ data: { outcome: 'not_made' } });
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'detail.takeBack.open' }));
    for (const text of ['detail.takeBack.effect', 'detail.takeBack.debt', 'detail.takeBack.risk']) expect(screen.getByText(text)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'detail.takeBack.submit' });
    await userEvent.click(send);
    expect(screen.getByText('detail.closedRefund.reasonMissing')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText('detail.closedRefund.reason'), 'Seen in the panel');
    await userEvent.click(send);
    expect(await screen.findByText('detail.takeBack.done')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/returns/r1/refund-statement', { outcome: 'not_made', reason: 'Seen in the panel' });
    expect(screen.getByRole('button', { name: SETTLE })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: FINISH })).toBeNull();
  });

  const refuseTakeBack = async (...rereads: Array<Record<string, unknown>>): Promise<void> => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION, refundUnconfirmed: UNCONFIRMED }, ...rereads);
    api.post.mockRejectedValue(new ApiError(409, { error: { code: 'X', message: 'No refund is waiting.', requestId: 'r' } } as never));
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'detail.takeBack.open' }));
    await userEvent.type(screen.getByLabelText('detail.closedRefund.reason'), 'Seen in the panel');
    await userEvent.click(screen.getByRole('button', { name: 'detail.takeBack.submit' }));
    await waitFor(() => expect(screen.getByText('No refund is waiting.').closest('[tabindex="-1"]')).toHaveFocus());
  };

  it('keeps the message and the focus when a settlement at the same moment refused it and the card has gone', async () => {
    await refuseTakeBack(PREFILL);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'detail.takeBack.submit' })).toBeNull());
    await waitFor(() => expect(screen.getByText('No refund is waiting.').closest('[tabindex="-1"]')).toHaveFocus());
    expect(screen.queryByText('detail.takeBack.done')).toBeNull();
  });

  it('keeps the form, with the reason and the message, while it can be sent again', async () => {
    await refuseTakeBack({ ...PREFILL, decision: DECISION, refundUnconfirmed: UNCONFIRMED });
    expect(screen.getByLabelText('detail.closedRefund.reason')).toHaveValue('Seen in the panel');
    expect(screen.getByRole('button', { name: 'detail.takeBack.submit' })).toBeEnabled();
  });

  it('focuses the message, of the page and of the form, when the page is drawn later than the next frame', async () => {
    // A frame that comes at once, so before React has drawn the message.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    try {
      await refuseTakeBack(PREFILL);
      cleanup();
      await refuseTakeBack({ ...PREFILL, decision: DECISION, refundUnconfirmed: UNCONFIRMED });
    } finally {
      frame.mockRestore();
    }
  });

  it('offers it only where that can be stated', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION, refundUnconfirmed: { ...UNCONFIRMED, notMade: 'partly_reported' } });
    render();
    await screen.findByRole('button', { name: FINISH });
    expect(screen.queryByRole('button', { name: 'detail.takeBack.open' })).toBeNull();
  });

  it('offers no statement about a refund whose answer is known', async () => {
    stub(RECEIVED, { ...PREFILL, decision: { ...DECISION, moneyState: 'moved' } });
    render();
    expect(await screen.findByRole('button', { name: FINISH })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'detail.refundUnconfirmed.settleAnew' })).toBeNull();
  });

  it('asks for no word that nothing was done when the correction was issued', async () => {
    stub(RECEIVED, { ...PREFILL, earlierAttemptUnknownTo: ['payments'], earlierCorrectionIssued: true });
    render();
    expect(await screen.findByText('detail.earlierAttempt.correctionIssued')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'detail.earlierAttempt.confirm' })).toBeNull();
  });

  it('turns the form into the decision when the attempt just made was not finished', async () => {
    stub(RECEIVED, PREFILL, { ...PREFILL, decision: DECISION });
    api.post.mockRejectedValue(new ApiError(500, { error: { code: 'INTERNAL', message: 'Internal server error.', requestId: 'r' } } as never));
    render();
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    expect(await screen.findByRole('button', { name: FINISH })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SETTLE })).toBeNull();
  });

  it('offers the form again, with the reason, when the refusal took the started settlement back', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION }, PREFILL);
    api.post.mockRejectedValue(new ApiError(422, { error: { code: 'X', message: 'The payment cannot refund that much.', requestId: 'r' } } as never));
    render();
    await userEvent.click(await screen.findByRole('button', { name: FINISH }));
    expect(await screen.findByRole('button', { name: SETTLE })).toBeInTheDocument();
    expect(screen.getByText('The payment cannot refund that much.')).toBeInTheDocument();
  });

  it('asks whether an earlier attempt paid when nobody can say, and sends the answer', async () => {
    stub(RECEIVED, { ...PREFILL, defaultRefundPaymentMethodId: DECISION.refundPaymentMethodId, earlierAttemptUnknownTo: ['payments', 'invoices'] });
    api.post.mockResolvedValue({ data: { totalRefundAmount: 12.3 } });
    render();
    expect(await screen.findByText(/detail\.earlierAttempt\.unknown/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'detail.earlierAttempt.confirm' }));
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ nothingDoneEarlier: true });
  });
});
