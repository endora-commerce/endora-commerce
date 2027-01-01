import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_REVIEWS_SETTING_CODES as CODES, productReviewsPageSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import {
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  insertReview,
  readRows,
  recountSummaries,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T042 — channel pools and tenants (research R-7; FR-030, FR-034;
 * Principles XI, XII).
 */

const AUTHOR = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const OTHER = { b2b_session: 'stub-customer-session-other-org' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };

describe('product_reviews — channel pools and tenants', () => {
  let h: BackendServerHandle;
  let channelA: string;
  let channelB: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestCustomer(h.em().fork());
    channelA = await channelIdOf(h, PR_CHANNEL_A);
    channelB = await channelIdOf(h, PR_CHANNEL_B);
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
    await resetReviewSettings(h);
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const idsOn = async (channelCode: string): Promise<string[]> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}`,
      headers: { 'x-sales-channel': channelCode },
    });
    expect(res.statusCode, res.body).toBe(200);
    return productReviewsPageSchema.parse(res.json().data).reviews.map((review) => review.id);
  };

  async function onBoth(): Promise<{ onA: string; onB: string }> {
    const onA = await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelA, author: AUTHOR });
    // Authorless: one author reviews a product once, across channels.
    const onB = await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelB, author: null });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    return { onA, onB };
  }

  it('a review of channel A is absent on B while their pools are their own', async () => {
    const { onA, onB } = await onBoth();
    expect(await idsOn(PR_CHANNEL_A)).toEqual([onA]);
    expect(await idsOn(PR_CHANNEL_B)).toEqual([onB]);
  });

  it('is present on B when both share, and an own channel never sees a shared one', async () => {
    const { onA, onB } = await onBoth();
    await setReviewSetting(h, CODES.CHANNEL_POOL, 'shared', [PR_CHANNEL_A, PR_CHANNEL_B]);
    expect((await idsOn(PR_CHANNEL_A)).sort()).toEqual([onA, onB].sort());
    expect((await idsOn(PR_CHANNEL_B)).sort()).toEqual([onA, onB].sort());

    await setReviewSetting(h, CODES.CHANNEL_POOL, 'own', [PR_CHANNEL_B]);
    expect(await idsOn(PR_CHANNEL_B)).toEqual([onB]);
    expect(await idsOn(PR_CHANNEL_A)).toEqual([onA]);
  });

  it('fails closed when the request’s channel does not resolve', async () => {
    await onBoth();
    for (const url of [`/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}`, `/api/v1/product-reviews/summaries?productIds=${SEED_PRODUCT_101_ID}`]) {
      const res = await h.app.inject({ method: 'GET', url, headers: { 'x-sales-channel': 'no_such_channel' } });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error.code).toBe('UNKNOWN_SALES_CHANNEL');
      expect(res.body).not.toContain('"reviews"');
      expect(res.body).not.toContain('"summaries"');
    }
  });

  it('a customer of another organisation cannot read, edit or delete the review', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/product-reviews',
      cookies: CUSTOMER,
      headers: { 'x-sales-channel': PR_CHANNEL_A },
      payload: { productId: SEED_PRODUCT_101_ID, rating: 5, title: 'Mine' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json().data as { id: string }).id;
    const headers = { 'x-sales-channel': PR_CHANNEL_A };

    const theirs = await h.app.inject({ method: 'GET', url: '/api/v1/me/product-reviews', cookies: OTHER, headers });
    expect(theirs.statusCode).toBe(200);
    expect(theirs.body).not.toContain(id);
    for (const res of [
      await h.app.inject({ method: 'PATCH', url: `/api/v1/me/product-reviews/${id}`, cookies: OTHER, headers, payload: { rating: 1, expectedVersion: 1 } }),
      await h.app.inject({ method: 'DELETE', url: `/api/v1/me/product-reviews/${id}`, cookies: OTHER, headers }),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('PRODUCT_REVIEW_NOT_FOUND');
    }
    expect(await readRows(h, `select "rating", "title" from "product_reviews" where "id" = ?`, [id])).toEqual([{ rating: 5, title: 'Mine' }]);
  });
});
