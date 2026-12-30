import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { acceptedQuoteRequest } from '../../helpers/quote-conversion.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { StockLevel } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';

/**
 * Issue #3558 — a quote line names the variant it is for. A quote agreed before that rule is not a
 * dead end: the operator sets the variant without a new negotiation, and the buyer reads that they
 * wait for the seller.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const SHIRT = SEED_PRODUCT_102_ID;
const SIMPLE = SEED_PRODUCT_101_ID;
const AGREED = 11.25;

interface Quote {
  id: string;
  version: number;
  status: string;
  expiresAt: string | null;
  currentRevisionNumber: number;
  awaitingSeller?: boolean;
  items: Array<{ id: string; variantId: string | null; variantLabel?: string | null; needsVariant?: boolean; agreedUnitPrice: number | null; quantity: number }>;
  events: Array<{ eventType: string; payload: Record<string, unknown> }>;
}

describe('a quote line names its variant (issue #3558)', () => {
  let h: BackendServerHandle;
  let typeBefore: string;
  const red = randomUUID();
  const blue = randomUUID();
  const ofAnother = randomUUID();

  const sql = async <T>(statement: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(statement, params)) as T[];
  const setType = (type: string) => sql(`update "products" set "type" = ? where "id" = ?`, [type, SHIRT]);
  const addVariant = (id: string, productId: string) =>
    sql(
      `insert into "product_variants" ("id", "parent_product_id", "sku", "created_at", "updated_at") values (?, ?, ?, now(), now())`,
      [id, productId, `Q-${id.slice(0, 8)}`],
    );
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown, version?: number) =>
    h.app.inject({
      method,
      url: `/api/v1${url}`,
      cookies: url.startsWith('/admin') ? ADMIN : CUSTOMER,
      headers: { 'accept-language': 'en', ...(version === undefined ? {} : { 'if-match': `"${version}"` }) },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  const errorOf = (res: { json(): unknown }) =>
    (res.json() as { error: { code: string; details?: { lines?: Array<{ id: string }> } } }).error;
  const adminQuote = async (id: string) => ((await call('GET', `/admin/quote-requests/${id}`)).json() as { data: Quote }).data;
  const buyerQuote = async (id: string) => ((await call('GET', `/quote-requests/${id}`)).json() as { data: Quote }).data;
  const complete = (quote: Quote, variantId: string, version = quote.version, expiresInDays?: number, line = 0) =>
    call(
      'PUT',
      `/admin/quote-requests/${quote.id}/items/${quote.items[line]!.id}/variant`,
      { variantId, ...(expiresInDays === undefined ? {} : { expiresInDays }) },
      version,
    );
  const expiresAfter = (id: string, days: number) =>
    sql(`update "quote_requests" set "expires_at" = now() + ? * interval '1 day' where "id" = ?`, [days, id]);
  /** What the customer side was told about the completion, one row per channel. */
  const told = async (id: string) =>
    (
      await sql<{ channel: string }>(
        `select distinct "channel" from "quote_request_notifications" where "quote_request_id" = ? and "change" = 'variant_completed' order by 1`,
        [id],
      )
    ).map((row) => row.channel);
  const daysFromNow = (iso: string | null) => Math.round((new Date(iso!).getTime() - Date.now()) / 86_400_000);

  /** A quote the buyer accepted while its line could still be stored without a variant. */
  const oldAccepted = async (): Promise<Quote> => {
    await setType('simple');
    const { id } = await acceptedQuoteRequest(h, { productId: SHIRT, quantity: 3, agreedUnitPrice: AGREED });
    await setType('configurable');
    return adminQuote(id);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    typeBefore = (await sql<{ type: string }>(`select "type" from "products" where "id" = ?`, [SHIRT]))[0]!.type;
    const em = h.em();
    em.create(StockLevel, { productId: SHIRT, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 100, reserved: 0 });
    await em.flush();
    await topUpStock(em, [SHIRT]);
  }, 60_000);

  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
    await sql(`delete from "product_variants" where "id" in (?, ?, ?)`, [red, blue, ofAnother]);
    await setType('configurable');
    await addVariant(red, SHIRT);
    await addVariant(blue, SHIRT);
    await addVariant(ofAnother, SIMPLE);
  });

  afterAll(async () => {
    await sql(`delete from "product_variants" where "id" in (?, ?, ?)`, [red, blue, ofAnother]);
    await setType(typeBefore);
    await teardownBackendServer(h);
  });

  it('a buyer’s request is refused without a variant or with another product’s, and keeps the one they chose', async () => {
    const ask = (line: Record<string, unknown>) => call('POST', '/quote-requests', { items: [{ productId: SHIRT, quantity: 1, ...line }] });
    const missing = await ask({});
    expect(missing.statusCode, missing.body).toBe(422);
    expect(errorOf(missing).code).toBe('PRODUCT_VARIANT_REQUIRED');
    const foreign = await ask({ variantId: ofAnother });
    expect(foreign.statusCode, foreign.body).toBe(422);
    expect(errorOf(foreign).code).toBe('PRODUCT_VARIANT_NOT_FOUND');
    const own = await ask({ variantId: red });
    expect(own.statusCode, own.body).toBe(201);
    expect((own.json() as { data: Quote }).data.items).toMatchObject([{ variantId: red, needsVariant: false }]);
  });

  it('the operator completes an accepted quote: the price, the revision and the acceptance stay, and the variant reaches the basket', async () => {
    const quote = await oldAccepted();
    expect(quote).toMatchObject({ status: 'Approved', awaitingSeller: true, items: [{ needsVariant: true }] });
    expect(await buyerQuote(quote.id)).toMatchObject({ awaitingSeller: true, items: [{ needsVariant: true }] });

    // Until then neither side can order it, and each reads its own sentence.
    const buyer = await call('POST', `/quote-requests/${quote.id}/convert-to-order`, {});
    expect(buyer.statusCode, buyer.body).toBe(409);
    expect(errorOf(buyer).code).toBe('QUOTE_AWAITING_SELLER');
    const operator = await call('POST', `/admin/quote-requests/${quote.id}/prepare-customer-basket`, {});
    expect(operator.statusCode, operator.body).toBe(409);
    expect(errorOf(operator)).toMatchObject({ code: 'QUOTE_LINE_VARIANT_MISSING', details: { lines: [{ id: quote.items[0]!.id }] } });

    const options = await call('GET', `/admin/quote-requests/${quote.id}/items/${quote.items[0]!.id}/variants`);
    expect((options.json() as { data: Array<{ id: string }> }).data.map((option) => option.id).sort()).toEqual([red, blue].sort());

    const done = await complete(quote, red);
    expect(done.statusCode, done.body).toBe(200);
    const after = (done.json() as { data: Quote }).data;
    expect(after).toMatchObject({
      status: 'Approved',
      awaitingSeller: false,
      currentRevisionNumber: quote.currentRevisionNumber,
      version: quote.version + 1,
      items: [{ variantId: red, variantLabel: `Q-${red.slice(0, 8)}`, needsVariant: false, quantity: 3, agreedUnitPrice: AGREED }],
    });
    const seen = await buyerQuote(quote.id);
    expect(seen.items).toMatchObject([{ variantLabel: `Q-${red.slice(0, 8)}` }]);
    expect(seen.events.map((event) => event.eventType)).toContain('variant-completed');

    const converted = await call('POST', `/quote-requests/${quote.id}/convert-to-order`, {});
    expect(converted.statusCode, converted.body).toBe(200);
    const cart = await call('GET', '/cart');
    expect((cart.json() as { data: { items: unknown[] } }).data.items).toMatchObject([
      { productId: SHIRT, variantId: red, quantity: 3, unitPrice: { amount: AGREED } },
    ]);
    const placed = await call('POST', '/orders', {
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
    });
    expect(placed.statusCode, placed.body).toBe(201);
    expect((placed.json() as { data: { items: unknown[] } }).data.items).toMatchObject([
      { productId: SHIRT, variantId: red, quantity: 3, unitPrice: AGREED },
    ]);

    const audit = await sql<{ state_before: unknown; state_after: unknown }>(
      `select "state_before", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.complete_line_variant'`,
      [quote.id],
    );
    const line = { itemId: quote.items[0]!.id, productId: SHIRT, expiresAt: quote.expiresAt };
    expect(audit).toEqual([{ state_before: { ...line, variantId: null }, state_after: { ...line, variantId: red } }]);
    expect(await told(quote.id)).toEqual(['customer_email', 'customer_in_app', 'customer_push']);
  });

  it('the history names the variant with the words of the line', async () => {
    await sql(`update "product_variants" set "variant_attribute_values" = '{"color":"red"}'::jsonb where "id" = ?`, [red]);
    const asked = await call('POST', '/quote-requests', { items: [{ productId: SHIRT, variantId: red, quantity: 1 }] });
    expect(asked.statusCode, asked.body).toBe(201);
    const quote = await adminQuote((asked.json() as { data: Quote }).data.id);
    expect(quote.items[0]!.variantLabel).toMatch(/^(Color|Kolor): red$/);
    const changed = await call(
      'PATCH',
      `/admin/quote-requests/${quote.id}`,
      { items: [{ id: quote.items[0]!.id, productId: SHIRT, quantity: 4, agreedUnitPrice: 10 }] },
      quote.version,
    );
    expect(changed.statusCode, changed.body).toBe(200);
    const history = (await call('GET', `/admin/quote-requests/${quote.id}/history`)).json() as {
      data: { entries: Array<{ changes: Array<{ kind: string; line: { variantLabel: string } }> | null }> };
    };
    const lines = history.data.entries.flatMap((entry) => entry.changes ?? []).map((change) => change.line);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatchObject({ variantId: red, variantLabel: quote.items[0]!.variantLabel });
  });

  it('completing refuses another product’s variant, a line that has one, a stale version and a closed quote', async () => {
    const quote = await oldAccepted();
    const foreign = await complete(quote, ofAnother);
    expect(foreign.statusCode, foreign.body).toBe(422);
    expect(errorOf(foreign).code).toBe('PRODUCT_VARIANT_NOT_FOUND');
    const stale = await complete(quote, red, quote.version - 1);
    expect(errorOf(stale).code).toBe('VERSION_CONFLICT');
    expect((await adminQuote(quote.id)).version).toBe(quote.version);

    expect((await complete(quote, red)).statusCode).toBe(200);
    const again = await complete(quote, blue, quote.version + 1);
    expect(again.statusCode, again.body).toBe(409);
    expect(errorOf(again).code).toBe('QUOTE_LINE_HAS_VARIANT');

    // The chosen variant is deleted later: the same way out is open again.
    await sql(`delete from "product_variants" where "id" = ?`, [red]);
    expect((await adminQuote(quote.id)).items).toMatchObject([{ needsVariant: true }]);
    expect((await complete(quote, blue, quote.version + 1)).statusCode).toBe(200);

    await sql(`update "quote_requests" set "status" = 'Canceled' where "id" = ?`, [quote.id]);
    await sql(`update "quote_request_items" set "variant_id" = null where "quote_request_id" = ?`, [quote.id]);
    const closed = await adminQuote(quote.id);
    expect(closed).toMatchObject({ awaitingSeller: false });
    expect(errorOf(await complete(closed, red)).code).toBe('RFQ_NOT_QUOTED');
  });

  it('two operators completing the same line: one succeeds, the other is told it changed', async () => {
    const quote = await oldAccepted();
    const answers = await Promise.all([complete(quote, red), complete(quote, blue)]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
  });

  it('an approval waits for the variant and names the line', async () => {
    await setType('simple');
    const created = await call('POST', '/quote-requests', { items: [{ productId: SHIRT, quantity: 2 }] });
    const { id } = (created.json() as { data: Quote }).data;
    await setType('configurable');
    const quote = await adminQuote(id);
    const priced = await call('PATCH', `/admin/quote-requests/${id}`, { items: [{ id: quote.items[0]!.id, productId: SHIRT, quantity: 2, agreedUnitPrice: AGREED }] }, quote.version);
    expect(priced.statusCode, priced.body).toBe(200);
    const refused = await call('POST', `/admin/quote-requests/${id}/approve`, {});
    expect(refused.statusCode, refused.body).toBe(409);
    expect(errorOf(refused)).toMatchObject({ code: 'QUOTE_LINE_VARIANT_MISSING', details: { lines: [{ position: expect.any(Number) }] } });
    const current = await adminQuote(id);
    expect((await complete(current, red)).statusCode).toBe(200);
    const approved = await call('POST', `/admin/quote-requests/${id}/approve`, {});
    expect(approved.statusCode, approved.body).toBe(200);
  });

  it('a quote with two such lines tells the customer once, when the last one is set', async () => {
    const quote = await oldAccepted();
    await sql(
      `insert into "quote_request_items" select (jsonb_populate_record(i, jsonb_build_object('id', ?::text, 'position', i."position" + 1))).* from "quote_request_items" i where i."id" = ?`,
      [randomUUID(), quote.items[0]!.id],
    );
    const two = await adminQuote(quote.id);
    expect(two.items).toHaveLength(2);
    expect((await complete(two, red, two.version, undefined, 0)).statusCode).toBe(200);
    expect(await told(quote.id)).toEqual([]);
    expect((await complete(two, blue, two.version + 1, undefined, 1)).statusCode).toBe(200);
    expect(await told(quote.id)).toEqual(['customer_email', 'customer_in_app', 'customer_push']);
  });

  it('an accepted quote past its date gets a later one with the variant, and can be ordered again', async () => {
    const quote = await oldAccepted();
    await expiresAfter(quote.id, -2);
    const done = await complete(quote, red, quote.version, 10);
    expect(done.statusCode, done.body).toBe(200);
    const after = (done.json() as { data: Quote }).data;
    expect(after).toMatchObject({ status: 'Approved', currentRevisionNumber: quote.currentRevisionNumber });
    expect(daysFromNow(after.expiresAt)).toBe(10);
    const event = after.events.find((entry) => entry.eventType === 'variant-completed')!;
    expect(event.payload['validity']).toEqual({ before: expect.any(String), after: after.expiresAt });
    const history = (await call('GET', `/admin/quote-requests/${quote.id}/history`)).json() as {
      data: { entries: Array<{ kind: string; changes: unknown }> };
    };
    expect(history.data.entries.find((entry) => entry.kind === 'variant_completed')?.changes).toMatchObject([
      { kind: 'validity', after: after.expiresAt },
    ]);
    const audit = await sql<{ state_before: { expiresAt: string }; state_after: { expiresAt: string } }>(
      `select "state_before", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.complete_line_variant'`,
      [quote.id],
    );
    expect(audit[0]!.state_after.expiresAt).toBe(after.expiresAt);
    expect(audit[0]!.state_before.expiresAt < audit[0]!.state_after.expiresAt).toBe(true);
    expect(await told(quote.id)).toHaveLength(3);
    const converted = await call('POST', `/quote-requests/${quote.id}/convert-to-order`, {});
    expect(converted.statusCode, converted.body).toBe(200);
  });

  it('the date only moves later, a quote without one gets none, and nothing is stored on a refusal', async () => {
    const quote = await oldAccepted();
    await sql(`update "quote_requests" set "expires_at" = null where "id" = ?`, [quote.id]);
    expect((await complete(quote, red, quote.version, 10)).statusCode).toBe(400);
    await expiresAfter(quote.id, 20);
    expect((await complete(quote, red, quote.version, 10)).statusCode).toBe(400);
    expect(await adminQuote(quote.id)).toMatchObject({ version: quote.version, awaitingSeller: true });
    expect(daysFromNow((await adminQuote(quote.id)).expiresAt)).toBe(20);
  });

  it('a quote left past its date is completed, but the customer is not told they can go on', async () => {
    const quote = await oldAccepted();
    await expiresAfter(quote.id, -2);
    expect((await complete(quote, red)).statusCode).toBe(200);
    expect(await told(quote.id)).toEqual([]);
  });

  it('a quote that expired after the operator opened it says so, and stays as it is', async () => {
    const quote = await oldAccepted();
    await sql(`update "quote_requests" set "status" = 'Expired', "expired_at" = now(), "version" = "version" + 1 where "id" = ?`, [quote.id]);
    const refused = await complete(quote, red, quote.version, 10);
    expect(refused.statusCode, refused.body).toBe(410);
    expect(errorOf(refused)).toMatchObject({ code: 'RFQ_EXPIRED', message: expect.stringContaining('can no longer be completed') });
    expect((await adminQuote(quote.id)).items[0]!.variantId).toBeNull();
  });
});
