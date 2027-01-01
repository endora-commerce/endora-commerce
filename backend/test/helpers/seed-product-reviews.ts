import { randomUUID } from 'node:crypto';
import { PRODUCT_REVIEWS_SETTING_CODES } from '@endora-commerce/contracts';
import type { BackendServerHandle } from './test-server.js';
import { withSystemScope } from '../../src/tenancy/escape-hatch.js';
import { Order, OrderItem, Product } from './package-entities.js';

/**
 * Rows of `product_reviews` for the integration suite (`specs/215-product-reviews/`), written by SQL:
 * no route or Command writes a review before the module's customer API does, and a test of the
 * erasure or the counts should not depend on one.
 */

type Row = Record<string, unknown>;

async function insert(h: BackendServerHandle, table: string, values: Row): Promise<void> {
  const names = Object.keys(values);
  await withSystemScope(`product_reviews test: seed ${table}`, () =>
    h
      .em()
      .getConnection()
      .execute(
        `insert into "${table}" (${names.map((name) => `"${name}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`,
        Object.values(values),
      ),
  );
}

export interface ReviewAuthor {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

/** An approved four-star storefront review by `author` (authorless when null), with `overrides` in column names. */
export async function insertReview(
  h: BackendServerHandle,
  input: { readonly productId: string; readonly salesChannelId?: string; readonly author?: ReviewAuthor | null } & {
    readonly overrides?: Row;
  },
): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_reviews', {
    id,
    product_id: input.productId,
    sales_channel_id: input.salesChannelId ?? randomUUID(),
    language: 'en',
    rating: 4,
    status: 'approved',
    source: 'storefront',
    customer_account_id: input.author?.customerAccountId ?? null,
    organization_id: input.author?.organizationId ?? null,
    ...input.overrides,
  });
  return id;
}

/** An open report of `reviewId` by `reporter`, with `overrides` in column names. */
export async function insertReport(
  h: BackendServerHandle,
  reviewId: string,
  reporter: ReviewAuthor,
  overrides: Row = {},
): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_review_reports', {
    id,
    product_review_id: reviewId,
    customer_account_id: reporter.customerAccountId,
    organization_id: reporter.organizationId,
    reason: 'spam',
    ...overrides,
  });
  return id;
}

export async function insertAuthorWrite(h: BackendServerHandle, customerAccountId: string, at = new Date()): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_review_author_writes', { id, customer_account_id: customerAccountId, action: 'submit', at });
  return id;
}

/** Offers English beside Polish on channel A. Called straight after the boot, before anything reads the channel. */
export const offerEnglishOnChannelA = (h: BackendServerHandle): Promise<Row[]> =>
  readRows(h, `update "sales_channels" set "languages" = '["pl-PL","en-US"]'::jsonb where "code" = ? returning "id"`, [PR_CHANNEL_A]);

/** A request due an hour ago for `orderId`, with `overrides` in column names. */
export async function insertRequest(
  h: BackendServerHandle,
  input: ReviewAuthor & { readonly orderId?: string; readonly salesChannelId?: string; readonly overrides?: Row },
): Promise<string> {
  const id = randomUUID();
  await insert(h, 'product_review_requests', {
    id,
    order_id: input.orderId ?? randomUUID(),
    customer_account_id: input.customerAccountId,
    organization_id: input.organizationId,
    sales_channel_id: input.salesChannelId ?? randomUUID(),
    due_at: new Date(Date.now() - 3_600_000),
    ...input.overrides,
  });
  return id;
}

/** A read across tenants, by SQL. */
export function readRows<T extends Row = Row>(h: BackendServerHandle, sql: string, params: unknown[] = []): Promise<T[]> {
  return withSystemScope('product_reviews test: read rows', async () =>
    (await h.em().getConnection().execute(sql, params)) as T[],
  );
}

/** Every row the files above wrote: the module has no other in the suite's database. */
export async function clearProductReviews(h: BackendServerHandle): Promise<void> {
  await withSystemScope('product_reviews test: clean up', async () => {
    const connection = h.em().getConnection();
    for (const table of ['product_reviews', 'product_review_rating_summaries', 'product_review_author_writes', 'product_review_requests']) {
      await connection.execute(`delete from "${table}"`);
    }
  });
}

// --- The storefront API suites (PR B2) ------------------------------------------------------------

export const PR_ADMIN = { b2b_session: 'stub-admin-session' } as const;
/** The channel every storefront request of these suites names, and a second one beside it. */
export const PR_CHANNEL_A = 'pl_retail';
export const PR_CHANNEL_B = 'pl_b2b_vip';

