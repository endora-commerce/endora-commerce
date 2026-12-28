import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminQuoteRequestListResponseSchema,
  quoteRequestHistorySchema,
  quoteRequestSchema,
  quoteRequestSummarySchema,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';

const CUSTOMER = { cookies: { b2b_session: 'stub-customer-session' } };
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

/**
 * The quote-request read routes answer what `@endora-commerce/contracts`
 * publishes, and nothing beside it (Constitution II, issue #128).
 *
 * The buyer's create and detail replies are already parsed strictly by
 * `customer-routes.test.ts`, and the admin edit reply by `line-groups.test.ts`.
 * What was parsed by nothing is the two **lists** and the **admin detail** —
 * the replies the admin screens and the storefront account page read first —
 * so each is parsed here with a strict copy of its published schema: a
 * declared field answered with a type the schema refuses, a required field not
 * answered, and a key no schema declares all red this file.
 */
describe('quote-request responses parse with the published schemas', () => {
  let h: BackendServerHandle;
  let rfqId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      ...CUSTOMER,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 5 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    rfqId = (res.json() as { data: { id: string } }).data.id;
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function data(url: string, actor: typeof CUSTOMER): Promise<unknown> {
    const res = await h.app.inject({ method: 'GET', url, ...actor });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: unknown }).data;
  }

  it('GET /api/v1/quote-requests — every row of the buyer list', async () => {
    const rows = (await data('/api/v1/quote-requests', CUSTOMER)) as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toContain(rfqId);
    const strictRow = deepStrict(quoteRequestSummarySchema);
    expect(rows.flatMap((row) => disagreements(strictRow, row))).toEqual([]);
  });

  it('GET /api/v1/admin/quote-requests — every row of the admin list, and its envelope', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/quote-requests?pageSize=200', ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { data: Array<{ id: string }> };
    expect(body.data.map((r) => r.id)).toContain(rfqId);
    // Issue #317 — the envelope as published, rows and pagination alike.
    expect(disagreements(deepStrict(adminQuoteRequestListResponseSchema), body)).toEqual([]);
  });

  it('GET /api/v1/admin/quote-requests/:id — the admin detail', async () => {
    const detail = await data(`/api/v1/admin/quote-requests/${rfqId}`, ADMIN);
    expect(disagreements(deepStrict(quoteRequestSchema), detail)).toEqual([]);
  });

  // `specs/192-quote-request-draft-share/` (contracts/admin-api.md §7, §8) —
  // the four sharing keys are the admin replies' alone, as `createdByAdminUserId`.
  const SHARING_KEYS = ['sharedWithCustomer', 'sharedAt', 'sharedByAdminUserId', 'shareValidityDays'];

  it('the admin detail and list row carry the sharing keys; no customer reply carries any', async () => {
    const admin = (await data(`/api/v1/admin/quote-requests/${rfqId}`, ADMIN)) as Record<string, unknown>;
    expect(admin).toMatchObject({ sharedWithCustomer: true, sharedAt: null, sharedByAdminUserId: null, shareValidityDays: null });

    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/quote-requests?pageSize=200', ...ADMIN });
    const row = (res.json() as { data: Array<Record<string, unknown>> }).data.find((r) => r['id'] === rfqId)!;
    expect(row['sharedWithCustomer']).toBe(true);

    const detail = (await data(`/api/v1/quote-requests/${rfqId}`, CUSTOMER)) as Record<string, unknown>;
    const rows = (await data('/api/v1/quote-requests', CUSTOMER)) as Array<Record<string, unknown>>;
    for (const key of SHARING_KEYS) {
      expect(detail, key).not.toHaveProperty(key);
      for (const listed of rows) expect(listed, key).not.toHaveProperty(key);
    }
  });

  // `specs/219-quote-base-document/` T011 (admin-api.md §5, customer-api.md §1).
  const ADMIN_CHAIN_KEYS = ['baseQuoteOutOfReach', 'derivedQuotesOutOfReach', 'baseQuoteOnShare', 'supersededAt'];

  it('219 — both details name the chain; the flags, the choice and the closing moment are the admin reply’s alone', async () => {
    // A second request, linked to the first as Submit again links it; rows written directly.
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      ...CUSTOMER,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const derivedId = (res.json() as { data: { id: string } }).data.id;
    const sql = (statement: string, params: unknown[]) => h.em().fork().getConnection().execute(statement, params);
    await sql(`update "quote_requests" set "base_quote_request_id" = ? where "id" = ?`, [rfqId, derivedId]);
    const [base] = (await sql(`select "business_id" from "quote_requests" where "id" = ?`, [rfqId])) as Array<{ business_id: string }>;
    const [derived] = (await sql(`select "business_id" from "quote_requests" where "id" = ?`, [derivedId])) as Array<{
      business_id: string;
    }>;

    const adminBase = (await data(`/api/v1/admin/quote-requests/${rfqId}`, ADMIN)) as Record<string, unknown>;
    expect(disagreements(deepStrict(quoteRequestSchema), adminBase)).toEqual([]);
    expect(adminBase).toMatchObject({
      baseQuote: null,
      baseQuoteOutOfReach: false,
      derivedQuotes: [{ id: derivedId, businessId: derived!.business_id, status: 'Pending' }],
      derivedQuotesOutOfReach: false,
      baseQuoteOnShare: null,
      supersededAt: null,
    });
    const adminDerived = (await data(`/api/v1/admin/quote-requests/${derivedId}`, ADMIN)) as Record<string, unknown>;
    expect(adminDerived['baseQuote']).toEqual({ id: rfqId, businessId: base!.business_id, status: 'Pending' });

    const customerBase = (await data(`/api/v1/quote-requests/${rfqId}`, CUSTOMER)) as Record<string, unknown>;
    const customerDerived = (await data(`/api/v1/quote-requests/${derivedId}`, CUSTOMER)) as Record<string, unknown>;
    expect(customerBase['derivedQuotes']).toEqual([{ id: derivedId, businessId: derived!.business_id, status: 'Pending' }]);
    expect(customerDerived['baseQuote']).toEqual({ id: rfqId, businessId: base!.business_id, status: 'Pending' });
    for (const reply of [customerBase, customerDerived]) {
      expect(disagreements(deepStrict(quoteRequestSchema), reply)).toEqual([]);
      for (const key of ADMIN_CHAIN_KEYS) expect(reply, key).not.toHaveProperty(key);
    }
  });

  it('GET /api/v1/admin/quote-requests/:id/history — the readable history', async () => {
    const history = await data(`/api/v1/admin/quote-requests/${rfqId}/history`, ADMIN);
    expect(disagreements(deepStrict(quoteRequestHistorySchema), history)).toEqual([]);
  });
});
