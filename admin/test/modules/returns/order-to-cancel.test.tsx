import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { CASE_180 } from './return-detail-fixture';

/** Issue #3864 — a settled return whose order is still open says so, and the order's page leads to its cases. */
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: (...args: unknown[]) => api.get(...args) } };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');
const { OrderReturns } = await import('../../../../packages/modules/returns/src/admin/zones/OrderReturns');

const ORDER = '00000000-0000-4000-8000-000000000001';
const graph = {
  data: {
    statuses: [{ code: 'resolved', name: { en: 'Settled', pl: 'Rozliczone' }, defaultName: 'Settled', isTerminal: false }],
    transitions: [],
  },
};
const row = (over: object) => ({ id: 'r1', reference: 'RMA-1', kind: 'return', statusCode: 'resolved', statusLabel: 'Resolved', ...over });

let detail: object;
let list: () => Promise<unknown>;
beforeEach(() => {
  cleanup();
  api.get.mockReset();
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve(graph);
    if (path.startsWith('/api/v1/admin/returns?')) return list();
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: detail });
    if (path.startsWith('/api/v1/admin/orders/')) return Promise.resolve({ data: { businessId: '5' } });
    return Promise.resolve({ data: [] });
  });
});

async function openCase(permissions: string[]): Promise<void> {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['returns', 'orders'] }) },
    ),
    { ...passthroughBundle('core', ['returns.detail.actionFailed']), returns: returnsEn },
  );
  await screen.findByText(returnsEn['detail.items']);
}

describe('a settled case whose order is still open', () => {
  const SETTLED = { ...CASE_180, kind: 'return', statusCode: 'resolved', resolutionType: 'refund' };
  const NOTE = new RegExp(returnsEn['detail.orderToCancel'].slice(0, 40));

  it('says that the order still has to be cancelled, with a link to it', async () => {
    detail = { ...SETTLED, orderToCancel: true };
    await openCase(['returns:read', 'orders:read']);
    const link = within(screen.getByText(NOTE)).getByRole('link');
    expect(link.getAttribute('href')).toBe(`/orders/${ORDER}`);
  });

  it('gives no link to an operator who may not open the order', async () => {
    detail = { ...SETTLED, orderToCancel: true };
    await openCase(['returns:read']);
    expect(within(screen.getByText(NOTE)).queryByRole('link')).toBeNull();
  });

  it('says nothing otherwise', async () => {
    detail = SETTLED;
    await openCase(['returns:read', 'orders:read']);
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe('the returns of an order, in its sidebar', () => {
  const open = (): void => {
    renderWithI18n(<MemoryRouter><OrderReturns orderId={ORDER} /></MemoryRouter>, { ...passthroughBundle('core', ['returns.detail.actionFailed']), returns: returnsEn });
  };

  it('lists each case with its kind and status, linked to its page', async () => {
    list = () => Promise.resolve({ data: { rows: [row({}), row({ id: 'r2', reference: '#ABCD', kind: 'complaint', statusCode: 'gone' })], total: 2 } });
    open();
    const first = await screen.findByRole('link', { name: 'RMA-1' });
    expect(first.getAttribute('href')).toBe('/returns/r1');
    expect(first.closest('li')!.textContent).toBe('RMA-1 Return · Settled');
    expect(screen.getByRole('link', { name: '#ABCD' }).closest('li')!.textContent).toBe('#ABCD Complaint · Resolved');
    expect(api.get.mock.calls.flat()).toContain(`/api/v1/admin/returns?q=${ORDER}&pageSize=200`);
  });

  it('says that there are none, and that they could not be read', async () => {
    list = () => Promise.resolve({ data: { rows: [], total: 0 } });
    open();
    expect(await screen.findByText(returnsEn['orderReturns.none'])).toBeTruthy();
    list = () => Promise.reject(new Error('offline'));
    open();
    expect(await screen.findByText(returnsEn['orderReturns.failed'])).toBeTruthy();
  });
});
