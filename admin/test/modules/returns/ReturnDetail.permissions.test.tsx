import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { CASE_180 } from './return-detail-fixture';

/**
 * Issue #3338 — the case page offers what the case's status and the operator's
 * role allow: *Authorize* and *Reject* follow the configured graph as *Move to …*
 * does, no write is offered without `returns:write`, and the order and the
 * corrective invoice are links only for an operator who may open them.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { previewAnswer } = await import('./return-detail-fixture');
  // The form asks for its sum (issue #3859); nothing else is sent here.
  api.post.mockImplementation((_path: string, body: unknown) => Promise.resolve({ data: previewAnswer(body) }));
  return { ...actual, apiClient: api };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const TRANSITIONS = [
  { fromStatusCode: 'new', toStatusCode: 'authorized' },
  { fromStatusCode: 'new', toStatusCode: 'rejected' },
  { fromStatusCode: 'received', toStatusCode: 'rejected' },
  { fromStatusCode: 'resolved', toStatusCode: 'closed' },
];

const INVOICE_ID = '00000000-0000-4000-8000-0000000000c1';

let rc: Record<string, unknown>;
let transitions: typeof TRANSITIONS;

const BUNDLE = {
  ...passthroughBundle('core', [
    'returns.detail.settlement.settle',
    'returns.detail.correctiveInvoice.issued',
    'returns.detail.correctiveInvoice.open',
  ]),
  returns: {
    'detail.moveTo': 'Move to {status}',
    ...passthroughBundle('returns', [
      'detail.items',
      'detail.authorize',
      'detail.noActions',
      'detail.orderUnnamed',
      'reject.action',
      'shipments.recordInbound',
      'shipments.markReceived',
      'comments.newComment',
      'comments.add',
      'consent.none',
      'consent.record',
    ]).returns,
  },
};

const PREFILL = {
  returnCaseId: 'r1',
  currency: 'PLN',
  items: [],
  resolutionOptions: ['refund'],
  consentRequiredFor: [],
  defaultRefundPaymentMethodId: null,
};

beforeEach(() => {
  api.get.mockReset();
  transitions = TRANSITIONS;
  rc = { ...CASE_180, kind: 'return' };
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: rc });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions } });
    if (path === '/api/v1/admin/returns/r1/settlement') return Promise.resolve({ data: PREFILL });
    if (path === '/api/v1/admin/returns/r1/shipments') {
      return Promise.resolve({ data: [{ id: 's1', direction: 'inbound', status: 'pending', externalReference: null }] });
    }
    return Promise.resolve({ data: [] });
  });
});

async function show(permissions: readonly string[], present: readonly string[] = ['returns', 'orders', 'invoices']): Promise<void> {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present }) },
    ),
    BUNDLE,
  );
  await screen.findByText('detail.items');
}

const WRITER = ['returns:read', 'returns:write'];
const READER = ['returns:read'];
const button = (name: string): HTMLElement | null => screen.queryByRole('button', { name });
const requested = (): string[] => api.get.mock.calls.map(([path]) => String(path));

describe('ReturnDetail — the actions follow the status graph (#3338)', () => {
  it('offers Authorize and Reject where the graph allows them', async () => {
    await show(WRITER);
    expect(button('detail.authorize')).toBeInTheDocument();
    expect(button('reject.action')).toBeInTheDocument();
  });

  it('does not offer Reject on a settled case', async () => {
    rc = { ...rc, statusCode: 'resolved', resolutionType: 'refund' };
    await show(WRITER);
    expect(button('reject.action')).not.toBeInTheDocument();
    expect(screen.queryByText('detail.noActions')).not.toBeInTheDocument();
  });

  it('does not offer Authorize where the configured graph has no such move', async () => {
    transitions = [{ fromStatusCode: 'new', toStatusCode: 'rejected' }];
    await show(WRITER);
    expect(button('detail.authorize')).not.toBeInTheDocument();
    expect(button('reject.action')).toBeInTheDocument();
  });

  it('says so when a status allows nothing', async () => {
    rc = { ...rc, statusCode: 'closed' };
    await show(WRITER);
    expect(screen.getByText('detail.noActions')).toBeInTheDocument();
  });
});

describe('ReturnDetail — one button per outcome', () => {
  const move = (status: string): HTMLElement | null => button(`Move to ${status}`);

  it.each(['new', 'received'])('rejects a case in %s with Reject only, which asks for the reason', async (statusCode) => {
    rc = { ...rc, statusCode };
    await show(WRITER);
    expect(button('reject.action')).toBeInTheDocument();
    expect(move('rejected')).not.toBeInTheDocument();
  });

  it('resolves a received case by settling it only', async () => {
    rc = { ...rc, statusCode: 'received' };
    transitions = [
      { fromStatusCode: 'received', toStatusCode: 'resolved' },
      { fromStatusCode: 'received', toStatusCode: 'inspected' },
    ];
    await show(WRITER);
    expect(await screen.findByRole('button', { name: 'returns.detail.settlement.settle' })).toBeInTheDocument();
    expect(move('resolved')).not.toBeInTheDocument();
    expect(move('inspected')).toBeInTheDocument();
  });

  it('keeps the move to resolved where the page offers no settlement', async () => {
    rc = { ...rc, statusCode: 'inspected' };
    transitions = [{ fromStatusCode: 'inspected', toStatusCode: 'resolved' }];
    await show(WRITER);
    expect(button('returns.detail.settlement.settle')).not.toBeInTheDocument();
    expect(move('resolved')).toBeInTheDocument();
  });
});

describe('ReturnDetail — without returns:write the case is read-only (#3338)', () => {
  it('offers no action, shipment or comment', async () => {
    await show(READER);
    expect(document.querySelector('[data-actions-card]')).toBeNull();
    for (const name of ['detail.authorize', 'reject.action', 'shipments.recordInbound', 'shipments.markReceived', 'comments.add']) {
      expect(button(name)).not.toBeInTheDocument();
    }
    expect(screen.queryByLabelText('comments.newComment')).not.toBeInTheDocument();
  });

  it('offers the same case’s shipments and comments to a holder of returns:write', async () => {
    await show(WRITER);
    for (const name of ['shipments.recordInbound', 'shipments.markReceived', 'comments.add']) {
      expect(button(name)).toBeInTheDocument();
    }
  });

  it('shows the settlement form to a writer only, and reads nothing for it otherwise', async () => {
    rc = { ...rc, statusCode: 'received' };
    await show(READER);
    expect(button('returns.detail.settlement.settle')).not.toBeInTheDocument();
    expect(requested()).not.toContain('/api/v1/admin/returns/r1/settlement');
    expect(requested().some((path) => path.includes('payment-methods'))).toBe(false);
  });

  it('shows the settlement form to a writer', async () => {
    rc = { ...rc, statusCode: 'received' };
    await show(WRITER);
    expect(await screen.findByRole('button', { name: 'returns.detail.settlement.settle' })).toBeInTheDocument();
  });

  it('keeps a consumer’s consent readable and offers no change of it', async () => {
    rc = { ...rc, consumerWithdrawal: true };
    await show(READER);
    expect(screen.getByText('consent.none')).toBeInTheDocument();
    expect(button('consent.record')).not.toBeInTheDocument();
  });
});

describe('ReturnDetail — links only to what the operator may open (#3338)', () => {
  it('links the order for a reader of orders', async () => {
    await show([...READER, 'orders:read']);
    expect(document.querySelector(`a[href="/orders/${CASE_180.orderId}"]`)).not.toBeNull();
  });

  it('neither links nor reads the order without orders:read', async () => {
    await show(READER);
    expect(document.querySelector('a[href^="/orders/"]')).toBeNull();
    expect(requested().some((path) => path.includes('/admin/orders/'))).toBe(false);
  });

  it.each([
    ['for a reader of invoices', [...READER, 'invoices:read'], ['returns', 'orders', 'invoices'], true],
    ['not without invoices:read', READER, ['returns', 'orders', 'invoices'], false],
    ['not while the invoices module is off', [...READER, 'invoices:read'], ['returns', 'orders'], false],
  ] as const)('links the corrective invoice %s', async (_case, permissions, present, linked) => {
    rc = { ...rc, statusCode: 'resolved', correctiveInvoice: { outcome: 'issued', invoiceId: INVOICE_ID } };
    await show(permissions, present);
    await waitFor(() => expect(screen.getByText('returns.detail.correctiveInvoice.issued')).toBeInTheDocument());
    expect(document.querySelector(`a[href="/invoices/${INVOICE_ID}"]`) !== null).toBe(linked);
  });
});
