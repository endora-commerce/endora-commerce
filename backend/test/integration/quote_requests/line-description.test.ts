import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { basketLines } from '../../helpers/quote-consolidation.js';

/**
 * `specs/208-quote-line-editing/` T010 (US1; FR-001, FR-002, FR-004; contract
 * `quote-line-api.md` §1.1, §1.4) — the representative's description of a
 * quote line.
 *
 * The operator's `create_on_behalf` and `modify` store it trimmed (`''` is
 * none), a paired line keeps it when the key is absent, a split copies it.
 * It is never the customer's to write: a buyer create or edit carrying it
 * stores nothing of it, `patchDraft` keeps each paired line's, `resubmit`
 * copies none. The customer's own `lineNote` is untouched by every operator
 * write that omits it, and no basket line carries a description.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const P = SEED_PRODUCT_101_ID;
const Q = SEED_PRODUCT_102_ID;

describe('208 — the representative’s line description [integration]', () => {
  let h: BackendServerHandle;

  const sql = <T extends object>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);

  /** The stored lines in display order. */
  const linesOf = (id: string) =>
    sql<{ id: string; product_id: string; quantity: number; line_description: string | null; line_note: string | null }>(
      `select "id", "product_id", "quantity", "line_description", "line_note" from "quote_request_items"
        where "quote_request_id" = ? order by "position", "created_at", "id"`,
      [id],
    );

  type Reply = {
    id: string;
    version: number;
    items: Array<{ id: string; productId: string; lineDescription?: string | null; lineNote: string | null }>;
  };

  const buyerCreate = async (items: Array<Record<string, unknown>>) => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/quote-requests', cookies: CUSTOMER, payload: { items } });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: Reply }).data;
  };

  const onBehalf = (items: Array<Record<string, unknown>>) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: ADMIN,
      payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items },
    });

  const modify = (id: string, version: number, payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${version}"` },
      payload,
    });

  const modifyOk = async (id: string, version: number, payload: Record<string, unknown>) => {
    const res = await modify(id, version, payload);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Reply }).data;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [P, Q]);
  }, 120_000);

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  describe('operator writes', () => {
    it('create_on_behalf stores it trimmed, "" as none, and both replies carry it', async () => {
      const res = await onBehalf([
        { productId: P, quantity: 2, agreedUnitPrice: 10, lineDescription: '  Oak, matt  ' },
        { productId: Q, quantity: 1, agreedUnitPrice: 5, lineDescription: '' },
      ]);
      expect(res.statusCode, res.body).toBe(201);
      const created = (res.json() as { data: Reply }).data;
      expect(created.items.map((item) => item.lineDescription)).toEqual(['Oak, matt', null]);
      expect((await linesOf(created.id)).map((line) => line.line_description)).toEqual(['Oak, matt', null]);
    });

    it('modify stores it, keeps it on a paired line that omits the key, clears it with null, and leaves the buyer note alone', async () => {
      const created = await buyerCreate([
        { productId: P, quantity: 2, lineNote: 'buyer note' },
        { productId: Q, quantity: 1 },
      ]);
      const [p, q] = await linesOf(created.id);

      const first = await modifyOk(created.id, created.version, {
        items: [
          { id: p!.id, productId: P, quantity: 2, agreedUnitPrice: 10, lineDescription: ' Ash ' },
          { id: q!.id, productId: Q, quantity: 1, agreedUnitPrice: 5, lineDescription: 'Pine' },
        ],
      });
      expect((await linesOf(created.id)).map((line) => [line.line_description, line.line_note])).toEqual([
        ['Ash', 'buyer note'],
        ['Pine', null],
      ]);

      const [p2, q2] = await linesOf(created.id);
      await modifyOk(created.id, first.version, {
        items: [
          { id: p2!.id, productId: P, quantity: 3, agreedUnitPrice: 9 },
          { id: q2!.id, productId: Q, quantity: 1, agreedUnitPrice: 5, lineDescription: null },
        ],
      });
      expect((await linesOf(created.id)).map((line) => [line.quantity, line.line_description, line.line_note])).toEqual([
        [3, 'Ash', 'buyer note'],
        [1, null, null],
      ]);
    });

    it('a line split off a stored line copies its description unless the body sends one', async () => {
      const res = await onBehalf([{ productId: P, quantity: 5, agreedUnitPrice: 10, lineDescription: 'Walnut' }]);
      expect(res.statusCode, res.body).toBe(201);
      const created = (res.json() as { data: Reply }).data;
      const [line] = await linesOf(created.id);
      await modifyOk(created.id, created.version, {
        items: [
          { id: line!.id, productId: P, quantity: 3, agreedUnitPrice: 10 },
          { productId: P, quantity: 1, agreedUnitPrice: 10, splitFromId: line!.id },
          { productId: P, quantity: 1, agreedUnitPrice: 10, splitFromId: line!.id, lineDescription: 'Cherry' },
        ],
      });
      expect((await linesOf(created.id)).map((stored) => stored.line_description)).toEqual(['Walnut', 'Walnut', 'Cherry']);
    });

    it('2001 characters → 400 at items.<i>.lineDescription, nothing stored', async () => {
      const created = await buyerCreate([{ productId: P, quantity: 2 }]);
      const [line] = await linesOf(created.id);
      const res = await modify(created.id, created.version, {
        items: [{ id: line!.id, productId: P, quantity: 2, agreedUnitPrice: 10, lineDescription: 'x'.repeat(2001) }],
      });
      expect(res.statusCode, res.body).toBe(400);
      const { error } = res.json() as { error: { details: Array<{ path: string }> } };
      expect(error.details.map((detail) => detail.path)).toContain('items.0.lineDescription');
      expect((await linesOf(created.id))[0]!.line_description).toBeNull();

      const atMax = await modify(created.id, created.version, {
        items: [{ id: line!.id, productId: P, quantity: 2, agreedUnitPrice: 10, lineDescription: 'x'.repeat(2000) }],
      });
      expect(atMax.statusCode, atMax.body).toBe(200);
    });
  });

  describe('buyer writes (S4)', () => {
    it('a buyer create carrying lineDescription stores none, and the reply shows none', async () => {
      const created = await buyerCreate([{ productId: P, quantity: 2, lineDescription: 'S208-BUYER' }]);
      expect(created.items[0]!.lineDescription ?? null).toBeNull();
      expect((await linesOf(created.id))[0]!.line_description).toBeNull();
    });

    it('patchDraft keeps each paired line’s description, strips one in the body, and a new line has none', async () => {
      const created = await buyerCreate([{ productId: P, quantity: 2 }]);
      // No API route lets an operator describe a line the buyer may still edit
      // (an operator's revision closes the draft), so the row is described here.
      await sql(`update "quote_request_items" set "line_description" = 'Kept' where "quote_request_id" = ?`, [created.id]);
      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/quote-requests/${created.id}`,
        cookies: CUSTOMER,
        payload: {
          items: [
            { productId: P, quantity: 4, lineDescription: 'S208-BUYER' },
            { productId: Q, quantity: 1, lineDescription: 'S208-BUYER' },
          ],
        },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect((await linesOf(created.id)).map((line) => [line.product_id, line.quantity, line.line_description])).toEqual([
        [P, 4, 'Kept'],
        [Q, 1, null],
      ]);
    });

    it('resubmit copies no description', async () => {
      const created = await buyerCreate([{ productId: P, quantity: 2 }]);
      await sql(`update "quote_request_items" set "line_description" = 'Source' where "quote_request_id" = ?`, [created.id]);
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/quote-requests/${created.id}/resubmit`,
        cookies: CUSTOMER,
        payload: {},
      });
      expect(res.statusCode, res.body).toBe(201);
      const fresh = (res.json() as { data: { id: string } }).data;
      expect((await linesOf(fresh.id)).map((line) => line.line_description)).toEqual([null]);
    });
  });

  describe('conversion (FR-004)', () => {
    async function acceptedDescribed(): Promise<string> {
      const created = await buyerCreate([{ productId: P, quantity: 2 }]);
      const [line] = await linesOf(created.id);
      await modifyOk(created.id, created.version, {
        items: [{ id: line!.id, productId: P, quantity: 2, agreedUnitPrice: 10, lineDescription: 'S208-CONVERT' }],
      });
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${created.id}`, cookies: CUSTOMER });
      const data = (detail.json() as { data: { currentRevisionNumber: number; items: Reply['items'] } }).data;
      expect(data.items[0]!.lineDescription).toBe('S208-CONVERT');
      const accepted = await h.app.inject({
        method: 'POST',
        url: `/api/v1/quote-requests/${created.id}/accept-revision`,
        cookies: CUSTOMER,
        payload: { expectedRevisionNumber: data.currentRevisionNumber },
      });
      expect(accepted.statusCode, accepted.body).toBe(200);
      return created.id;
    }

    const noDescriptionIn = async (cartId: string) => {
      expect((await basketLines(h, cartId)).map((line) => [line.productId, line.quantity, Number(line.unitPrice)])).toEqual([
        [P, 2, 10],
      ]);
      const rows = await sql<Record<string, unknown>>(`select * from "cart_items" where "cart_id" = ?`, [cartId]);
      expect(JSON.stringify(rows)).not.toContain('S208-CONVERT');
    };

    it('the buyer’s convert-to-order seeds no description', async () => {
      const id = await acceptedDescribed();
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${id}/convert-to-order`, cookies: CUSTOMER, payload: {} });
      expect(res.statusCode, res.body).toBe(200);
      await noDescriptionIn((res.json() as { data: { cartId: string } }).data.cartId);
    });

    it('the operator’s prepare-customer-basket seeds no description', async () => {
      const id = await acceptedDescribed();
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/quote-requests/${id}/prepare-customer-basket`,
        cookies: ADMIN,
        payload: {},
      });
      expect(res.statusCode, res.body).toBe(200);
      await noDescriptionIn((res.json() as { data: { cartId: string } }).data.cartId);
    });
  });
});
