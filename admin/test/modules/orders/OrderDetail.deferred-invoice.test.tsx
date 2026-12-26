import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #2903 — the order page says that its automatic VAT invoice waits, and for which return. */
const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...args: unknown[]) => getSpy(...args) } };
});

const { DeferredInvoiceNotice } = await import('../../../../packages/modules/orders/src/admin/components/DeferredInvoiceNotice');

const BUNDLE = passthroughBundle('orders', ['deferredInvoice.waits', 'deferredInvoice.waitsUnnamed', 'deferredInvoice.openReturn', 'deferredInvoice.refused.INVOICE_SELLER_DATA_MISSING', 'deferredInvoice.refused.other']);
const WAITING = { returnCaseId: 'case-7', returnReference: 'RMA-7', refusalCode: null, since: '2026-12-26T08:00:00.000Z' };

function renderNotice(opts: { awaitingInvoice?: boolean; permissions?: string[]; present?: string[] } = {}): void {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <DeferredInvoiceNotice orderId="o1" awaitingInvoice={opts.awaitingInvoice ?? true} />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: opts.permissions ?? ['*'] }),
        presence: modulePresence({ present: opts.present ?? ['orders', 'invoices', 'returns'] }),
      },
    ),
    BUNDLE,
  );
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: WAITING });
});

describe('OrderDetail — the automatic invoice waits for a return (#2903)', () => {
  it('names the return and links to it', async () => {
    renderNotice();
    expect(await screen.findByText(/deferredInvoice\.waits/)).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/returns/case-7');
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/orders/o1/deferred-invoice');
  });

  it('links to no return the reader may not open, or that is not known', async () => {
    renderNotice({ permissions: ['invoices:read'] });
    expect(await screen.findByText(/deferredInvoice\.waits/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('says so when the return is not known', async () => {
    getSpy.mockResolvedValue({ data: { ...WAITING, returnCaseId: null, returnReference: null } });
    renderNotice();
    expect(await screen.findByText(/deferredInvoice\.waitsUnnamed/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    ['INVOICE_SELLER_DATA_MISSING', 'deferredInvoice.refused.INVOICE_SELLER_DATA_MISSING'],
    ['MODULE_DISABLED', 'deferredInvoice.refused.other'],
  ])('says why it was not issued once no return is in the way: %s', async (refusalCode, key) => {
    getSpy.mockResolvedValue({ data: { ...WAITING, returnCaseId: null, returnReference: null, refusalCode } });
    renderNotice();
    expect(await screen.findByText(new RegExp(key.replaceAll('.', '\\.')))).toBeInTheDocument();
    expect(screen.queryByText(/deferredInvoice\.waits/)).toBeNull();
  });

  it('goes once the invoice is issued on the page', async () => {
    function Page() {
      const [awaiting, setAwaiting] = useState(true);
      return (
        <MemoryRouter>
          <button onClick={() => setAwaiting(false)}>issue</button>
          <DeferredInvoiceNotice orderId="o1" awaitingInvoice={awaiting} />
        </MemoryRouter>
      );
    }
    renderWithI18n(
      withSession(<Page />, { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['orders', 'invoices', 'returns'] }) }),
      BUNDLE,
    );
    expect(await screen.findByText(/deferredInvoice\.waits/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'issue' }));
    expect(screen.queryByText(/deferredInvoice/)).toBeNull();
  });

  it('shows nothing when no invoice waits', async () => {
    getSpy.mockResolvedValue({ data: null });
    renderNotice();
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    expect(screen.queryByText(/deferredInvoice/)).toBeNull();
  });

  it.each([
    ['the order has its invoice', { awaitingInvoice: false }],
    ['invoices are off', { present: ['orders', 'returns'] }],
    ['the reader may not read invoices', { permissions: ['orders:read'] }],
  ])('asks nothing when %s', (_label, opts) => {
    renderNotice(opts);
    expect(getSpy).not.toHaveBeenCalled();
  });
});
