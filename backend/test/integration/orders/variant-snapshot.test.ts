import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { StockLevel } from '../../helpers/package-entities.js';
import { acceptedQuoteRequest, checkOutBasket, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import { clearSellerSettings, setSellerSettings } from '../invoices/helpers.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';

/**
 * Issue #3558 — an order line keeps the SKU and the label its variant had when the order was placed,
 * in every language of the channel, and an order from before that shows the present ones as such.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const SHIRT = SEED_PRODUCT_102_ID;
const SIMPLE = SEED_PRODUCT_101_ID;

interface Line {
  id: string;
  productId: string;
  productSnapshot: { sku: string };
  variantId: string | null;
  variantSnapshot: { sku: string; label: string } | null;
  variantCurrent?: { sku: string; label: string } | null;
}

describe('an order line keeps its variant’s SKU and label (issue #3558)', () => {
  let h: BackendServerHandle;
  let typeBefore: string;
  let productSku: string;
  let languages: string[];
  let channelId: string;
  const red = randomUUID();
  const redSku = `V-${red.slice(0, 8)}`;

  const sql = async <T>(statement: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(statement, params)) as T[];
  const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, language = 'en-US') =>
    h.app.inject({
      method,
      url,
      cookies: url.startsWith('/api/v1/admin') ? ADMIN : CUSTOMER,
      headers: { 'accept-language': language },
      ...(payload ? { payload } : {}),
    });
  const lineOf = (res: { json(): unknown }): Line =>
    (res.json() as { data: { items: Line[] } }).data.items.find((line) => line.productId === SHIRT)!;
  const labelIn = (language: string) => (language.startsWith('pl') ? 'Kolor: red' : 'Color: red');
  const removeVariant = () => sql(`delete from "product_variants" where "id" = ?`, [red]);

  const place = async (language = 'en-US'): Promise<string> => {
    const added = await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 });
    expect(added.statusCode, added.body).toBe(200);
    const placed = await call(
      'POST',
      '/api/v1/orders',
      {
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
      language,
    );
    expect(placed.statusCode, placed.body).toBe(201);
    return (placed.json() as { data: { id: string } }).data.id;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    const [product] = await sql<{ type: string; sku: string }>(`select "type", "sku" from "products" where "id" = ?`, [SHIRT]);
    typeBefore = product!.type;
    productSku = product!.sku;
    const [channel] = await sql<{ languages: string[] }>(`select to_jsonb("languages") as languages from "sales_channels" where "id" = ?`, [channelId]);
    languages = channel!.languages;
    const em = h.em();
    em.create(StockLevel, { productId: SHIRT, warehouseId: '00000000-0000-4000-8000-00000000d017', onHand: 100, reserved: 0 });
    await em.flush();
    await topUpStock(em, [SIMPLE, SHIRT]);
  }, 60_000);

  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
    await removeVariant();
    await sql(`update "products" set "type" = 'configurable' where "id" = ?`, [SHIRT]);
    await sql(
      `insert into "product_variants" ("id", "parent_product_id", "sku", "variant_attribute_values", "created_at", "updated_at")
       values (?, ?, ?, ?::jsonb, now(), now())`,
      [red, SHIRT, redSku, JSON.stringify({ color: 'red' })],
    );
  });

  afterAll(async () => {
    await removeVariant();
    await sql(`update "products" set "type" = ? where "id" = ?`, [typeBefore, SHIRT]);
    await teardownBackendServer(h);
  });

  it('records both at placement, in every language of the channel, and leaves the product’s SKU alone', async () => {
    const orderId = await place();
    // Renamed and deleted afterwards: the order says what was ordered.
    await sql(`update "product_variants" set "sku" = 'RENAMED', "variant_attribute_values" = '{"color":"blue"}'::jsonb where "id" = ?`, [red]);
    const [stored] = await sql<{ variant_snapshot: { sku: string; label: string; labels: Record<string, string> } }>(
      `select "variant_snapshot" from "order_items" where "order_id" = ?`,
      [orderId],
    );
    expect(stored!.variant_snapshot).toMatchObject({ sku: redSku, label: expect.stringMatching(/^(Color|Kolor): red$/) });
    expect(Object.keys(stored!.variant_snapshot.labels).sort()).toEqual(expect.arrayContaining([...languages].sort()));
    for (const language of languages) {
      expect(stored!.variant_snapshot.labels[language]).toBe(labelIn(language));
    }

    await removeVariant();
    for (const url of [`/api/v1/orders/${orderId}`, `/api/v1/admin/orders/${orderId}`]) {
      const line = lineOf(await call('GET', url));
      expect(line.productSnapshot.sku).toBe(productSku);
      expect(line.variantSnapshot).toEqual({ sku: redSku, label: stored!.variant_snapshot.label });
      expect(line).not.toHaveProperty('variantCurrent');
    }
  });

  it('hands the variant on to invoices and returns', async () => {
    const orderId = await place();
    const ports = h.container.cradle as unknown as {
      orderReadPort: { listItems(id: string): Promise<Array<{ variantSnapshot: { sku: string; labels?: Record<string, string> } | null }>> };
      orderReturnContextPort: { getReturnContext(id: string): Promise<{ lines: Array<{ name: string }> } | null> };
    };
    const [item] = await ports.orderReadPort.listItems(orderId);
    expect(item!.variantSnapshot).toMatchObject({ sku: redSku, labels: expect.any(Object) });
    const context = await ports.orderReturnContextPort.getReturnContext(orderId);
    expect(context!.lines[0]!.name).toMatch(/ — (Color|Kolor): red$/);
  });

  it('an invoice issued from the order stores the variant in the name of its line', async () => {
    const orderId = await place();
    await setSellerSettings(h);
    try {
      const issued = await call('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
      expect(issued.statusCode, issued.body).toBe(201);
      const { id } = (issued.json() as { data: { id: string } }).data;
      // The order's product and variant change afterwards; the document does not.
      await removeVariant();
      const lines = await sql<{ name: string }>(`select "name" from "invoice_lines" where "invoice_id" = ? order by "ordinal"`, [id]);
      expect(lines[0]!.name).toMatch(/ — (Color|Kolor): red$/);
    } finally {
      await clearSellerSettings(h);
    }
  });

  it('an order made from a quote records the variant of the quote’s line', async () => {
    const quote = await acceptedQuoteRequest(h, { productId: SHIRT, variantId: red, quantity: 2 });
    await convertQuoteRequestToCart(h, quote.id);
    const { id } = await checkOutBasket(h);
    const line = lineOf(await call('GET', `/api/v1/orders/${id}`));
    expect(line).toMatchObject({ variantId: red, variantSnapshot: { sku: redSku, label: expect.stringMatching(/^(Color|Kolor): red$/) } });
  });

  describe('an order from before', () => {
    let orderId: string;
    beforeEach(async () => {
      orderId = await place();
      await sql(`update "order_items" set "variant_snapshot" = null where "order_id" = ?`, [orderId]);
    });

    it('shows the present SKU and label in the reader’s language, marked as present, and stores nothing', async () => {
      for (const language of languages) {
        const line = lineOf(await call('GET', `/api/v1/orders/${orderId}`, undefined, language));
        expect(line.variantSnapshot).toBeNull();
        expect(line.variantCurrent).toEqual({ sku: redSku, label: labelIn(language) });
      }
      // An administrator reads the panel in the language of their own account.
      expect(lineOf(await call('GET', `/api/v1/admin/orders/${orderId}`)).variantCurrent).toEqual({ sku: redSku, label: 'Color: red' });
      const [stored] = await sql<{ n: number }>(
        `select count(*)::int as n from "order_items" where "order_id" = ? and "variant_snapshot" is not null`,
        [orderId],
      );
      expect(stored!.n).toBe(0);
    });

    it('says that the variant is gone when it was deleted', async () => {
      await removeVariant();
      for (const url of [`/api/v1/orders/${orderId}`, `/api/v1/admin/orders/${orderId}`]) {
        expect(lineOf(await call('GET', url)).variantCurrent).toBeNull();
      }
    });
  });

  it('the basket and a quote request name the variant too', async () => {
    expect((await call('POST', '/api/v1/cart/items', { productId: SHIRT, variantId: red, quantity: 1 })).statusCode).toBe(200);
    const cart = await call('GET', '/api/v1/cart');
    expect((cart.json() as { data: { items: unknown[] } }).data.items).toMatchObject([
      { productSku, variantSku: redSku, variantLabel: expect.stringMatching(/: red$/) },
    ]);
    const quote = await call('POST', '/api/v1/quote-requests', { items: [{ productId: SHIRT, variantId: red, quantity: 1 }] });
    expect(quote.statusCode, quote.body).toBeLessThan(300);
    const quoteId = (quote.json() as { data: { id: string } }).data.id;
    const [line] = await sql<{ variant_label: string }>(`select "variant_label" from "quote_request_items" where "quote_request_id" = ?`, [quoteId]);
    expect(line!.variant_label).toMatch(/^(Color|Kolor): red$/);
  });
});
