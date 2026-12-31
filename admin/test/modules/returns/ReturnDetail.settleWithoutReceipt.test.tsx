import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';

/**
 * Issue #3824 — a consumer's withdrawal no goods are expected for is settled from *Authorized*:
 * the page offers the settlement there, and offers no plain move to *Resolved* beside it. Any
 * other authorized case keeps the way through *Received*.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { asksForSum, previewAnswer } = await import('./return-detail-fixture');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => (asksForSum(args[0]) ? Promise.resolve({ data: previewAnswer(args[1]) }) : Promise.resolve({ data: {} })),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const CASE = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'authorized',
  statusLabel: 'Authorized',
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
  consumerWithdrawal: true,
  authorizedAt: '2026-12-01T11:00:00Z',
  items: [
    {
      id: 'it1',
      orderItemId: '00000000-0000-4000-8000-000000000004',
      productId: '00000000-0000-4000-8000-000000000005',
      productName: 'Widget',
      quantity: 1,
      reasonId: '00000000-0000-4000-8000-000000000006',
      description: null,
      defaultRefundAmount: 50,
      approvedRefundAmount: 50,
    },
  ],
  comments: [],
  correctiveInvoice: null,
};

const PREFILL = {
  currency: 'PLN',
  resolutionOptions: ['refund'],
  defaultResolution: 'refund',
  items: [{ returnCaseItemId: 'it1', productName: 'Widget', quantity: 1, defaultRefundAmount: 50, approvedRefundAmount: 50 }],
};

const GRAPH = {
  statuses: [
    { code: 'authorized', name: { en: 'Authorized' }, defaultName: 'Authorized', isInitial: false, isTerminal: false, isSystem: true, weight: 20 },
    { code: 'received', name: { en: 'Received' }, defaultName: 'Received', isInitial: false, isTerminal: false, isSystem: true, weight: 30 },
    { code: 'resolved', name: { en: 'Resolved' }, defaultName: 'Resolved', isInitial: false, isTerminal: false, isSystem: true, weight: 40 },
  ],
  // A shop that added the edge: a plain move would resolve the case without settling it.
  transitions: [
    { fromStatusCode: 'authorized', toStatusCode: 'received' },
    { fromStatusCode: 'authorized', toStatusCode: 'resolved' },
  ],
};

function render(rc: object): void {
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: rc });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: GRAPH });
    if (path === '/api/v1/admin/returns/r1/settlement') return Promise.resolve({ data: PREFILL });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['returns:read', 'returns:write'] }), presence: modulePresence({ present: ['returns'] }) },
    ),
    { ...passthroughBundle('core', ['returns.detail.settlement.settle']), returns: returnsEn },
  );
}

const askedForPrefill = () => getSpy.mock.calls.some(([path]) => path === '/api/v1/admin/returns/r1/settlement');

beforeEach(() => {
  getSpy.mockReset();
});

describe('ReturnDetail — settling a withdrawal no goods are expected for (#3824)', () => {
  it('offers the settlement on Authorized, and no plain move to Resolved', async () => {
    render({ ...CASE, settlesWithoutGoods: true });
    expect(await screen.findByRole('button', { name: 'returns.detail.settlement.settle' })).toBeInTheDocument();
    expect(askedForPrefill()).toBe(true);
    expect(screen.getByRole('button', { name: 'Move to Received' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move to Resolved' })).not.toBeInTheDocument();
  });

  it('does not offer it on Authorized for any other case', async () => {
    render(CASE);
    expect(await screen.findByRole('button', { name: 'Move to Received' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'returns.detail.settlement.settle' })).not.toBeInTheDocument();
    expect(askedForPrefill()).toBe(false);
  });
});
