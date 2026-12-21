import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
  ]),
};

function stub(detail: Record<string, unknown>, terminal = false): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: detail });
    if (path === '/api/v1/admin/returns/r1/settlement') {
      return Promise.resolve({ data: { currency: 'PLN', resolutionOptions: ['refund'], items: [], correctiveInvoiceRequired: false } });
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

    const option = await screen.findByRole('checkbox', { name: LABEL });
    expect(option).not.toBeChecked();
    expect(option).toHaveAccessibleDescription(HINT);
    expect(screen.queryByText('detail.deliveryRefused.badge')).not.toBeInTheDocument();

    await userEvent.click(option);
    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/returns/r1/delivery-refused', { deliveryRefused: true });
    expect(await screen.findByText('detail.deliveryRefused.markedInfo')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: LABEL })).toBeChecked();
    expect(screen.getByText('detail.deliveryRefused.badge')).toBeInTheDocument();
  });

  it('clears the mark the same way', async () => {
    stub({ ...OPEN, deliveryRefused: true });
    api.put.mockResolvedValue({ data: { ...OPEN, deliveryRefused: false } });
    render();
    await userEvent.click(await screen.findByRole('checkbox', { name: LABEL }));
    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/returns/r1/delivery-refused', { deliveryRefused: false });
    expect(await screen.findByText('detail.deliveryRefused.clearedInfo')).toBeInTheDocument();
  });

  it('keeps the mark as it was and says why when the change is refused', async () => {
    stub(OPEN);
    api.put.mockRejectedValue(new Error('network'));
    render();
    await userEvent.click(await screen.findByRole('checkbox', { name: LABEL }));
    expect(await screen.findByText('returns.detail.actionFailed')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: LABEL })).not.toBeChecked();
  });

  it('shows a settled case’s mark as a fact, fixed at settlement', async () => {
    stub({ ...OPEN, statusCode: 'resolved', resolutionType: 'refund', deliveryRefused: true, correctiveInvoice: { outcome: 'not_due', invoiceId: null } });
    render();
    expect(await screen.findByText('detail.deliveryRefused.yes')).toBeInTheDocument();
    expect(screen.getByText('detail.deliveryRefused.frozen')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: LABEL })).not.toBeInTheDocument();
    expect(screen.getByText('detail.deliveryRefused.badge')).toBeInTheDocument();
    // Its correction is not due, and says why: the goods were never delivered.
    expect(screen.getByText('detail.correctiveInvoice.deliveryRefusedNotDue')).toBeInTheDocument();
  });

  it('shows a closed case’s mark as a fact', async () => {
    stub({ ...OPEN, statusCode: 'rejected' }, true);
    render();
    expect(await screen.findByText('detail.deliveryRefused.no')).toBeInTheDocument();
    expect(screen.getByText('detail.deliveryRefused.closed')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: LABEL })).not.toBeInTheDocument();
  });

  it('shows the mark read-only without the returns write permission', async () => {
    stub({ ...OPEN, deliveryRefused: true });
    render(['returns:read']);
    expect(await screen.findByText('detail.deliveryRefused.yes')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: LABEL })).not.toBeInTheDocument();
  });

  it('never offers it on a complaint', async () => {
    stub({ ...OPEN, kind: 'complaint' });
    render();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/v1/admin/returns/r1'));
    await screen.findByText('RMA-1', { exact: false });
    expect(screen.queryByText(LABEL)).not.toBeInTheDocument();
  });
});
