import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES,
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE,
  productReviewAdminDetailSchema,
  productReviewOwnSchema,
  productReviewsPageSchema,
  type CommunicationConsentPort,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { clearConsentSender, setConsentSender } from '../../helpers/consent-sender.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import {
  PR_ADMIN,
  PR_CHANNEL_A,
  channelIdOf,
  clearProductReviews,
  deletePurchases,
  insertPurchase,
  insertRequest,
  insertReview,
  readRows,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * `specs/215-product-reviews/` review of PR B2, item 4 — what the purchase mark and the texts do with
 * real `orders` and `returns` data (FR-011, FR-019, research R-5): a cancelled order, an order returned
 * in full and another organisation's order give no mark; a review whose version the retention run
 * moved refuses a stale edit; markup comes back as the text it was.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const MARKUP = {
  title: '<b>Bold</b> & "quoted"',
  body: '<script>alert(1)</script><p onclick="x()">Hi</p>',
  displayName: '<img src=x onerror=alert(1)>',
  reply: '<a href="javascript:alert(1)">Thanks</a> &amp;',
};

describe('product_reviews — purchase marks from real orders and returns, and plain text', () => {
  let h: BackendServerHandle;
  let channelA: string;
  const mailer = new InMemoryMailer();
  const orders: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    channelA = await channelIdOf(h, PR_CHANNEL_A);
    await seedOtherTestCustomer(h.em().fork());
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
    const ids = orders.splice(0);
    if (ids.length === 0) return;
    const list = `{${ids.join(',')}}`;
    // An order a settled return refers to stays, cancelled, so it verifies nothing later in the file.
    await readRows(h, `update "orders" set "status" = 'cancelled' where "id" = any(?::uuid[])`, [list]);
    const returned = new Set(
      (await readRows<{ order_id: string }>(h, `select distinct "order_id" from "return_cases" where "order_id" = any(?::uuid[])`, [list])).map((row) => row.order_id),
    );
    await deletePurchases(h, ids.filter((id) => !returned.has(id)));
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const purchase = async (overrides: Partial<Parameters<typeof insertPurchase>[1]> = {}) => {
    const id = await insertPurchase(h, {
      customerAccountId: TEST_CUSTOMER_ID,
      organizationId: TEST_ORGANIZATION_ID,
      salesChannelId: channelA,
      productId: SEED_PRODUCT_101_ID,
      ...overrides,
    });
    orders.push(id);
    return id;
  };
  const submit = async () => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/product-reviews', cookies: CUSTOMER, headers: ON_A, payload: { productId: SEED_PRODUCT_101_ID, rating: 4 } });
    expect(res.statusCode, res.body).toBe(201);
    return productReviewOwnSchema.parse((res.json() as { data: unknown }).data);
  };

  /** A return of `quantity` of the order's line, filed by the customer and settled for money. */
  /** `refund` is what the units cost: a smaller amount is a deduction, which has rules of its own (#2787). */
  async function settleReturn(orderId: string, quantity: number, refund: number, kind: 'return' | 'complaint' = 'return'): Promise<void> {
    const [item] = await readRows<{ id: string }>(h, `select "id" from "order_items" where "order_id" = ?`, [orderId]);
    const filed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind, lines: [{ orderItemId: item!.id, quantity, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(filed.statusCode, filed.body).toBe(201);
    const detail = (filed.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    const admin = (url: string, payload?: object) => h.app.inject({ method: 'POST', url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
    expect((await admin(`/api/v1/admin/returns/${detail.id}/authorize`)).statusCode).toBe(200);
    expect((await admin(`/api/v1/admin/returns/${detail.id}/transition`, { to: 'received' })).statusCode).toBe(200);
    const settled = await admin(`/api/v1/admin/returns/${detail.id}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      lines: [{ returnCaseItemId: detail.items[0]!.id, approvedRefundAmount: refund }],
    });
    expect(settled.statusCode, settled.body).toBe(200);
  }

  it('a paid order gives the mark (the control the cases below are measured against)', async () => {
    const order = await purchase();
    const review = await submit();
    expect(review.verification).toBe('order');
    expect((await readRows(h, `select "verified_order_id" from "product_reviews" where "id" = ?`, [review.id]))[0]).toEqual({ verified_order_id: order });
  });

  it('a cancelled order gives no mark, paid or not', async () => {
    await purchase({ status: 'cancelled', paymentStatus: 'paid' });
    expect((await submit()).verification).toBe('none');
  });

  it('an order returned in full and settled for money gives no mark; one returned in part keeps it', async () => {
    const full = await purchase({ quantity: 1 });
    await settleReturn(full, 1, 10);
    expect((await submit()).verification).toBe('none');
    await clearProductReviews(h);

    const partial = await purchase({ quantity: 2 });
    await settleReturn(partial, 1, 5);
    expect((await submit()).verification).toBe('order');
  });

  it('a review request asks only about a purchase that would count as verified, and is closed when none does', async () => {
    const author = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
    const consents = () => h.container.resolve<CommunicationConsentPort>('communicationConsentPort');
    const inSystem = <T>(work: () => Promise<T>): Promise<T> => withSystemScope('product_reviews test: a request after a return', work);
    await setReviewSetting(h, PRODUCT_REVIEWS_SETTING_CODES.REQUESTS_ENABLED, true, [PR_CHANNEL_A]);
    await setReviewSetting(h, 'sales_channels.storefront_url', 'https://shop.returns.test', [PR_CHANNEL_A]);
    await setConsentSender(h, [PR_CHANNEL_A]);
    try {
      await inSystem(async () => {
        const { wording } = await consents().state(TEST_CUSTOMER_ID, PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, { language: 'pl-PL', salesChannelId: channelA });
        await consents().grant({ customerAccountId: TEST_CUSTOMER_ID, purposeCode: PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, source: 'account', language: 'pl-PL', salesChannelId: channelA, textHash: wording!.textHash });
      });
      const full = await purchase({ quantity: 1 });
      await settleReturn(full, 1, 10);
      const partial = await purchase({ quantity: 2 });
      await settleReturn(partial, 1, 5);
      const closed = await insertRequest(h, { ...author, orderId: full, salesChannelId: channelA });
      const sent = await insertRequest(h, { ...author, orderId: partial, salesChannelId: channelA });
      const payment = (orderId: string, status: string) => readRows(h, `update "orders" set "payment_status" = ? where "id" = ?`, [status, orderId]);
      // Refunded as a whole: only a complaint says that the customer kept the product.
      const refunded = await purchase();
      await payment(refunded, 'refunded');
      const complained = await purchase({ quantity: 1 });
      await settleReturn(complained, 1, 10, 'complaint');
      await payment(complained, 'refunded');
      const unpaid = await purchase();
      await payment(unpaid, 'pending');
      const [closedRefunded, sentComplained, closedUnpaid] = [
        await insertRequest(h, { ...author, orderId: refunded, salesChannelId: channelA }),
        await insertRequest(h, { ...author, orderId: complained, salesChannelId: channelA }),
        await insertRequest(h, { ...author, orderId: unpaid, salesChannelId: channelA }),
      ];
      mailer.sent.length = 0;
      const requests = h.container.resolve<{ sweep(now: Date): Promise<unknown> }>('productReviewsRequestService');
      await inSystem(() => requests.sweep(new Date()));
      const rows = await readRows(h, `select "id", "status", "skip_reason" from "product_review_requests"`);
      const ended = (id: string) => rows.find((row) => row['id'] === id);
      for (const id of [closed, closedRefunded, closedUnpaid]) expect(ended(id), id).toMatchObject({ status: 'skipped', skip_reason: 'nothing_to_review' });
      for (const id of [sent, sentComplained]) expect(ended(id), id).toMatchObject({ status: 'sent' });
      expect(mailer.sent.map((email) => email.messageId).sort()).toEqual([sent, sentComplained].sort());
    } finally {
      await inSystem(() => consents().withdraw({ customerAccountId: TEST_CUSTOMER_ID, purposeCode: PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, salesChannelId: channelA }, 'account'));
      await clearConsentSender(h, [PR_CHANNEL_A]);
      await resetReviewSettings(h);
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/sales_channels.storefront_url/values?salesChannelCodes=${PR_CHANNEL_A}`, cookies: PR_ADMIN });
    }
  });

  it('an order of another organisation gives no mark, even one the author placed', async () => {
    await purchase({ organizationId: OTHER_TEST_ORGANIZATION_ID });
    expect((await submit()).verification).toBe('none');
  });

  it('an edit from a version the retention run moved is refused 409', async () => {
    const id = await insertReview(h, {
      productId: SEED_PRODUCT_101_ID,
      salesChannelId: channelA,
      author: { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      overrides: {
        status: 'rejected',
        rejection_reason: 'spam',
        internal_note: 'kept for a while',
        status_changed_at: new Date(Date.now() - 3 * 365 * 86_400_000),
        version: 1,
      },
    });
    const retention = h.container.resolve<{ run(now: Date): Promise<unknown> }>('productReviewsRetentionService');
    await withSystemScope('product_reviews test: run the retention pass', () => retention.run(new Date()));
    expect((await readRows(h, `select "internal_note", "version" from "product_reviews" where "id" = ?`, [id]))[0]).toEqual({ internal_note: null, version: 2 });
    const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/me/product-reviews/${id}`, cookies: CUSTOMER, headers: ON_A, payload: { body: 'Edited', expectedVersion: 1 } });
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT');
  });

  it('markup in the title, the text, the display name and the reply comes back as the text it was', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/product-reviews',
      cookies: CUSTOMER,
      headers: ON_A,
      payload: { productId: SEED_PRODUCT_101_ID, rating: 5, title: MARKUP.title, body: MARKUP.body, displayName: MARKUP.displayName },
    });
    expect(created.statusCode, created.body).toBe(201);
    const own = productReviewOwnSchema.parse((created.json() as { data: unknown }).data);
    expect(own).toMatchObject({ title: MARKUP.title, body: MARKUP.body, displayName: MARKUP.displayName });

    const admin = (method: 'POST' | 'PUT' | 'GET', url: string, payload?: object) =>
      h.app.inject({ method, url: `/api/v1/admin/product-reviews/${own.id}${url}`, cookies: PR_ADMIN, ...(payload ? { payload } : {}) });
    expect((await admin('POST', '/approve', { expectedVersion: own.version })).statusCode).toBe(200);
    expect((await admin('PUT', '/reply', { body: MARKUP.reply })).statusCode).toBe(200);

    const detail = productReviewAdminDetailSchema.parse((await admin('GET', '')).json().data);
    expect(detail).toMatchObject({ title: MARKUP.title, body: MARKUP.body, displayName: MARKUP.displayName, reply: { body: MARKUP.reply } });
    const page = productReviewsPageSchema.parse(
      (await h.app.inject({ method: 'GET', url: `/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}`, headers: ON_A })).json().data,
    );
    expect(page.reviews).toHaveLength(1);
    expect(page.reviews[0]).toMatchObject({ title: MARKUP.title, body: MARKUP.body, displayName: MARKUP.displayName, reply: { body: MARKUP.reply } });
    // Stored as typed: nothing escaped on the way in either.
    expect((await readRows(h, `select "title", "body", "display_name", "reply_body" from "product_reviews" where "id" = ?`, [own.id]))[0]).toEqual({
      title: MARKUP.title,
      body: MARKUP.body,
      display_name: MARKUP.displayName,
      reply_body: MARKUP.reply,
    });
  });
});
