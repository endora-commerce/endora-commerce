import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2754, review of #2756 — a complaint's corrective invoice that waits
 * for the order's first VAT invoice, failed after it, or was left on `not_due`
 * by 0.115.0 is issued from the case with *Issue corrective invoice*, for a
 * holder of `returns:write`. Before that invoice the settlement cannot opt a
 * complaint out of its correction: the option is fixed, and says why.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) => api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const BASE = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'complaint',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'resolved',
  statusLabel: 'Resolved',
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
  resolutionType: 'refund',
  rejectionReason: null,
  items: [] as unknown[],
  comments: [],
  correctiveInvoice: null as { outcome: string; invoiceId: string | null } | null,
};

const ACTION = 'detail.correctiveInvoice.issueAction';
const HINT = 'detail.settlement.correctiveInvoiceRequired';
const REDUCED = 'detail.settlement.reducedRefundFee';

const BUNDLE = {
  ...passthroughBundle('core', [
    'returns.detail.correctiveInvoice.title',
    'returns.detail.correctiveInvoice.issued',
    'returns.detail.correctiveInvoice.open',
    'returns.detail.correctiveInvoice.notDue.order_not_invoiced',
    'returns.detail.correctiveInvoice.notRequested',
    'returns.detail.settlement.title',
    'returns.detail.settlement.createCorrectiveInvoice',
    'returns.detail.settlement.settle',
  ]),
  ...passthroughBundle('returns', [
    'detail.correctiveInvoice.awaitingInvoice',
    'detail.correctiveInvoice.failed',
    'detail.correctiveInvoice.legacyNotDue',
    'detail.correctiveInvoice.stillAwaiting',
    ACTION,
    'detail.correctiveInvoice.issuedInfo',
    HINT,
    REDUCED,
  ]),
};

function stub(detail: Record<string, unknown>, prefill?: Record<string, unknown>): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: detail });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/r1/settlement' && prefill) return Promise.resolve({ data: prefill });
    return Promise.resolve({ data: [] });
  });
}

function render(permissions: readonly string[]): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['returns'] }) },
    ),
    BUNDLE,
  );
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('ReturnDetail — Issue corrective invoice (#2754)', () => {
  it.each([
    ['waiting for the first VAT invoice', 'complaint', 'awaiting_invoice'],
    ['failed after it', 'complaint', 'failed'],
    ['left on not_due by 0.115.0', 'complaint', 'not_due'],
  ])('is offered for a complaint whose correction is %s', async (_label, kind, outcome) => {
    stub({ ...BASE, kind, correctiveInvoice: { outcome, invoiceId: null } });
    render(['returns:read', 'returns:write']);
    expect(await screen.findByRole('button', { name: ACTION })).toBeInTheDocument();
  });

  it('is not offered for a return on not_due, which never gets one', async () => {
    stub({ ...BASE, kind: 'return', correctiveInvoice: { outcome: 'not_due', invoiceId: null } });
    render(['returns:read', 'returns:write']);
    await waitFor(() =>
      expect(screen.getByText('returns.detail.correctiveInvoice.notDue.order_not_invoiced')).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: ACTION })).not.toBeInTheDocument();
  });

  it('is not offered without the returns write permission', async () => {
    stub({ ...BASE, correctiveInvoice: { outcome: 'failed', invoiceId: null } });
    render(['returns:read']);
    await waitFor(() => expect(screen.getByText('detail.correctiveInvoice.failed')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: ACTION })).not.toBeInTheDocument();
  });

  it('says the correction still waits when the order has no VAT invoice yet', async () => {
    stub({ ...BASE, correctiveInvoice: { outcome: 'awaiting_invoice', invoiceId: null } });
    api.post.mockResolvedValue({ data: { outcome: 'awaiting_invoice', invoiceId: null } });
    render(['returns:read', 'returns:write']);
    await userEvent.click(await screen.findByRole('button', { name: ACTION }));
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/returns/r1/corrective-invoice', {});
    expect(await screen.findByText('detail.correctiveInvoice.stillAwaiting')).toBeInTheDocument();
    expect(screen.queryByText('detail.correctiveInvoice.issuedInfo')).not.toBeInTheDocument();
  });
});

