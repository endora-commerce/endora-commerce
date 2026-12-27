import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { seedCartOrganization, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
// The process's frozen set, at the platform's build output as the server loads it.
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';

/**
 * Issue #3097 — a storefront page asks for the basket several times at once
 * (the header's count and the page itself). For a buyer who has no basket yet
 * every one of those reads used to open one, and all but the first failed on
 * the unique index with 409. They must all answer the one basket.
 */

const RETAIL = { 'x-sales-channel': 'pl_retail' };
const ROUNDS = 5;
const PARALLEL = 6;

interface CartRead {
  id: string;
  itemCount: number;
  items: Array<{ productId: string; quantity: number }>;
}

describe('the first reads of a basket, at once (issue #3097)', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;

  beforeAll(async () => {
    h = await setupBackendServer();
    org = await seedCartOrganization(h, {
      label: 'Issue 3097 first reads',
      approvalRequired: true,
      members: { BUYER: 'member', REJECTED: 'member', ADMIN: 'administrator' },
    });
  }, 60_000);

  afterAll(async () => {
    org?.release();
    await teardownBackendServer(h);
  });

  async function sql<T>(statement: string, params: unknown[]): Promise<T[]> {
    return (await h.em().getConnection().execute(statement, params)) as T[];
  }

  function call(cookies: Record<string, string>, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies,
      headers: { ...RETAIL, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  const as = (key: string) => ({ b2b_session: org.actors[key]!.cookie });

  /** `PARALLEL` first reads at once; answers the one basket id they all name. */
  async function readAtOnce(cookies: Record<string, string>): Promise<string> {
    const answers = await Promise.all(
      Array.from({ length: PARALLEL }, () => call(cookies, 'GET', '/api/v1/cart')),
    );
    expect(answers.map((res) => res.statusCode)).toEqual(Array.from({ length: PARALLEL }, () => 200));
    const ids = new Set(answers.map((res) => (res.json() as { data: CartRead }).data.id));
    expect(ids.size).toBe(1);
    return [...ids][0]!;
  }

  it('an anonymous token without a basket gets one, and every read answers it', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const token = `${randomUUID()}${randomUUID()}`.replaceAll('-', '');
      const id = await readAtOnce({ b2b_cart_anon: token });
      const rows = await sql<{ id: string }>(`select "id" from "carts" where "anonymous_cart_token" = ?`, [token]);
      expect(rows).toEqual([{ id }]);
    }
  });

  it('a signed-in buyer without a basket gets one, and every read answers it', async () => {
    const buyer = org.actors['BUYER']!.id;
    for (let round = 0; round < ROUNDS; round += 1) {
      await sql(`delete from "carts" where "customer_account_id" = ?`, [buyer]);
      const id = await readAtOnce(as('BUYER'));
      const rows = await sql<{ id: string }>(
        `select "id" from "carts" where "customer_account_id" = ? and "status" = 'active'`,
        [buyer],
      );
      expect(rows).toEqual([{ id }]);
    }
  });

  it('opens no basket for an Organization a merge has frozen', async () => {
    const buyer = org.actors['BUYER']!;
    await sql(`delete from "carts" where "customer_account_id" = ?`, [buyer.id]);
    const [row] = await sql<{ organization_id: string }>(`select "organization_id" from "customer_accounts" where "id" = ?`, [buyer.id]);
    mergeFreezeState.freeze('organization', row!.organization_id, randomUUID());
    try {
      const res = await call(as('BUYER'), 'GET', '/api/v1/cart');
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('RECORD_MERGE_IN_PROGRESS');
      expect(await sql(`select "id" from "carts" where "customer_account_id" = ?`, [buyer.id])).toEqual([]);
    } finally {
      mergeFreezeState.clear();
    }
    await readAtOnce(as('BUYER'));
  });

  // Issue #3378 — every one of the reads answers the restored lines, the ones that
  // did not open the basket included.
  it("brings a rejected basket's lines back once, in every read", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await sql(`delete from "carts" where "customer_account_id" = ?`, [org.actors['REJECTED']!.id]);
      const add = await call(as('REJECTED'), 'POST', '/api/v1/cart/items', {
        productId: SEED_PRODUCT_101_ID,
        quantity: 3,
      });
      expect(add.statusCode, add.body).toBe(200);
      const rejectedId = (add.json() as { data: CartRead }).data.id;
      const submit = await call(as('REJECTED'), 'POST', '/api/v1/cart/submit-for-approval');
      expect(submit.statusCode, submit.body).toBe(200);
      const reject = await call(as('ADMIN'), 'POST', `/api/v1/organization/carts/${rejectedId}/reject`, {
        reason: 'Too many',
      });
      expect(reject.statusCode, reject.body).toBe(200);

      const answers = await Promise.all(
        Array.from({ length: PARALLEL }, () => call(as('REJECTED'), 'GET', '/api/v1/cart')),
      );
      const carts = answers.map((res) => (res.json() as { data: CartRead }).data);
      const [{ id }] = carts as [CartRead];
      expect(id).not.toBe(rejectedId);
      for (const cart of carts) {
        expect(cart.id).toBe(id);
        expect(cart.items).toMatchObject([{ productId: SEED_PRODUCT_101_ID, quantity: 3 }]);
      }
      const audits = await sql(
        `select "id" from "cart_audit_entries" where "cart_id" = ? and "action" = 'lines_restored_from_rejection'`,
        [id],
      );
      expect(audits).toHaveLength(1);
    }
  });
});
