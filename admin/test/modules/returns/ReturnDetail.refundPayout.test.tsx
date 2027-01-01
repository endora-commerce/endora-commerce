import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #905 — a settled case whose money a person sends: the operator confirms the payout, or takes that back. */

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, get: (...args: unknown[]) => api.get(...args), put: (...args: unknown[]) => api.put(...args) },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const text = (key: keyof typeof returnsEn): string => returnsEn[key];
const DUE = { amount: 30, paidOutAt: null, by: null };
const PAID_OUT = { amount: 30, paidOutAt: '2026-12-28T10:00:00.000Z', by: 'Ada Nowak' };

const settled = (refundPayout?: object) => ({
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'resolved',
  statusLabel: 'Resolved',
  totalRefundAmount: 100,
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
  comments: [],
  correctiveInvoice: null,
  items: [],
  ...(refundPayout ? { refundPayout } : {}),
});

let current: object;

function render(permissions = ['returns:read', 'returns:write']): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/r1/refund-statement') return Promise.resolve({ data: null });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['returns'] }) },
    ),
    { ...passthroughBundle('core', ['returns.detail.actionFailed']), returns: returnsEn },
  );
}

beforeEach(() => {
  cleanup();
  api.get.mockReset();
  api.put.mockReset();
});

describe('ReturnDetail — the payout of a refund a person sends (#905)', () => {
  it('confirms the payout, and takes the confirmation back', async () => {
    current = settled(DUE);
    api.put.mockImplementation((_path: string, body: { paidOut: boolean }) => {
      const payout = body.paidOut ? PAID_OUT : DUE;
      current = settled(payout);
      return Promise.resolve({ data: payout });
    });
    render();
    await userEvent.click(await screen.findByRole('button', { name: text('detail.refundPayout.mark') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/refund-payout', { paidOut: true });
    expect(await screen.findByText(text('detail.refundPayout.marked'))).toBeTruthy();
    expect(screen.getByText(/Ada Nowak marked/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: text('detail.refundPayout.takeBack') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/refund-payout', { paidOut: false });
    expect(await screen.findByText(text('detail.refundPayout.takenBack'))).toBeTruthy();
    expect(screen.getByRole('button', { name: text('detail.refundPayout.mark') })).toBeTruthy();
  });

  it('asks first on an erased customer’s case whose account number is gone (#905)', async () => {
    current = { ...settled(PAID_OUT), personalDataErasedAt: '2026-12-20T10:00:00.000Z', refundAccount: null };
    render();
    await userEvent.click(await screen.findByRole('button', { name: text('detail.refundPayout.takeBack') }));
    expect(await screen.findByText(text('detail.refundPayout.takeBackAccountGone'))).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('shows it without a button to an administrator who may only read', async () => {
    current = settled(DUE);
    render(['returns:read']);
    expect(await screen.findByText(text('detail.refundPayout.title'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: text('detail.refundPayout.mark') })).toBeNull();
  });

  it('shows nothing when a gateway sent the refund', async () => {
    current = settled();
    render();
    await waitFor(() => expect(screen.getByText(/RMA-1/)).toBeTruthy());
    expect(screen.queryByText(text('detail.refundPayout.title'))).toBeNull();
  });
});