/** Sets a module setting for one channel (`scope: 'subset'`) or for all (`scope: 'all'`). */
export async function setReviewSetting(
  h: BackendServerHandle,
  code: string,
  value: unknown,
  channelCodes?: readonly string[],
): Promise<void> {
  const res = await h.app.inject({
    method: 'PUT',
    url: `/api/v1/admin/settings/${encodeURIComponent(code)}/value`,
    cookies: PR_ADMIN,
    payload: channelCodes ? { scope: 'subset', salesChannelCodes: channelCodes, value } : { scope: 'all', value },
  });
  if (res.statusCode !== 200) throw new Error(`setting ${code} was refused: ${res.statusCode} ${res.body}`);
}

/** Puts every setting of the module but the activation control back to its default, on every channel. */
export async function resetReviewSettings(h: BackendServerHandle): Promise<void> {
  const codes = Object.values(PRODUCT_REVIEWS_SETTING_CODES).filter((code) => code !== PRODUCT_REVIEWS_SETTING_CODES.ENABLED);
  // Without channels a reset clears the value for all channels only; each channel's own is cleared by name.
  const channels = (await readRows<{ code: string }>(h, `select "code" from "sales_channels"`)).map((row) => row.code).join(',');
  for (const code of codes) {
    for (const query of ['', `?salesChannelCodes=${encodeURIComponent(channels)}`]) {
      const res = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/settings/${encodeURIComponent(code)}/values${query}`,
        cookies: PR_ADMIN,
      });
      if (res.statusCode !== 200) throw new Error(`setting ${code} could not be reset: ${res.statusCode} ${res.body}`);
    }
  }
}

/** The id of a channel the harness seeded, by code. */
export async function channelIdOf(h: BackendServerHandle, code: string): Promise<string> {
  const [row] = await readRows<{ id: string }>(h, `select "id" from "sales_channels" where "code" = ?`, [code]);
  if (!row) throw new Error(`no sales channel ${code}`);
  return row.id;
}

/** Recounts the summaries of `productIds`, as a Command that changed their reviews would. */
export async function recountSummaries(h: BackendServerHandle, productIds: readonly string[]): Promise<void> {
  const service = h.container.resolve<{
    recomputeProducts(em: unknown, ids: Iterable<string>): Promise<void>;
  }>('productReviewsRatingSummaryService');
  await withSystemScope('product_reviews test: recount', () =>
    h.em().fork().transactional((em) => service.recomputeProducts(em, productIds)),
  );
}

/** A live product that is a member of no sales channel: unavailable everywhere, as unknown as an unknown id. */
export async function insertUnlistedProduct(h: BackendServerHandle): Promise<string> {
  const em = h.em().fork();
  const stamp = randomUUID().slice(0, 8);
  const product = em.create(Product, {
    sku: `PR-UNLISTED-${stamp}`,
    slug: `pr-unlisted-${stamp}`,
    type: 'simple',
    status: 'active',
    name: `Unlisted ${stamp}`,
    description: 'Unlisted',
    visibility: 'public',
    attributeValues: {},
  });
  await em.persist(product).flush();
  return product.id;
}

/** An order of `productId` placed by `customerAccountId` in `organizationId`, on `salesChannelId`. */
export async function insertPurchase(
  h: BackendServerHandle,
  input: {
    readonly customerAccountId: string;
    readonly organizationId: string;
    readonly salesChannelId: string;
    readonly productId: string;
    readonly paymentStatus?: Order['paymentStatus'];
    readonly status?: string;
    readonly placedAt?: Date;
    readonly quantity?: number;
  },
): Promise<string> {
  const em = h.em().fork();
  const address = { recipientName: 'PR', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' };
  return withSystemScope('product_reviews test: seed an order', async () => {
    const order = em.create(Order, {
      organizationId: input.organizationId,
      placedByCustomerAccountId: input.customerAccountId,
      salesChannelId: input.salesChannelId,
      status: input.status ?? 'completed',
      paymentStatus: input.paymentStatus ?? 'paid',
      deliveryAddress: address,
      billingAddress: address,
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
      subtotal: '10.00',
      taxTotal: '0.00',
      deliveryTotal: '0.00',
      total: '10.00',
      currency: 'PLN',
      placedAt: input.placedAt ?? new Date(Date.now() - 86_400_000),
    });
    await em.persist(order).flush();
    const item = em.create(OrderItem, {
      orderId: order.id,
      productId: input.productId,
      productSnapshot: { sku: 'PR', name: 'PR product', primaryAssetUrl: null },
      quantity: input.quantity ?? 1,
      unitPrice: '10.00',
      taxRate: '0.0000',
      lineTotal: '10.00',
    });
    await em.persist(item).flush();
    return order.id;
  });
}

/** Deletes the orders {@link insertPurchase} wrote. */
export async function deletePurchases(h: BackendServerHandle, orderIds: readonly string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await readRows(h, `delete from "order_items" where "order_id" = any(?::uuid[])`, [`{${orderIds.join(',')}}`]);
  await readRows(h, `delete from "orders" where "id" = any(?::uuid[])`, [`{${orderIds.join(',')}}`]);
}
