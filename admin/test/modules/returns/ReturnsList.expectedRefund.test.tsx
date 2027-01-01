import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/** Issue #3800 — the *Refund* column: a settled case's refund, before that the expected amount or a dash, never 0.00. */

installOffsetParentShim();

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

const { ReturnsList } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnsList');

const row = (id: string, over: Record<string, unknown>) => ({
  id,
  rmaNumber: null,
  reference: `#${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
  kind: 'complaint',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'new',
  statusLabel: 'New',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-11-01T10:00:00Z',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  customerName: null,
  organizationName: null,
  authorizedBy: null,
  ...over,
});

const ROWS = [
  row('aaaaaaaa-0000-4000-8000-000000000001', { resolutionType: null, expectedRefundAmount: 187.56 }),
  row('bbbbbbbb-0000-4000-8000-000000000002', { resolutionType: null, statusCode: 'rejected' }),
  row('cccccccc-0000-4000-8000-000000000003', { resolutionType: 'refund', totalRefundAmount: 293.6 }),
  row('dddddddd-0000-4000-8000-000000000004', { resolutionType: null, nothingOwed: true }),
  row('eeeeeeee-0000-4000-8000-000000000005', { resolutionType: 'refund', totalRefundAmount: 75.88, refundLowered: { amount: 75.88, what: 'amount_due', givenBack: 0 } }),
  row('ffffffff-0000-4000-8000-000000000006', { resolutionType: 'refund', totalRefundAmount: 75.88, refundLowered: { amount: 70.88, what: 'debt', givenBack: 5 } }),
];

const BUNDLE = { returns: { 'list.expectedRefund': '{amount} (expected)', 'list.noAmount': 'No amount', 'list.nothingOwed': 'Nothing due', 'list.lowered.amount_due': 'Nothing paid out, {amount} less to pay', 'list.lowered.debt': 'Nothing paid out, debt {amount} lower', 'list.notApplicable': 'Not applicable' } };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.get.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/returns?')) return Promise.resolve({ data: { rows: ROWS, total: ROWS.length, counts: {} } });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    return Promise.resolve({ data: [] });
  });
});

function renderList(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <ReturnsList />
      </MemoryRouter>,
      // The kit pager reads the admin's remembered page size, inside the session (issue #1500).
      { session: adminSession({ permissions: ['*'] }) },
    ),
    BUNDLE,
  );
}

describe('ReturnsList — the refund (issue #3800)', () => {
  it('gives the expected amount, no amount, or what was refunded', async () => {
    renderList();
    const refundOf = async (name: string): Promise<string> =>
      (await screen.findAllByRole('link', { name })).map((link) => link.closest('tr')?.textContent ?? '').join(' ');
    expect(await refundOf('#AAAAAAAA')).toMatch(/187[.,]56.*\(expected\)/);
    expect(await refundOf('#BBBBBBBB')).toContain('No amount');
    expect(await refundOf('#CCCCCCCC')).toMatch(/293[.,]60/);
    expect(await refundOf('#DDDDDDDD')).toContain('Nothing due');
    // Issue #905 — what a settlement only lowered is no refund.
    expect(await refundOf('#EEEEEEEE')).toMatch(/Nothing paid out, PLN\s75[.,]88.* less to pay/);
    const part = await refundOf('#FFFFFFFF');
    expect(part).toMatch(/5[.,]00/);
    expect(part).not.toMatch(/7[05][.,]88/);
    expect(document.body.textContent).not.toMatch(/(^|\D)0[.,]00/);
  });
});
