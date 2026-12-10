import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';

/**
 * `specs/208-quote-line-editing/` T014 (US5; FR-022; research R-3) — a buyer
 * editing a `Pending` request re-anchors its separators: each stays before the
 * line it preceded, or before the next surviving one, and a line the buyer
 * adds lands after the separators of its section. The buyer can never write a
 * separator (strict `patchQuoteRequestSchema`, S4).
 *
 * An operator's revision closes the buyer's draft, so no API route leaves a
 * separator on a draft the buyer may still edit; the rows are written here.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const P = SEED_PRODUCT_101_ID;
const Q = SEED_PRODUCT_102_ID;
const R = SEED_PRODUCT_103_ID;

describe('208 — the buyer’s edit re-anchors separators [integration]', () => {
  let h: BackendServerHandle;

  const sql = <T extends object>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);

  const create = async (items: Array<Record<string, unknown>>) => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/quote-requests', cookies: CUSTOMER, payload: { items } });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };
  const patch = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/quote-requests/${id}`, cookies: CUSTOMER, payload });
  const separate = async (id: string, title: string, lineIndex: number, ordinal = 0) => {
    await sql(
      `insert into "quote_request_separators" ("id", "quote_request_id", "group_id", "line_index", "ordinal", "title", "created_at", "updated_at")
       values (?, ?, null, ?, ?, ?, now(), now())`,
      [randomUUID(), id, lineIndex, ordinal, title],
    );
  };
  const placed = async (id: string) =>
    (
      await sql<{ title: string; line_index: number; ordinal: number }>(
        `select "title", "line_index", "ordinal" from "quote_request_separators" where "quote_request_id" = ? order by "line_index", "ordinal"`,
        [id],
      )
    ).map((row) => [row.title, row.line_index, row.ordinal]);
  const productsOf = async (id: string) =>
    (
      await sql<{ product_id: string }>(
        `select "product_id" from "quote_request_items" where "quote_request_id" = ? order by "position", "created_at", "id"`,
        [id],
      )
    ).map((row) => row.product_id);

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  it('removing the line after a separator puts it before the next line', async () => {
    const id = await create([
      { productId: P, quantity: 1 },
      { productId: Q, quantity: 1 },
      { productId: R, quantity: 1 },
    ]);
    await separate(id, 'Before Q', 1);
    const res = await patch(id, { items: [{ productId: P, quantity: 1 }, { productId: R, quantity: 1 }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(await productsOf(id)).toEqual([P, R]);
    expect(await placed(id)).toEqual([['Before Q', 1, 0]]);
    const reply = (res.json() as { data: { separators?: Array<{ title: string; lineIndex: number }> } }).data;
    expect(reply.separators?.map((s) => [s.title, s.lineIndex])).toEqual([['Before Q', 1]]);
  });

  it('a line the buyer adds lands after the last separator of its section', async () => {
    const id = await create([{ productId: P, quantity: 1 }, { productId: Q, quantity: 1 }]);
    await separate(id, 'At the end', 2);
    const res = await patch(id, {
      items: [
        { productId: P, quantity: 1 },
        { productId: Q, quantity: 1 },
        { productId: R, quantity: 1 },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await placed(id)).toEqual([['At the end', 2, 0]]);
    expect(await productsOf(id)).toEqual([P, Q, R]);
  });

  it('changing quantities only leaves every separator where it was', async () => {
    const id = await create([{ productId: P, quantity: 1 }, { productId: Q, quantity: 1 }]);
    await separate(id, 'First', 0, 0);
    await separate(id, 'Second', 0, 1);
    await separate(id, 'Middle', 1);
    const res = await patch(id, { items: [{ productId: P, quantity: 5 }, { productId: Q, quantity: 7 }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(await placed(id)).toEqual([
      ['First', 0, 0],
      ['Second', 0, 1],
      ['Middle', 1, 0],
    ]);
  });

  it('a buyer body carrying separators is refused and stores nothing (S4)', async () => {
    const id = await create([{ productId: P, quantity: 1 }]);
    await separate(id, 'Kept', 0);
    const res = await patch(id, {
      items: [{ productId: P, quantity: 3 }],
      separators: [{ title: 'S208-BUYER', groupKey: null, lineIndex: 0 }],
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(await placed(id)).toEqual([['Kept', 0, 0]]);
    const [line] = await sql<{ quantity: number }>(`select "quantity" from "quote_request_items" where "quote_request_id" = ?`, [id]);
    expect(Number(line!.quantity)).toBe(1);
  });

  it('a buyer create carrying separators stores none', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: CUSTOMER,
      payload: { items: [{ productId: P, quantity: 1 }], separators: [{ title: 'S208-BUYER', groupKey: null, lineIndex: 0 }] },
    });
    if (res.statusCode === 201) {
      const id = (res.json() as { data: { id: string } }).data.id;
      expect(await placed(id)).toEqual([]);
    } else {
      expect(res.statusCode, res.body).toBe(400);
    }
  });
});
