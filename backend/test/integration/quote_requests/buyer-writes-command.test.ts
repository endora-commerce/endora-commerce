import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2474 — the buyer's draft edit, their answer to an offer and their
 * conversion, and the operator's *Prepare customer basket*, are Commands: each
 * write records exactly one audit entry, through the Command Bus, about the
 * quote, with the state it recorded before.
 *
 * The actor is the bus's, from the request. A customer's entry names the
 * customer and leaves the address and user agent empty
 * (`specs/conventions/audit-state.md` §7) — as these entries always did, so
 * those cases are regression guards. The operator's entry names the operator
 * and now carries the request's address and user agent, which the hand-written
 * entry left empty.
 */
describe('Quote Request buyer and basket writes run as Commands, against Postgres (#2474)', () => {
  let h: BackendServerHandle;

  const CUSTOMER = { b2b_session: 'stub-customer-session' };
  const ADMIN = { b2b_session: 'stub-admin-session' };
  const USER_AGENT = 'quote-requests-2474-probe';

  interface Rfq {
    id: string;
    version: number;
    currentRevisionNumber: number;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function raised(): Promise<Rfq> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: CUSTOMER,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: Rfq }).data;
  }

  /** A raised request the operator has priced: an offer awaiting the buyer's answer. */
  async function offered(): Promise<Rfq> {
    const rfq = await raised();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${rfq.id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${rfq.version}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 15 }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Rfq }).data;
  }

  async function accepted(): Promise<Rfq> {
    const rfq = await offered();
    const res = await answer(rfq, 'accept');
    expect(res.statusCode, res.body).toBe(200);
    return rfq;
  }

  function answer(rfq: Rfq, decision: 'accept' | 'reject') {
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${rfq.id}/${decision}-revision`,
      cookies: CUSTOMER,
      headers: { 'user-agent': USER_AGENT },
      payload: decision === 'accept' ? { expectedRevisionNumber: rfq.currentRevisionNumber } : { expectedRevisionNumber: rfq.currentRevisionNumber, reason: 'S2474-REASON' },
    });
  }

  async function entries(objectId: string, action: string): Promise<AuditLogEntry[]> {
    const em = h.em();
    em.clear();
    return em.find(AuditLogEntry, { objectType: 'quote_request', objectId, action }, { orderBy: { actedAt: 'asc' } });
  }

  function expectCustomerEntry(entry: AuditLogEntry | undefined): void {
    expect(entry).toBeDefined();
    expect(entry!.actorCustomerAccountId ?? null).toBe(TEST_CUSTOMER_ID);
    expect(entry!.actorAdminUserId ?? null).toBeNull();
    expect(entry!.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(entry!.ipAddress ?? null).toBeNull();
    expect(entry!.userAgent ?? null).toBeNull();
    expect(entry!.requestId ?? null).not.toBeNull();
    expect(entry!.stateBefore ?? null).toBeNull();
  }

  it('a draft edit records one quote_request.patch_draft entry, naming the customer', async () => {
    const rfq = await raised();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/quote-requests/${rfq.id}`,
      cookies: CUSTOMER,
      headers: { 'if-match': `"${rfq.version}"`, 'user-agent': USER_AGENT },
      payload: { headerNote: 'S2474-NOTE', items: [{ productId: SEED_PRODUCT_101_ID, quantity: 4 }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: Rfq }).data.currentRevisionNumber).toBe(rfq.currentRevisionNumber + 1);

    const rows = await entries(rfq.id, 'quote_request.patch_draft');
    expect(rows).toHaveLength(1);
    expectCustomerEntry(rows[0]);
    expect(rows[0]!.stateAfter).toEqual({ currentRevisionNumber: rfq.currentRevisionNumber + 1 });
  });

  it('a refused draft edit records nothing', async () => {
    const rfq = await raised();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/quote-requests/${rfq.id}`,
      cookies: CUSTOMER,
      headers: { 'if-match': `"${rfq.version + 7}"` },
      payload: { headerNote: 'stale' },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(await entries(rfq.id, 'quote_request.patch_draft')).toEqual([]);
  });

  it.each([
    ['accept', 'Approved'],
    ['reject', 'Canceled'],
  ] as const)('an answer to an offer (%s) records one quote_request.respond_to_revision entry', async (decision, status) => {
    const rfq = await offered();
    const res = await answer(rfq, decision);
    expect(res.statusCode, res.body).toBe(200);

    const rows = await entries(rfq.id, 'quote_request.respond_to_revision');
    expect(rows).toHaveLength(1);
    expectCustomerEntry(rows[0]);
    expect(rows[0]!.stateAfter).toEqual({ decision, status, revisionNumber: rfq.currentRevisionNumber });
  });

  it('a conversion records one quote_request.convert_to_order entry, naming the customer and the basket', async () => {
    const rfq = await accepted();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${rfq.id}/convert-to-order`,
      cookies: CUSTOMER,
      headers: { 'user-agent': USER_AGENT },
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    const { cartId } = (res.json() as { data: { cartId: string } }).data;

    const rows = await entries(rfq.id, 'quote_request.convert_to_order');
    expect(rows).toHaveLength(1);
    expectCustomerEntry(rows[0]);
    expect(rows[0]!.stateAfter).toEqual({ cartId, itemCount: 1, quoteLineCount: 1, consolidateLines: false });
  });

  it('Prepare customer basket records one entry naming the operator, with the request’s address and user agent', async () => {
    const rfq = await accepted();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${rfq.id}/prepare-customer-basket`,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT },
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    const { cartId } = (res.json() as { data: { cartId: string } }).data;

    const rows = await entries(rfq.id, 'quote_request.prepare_customer_basket');
    expect(rows).toHaveLength(1);
    const entry = rows[0]!;
    expect(entry.actorAdminUserId ?? null).toBe(TEST_ADMIN_ID);
    expect(entry.actorCustomerAccountId ?? null).toBeNull();
    expect(entry.userAgent ?? null).toBe(USER_AGENT);
    expect(entry.ipAddress ?? null).not.toBeNull();
    expect(entry.stateBefore ?? null).toBeNull();
    expect(entry.stateAfter).toEqual({ cartId, itemCount: 1, quoteLineCount: 1, consolidateLines: false });
  });
});
