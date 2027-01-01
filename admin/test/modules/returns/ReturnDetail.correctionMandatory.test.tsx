import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { summed } from './return-detail-fixture';

/**
 * Issue #2819 (owner's ruling, 2026-12-22) — once the platform issued the
 * order's VAT invoice, a settlement that lowers its value must issue a
 * corrective invoice: the option is ticked and disabled, with a hint. A VAT
 * invoice issued elsewhere (an ERP import, or `invoices` off) leaves the option
 * to the operator, and the hint says where the correction is issued.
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

const OPTION = 'returns.detail.settlement.createCorrectiveInvoice';
const SETTLE = 'returns.detail.settlement.settle';
const ISSUED = 'detail.settlement.correctiveInvoiceRequiredIssued';
const BEFORE = 'detail.settlement.correctiveInvoiceRequired';
const ELSEWHERE = 'detail.settlement.correctiveInvoiceIssuedElsewhere';
const REFUSED = 'detail.settlement.correctiveInvoiceRequiredRefused';

const BUNDLE = {
  ...passthroughBundle('core', [
    'returns.detail.correctiveInvoice.title',
    'returns.detail.correctiveInvoice.notRequested',
    'returns.detail.settlement.title',
    OPTION,
    SETTLE,
    'returns.detail.actionFailed',
  ]),
  ...passthroughBundle('returns', [ISSUED, BEFORE, ELSEWHERE, REFUSED, 'detail.settlement.correctiveInvoiceRequiredDeliveryRefused']),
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

describe('ReturnDetail — the correction after a VAT invoice the platform issued (#2819)', () => {
  it.each([['a return', 'return'], ['a complaint', 'complaint']])(
    'ticks and disables the option for %s, says why, and asks for the correction',
    async (_label, kind) => {
      stub({ ...RECEIVED, kind }, { ...PREFILL, correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'platform_invoice' });
      api.post.mockResolvedValue({ data: { resolutionType: 'refund', correctiveInvoice: { issued: true, invoiceId: 'c1', number: 'FK/1' } } });
      render();

      const option = await screen.findByLabelText(OPTION);
      expect(option).toBeChecked();
      expect(option).toBeDisabled();
      const hint = screen.getByText(ISSUED);
      expect(option.getAttribute('aria-describedby')).toBe(hint.id);
      expect(screen.queryByText(BEFORE)).not.toBeInTheDocument();
      expect(screen.queryByText(ELSEWHERE)).not.toBeInTheDocument();

      await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
      await summed();
      await userEvent.click(screen.getByRole('button', { name: SETTLE }));
      await waitFor(() => expect(api.post).toHaveBeenCalled());
      expect(api.post.mock.calls[0]![1]).toMatchObject({ createCorrectiveInvoice: true });
    },
  );

  it('keeps the refused-parcel hint for a refused parcel after the invoice (#2787)', async () => {
    stub({ ...RECEIVED, deliveryRefused: true }, { ...PREFILL, correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'platform_invoice' });
    render();
    const option = await screen.findByLabelText(OPTION);
    expect(option).toBeDisabled();
    expect(screen.getByText('detail.settlement.correctiveInvoiceRequiredDeliveryRefused')).toBeInTheDocument();
    expect(screen.queryByText(ISSUED)).not.toBeInTheDocument();
  });

  it('keeps the hint of a case before the first VAT invoice', async () => {
    stub(RECEIVED, { ...PREFILL, correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'awaiting_first_invoice' });
    render();
    expect(await screen.findByLabelText(OPTION)).toBeDisabled();
    expect(screen.getByText(BEFORE)).toBeInTheDocument();
    expect(screen.queryByText(ISSUED)).not.toBeInTheDocument();
  });

  it('says why the settlement was refused when the invoice arrived after the form opened, and fixes the option on', async () => {
    stub(
      RECEIVED,
      { ...PREFILL, correctiveInvoiceRequired: false },
      { ...PREFILL, correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'platform_invoice' },
    );
    api.post.mockRejectedValue(
      new ApiError(422, {
        error: { code: 'VALIDATION_FAILED', message: 'Thrower English', details: { code: 'corrective_invoice_required' } },
      } as never),
    );
    render();
    const option = await screen.findByLabelText(OPTION);
    await userEvent.click(option);
    expect(option).not.toBeChecked();

    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    expect(await screen.findAllByText(REFUSED)).not.toHaveLength(0);
    expect(screen.queryByText('Thrower English')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(OPTION)).toBeDisabled());
    expect(screen.getByLabelText(OPTION)).toBeChecked();
  });
});

describe('ReturnDetail — the correction after a VAT invoice issued elsewhere (#2819)', () => {
  it('leaves the option to the operator and says where the correction is issued', async () => {
    stub(RECEIVED, { ...PREFILL, correctiveInvoiceRequired: false, correctiveInvoiceBasis: 'issued_elsewhere' });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund', correctiveInvoice: { issued: false, reason: 'not_requested' } } });
    render();

    const option = await screen.findByLabelText(OPTION);
    expect(option).toBeEnabled();
    const hint = screen.getByText(ELSEWHERE);
    expect(option.getAttribute('aria-describedby')).toBe(hint.id);
    expect(screen.queryByText(ISSUED)).not.toBeInTheDocument();

    await userEvent.click(option);
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post.mock.calls[0]![1]).toMatchObject({ createCorrectiveInvoice: false });
  });

  it('says nothing where nothing is corrected', async () => {
    stub({ ...RECEIVED, deliveryRefused: true }, { ...PREFILL, correctiveInvoiceRequired: false });
    render();
    expect(await screen.findByLabelText(OPTION)).toBeEnabled();
    for (const hint of [ISSUED, BEFORE, ELSEWHERE]) expect(screen.queryByText(hint)).not.toBeInTheDocument();
  });
});
