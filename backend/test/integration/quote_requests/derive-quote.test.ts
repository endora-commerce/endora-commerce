import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/213-quote-base-document/` T017 (FR-003 – FR-009, FR-042, SC-001, SC-003) — creating B
 * from A through the real create route: the link, the choice and the creation are one write; a
 * base line's hidden data comes from A's line; every refusal is answered before anything is
 * written; and A's whole footprint is untouched.
 */
describe('creating a quote based on another one', () => {
  let h: BackendServerHandle;
  let base: string;
  let baseLines: Array<{ id: string; product_id: string }>;

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const create = (payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: QR, cookies: ADMIN, payload });
  const body = (extra: Record<string, unknown> = {}, items?: unknown[]) => ({
    organizationId: TEST_ORGANIZATION_ID,
    customerAccountId: TEST_CUSTOMER_ID,
    baseQuoteRequestId: base,
    items: items ?? [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 12.5, baseLineId: baseLines[0]!.id }],
    ...extra,
  });

  /** A's footprint (contracts/customer-api.md §5): its row, lines, revisions, events, notifications, outbox. */
  async function footprint(id: string): Promise<unknown> {
    return {
      row: await sql(`select * from "quote_requests" where "id" = ?`, [id]),
      lines: await sql(`select * from "quote_request_items" where "quote_request_id" = ? order by "id"`, [id]),
      revisions: await sql(`select "id" from "quote_request_revisions" where "quote_request_id" = ? order by "id"`, [id]),
      events: await sql(`select "id" from "quote_request_events" where "quote_request_id" = ? order by "id"`, [id]),
      notifications: await sql(`select "id" from "quote_request_notifications" where "quote_request_id" = ? order by "id"`, [id]),
      outbox: await sql(`select count(*)::int as n from "command_outbox" where "object_id" = ? or "data"::text like ?`, [id, `%${id}%`]),
    };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const res = await create({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [
        { productId: SEED_PRODUCT_101_ID, quantity: 4, agreedUnitPrice: 12.5 },
        { productId: SEED_PRODUCT_102_ID, quantity: 2, agreedUnitPrice: 7 },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    base = (res.json() as { data: { id: string } }).data.id;
    baseLines = await sql(`select "id", "product_id" from "quote_request_items" where "quote_request_id" = ? order by "position"`, [base]);
    // Hidden data a base line carries, which the screen never sends back.
    await sql(
      `update "quote_request_items" set "variant_label" = 'Blue', "packaging_unit_name" = 'Box', "packaging_unit_base_quantity" = 10,
              "discount_percent" = 5 where "id" = ?`,
      [baseLines[0]!.id],
    );
  }, 120_000);
  afterAll(async () => teardownBackendServer(h));

  it('stores the link and the default choice with the creation, and leaves A untouched', async () => {
    const before = await footprint(base);
    const res = await create(body());
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    const [row] = (await sql(`select "base_quote_request_id", "base_quote_on_share", "assigned_admin_user_id", "created_by_admin_user_id" from "quote_requests" where "id" = ?`, [id])) as Array<Record<string, unknown>>;
    expect(row).toMatchObject({ base_quote_request_id: base, base_quote_on_share: 'close' });
    expect(row!['assigned_admin_user_id']).toBe(row!['created_by_admin_user_id']);
    const [line] = (await sql(
      `select "variant_label", "packaging_unit_name", "packaging_unit_base_quantity"::float as "base_quantity", "discount_percent",
              "agreed_unit_price"::float as "agreed", "reference_captured_at" is not null as "captured"
         from "quote_request_items" where "quote_request_id" = ?`,
      [id],
    )) as Array<Record<string, unknown>>;
    expect(line).toMatchObject({ variant_label: 'Blue', packaging_unit_name: 'Box', base_quantity: 10, discount_percent: null, agreed: 12.5 });
    const [created] = (await sql(`select "payload" from "quote_request_events" where "quote_request_id" = ? and "event_type" = 'created'`, [id])) as Array<{
      payload: Record<string, unknown>;
    }>;
    expect(created!.payload).toMatchObject({ type: 'created', baseRfqId: base });
    expect(await footprint(base)).toEqual(before);
  });

  it('keeps an explicit choice; stores none for a closed base', async () => {
    const kept = await create(body({ baseQuoteOnShare: 'keep_open' }));
    expect(kept.statusCode, kept.body).toBe(201);
    const keptId = (kept.json() as { data: { id: string } }).data.id;
    expect(await sql(`select "base_quote_on_share" from "quote_requests" where "id" = ?`, [keptId])).toEqual([{ base_quote_on_share: 'keep_open' }]);
    await sql(`update "quote_requests" set "status" = 'Expired' where "id" = ?`, [base]);
    try {
      const closed = await create(body({ baseQuoteOnShare: 'close' }));
      expect(closed.statusCode, closed.body).toBe(201);
      const closedId = (closed.json() as { data: { id: string } }).data.id;
      expect(await sql(`select "base_quote_on_share" from "quote_requests" where "id" = ?`, [closedId])).toEqual([{ base_quote_on_share: null }]);
    } finally {
      await sql(`update "quote_requests" set "status" = 'Created from admin' where "id" = ?`, [base]);
    }
  });

  it('refuses a base line of another quote, of another product, or named twice — alike, and writes nothing', async () => {
    const count = async () => ((await sql(`select count(*)::int as n from "quote_requests"`)) as Array<{ n: number }>)[0]!.n;
    const before = await count();
    const foreign = randomUUID();
    const cases = [
      [{ productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: foreign }],
      [{ productId: SEED_PRODUCT_102_ID, quantity: 1, baseLineId: baseLines[0]!.id }],
      [
        { productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: baseLines[0]!.id },
        { productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: baseLines[0]!.id },
      ],
    ];
    const answers = [];
    for (const items of cases) {
      const res = await create(body({}, items));
      expect(res.statusCode, res.body).toBe(400);
      answers.push((res.json() as { error: { code: string; message: string } }).error);
    }
    expect(answers.map((answer) => answer.code)).toEqual(['VALIDATION_FAILED', 'VALIDATION_FAILED', 'VALIDATION_FAILED']);
    expect(new Set(answers.map((answer) => answer.message)).size).toBe(1);
    expect(await count()).toBe(before);
  });

  it('an unknown base is 404 as any unknown quote; a base of another Organization is 422', async () => {
    const unknown = await create(body({ baseQuoteRequestId: randomUUID() }, [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]));
    expect(unknown.statusCode, unknown.body).toBe(404);
    expect((unknown.json() as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [randomUUID(), base]);
    try {
      const mismatch = await create(body({}, [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]));
      expect(mismatch.statusCode, mismatch.body).toBe(422);
      expect((mismatch.json() as { error: { code: string } }).error.code).toBe('RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH');
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, base]);
    }
  });

  it('two derivations at once both succeed', async () => {
    const [one, two] = await Promise.all([create(body()), create(body())]);
    expect([one.statusCode, two.statusCode]).toEqual([201, 201]);
  });
});
