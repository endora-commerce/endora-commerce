import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2787 (PR 2) — the operator marks a return case *Parcel refused —
 * never delivered* before it is settled. The mark decides whether the goods
 * stay off the order's first VAT invoice, so the control says what it does,
 * saves at once and says so beside itself, and becomes a read-only fact once
 * the case is settled or closed. A complaint never offers it.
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

const OPEN = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'received',
  statusLabel: 'Received',
  totalRefundAmount: 0,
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
  items: [] as unknown[],
  comments: [],
  correctiveInvoice: null as { outcome: string; invoiceId: string | null } | null,
  deliveryRefused: false,
};

const LABEL = 'detail.deliveryRefused.label';
const HINT = 'detail.deliveryRefused.hint';

const BUNDLE = {
  ...passthroughBundle('core', [
    'returns.detail.correctiveInvoice.title',
    'returns.detail.correctiveInvoice.notDue.order_not_invoiced',
    'returns.detail.actionFailed',
    'returns.detail.settlement.settle',
    'returns.detail.settlement.createCorrectiveInvoice',
  ]),
  ...passthroughBundle('returns', [
    LABEL,
    HINT,
    'detail.deliveryRefused.badge',
    'detail.deliveryRefused.yes',
    'detail.deliveryRefused.no',
    'detail.deliveryRefused.frozen',
    'detail.deliveryRefused.closed',
    'detail.deliveryRefused.markedInfo',
    'detail.deliveryRefused.clearedInfo',
    'detail.correctiveInvoice.deliveryRefusedNotDue',
    'detail.deliveryRefused.withheld',
    'detail.settlement.deductionKind.refusedDamagesOnly',
    'detail.settlement.deductionKind.damages',
    'detail.settlement.deductionKind.legend',
    'detail.settlement.deductionReason',
    'detail.settlement.correctiveInvoiceRequired',
    'detail.settlement.correctiveInvoiceRequiredDeliveryRefused',
  ]),
};

function stub(detail: Record<string, unknown>, terminal = false, items: unknown[] = [], correctiveInvoiceRequired = false): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: detail });
    if (path === '/api/v1/admin/returns/r1/settlement') {
      return Promise.resolve({ data: { currency: 'PLN', resolutionOptions: ['refund'], items, correctiveInvoiceRequired } });
    }
    if (path === '/api/v1/admin/returns/statuses') {
      return Promise.resolve({
        data: { statuses: [{ code: detail['statusCode'], isTerminal: terminal, name: {}, defaultName: 'S' }], transitions: [] },
      });
    }
    return Promise.resolve({ data: [] });
  });
}