describe('ReturnDetail — the settlement of a complaint before the first VAT invoice (#2754)', () => {
  const RECEIVED = {
    ...BASE,
    statusCode: 'received',
    statusLabel: 'Received',
    resolutionType: null,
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

  it('fixes the corrective invoice on, says why, and asks for it', async () => {
    stub(RECEIVED, { ...PREFILL, correctiveInvoiceRequired: true });
    api.post.mockResolvedValue({ data: { resolutionType: 'refund', correctiveInvoice: { issued: false, reason: 'order_not_invoiced' } } });
    render(['returns:read', 'returns:write']);

    const option = await screen.findByLabelText('returns.detail.settlement.createCorrectiveInvoice');
    expect(option).toBeChecked();
    expect(option).toBeDisabled();
    const hint = screen.getByText(HINT);
    expect(option.getAttribute('aria-describedby')).toBe(hint.id);

    await userEvent.click(screen.getByText('returns.detail.settlement.settle'));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post.mock.calls[0]![1]).toMatchObject({ createCorrectiveInvoice: true });
  });

  it('leaves the option to the operator after the invoice', async () => {
    stub(RECEIVED, { ...PREFILL, correctiveInvoiceRequired: false });
    render(['returns:read', 'returns:write']);

    const option = await screen.findByLabelText('returns.detail.settlement.createCorrectiveInvoice');
    expect(option).toBeEnabled();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});

/**
 * Issue #2787 — a return settled before the order's first VAT invoice is
 * corrected after it too, so its correction is issued from the case as a
 * complaint's is.
 */
describe('ReturnDetail — Issue corrective invoice on a return (#2787)', () => {
  it.each([
    ['waiting for the first VAT invoice', 'awaiting_invoice'],
    ['failed after it', 'failed'],
  ])('is offered for a return whose correction is %s', async (_label, outcome) => {
    stub({ ...BASE, kind: 'return', correctiveInvoice: { outcome, invoiceId: null } });
    render(['returns:read', 'returns:write']);
    expect(await screen.findByRole('button', { name: ACTION })).toBeInTheDocument();
  });
});

/**
 * Issue #2787 (owner's variant c, interim step) — until the deduction kind
 * ships, an amount withheld on a return is settled as a fee with VAT; damages
 * or a contractual penalty need a debit note issued outside the system. The
 * settlement says so the moment a return line is approved below its default.
 */
describe('ReturnDetail — a return refund reduced below its default (#2787)', () => {
  const RECEIVED = {
    ...BASE,
    kind: 'return',
    statusCode: 'received',
    statusLabel: 'Received',
    resolutionType: null,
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
    correctiveInvoiceRequired: true,
    items: [{ returnCaseItemId: 'it1', productName: 'Widget', quantity: 1, defaultRefundAmount: 12.3, approvedRefundAmount: 12.3 }],
  };

  it('says how the reduced amount is settled once a line goes below its default', async () => {
    stub(RECEIVED, PREFILL);
    render(['returns:read', 'returns:write']);
    const [amount] = await screen.findAllByRole('spinbutton');
    if (!amount) throw new Error('no amount input');
    expect(screen.queryByText(REDUCED)).not.toBeInTheDocument();

    await userEvent.clear(amount);
    await userEvent.type(amount, '10');
    const warning = await screen.findByText(REDUCED);
    expect(warning.closest('[role="status"], [role="alert"]')).not.toBeNull();
    expect(amount.getAttribute('aria-describedby') ?? '').toContain(warning.closest('[id]')!.id);

    await userEvent.clear(amount);
    await userEvent.type(amount, '12.3');
    await waitFor(() => expect(screen.queryByText(REDUCED)).not.toBeInTheDocument());
  });

  it('says nothing for a complaint, whose amount is a price reduction', async () => {
    stub({ ...RECEIVED, kind: 'complaint' }, PREFILL);
    render(['returns:read', 'returns:write']);
    const [amount] = await screen.findAllByRole('spinbutton');
    if (!amount) throw new Error('no amount input');
    await userEvent.clear(amount);
    await userEvent.type(amount, '10');
    expect(screen.queryByText(REDUCED)).not.toBeInTheDocument();
  });
});
