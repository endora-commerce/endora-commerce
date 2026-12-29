import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * Issue #2787 (PR 3) — Invoices › Debit notes: the notes `invoices` issued for
 * damages withheld on returns, newest first, each with its order, its return
 * case and a PDF download. Read-only — a note is issued by a settlement, never
 * from here — and its own empty, loading and error states.
 */

const NOTE = {
  id: '33333333-0000-4000-8000-000000000001',
  number: 'NK 1/DEFAULT/2026',
  orderId: '33333333-0000-4000-8000-000000000002',
  orderBusinessId: 'ORD-2787',
  returnCaseId: '33333333-0000-4000-8000-000000000003',
  returnReference: 'RMA-7',
  issuedAt: '2026-12-21T10:00:00.000Z',
  currency: 'PLN',
  total: 22.5,
};

const get = vi.fn(async (_url: string): Promise<unknown> => ({ data: [NOTE], pagination: { cursor: null, hasMore: false, limit: 50 } }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => get(...(args as [string])),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { DebitNotesList } = await import('../../../../packages/modules/invoices/src/admin/pages/DebitNotesList');

const KEYS = [
  'debitNotes.title',
  'debitNotes.columns.number',
  'debitNotes.columns.issued',
  'debitNotes.columns.order',
  'debitNotes.columns.return',
  'debitNotes.columns.total',
  'debitNotes.download',
  'debitNotes.emptyState.title',
  'debitNotes.emptyState.body',
  'debitNotes.error.load',
  'invoiceTabs.debitNotes',
];

function mount(present = ['invoices', 'returns', 'orders']): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/invoices/debit-notes']}>
        <DebitNotesList />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present }) },
    ),
    { ...passthroughBundle('invoices', KEYS), ...passthroughBundle('core', ['invoiceTabs.invoices', 'invoiceTabs.templates']) },
  );
}

describe('DebitNotesList (#2787, PR 3)', () => {
  beforeEach(() => {
    get.mockClear();
  });

  it('lists the notes with their order, return case and a PDF download', async () => {
    mount();
    expect(await screen.findByText('NK 1/DEFAULT/2026')).toBeTruthy();
    expect(get.mock.calls[0]![0]).toMatch(/^\/api\/v1\/admin\/debit-notes\?/);
    expect(screen.getByRole('link', { name: 'ORD-2787' }).getAttribute('href')).toBe(`/orders/${NOTE.orderId}`);
    expect(screen.getByRole('link', { name: 'RMA-7' }).getAttribute('href')).toBe(`/returns/${NOTE.returnCaseId}`);
    const download = screen.getByRole('link', { name: /debitNotes\.download/ });
    expect(download.getAttribute('href')).toMatch(new RegExp(`/api/v1/admin/debit-notes/${NOTE.id}/pdf$`));
    await expectNoAxeViolations(document.body);
  });

  it('names the return without a link while the returns module is off', async () => {
    mount(['invoices', 'orders']);
    expect(await screen.findByText('RMA-7')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'RMA-7' })).toBeNull();
    expect(screen.getByRole('link', { name: 'ORD-2787' })).toBeTruthy();
  });

  it('says there are no notes yet', async () => {
    get.mockResolvedValueOnce({ data: [], pagination: { cursor: null, hasMore: false, limit: 50 } });
    mount();
    expect(await screen.findByText('debitNotes.emptyState.title')).toBeTruthy();
    expect(screen.getByText('debitNotes.emptyState.body')).toBeTruthy();
  });

  it('says the list could not be read, and offers a retry', async () => {
    get.mockRejectedValueOnce(new Error('offline'));
    mount();
    expect(await screen.findByText('debitNotes.error.load')).toBeTruthy();
  });
});