function render(permissions: readonly string[] = ['returns:read', 'returns:write']): void {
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

describe('ReturnDetail — Parcel refused, never delivered (#2787)', () => {
  it('offers the mark on an open return, says what it does, saves it at once and says so', async () => {
    stub(OPEN);
    api.put.mockResolvedValue({ data: { ...OPEN, deliveryRefused: true } });
    render();

    const option = await screen.findByRole('switch', { name: LABEL });
    expect(option).not.toBeChecked();
    expect(option).toHaveAccessibleDescription(HINT);
    expect(screen.queryByText('detail.deliveryRefused.badge')).not.toBeInTheDocument();

    await userEvent.click(option);
    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/returns/r1/delivery-refused', { deliveryRefused: true });
    expect(await screen.findByText('detail.deliveryRefused.markedInfo')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: LABEL })).toBeChecked();
    expect(screen.getByText('detail.deliveryRefused.badge')).toBeInTheDocument();
  });

  it('clears the mark the same way', async () => {
    stub({ ...OPEN, deliveryRefused: true });
    api.put.mockResolvedValue({ data: { ...OPEN, deliveryRefused: false } });
    render();
    await userEvent.click(await screen.findByRole('switch', { name: LABEL }));
    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/returns/r1/delivery-refused', { deliveryRefused: false });
    expect(await screen.findByText('detail.deliveryRefused.clearedInfo')).toBeInTheDocument();
  });

  it('keeps the mark as it was and says why when the change is refused', async () => {
    stub(OPEN);
    api.put.mockRejectedValue(new Error('network'));
    render();
    await userEvent.click(await screen.findByRole('switch', { name: LABEL }));
    expect(await screen.findByText('returns.detail.actionFailed')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: LABEL })).not.toBeChecked();
  });

  it('shows a settled case’s mark as a fact, fixed at settlement', async () => {
    stub({ ...OPEN, statusCode: 'resolved', resolutionType: 'refund', deliveryRefused: true, correctiveInvoice: { outcome: 'not_due', invoiceId: null } });
    render();
    expect(await screen.findByText('detail.deliveryRefused.yes')).toBeInTheDocument();
    expect(screen.getByText('detail.deliveryRefused.frozen')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: LABEL })).not.toBeInTheDocument();
    expect(screen.getByText('detail.deliveryRefused.badge')).toBeInTheDocument();
    // Its correction is not due, and says why: the goods were never delivered.
    expect(screen.getByText('detail.correctiveInvoice.deliveryRefusedNotDue')).toBeInTheDocument();
  });

  it('shows a closed case’s mark as a fact', async () => {
    stub({ ...OPEN, statusCode: 'rejected' }, true);
    render();
    expect(await screen.findByText('detail.deliveryRefused.no')).toBeInTheDocument();
    expect(screen.getByText('detail.deliveryRefused.closed')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: LABEL })).not.toBeInTheDocument();
  });

  it('shows the mark read-only without the returns write permission', async () => {
    stub({ ...OPEN, deliveryRefused: true });
    render(['returns:read']);
    expect(await screen.findByText('detail.deliveryRefused.yes')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: LABEL })).not.toBeInTheDocument();
  });

  it('never offers it on a complaint', async () => {
    stub({ ...OPEN, kind: 'complaint' });
    render();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/v1/admin/returns/r1'));
    await screen.findByText('RMA-1', { exact: false });
    expect(screen.queryByText(LABEL)).not.toBeInTheDocument();
  });

  // Since 0.118.0 a refused parcel can withhold only damages, documented on a
  // debit note (accountant's ruling of 2026-12-21). A refusal of anything else
  // is said in the operator's language, rather than the thrower's English.
  const WITHHELD = 'detail.deliveryRefused.withheld';
  const withheldRefusal = (): ApiError =>
    new ApiError(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Thrower English', details: { code: 'delivery_refused_withheld' } },
    } as never);

  it('says how to go on when the mark is refused because an amount is withheld', async () => {
    stub(OPEN);
    api.put.mockRejectedValue(withheldRefusal());
    render();
    await userEvent.click(await screen.findByRole('switch', { name: LABEL }));
    expect(await screen.findByText(WITHHELD)).toBeInTheDocument();
    expect(screen.queryByText('Thrower English')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: LABEL })).not.toBeChecked();
  });

  // Issue #2787 (PR 3) — a refused parcel can withhold only damages: the
  // settlement offers that one kind for a reduced line, and says why.
  it('offers only damages as soon as a refused parcel’s line is approved below its default', async () => {
    const items = [
      { returnCaseItemId: 'i1', productName: 'Bolt', quantity: 1, defaultRefundAmount: 12.3, approvedRefundAmount: 12.3, allowedDeductionKinds: ['damages'] },
    ];
    stub({ ...OPEN, deliveryRefused: true }, false, items);
    render();
    const [amount] = await screen.findAllByRole('spinbutton');
    if (!amount) throw new Error('no amount input');
    expect(screen.queryByText('detail.settlement.deductionKind.refusedDamagesOnly')).not.toBeInTheDocument();
    await userEvent.clear(amount);
    await userEvent.type(amount, '10');
    expect(await screen.findByText('detail.settlement.deductionKind.refusedDamagesOnly')).toBeInTheDocument();
    const kinds = screen.getByRole('radiogroup', { name: 'detail.settlement.deductionKind.legend' });
    expect(within(kinds).getAllByRole('radio')).toHaveLength(1);
    expect(screen.queryByText(WITHHELD)).not.toBeInTheDocument();
  });

  it('says how to go on when the settlement is refused because a refused parcel withholds an amount', async () => {
    const items = [{ returnCaseItemId: 'i1', productName: 'Bolt', quantity: 1, defaultRefundAmount: 12.3, approvedRefundAmount: 12.3 }];
    stub({ ...OPEN, deliveryRefused: true }, false, items);
    api.post.mockRejectedValue(withheldRefusal());
    render();
    await screen.findAllByRole('spinbutton');
    await userEvent.click(await screen.findByRole('button', { name: 'returns.detail.settlement.settle' }));
    expect(await screen.findAllByText(WITHHELD)).not.toHaveLength(0);
    expect(screen.queryByText('Thrower English')).not.toBeInTheDocument();
  });

  // Coordinator's ruling (issue #2787) — a refused parcel settled after the
  // order's first VAT invoice: the correction is fixed on, and the hint says
  // it is because that invoice covers goods never delivered — not the hint of
  // a case settled before the invoice.
  it('fixes the correction on after the invoice and says why for a refused parcel', async () => {
    const items = [{ returnCaseItemId: 'i1', productName: 'Bolt', quantity: 1, defaultRefundAmount: 12.3, approvedRefundAmount: 12.3 }];
    stub({ ...OPEN, deliveryRefused: true }, false, items, true);
    api.post.mockResolvedValue({ data: { resolutionType: 'refund', correctiveInvoice: { issued: true, invoiceId: 'c1', number: 'FK/1' } } });
    render();
    const option = await screen.findByLabelText('returns.detail.settlement.createCorrectiveInvoice');
    expect(option).toBeChecked();
    expect(option).toBeDisabled();
    const hint = screen.getByText('detail.settlement.correctiveInvoiceRequiredDeliveryRefused');
    expect(option.getAttribute('aria-describedby')).toBe(hint.id);
    expect(screen.queryByText('detail.settlement.correctiveInvoiceRequired')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'returns.detail.settlement.settle' }));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post.mock.calls[0]![1]).toMatchObject({ createCorrectiveInvoice: true });
  });
});
