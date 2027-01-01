import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { clearProductReviews, insertReview, readRows } from '../../helpers/seed-product-reviews.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import type { RatingSummaryService } from '../../../../packages/modules/product_reviews/src/backend/services/rating-summary.service.js';

/** `specs/215-product-reviews/` T017 — the rating summaries, counted by Postgres (research R-10). */
describe('product_reviews rating summaries', () => {
  let h: BackendServerHandle;
  let summaries: RatingSummaryService;

  beforeAll(async () => {
    h = await setupBackendServer();
    summaries = h.container.resolve<RatingSummaryService>('productReviewsRatingSummaryService');
  }, 90_000);

  afterEach(() => clearProductReviews(h));

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const inScope = <T>(run: () => Promise<T>): Promise<T> => withSystemScope('product_reviews test: count', run);
  const recompute = (...productIds: string[]): Promise<void> =>
    inScope(() => h.em().fork().transactional((em) => summaries.recomputeProducts(em as never, productIds)));
  const stored = (productId: string) =>
    readRows(
      h,
      `select "sales_channel_id", "language", "review_count", "text_review_count", "rating_sum",
              array["count_1", "count_2", "count_3", "count_4", "count_5"] as "distribution",
              "verified_count", "unverified_storefront_count"
         from "product_review_rating_summaries" where "product_id" = ? order by "language"`,
      [productId],
    );
  const imported = { source: 'import' };

  it('writes one exact row per channel and language of the approved reviews', async () => {
    const productId = randomUUID();
    const salesChannelId = randomUUID();
    const review = (overrides: Record<string, unknown>) => insertReview(h, { productId, salesChannelId, overrides });
    await review({ rating: 5, title: 'Good', verified: true, verification_basis: 'order' });
    await review({ rating: 2, body: 'It broke.' });
    // Imported and without a basis: unverified, but not a storefront review.
    await review({ rating: 5, ...imported });
    await review({ rating: 1, language: 'pl', ...imported, verified: true, verification_basis: 'source' });
    await review({ rating: 1, status: 'pending' });
    await review({ rating: 1, status: 'rejected' });
    await insertReview(h, { productId: randomUUID(), salesChannelId });

    await recompute(productId);

    expect(await stored(productId)).toEqual([
      {
        sales_channel_id: salesChannelId,
        language: 'en',
        review_count: 3,
        text_review_count: 2,
        rating_sum: 12,
        distribution: [0, 1, 0, 0, 2],
        verified_count: 1,
        unverified_storefront_count: 1,
      },
      {
        sales_channel_id: salesChannelId,
        language: 'pl',
        review_count: 1,
        text_review_count: 0,
        rating_sum: 1,
        distribution: [1, 0, 0, 0, 0],
        verified_count: 1,
        unverified_storefront_count: 0,
      },
    ]);
  });

  it('drops the row that fell to zero and keeps the others', async () => {
    const productId = randomUUID();
    const salesChannelId = randomUUID();
    const only = await insertReview(h, { productId, salesChannelId, overrides: { language: 'pl' } });
    await insertReview(h, { productId, salesChannelId });
    await recompute(productId);
    expect((await stored(productId)).map((row) => row['language'])).toEqual(['en', 'pl']);

    await readRows(h, `update "product_reviews" set "status" = 'rejected' where "id" = ?`, [only]);
    await recompute(productId);
    expect((await stored(productId)).map((row) => row['language'])).toEqual(['en']);
  });

  it('refuses to count outside a transaction', async () => {
    await expect(inScope(() => summaries.recomputeProduct(h.em().fork() as never, randomUUID()))).rejects.toThrow(
      /needs a transaction/,
    );
  });

  it('serialises two concurrent decisions on one product, and both are counted', async () => {
    const productId = randomUUID();
    const salesChannelId = randomUUID();
    const ids = [
      await insertReview(h, { productId, salesChannelId, overrides: { status: 'pending' } }),
      await insertReview(h, { productId, salesChannelId, overrides: { status: 'pending' } }),
    ];
    // Both transactions have written before either counts: without the lock each would count itself alone.
    let written = 0;
    let release!: () => void;
    const bothWritten = new Promise<void>((resolve) => (release = resolve));
    const approve = (id: string) =>
      h.em().fork().transactional(async (em) => {
        await em
          .getConnection()
          .execute(`update "product_reviews" set "status" = 'approved' where "id" = ?`, [id], 'all', em.getTransactionContext());
        if (++written === 2) release();
        await bothWritten;
        await summaries.recomputeProduct(em as never, productId);
      });
    await inScope(() => Promise.all(ids.map(approve)));
    expect((await stored(productId))[0]).toMatchObject({ review_count: 2 });
  });

  it('lets two batches over the same products in opposite orders both finish (review N2)', async () => {
    const products = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const productId of products) await insertReview(h, { productId });
    for (let round = 0; round < 10; round += 1) {
      await Promise.all([recompute(...products), recompute(...[...products].reverse())]);
    }
    for (const productId of products) expect(await stored(productId)).toHaveLength(1);
  });

  describe('reading', () => {
    const [channelA, channelB, channelC] = [randomUUID(), randomUUID(), randomUUID()];
    const productId = randomUUID();
    const EMPTY = {
      reviewCount: 0,
      textReviewCount: 0,
      averageRating: null,
      distribution: [0, 0, 0, 0, 0],
      verifiedCount: 0,
      unverifiedStorefrontCount: 0,
    };

    async function seed(): Promise<void> {
      await insertReview(h, { productId, salesChannelId: channelA, overrides: { rating: 5, language: 'pl-PL' } });
      await insertReview(h, { productId, salesChannelId: channelA, overrides: { rating: 4, language: 'pl' } });
      await insertReview(h, { productId, salesChannelId: channelB, overrides: { rating: 4, title: 'Fine' } });
      await insertReview(h, { productId, salesChannelId: channelC, overrides: { rating: 1 } });
      await recompute(productId);
    }

    it('sums the channels of the pool and rounds the average to one decimal', async () => {
      await seed();
      expect(await summaries.readSummary({ productId, channelIds: [channelA, channelB] })).toEqual({
        reviewCount: 3,
        textReviewCount: 1,
        averageRating: 4.3,
        distribution: [0, 0, 0, 2, 1],
        verifiedCount: 0,
        unverifiedStorefrontCount: 3,
      });
    });

    it('matches a language by its primary tag', async () => {
      await seed();
      const inLanguage = (language: string) =>
        summaries.readSummary({ productId, channelIds: [channelA, channelB], language });
      expect(await inLanguage('pl')).toMatchObject({ reviewCount: 2, averageRating: 4.5 });
      expect(await inLanguage('pl-PL')).toMatchObject({ reviewCount: 2 });
      expect(await inLanguage('de')).toEqual(EMPTY);
    });

    it('answers an empty summary for a product without reviews and for an empty pool', async () => {
      await seed();
      expect(await summaries.readSummary({ productId: randomUUID(), channelIds: [channelA] })).toEqual(EMPTY);
      expect(await summaries.readSummary({ productId, channelIds: [] })).toEqual(EMPTY);
    });

    it('answers a listing with the products that have reviews, and no other', async () => {
      await seed();
      const without = randomUUID();
      const answered = await summaries.readListingSummaries([productId, without], { channelIds: [channelB, channelC] });
      expect([...answered.keys()]).toEqual([productId]);
      expect(answered.get(productId)).toMatchObject({ reviewCount: 2, averageRating: 2.5 });
      expect((await summaries.readListingSummaries([], { channelIds: [channelB] })).size).toBe(0);
    });
  });

  it('repairs the products whose rows drifted, and touches no other', async () => {
    const [right, wrong, missing, stale] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const productId of [right, wrong, missing]) await insertReview(h, { productId });
    const gone = await insertReview(h, { productId: stale });
    await recompute(right, wrong, stale);
    await readRows(h, `update "product_review_rating_summaries" set "rating_sum" = 1 where "product_id" = ?`, [wrong]);
    await readRows(h, `delete from "product_reviews" where "id" = ?`, [gone]);
    const updatedAt = () =>
      readRows(h, `select "updated_at" from "product_review_rating_summaries" where "product_id" = ?`, [right]);
    const before = await updatedAt();

    expect((await inScope(() => summaries.repairDrift())).sort()).toEqual([wrong, missing, stale].sort());

    expect((await stored(wrong))[0]).toMatchObject({ rating_sum: 4 });
    expect(await stored(missing)).toHaveLength(1);
    expect(await stored(stale)).toEqual([]);
    expect(await updatedAt()).toEqual(before);
    expect(await inScope(() => summaries.repairDrift())).toEqual([]);
  });
});
