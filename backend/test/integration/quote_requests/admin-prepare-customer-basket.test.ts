import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CUSTOMER_COOKIES, TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { makeOrganization } from '../related_payers/fixtures.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const AGREED_UNIT_PRICE = 15;

/**
 * Issue #170 — the Quote Request screen's order action works for an operator.
 *
 * The admin *Place order* button posted to the storefront's
 * `POST /api/v1/quote-requests/:id/convert-to-order`, which is guarded by
 * `requireCustomer`: an administrator's session answered `401`, which the Admin
 * UI reads as an expired session — the operator was signed out — and had the
 * call been accepted it would have seeded the *caller's* basket and printed a
 * storefront checkout URL nobody in the admin can follow.
 *
 * The admin route prepares the basket of the customer who owns the request, at
 * the agreed prices, through the same rules the customer's own conversion
 * applies; the customer completes the order at checkout.
 */
describe('admin — prepare the customer’s basket from an approved Quote Request (issue #170)', () => {
  let h: BackendServerHandle;

  const submitted = async (): Promise<string> => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: CUSTOMER,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  const approved = async (): Promise<string> => {
    const id = await submitted();
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${id}`,
      cookies: ADMIN,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: AGREED_UNIT_PRICE }] },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    const approve = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${id}/approve`,
      cookies: ADMIN,
      payload: {},
    });
    expect(approve.statusCode, approve.body).toBe(200);
    return id;
  };

  const prepare = (id: string) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${id}/prepare-customer-basket`,
      cookies: ADMIN,
      payload: {},
    });

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('puts the agreed lines into the basket of the customer who owns the request', async () => {
    const id = await approved();

    const res = await prepare(id);

    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: unknown }).data).toMatchObject({
      cartId: expect.any(String),
      customerAccountId: TEST_CUSTOMER_ID,
      itemCount: 1,
    });

    const cart = await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: CUSTOMER });
    expect(cart.statusCode, cart.body).toBe(200);
    const lines = (cart.json() as {
      data: { items: Array<{ productId: string; quantity: number; unitPrice: { amount: number } }> };
    }).data.items;
    expect(lines).toEqual([
      expect.objectContaining({ productId: SEED_PRODUCT_101_ID, quantity: 3, unitPrice: expect.objectContaining({ amount: AGREED_UNIT_PRICE }) }),
    ]);
  });

  it('records who prepared it, for which customer', async () => {
    const id = await approved();
    expect((await prepare(id)).statusCode).toBe(200);

    const rows = await h
      .em()
      .execute<Array<{ action: string; state_after: { customerAccountId?: string; itemCount?: number } }>>(
        `select "action", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.prepare_customer_basket'`,
        [id],
      );
    expect(rows).toHaveLength(1);
    // The basket and its size; the customer is the request's tenant anchor and stays out (D-288, #470).
    expect(rows[0]!.state_after).toMatchObject({ itemCount: 1 });
    expect(rows[0]!.state_after).not.toHaveProperty('customerAccountId');
  });

  it('refuses a request that is not approved, as the customer’s conversion does', async () => {
    const id = await submitted();

    const res = await prepare(id);

    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('RFQ_NOT_QUOTED');
  });

  // `specs/199-quote-request-parties/` T031 (FR-009b fallback B, owner decision 2026-12-02) and
  // the block 2 fix round (items 1, 5, 6, 9): the contact is set through the create, the quote
  // approved by the contact's own acceptance, and the refusal fails closed.
  describe('a contact who is not a member of the branch (199)', () => {
    const tree = { head: '', branch: '', hq: '', member: '' };
    const cookies: string[] = [];
    const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
    const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;

    async function account(organizationId: string, label: string, extra: Record<string, unknown> = {}): Promise<string> {
      const em = h.em();
      const created = em.create(CustomerAccount, {
        organizationId,
        email: `199-basket-${label}-${randomUUID().slice(0, 8)}@prepare-basket.example`,
        passwordHash: 'x',
        firstName: '199',
        lastName: label,
        ...extra,
      });
      await em.persist(created).flush();
      const cookie = `stub-199-basket-${label}-${created.id.slice(0, 8)}`;
      CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId };
      cookies.push(cookie);
      return created.id;
    }
    const cookieOf = (accountId: string) => ({ b2b_session: cookies.find((c) => CUSTOMER_COOKIES[c]!.customerAccountId === accountId)! });

    /** An operator quote of the branch for `contact`, shared; accepted by the contact when `accept`. */
    async function quoteFor(contact: string, accept: boolean): Promise<string> {
      const created = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: ADMIN,
        payload: {
          organizationId: tree.branch,
          customerAccountId: contact,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: AGREED_UNIT_PRICE }],
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const id = (created.json() as { data: { id: string } }).data.id;
      const shared = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${id}/share`, cookies: ADMIN });
      expect(shared.statusCode, shared.body).toBe(200);
      if (accept) {
        const [row] = await sql<{ current_revision_number: number }>(`select "current_revision_number" from "quote_requests" where "id" = ?`, [id]);
        const accepted = await h.app.inject({
          method: 'POST',
          url: `/api/v1/quote-requests/${id}/accept-revision`,
          cookies: cookieOf(contact),
          payload: { expectedRevisionNumber: Number(row!.current_revision_number) },
        });
        expect(accepted.statusCode, accepted.body).toBe(200);
      }
      return id;
    }

    const audits = async (id: string) =>
      (
        await sql<{ n: number }>(
          `select count(*)::int as "n" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.prepare_customer_basket'`,
          [id],
        )
      )[0]!.n;
    const carts = async (accountId: string) =>
      (await sql<{ n: number }>(`select count(*)::int as "n" from "carts" where "customer_account_id" = ?`, [accountId]))[0]!.n;

    beforeAll(async () => {
      tree.head = await makeOrganization(h.em(), '199 basket head office');
      tree.branch = await makeOrganization(h.em(), '199 basket branch');
      await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [tree.head, `/${tree.head}/${tree.branch}/`, tree.branch]);
      tree.hq = await account(tree.head, 'hq', { subtreeRollupEnabled: true });
      tree.member = await account(tree.branch, 'member');
    });

    afterAll(() => {
      for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    });

    it('refuses a head-office contact of an approved quote, preparing nothing', async () => {
      const id = await quoteFor(tree.hq, true);
      const res = await prepare(id);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'head_office_contact_basket' } });
      expect(await audits(id)).toBe(0);
      expect(await carts(tree.hq)).toBe(0);
    });

    it('answers a quote that is not approved by its status first (item 5)', async () => {
      const id = await quoteFor(tree.hq, false);
      const res = await prepare(id);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res).code).toBe('RFQ_NOT_QUOTED');
    });

    it('fails closed for a contact who left the tree after the acceptance (items 1, 6)', async () => {
      const leaver = await account(tree.branch, 'leaver');
      const id = await quoteFor(leaver, true);
      const elsewhere = await makeOrganization(h.em(), '199 basket elsewhere');
      await sql(`update "customer_accounts" set "organization_id" = ?, "organization_role_id" = ? where "id" = ?`, [
        elsewhere,
        await predefinedRoleIdOf(h.em(), elsewhere, 'member'),
        leaver,
      ]);
      const res = await prepare(id);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'head_office_contact_basket' } });
      expect(await audits(id)).toBe(0);
    });
  });
});
