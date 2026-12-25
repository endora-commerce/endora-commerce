import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { Organization, Tax } from '../../helpers/package-entities.js';
import {
  acceptedQuoteRequest,
  checkOutBasket,
  convertQuoteRequestToCart,
  whenOrderCreatedSettled,
} from '../../helpers/quote-conversion.js';

/**
 * Issue #3166 — a quote stores no VAT rate. One that became an order shows the
 * VAT its order was placed with, whatever the buyer's VAT status is now, in the
 * buyer's and the administrator's detail and list. An open quote shows the
 * present rate.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };

interface Rates {
  id: string;
  taxRate: number;
  taxRateStatus?: string;
  items?: Array<{ taxRate: number }>;
}

describe('Quote Requests — the VAT of a quote that became an order (issue #3166)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    em.create(Tax, { code: 'ordered-quote-vat', name: 'VAT 23%', rate: '0.2300', isDefault: true });
    await em.flush();
  }, 120_000);

  afterAll(async () => {
    await h.em().nativeDelete(Tax, { code: 'ordered-quote-vat' });
    await teardownBackendServer(h);
  });

  async function setVatStatus(quoteId: string, vatStatus: string): Promise<void> {
    const rows = await h.em().getConnection().execute<Array<{ organization_id: string }>>(
      'select organization_id from quote_requests where id = ?',
      [quoteId],
    );
    await h.em().nativeUpdate(Organization, { id: rows[0]!.organization_id }, { vatStatus: vatStatus as never });
  }

  async function read<T>(url: string, cookies: Record<string, string>): Promise<T> {
    const res = await h.app.inject({ method: 'GET', url, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: T }).data;
  }

  /** The quote as the buyer's and the administrator's detail and list answer it. */
  async function everywhere(id: string): Promise<Rates[]> {
    const lists = await Promise.all([
      read<Rates[]>('/api/v1/quote-requests', CUSTOMER),
      read<Rates[]>('/api/v1/admin/quote-requests?scope=all&pageSize=100', ADMIN),
    ]);
    return [
      await read<Rates>(`/api/v1/quote-requests/${id}`, CUSTOMER),
      await read<Rates>(`/api/v1/admin/quote-requests/${id}`, ADMIN),
      ...lists.map((list) => list.find((row) => row.id === id)!),
    ];
  }

  async function order(quoteId: string): Promise<string> {
    await convertQuoteRequestToCart(h, quoteId);
    const placed = await whenOrderCreatedSettled(h, () => checkOutBasket(h));
    return placed.id;
  }

  it('keeps the rate of the order when the buyer’s VAT status changes, in both directions', async () => {
    const taxed = await acceptedQuoteRequest(h);
    await setVatStatus(taxed.id, 'vat_payer');
    await order(taxed.id);

    await setVatStatus(taxed.id, 'vat_exempt');
    const exempt = await acceptedQuoteRequest(h);
    await order(exempt.id);
    const open = await acceptedQuoteRequest(h);

    for (const row of await everywhere(taxed.id)) {
      expect(row).toMatchObject({ taxRate: 0.23, taxRateStatus: 'single' });
      for (const item of row.items ?? []) expect(item.taxRate).toBe(0.23);
    }
    for (const row of await everywhere(open.id)) expect(row).toMatchObject({ taxRate: 0, taxRateStatus: 'single' });

    await setVatStatus(taxed.id, 'vat_payer');
    for (const row of await everywhere(exempt.id)) {
      expect(row).toMatchObject({ taxRate: 0, taxRateStatus: 'single' });
      for (const item of row.items ?? []) expect(item.taxRate).toBe(0);
    }
    for (const row of await everywhere(open.id)) expect(row).toMatchObject({ taxRate: 0.23, taxRateStatus: 'single' });
  });

  // `orders` is not deactivatable, so the platform axis is the only one it can be off on.
  it('reads the ordered quote with its VAT not known while `orders` is off, and its rate once it is back', async () => {
    const quote = await acceptedQuoteRequest(h);
    await setVatStatus(quote.id, 'vat_payer');
    await order(quote.id);
    const pdf = () => h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${quote.id}/pdf`, cookies: ADMIN });
    await withModuleOff('orders', 'platform-unavailable', async () => {
      for (const row of await everywhere(quote.id)) expect(row).toMatchObject({ taxRate: 0, taxRateStatus: 'unknown' });
      const document = await pdf();
      expect(document.statusCode, document.body.slice(0, 300)).toBe(200);
    });
    for (const row of await everywhere(quote.id)) expect(row).toMatchObject({ taxRate: 0.23, taxRateStatus: 'single' });
  });

  it('says the rate is not known, and names none, when the order’s lines cannot be read', async () => {
    const quote = await acceptedQuoteRequest(h);
    await setVatStatus(quote.id, 'vat_payer');
    await order(quote.id);
    await h
      .em()
      .getConnection()
      .execute('update quote_requests set converted_order_id = ? where id = ?', ['00000000-0000-4000-8000-000000316601', quote.id]);
    for (const row of await everywhere(quote.id)) expect(row).toMatchObject({ taxRate: 0, taxRateStatus: 'unknown' });
  });
});
