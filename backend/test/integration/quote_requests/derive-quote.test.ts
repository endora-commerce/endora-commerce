import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminCreateQuoteRequest, QuoteRequestCommandPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { quoteFootprint } from '../../helpers/base-quote-footprint.js';
import { shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';
import { ensureSalesChannel } from '../../helpers/sales-channel-fixtures.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { eventsDispatchedBy } from '../../helpers/webhook-deliveries.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/219-quote-base-document/` T017 (FR-003 – FR-009, FR-042, SC-001, SC-003) — creating B
 * from A through the real create route: the link, the choice and the creation are one write; a
 * base line's hidden data comes from A's line; every refusal is answered before anything is
 * written; A's whole footprint, its customer's replies included, is untouched; the currency
 * follows the channel; and `quoteRequestCommandPort.create` takes the same body, with the same
 * checks but no reader's.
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

  /** A's footprint (contracts/customer-api.md §5): its rows and its customer's replies. */
  const footprint = (id: string) => quoteFootprint(h, id, CUSTOMER);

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
    expect(line).toMatchObject({
      variant_label: 'Blue',
      packaging_unit_name: 'Box',
      base_quantity: 10,
      discount_percent: null,
      agreed: 12.5,
      // Q-C: the reference price is captured at creation, as for a customer's request.
      captured: true,
    });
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

  it('A shared with its customer: its whole footprint, the customer’s replies included, is identical around the create route', async () => {
    const res = await create({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 4, agreedUnitPrice: 12.5 }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const shared = (res.json() as { data: { id: string } }).data.id;
    await shareQuoteRequestForTest(h.app, shared);
    const [line] = (await sql(`select "id" from "quote_request_items" where "quote_request_id" = ?`, [shared])) as Array<{ id: string }>;
    // The detail's first read records the revision as seen; the comparison starts after it.
    await footprint(shared);
    const before = await footprint(shared);
    expect((before['replies'] as Record<string, string>)['detail']).toContain(shared);
    const derived = await create(body({ baseQuoteRequestId: shared }, [{ productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: line!.id }]));
    expect(derived.statusCode, derived.body).toBe(201);
    expect(await footprint(shared)).toEqual(before);
  });

  it('currency (research R-08): A’s on A’s channel; another channel’s on another channel', async () => {
    const [stored] = (await sql(`select "currency", "sales_channel_id" from "quote_requests" where "id" = ?`, [base])) as Array<{
      currency: string;
      sales_channel_id: string;
    }>;
    const other = await ensureSalesChannel(h.em().fork(), `s219-derive-${String(Date.now()).slice(-6)}`);
    await sql(`update "sales_channels" set "default_currency" = 'CZK', "currencies" = '["CZK"]' where "id" = ?`, [other.id]);
    await addOrganizationChannels(h, TEST_ORGANIZATION_ID, [other.code]);
    // A carries a currency its channel would not give a new quote today.
    await sql(`update "quote_requests" set "currency" = 'EUR' where "id" = ?`, [base]);
    try {
      const currencyOf = async (res: { statusCode: number; body: string; json(): unknown }) => {
        expect(res.statusCode, res.body).toBe(201);
        const id = (res.json() as { data: { id: string } }).data.id;
        return sql(
          `select q."currency", i."line_currency", i."reference_currency" from "quote_requests" q join "quote_request_items" i on i."quote_request_id" = q."id" where q."id" = ?`,
          [id],
        );
      };
      const items = [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 12.5, baseLineId: baseLines[0]!.id }];
      // Review round 4: the reference price is asked in the lines' currency, never the channel's
      // current default — no EUR price exists here, so no reference rather than a PLN one.
      const inEuro = [{ currency: 'EUR', line_currency: 'EUR', reference_currency: null }];
      expect(await currencyOf(await create(body({ salesChannelId: stored!.sales_channel_id }, items)))).toEqual(inEuro);
      expect(await currencyOf(await create(body({}, items)))).toEqual(inEuro);
      expect(await currencyOf(await create(body({ salesChannelId: other.id }, items)))).toEqual([
        { currency: 'CZK', line_currency: 'CZK', reference_currency: null },
      ]);
      // Control: a base in its channel's own currency gets a reference in that currency.
      await sql(`update "quote_requests" set "currency" = ? where "id" = ?`, [stored!.currency, base]);
      expect(await currencyOf(await create(body({}, items)))).toEqual([
        { currency: stored!.currency, line_currency: stored!.currency, reference_currency: stored!.currency },
      ]);
    } finally {
      await sql(`update "quote_requests" set "currency" = ? where "id" = ?`, [stored!.currency, base]);
    }
  });

  it('quoteRequestCommandPort.create takes a base: links it, copies the base line; a base of another Organization is the unknown id’s 404, a foreign line the 400 of the route', async () => {
    const port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
    const asSystem = <T>(work: () => Promise<T>) => withSystemScope('219 T017: a worker creates a quote based on another', work);
    // The route's body, as the port's caller types it.
    const input = (extra: Record<string, unknown>, items?: unknown[]) => body(extra, items) as AdminCreateQuoteRequest;
    const refusal = async (work: Promise<unknown>) => {
      try {
        await work;
      } catch (error) {
        return error as { statusCode?: number; code?: string };
      }
      throw new Error('expected a refusal');
    };
    // A worker has no request channel, so it names one: A's.
    const [{ sales_channel_id: salesChannelId }] = (await sql(`select "sales_channel_id" from "quote_requests" where "id" = ?`, [base])) as [
      { sales_channel_id: string },
    ];
    const before = await footprint(base);
    const record = await asSystem(() => port.create(input({ baseQuoteOnShare: 'keep_open', salesChannelId })));
    expect(await sql(`select "base_quote_request_id", "base_quote_on_share" from "quote_requests" where "id" = ?`, [record.id])).toEqual([
      { base_quote_request_id: base, base_quote_on_share: 'keep_open' },
    ]);
    expect(await sql(`select "variant_label", "packaging_unit_name" from "quote_request_items" where "quote_request_id" = ?`, [record.id])).toEqual([
      { variant_label: 'Blue', packaging_unit_name: 'Box' },
    ]);
    expect(await footprint(base)).toEqual(before);

    const count = async () => ((await sql(`select count(*)::int as n from "quote_requests"`)) as Array<{ n: number }>)[0]!.n;
    const total = await count();
    const foreignLine = await refusal(
      asSystem(() => port.create(input({ salesChannelId }, [{ productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: randomUUID() }]))),
    );
    expect(foreignLine).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [randomUUID(), base]);
    try {
      // The system operator gates on nobody's reach: a base of another Organization answers
      // exactly as an unknown id does, so the refusal never tells that the id names a quote.
      const mismatch = await refusal(asSystem(() => port.create(input({ salesChannelId }, [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]))));
      const unknown = await refusal(
        asSystem(() =>
          port.create(input({ salesChannelId, baseQuoteRequestId: randomUUID() }, [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }])),
        ),
      );
      expect(mismatch).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
      const shape = (error: unknown) => {
        const { statusCode, code, message, details } = error as Record<string, unknown>;
        return { statusCode, code, message, details };
      };
      expect(shape(mismatch)).toEqual(shape(unknown));
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, base]);
    }
    expect(await count()).toBe(total);
  });

  it('rfq.created_by_admin.v1 names the base (FR-042), and has no such key for a quote without one', async () => {
    const derived = await eventsDispatchedBy(h, 'rfq.created_by_admin.v1', () => create(body()), 100);
    expect(derived.result.statusCode, derived.result.body).toBe(201);
    const id = (derived.result.json() as { data: { id: string } }).data.id;
    expect(derived.seen.find((event) => event['rfqId'] === id)).toMatchObject({ rfqId: id, baseQuoteRequestId: base });

    const plain = await eventsDispatchedBy(
      h,
      'rfq.created_by_admin.v1',
      () =>
        create({
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }],
        }),
      100,
    );
    expect(plain.result.statusCode, plain.result.body).toBe(201);
    const plainId = (plain.result.json() as { data: { id: string } }).data.id;
    const announced = plain.seen.find((event) => event['rfqId'] === plainId);
    expect(announced).toBeDefined();
    expect('baseQuoteRequestId' in announced!).toBe(false);
  });

  it('validity: the default of any new quote, never the base’s', async () => {
    const plain = await create({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }],
    });
    expect(plain.statusCode, plain.body).toBe(201);
    const validityOf = async (id: string) =>
      ((await sql(`select "share_validity_days" from "quote_requests" where "id" = ?`, [id])) as Array<{ share_validity_days: number | null }>)[0]!
        .share_validity_days;
    const ordinary = await validityOf((plain.json() as { data: { id: string } }).data.id);
    const [{ share_validity_days: stored }] = (await sql(`select "share_validity_days" from "quote_requests" where "id" = ?`, [base])) as [
      { share_validity_days: number | null },
    ];
    // A carries a validity no new quote would get.
    await sql(`update "quote_requests" set "share_validity_days" = 97 where "id" = ?`, [base]);
    try {
      const derived = await create(body());
      expect(derived.statusCode, derived.body).toBe(201);
      expect(await validityOf((derived.json() as { data: { id: string } }).data.id)).toBe(ordinary);
      expect(ordinary).not.toBe(97);
    } finally {
      await sql(`update "quote_requests" set "share_validity_days" = ? where "id" = ?`, [stored, base]);
    }
  });
});
