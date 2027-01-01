import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { summed } from './return-detail-fixture';

/**
 * Issue #3395 — a refund of an order still owed on a credit limit: the form
 * shows what lowers the debt and what is paid out, and asks for a payment
 * method only when something is.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const order = vi.hoisted(() => ({ current: {} as { owed?: number } }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { asksForSum, previewAnswer } = await import('./return-detail-fixture');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) =>
        asksForSum(args[0]) ? Promise.resolve({ data: previewAnswer(args[1], order.current) }) : api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const SETTLE = 'returns.detail.settlement.settle';

const NOTHING = /detail\.creditDebt\.nothingToPayOut/;
const METHOD = 'returns.detail.settlement.paymentMethodId';
const BUNDLE = {
  core: {
    ...passthroughBundle('core', ['returns.detail.settlement.title', METHOD, 'returns.detail.settlement.maxPaid', 'returns.detail.resolution.refund', 'returns.detail.resolution.credit', SETTLE, 'returns.detail.settlement.done', 'returns.detail.actionFailed']).core,
  },
  returns: {
    ...passthroughBundle('returns', ['settlement.sum.debtLowered', 'settlement.sum.paidOut.nobody', 'settlement.sum.paidOut.hand', 'detail.creditDebt.nothingToPayOut', 'detail.creditDebt.unknown', 'detail.creditDebt.chooseMethod', 'settlement.chooseMethod', 'settlement.orderMethod', 'settlement.orderMethodUnnamed']).returns,
    'detail.creditDebt.done.refund': 'lowered {lowered}, paid {rest}',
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

const LIMIT = '00000000-0000-4000-8000-0000000000cc';
const TRANSFER = '00000000-0000-4000-8000-0000000000dd';
const owed = (amount: number | null) => {
  order.current = { owed: amount ?? 0 };
  return { ...PREFILL, defaultRefundPaymentMethodId: LIMIT, creditDebt: { owed: amount } };
};
const row = async (label: string) => (await screen.findByText(label)).nextElementSibling;
const text = (pattern: RegExp) => screen.findByText((content) => pattern.test(content.replace(/\u00a0/g, ' ')));

describe('ReturnDetail — a refund of an order owed on a credit limit (#3395)', () => {
  it('offers no payment method when nothing is paid out, and says so', async () => {
    stub(RECEIVED, owed(300));
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    expect(await row('settlement.sum.debtLowered')).toHaveTextContent(/^PLN\s12[.,]30/);
    expect(await row('settlement.sum.paidOut.nobody')).toHaveTextContent(/^PLN\s0[.,]00/);
    expect(screen.getByText(NOTHING)).toBeInTheDocument();
    expect(screen.queryByLabelText(METHOD)).toBeNull();
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ resolutionType: 'refund', payoutAmount: 0 });
    expect(api.post.mock.calls[0]![1]).not.toHaveProperty('refundPaymentMethodId');
  });

  it('asks how the rest is paid out, never offering the credit limit, and sends the amount it showed', async () => {
    stub(RECEIVED, owed(10));
    const stubbed = api.get.getMockImplementation()!;
    api.get.mockImplementation((path: string) =>
      path.startsWith('/api/v1/admin/payment-methods')
        ? Promise.resolve({ data: [{ id: LIMIT, code: 'limit', name: { en: 'Credit limit' } }, { id: TRANSFER, code: 'transfer', name: { en: 'Bank transfer' } }] })
        : stubbed(path),
    );
    api.post.mockResolvedValue({ data: { resolutionType: 'refund' } });
    render();
    expect(await row('settlement.sum.debtLowered')).toHaveTextContent(/^PLN\s10[.,]00/);
    expect(await row('settlement.sum.paidOut.hand')).toHaveTextContent(/^PLN\s2[.,]30/);
    const method = await screen.findByLabelText(METHOD);
    expect(await screen.findByRole('option', { name: 'Bank transfer' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Credit limit|orderMethod/ })).toBeNull();
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    expect(await screen.findByText('detail.creditDebt.chooseMethod')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.selectOptions(method, TRANSFER);
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(screen.getByRole('button', { name: SETTLE }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![1]).toMatchObject({ refundPaymentMethodId: TRANSFER, payoutAmount: 2.3 });
  });

  it('says that credit limits have to be switched on when nobody can tell what is owed', async () => {
    stub(RECEIVED, owed(null));
    render();
    expect(await screen.findByText('detail.creditDebt.unknown')).toBeInTheDocument();
  });

  it('shows on the settled case what lowered the debt', async () => {
    stub({ ...RECEIVED, statusCode: 'resolved', resolutionType: 'refund', creditDebt: { lowered: 10, rest: 2.3 } }, PREFILL);
    render();
    expect(await text(/lowered .*10[.,]00.*paid .*2[.,]30/)).toBeInTheDocument();
  });
});
