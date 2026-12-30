import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3412 — a started settlement whose corrective invoice is refused: the
 * page offers to finish it without, once the money is known to have moved, and
 * a settled case says that its correction is still to be issued, or what
 * replaced it.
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

const BUNDLE = {
  ...passthroughBundle('core', ['returns.detail.correctiveInvoice.title', 'returns.detail.settlement.done', 'returns.detail.actionFailed', 'common.action.cancel']),
  returns: returnsEn,
};
const text = (key: keyof typeof returnsEn): string => returnsEn[key];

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
  totalRefundAmount: 12.3,
  deliveryRefundAmount: 0,
  surchargeRefundAmount: 0,
  items: [{ returnCaseItemId: 'it1', approvedRefundAmount: 12.3, deduction: null }],
  moneyState: 'moved',
  correctionRefused: true,
};
const DOCUMENT = { number: 'KOR/7', date: '2026-12-20' };
const open = async (): Promise<void> => userEvent.click(await screen.findByRole('button', { name: text('detail.withoutCorrection.open') }));
const submit = (): Promise<void> => userEvent.click(screen.getByRole('button', { name: text('detail.withoutCorrection.finish') }));
const sent = (): unknown => (api.post.mock.calls[0]![1] as { withoutCorrectiveInvoice: unknown }).withoutCorrectiveInvoice;
async function enterDocument(): Promise<void> {
  await userEvent.type(screen.getByLabelText(text('detail.correctionReplacement.number')), DOCUMENT.number);
  fireEvent.change(screen.getByLabelText(text('detail.correctionReplacement.date')), { target: { value: DOCUMENT.date } });
}

describe('ReturnDetail — a settlement finished without its corrective invoice (#3412)', () => {
  it('is offered only while the correction is refused', async () => {
    stub(RECEIVED, { ...PREFILL, decision: { ...DECISION, correctionRefused: undefined } });
    render();
    await screen.findByRole('button', { name: text('detail.unfinishedSettlement.finish') });
    expect(screen.queryByRole('button', { name: text('detail.withoutCorrection.open') })).toBeNull();
  });

  it('sends the decision again with the document, and refuses half of one', async () => {
    stub(RECEIVED, { ...PREFILL, decision: DECISION });
    api.post.mockResolvedValue({ data: { totalRefundAmount: 12.3 } });
    render();
    await open();
    await userEvent.type(screen.getByLabelText(text('detail.correctionReplacement.number')), 'KOR/7');
    await submit();
    expect(await screen.findByText(text('detail.correctionReplacement.missing'))).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.clear(screen.getByLabelText(text('detail.correctionReplacement.number')));
    await enterDocument();
    await submit();
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ resolutionType: 'refund', withoutCorrectiveInvoice: { document: DOCUMENT } });
  });

  it('needs the word of the operator for a refund nothing records', async () => {
    stub(RECEIVED, { ...PREFILL, decision: { ...DECISION, moneyState: 'not_recorded' } });
    api.post.mockResolvedValue({ data: { totalRefundAmount: 12.3 } });
    render();
    await open();
    await submit();
    expect(await screen.findByText(text('detail.withoutCorrection.paidByHandMissing'))).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByLabelText(text('detail.withoutCorrection.paidByHand')));
    await submit();
    await waitFor(() => expect(sent()).toEqual({ refundPaidByHand: true }));
  });

  it('asks nothing of a refund that only lowers a debt, and is not offered while the money is unknown', async () => {
    stub(RECEIVED, { ...PREFILL, decision: { ...DECISION, moneyState: 'not_recorded', creditDebt: { lowered: 12.3, rest: 0 } } });
    render();
    await open();
    expect(screen.queryByLabelText(text('detail.withoutCorrection.paidByHand'))).toBeNull();
    cleanup();
    stub(RECEIVED, { ...PREFILL, decision: { ...DECISION, moneyState: 'unknown' } });
    render();
    expect(await screen.findByText(text('detail.withoutCorrection.moneyUnknown'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: text('detail.withoutCorrection.open') })).toBeNull();
  });

  const settled = (correctiveInvoice: object) => ({ ...RECEIVED, statusCode: 'resolved', resolutionType: 'refund', correctiveInvoice });

  it('takes the document on a settled case whose correction is still to be issued', async () => {
    stub(settled({ outcome: 'failed', invoiceId: null }), PREFILL);
    api.put.mockResolvedValue({ data: { outcome: 'replaced', invoiceId: null, replacedBy: DOCUMENT } });
    render();
    expect(await screen.findByText(text('detail.correctionReplacement.hint'))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: text('detail.correctionReplacement.open') }));
    await enterDocument();
    await userEvent.click(screen.getByRole('button', { name: text('detail.correctionReplacement.save') }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/v1/admin/returns/r1/corrective-invoice/replacement', DOCUMENT));
    expect(await screen.findByText(text('detail.correctionReplacement.saved'))).toBeInTheDocument();
  });

  it('shows the document that replaced the correction, and issues nothing any more', async () => {
    stub(settled({ outcome: 'replaced', invoiceId: null, replacedBy: DOCUMENT }), PREFILL);
    render();
    expect(await screen.findByText(/Replaced by document KOR\/7 of/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: text('detail.correctiveInvoice.issueAction') })).toBeNull();
  });
});
