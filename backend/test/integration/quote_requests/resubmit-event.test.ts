import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_REQUEST_WEBHOOK_EVENT_TYPES,
  RFQ_RESUBMITTED_EVENT,
  RfqResubmittedEventV1Schema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };

/**
 * `specs/209-quote-led-crm/` T024a (A-1, FR-010) — *Submit again* announces
 * `rfq.resubmitted.v1` once, after commit, naming the new request and its source; a refused
 * resubmit announces nothing; `rfq.created.v1` is still not sent for it; the event is not
 * offered to webhooks.
 */
describe('rfq.resubmitted.v1', () => {
  let h: BackendServerHandle;

  function listen(name: string) {
    const seen: Array<{ payload: Record<string, unknown>; committed: boolean }> = [];
    const stop = (h.eventBus as unknown as { on(n: string, fn: (p: unknown) => Promise<void>): () => void }).on(name, async (payload) => {
      const id = (payload as { rfqId: string }).rfqId;
      const rows = await h.em().fork().getConnection().execute(`select 1 from "quote_requests" where "id" = ?`, [id]);
      seen.push({ payload: payload as Record<string, unknown>, committed: rows.length === 1 });
    });
    return { seen, stop };
  }

  async function rejectedQuote(): Promise<string> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: CUSTOMER,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, desiredUnitPrice: 12 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const rfq = (created.json() as { data: { id: string; version: number } }).data;
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${rfq.id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${rfq.version}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 11 }] },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${rfq.id}`, cookies: CUSTOMER });
    const rejected = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${rfq.id}/reject-revision`,
      cookies: CUSTOMER,
      payload: { expectedRevisionNumber: (detail.json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber },
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
    return rfq.id;
  }

  const resubmit = (id: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${id}/resubmit`, cookies: CUSTOMER, payload: {} });

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('announces the new request once, after commit, and no rfq.created.v1', async () => {
    const source = await rejectedQuote();
    const resubmitted = listen(RFQ_RESUBMITTED_EVENT);
    const created = listen('rfq.created.v1');
    try {
      const res = await resubmit(source);
      expect(res.statusCode, res.body).toBe(201);
      const id = (res.json() as { data: { id: string } }).data.id;
      expect(resubmitted.seen).toHaveLength(1);
      expect(resubmitted.seen[0]!.committed).toBe(true);
      expect(RfqResubmittedEventV1Schema.parse(resubmitted.seen[0]!.payload)).toMatchObject({
        rfqId: id,
        sourceRfqId: source,
        organizationId: TEST_ORGANIZATION_ID,
      });
      expect(created.seen).toEqual([]);
    } finally {
      resubmitted.stop();
      created.stop();
    }
  });

  it('213 — links the new request to its source, with no choice, visible both ways at once; the source is unchanged', async () => {
    const source = await rejectedQuote();
    const sql = (statement: string, params: unknown[]) => h.em().fork().getConnection().execute(statement, params);
    const before = await sql(`select * from "quote_requests" where "id" = ?`, [source]);
    const notificationsOf = (id: string, change?: string) =>
      sql(
        `select "change", "recipient_kind", "recipient_id", "channel" from "quote_request_notifications"
          where "quote_request_id" = ? and (?::text is null or "change" = ?) order by 1, 2, 3, 4`,
        [id, change ?? null, change ?? null],
      );
    const sourceNotifications = await sql(`select * from "quote_request_notifications" where "quote_request_id" = ? order by "id"`, [source]);
    const res = await resubmit(source);
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    expect(await sql(`select "base_quote_request_id", "base_quote_on_share" from "quote_requests" where "id" = ?`, [id])).toEqual([
      { base_quote_request_id: source, base_quote_on_share: null },
    ]);
    expect(await sql(`select * from "quote_requests" where "id" = ?`, [source])).toEqual(before);
    // Notifications unchanged: none about the source, and the new request tells exactly whom the
    // source's own submission told, on the same channels — the link adds no recipient and no record.
    expect(await sql(`select * from "quote_request_notifications" where "quote_request_id" = ? order by "id"`, [source])).toEqual(
      sourceNotifications,
    );
    const told = await notificationsOf(id);
    expect(told.length).toBeGreaterThan(0);
    expect(told).toEqual(
      ((await notificationsOf(source, 'submitted')) as Array<Record<string, unknown>>).map((row) => ({ ...row, change: 'resubmitted' })),
    );
    const onNew = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: CUSTOMER });
    expect((onNew.json() as { data: { baseQuote: { id: string } | null } }).data.baseQuote?.id).toBe(source);
    const onSource = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${source}`, cookies: CUSTOMER });
    expect((onSource.json() as { data: { derivedQuotes: Array<{ id: string }> } }).data.derivedQuotes.map((quote) => quote.id)).toContain(id);
    const admin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${source}`, cookies: { b2b_session: 'stub-admin-session' } });
    expect((admin.json() as { data: { derivedQuotes: Array<{ id: string }> } }).data.derivedQuotes.map((quote) => quote.id)).toContain(id);
  });

  it('a refused resubmit announces nothing', async () => {
    const { seen, stop } = listen(RFQ_RESUBMITTED_EVENT);
    try {
      // A request the customer does not have.
      const res = await resubmit('00000000-0000-4000-8000-00000000dead');
      expect(res.statusCode).toBe(404);
      expect(seen).toEqual([]);
    } finally {
      stop();
    }
  });

  it('is not offered to webhooks', () => {
    expect(QUOTE_REQUEST_WEBHOOK_EVENT_TYPES as readonly string[]).not.toContain(RFQ_RESUBMITTED_EVENT);
  });
});
