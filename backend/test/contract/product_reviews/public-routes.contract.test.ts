import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  productReviewSummariesResponseSchema,
  productReviewsListingResponseSchema,
  productReviewsPageSchema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import {
  PR_ADMIN,
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  insertReview,
  insertUnlistedProduct,
  readRows,
  recountSummaries,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T041 — the public reads (contracts/storefront-api.md §1; FR-030 –
 * FR-034). The channel pools and the tenants are `scoping.test.ts`'s; the off state is
 * `off-state.test.ts`'s.
 */

const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const NOTHING = '00000000-0000-4000-8000-0000000215f1';
const AUTHOR = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

describe('product_reviews — public routes (storefront-api.md §1)', () => {
  let h: BackendServerHandle;
  let channelA: string;
  let channelB: string;
  let unlisted: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelA = await channelIdOf(h, PR_CHANNEL_A);
    channelB = await channelIdOf(h, PR_CHANNEL_B);
    unlisted = await insertUnlistedProduct(h);
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
    await resetReviewSettings(h);
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const read = (productId: string, query = '', headers: Record<string, string> = ON_A) =>
    h.app.inject({ method: 'GET', url: `/api/v1/product-reviews/products/${productId}${query}`, headers });
  const summaries = (ids: readonly string[]) =>
    h.app.inject({ method: 'GET', url: `/api/v1/product-reviews/summaries?productIds=${ids.join(',')}`, headers: ON_A });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  /** An authorless review (one author reviews a product once); `byAuthor` attributes it to the stub customer. */
  async function review(productId: string, overrides: Record<string, unknown> = {}, byAuthor = false): Promise<string> {
    return insertReview(h, { productId, salesChannelId: channelA, author: byAuthor ? AUTHOR : null, overrides });
  }

  it('answers the approved reviews only, newest first, without a session', async () => {
    const older = await review(SEED_PRODUCT_101_ID, { created_at: ago(30), rating: 5 });
    const newer = await review(SEED_PRODUCT_101_ID, { created_at: ago(10), rating: 3, title: 'T', body: 'B' });
    await review(SEED_PRODUCT_101_ID, { status: 'pending', created_at: ago(5) });
    await review(SEED_PRODUCT_101_ID, { status: 'rejected', rejection_reason: 'spam', created_at: ago(1) });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);

    const res = await read(SEED_PRODUCT_101_ID);
    expect(res.statusCode, res.body).toBe(200);
    const page = productReviewsPageSchema.parse(res.json().data);
    expect(page.reviews.map((r) => r.id)).toEqual([newer, older]);
    expect(page).toMatchObject({
      productId: SEED_PRODUCT_101_ID,
      offered: true,
      statementPolicy: 'signed_in',
      moderationMode: 'manual',
      verificationStatement: null,
      languageDisplay: 'all',
      page: 1,
      pageSize: 10,
      pageCount: 1,
    });
    // FR-033: the summary counts exactly what the page can list.
    expect(page.summary).toEqual({
      reviewCount: 2,
      textReviewCount: 1,
      averageRating: 4,
      distribution: [0, 0, 1, 0, 1],
      verifiedCount: 0,
    });
    expect(page.reviews[1]).toMatchObject({ verification: 'none', imported: false, editedByShop: false, reply: null });
  });

  it('carries no id of a person or an organisation anywhere in the body (FR-034)', async () => {
    const id = await review(SEED_PRODUCT_101_ID, { display_name: 'Stub C.', internal_note: 'S215-NOTE' }, true);
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    const res = await read(SEED_PRODUCT_101_ID);
    expect(res.body).not.toContain('S215-NOTE');
    const ids = new Set(res.body.match(UUID)?.map((value) => value.toLowerCase()));
    expect([...ids].sort()).toEqual([id, SEED_PRODUCT_101_ID].sort());
    expect(res.body).not.toContain(TEST_CUSTOMER_ID);
    expect(res.body).not.toContain(TEST_ORGANIZATION_ID);
  });

  it('answers a text as plain text, exactly as written', async () => {
    const text = '<script>alert(1)</script> & "quoted" <b>bold</b>';
    await review(SEED_PRODUCT_101_ID, { title: text, body: text });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    const [first] = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID)).json().data).reviews;
    expect(first).toMatchObject({ title: text, body: text });
  });

  it('pages by the channel’s page size, with a page count over the summary', async () => {
    await setReviewSetting(h, CODES.PAGE_SIZE, 2, [PR_CHANNEL_A]);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await review(SEED_PRODUCT_101_ID, { created_at: ago(50 - i) }));
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    const third = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID, '?page=3')).json().data);
    expect(third).toMatchObject({ page: 3, pageSize: 2, pageCount: 3 });
    expect(third.reviews.map((r) => r.id)).toEqual([ids[0]]);
    const past = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID, '?page=9')).json().data);
    expect(past.reviews).toEqual([]);
    expect((await read(SEED_PRODUCT_101_ID, '?page=0')).statusCode).toBe(400);
  });

  it('refuses a page size outside 1–50 without changing the stored channel value', async () => {
    const url = `/api/v1/admin/settings/${encodeURIComponent(CODES.PAGE_SIZE)}`;
    const payload = (value: number) => ({ scope: 'subset', salesChannelCodes: [PR_CHANNEL_A], value });
    const saved = await h.app.inject({ method: 'PUT', url: `${url}/value`, cookies: PR_ADMIN, payload: payload(12) });
    expect(saved.statusCode, saved.body).toBe(200);

    const rejected = await h.app.inject({ method: 'PUT', url: `${url}/value`, cookies: PR_ADMIN, payload: payload(200) });
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringMatching(/1.*50/),
      details: [{ path: 'value', issue: expect.stringMatching(/1.*50/) }],
    });

    const detail = await h.app.inject({ method: 'GET', url, cookies: PR_ADMIN });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().valuesByChannel.find((entry: { salesChannelCode: string }) => entry.salesChannelCode === PR_CHANNEL_A)?.value).toBe(12);
  });

  it('under `all`, puts the page language first; under `page_language`, shows only it', async () => {
    const english = await review(SEED_PRODUCT_101_ID, { language: 'en-US', created_at: ago(1) });
    const polish = await review(SEED_PRODUCT_101_ID, { language: 'pl-PL', created_at: ago(20) });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    // pl_retail's page language is pl-PL.
    const all = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID)).json().data);
    expect(all.reviews.map((r) => r.id)).toEqual([polish, english]);

    await setReviewSetting(h, CODES.LANGUAGE_DISPLAY, 'page_language', [PR_CHANNEL_A]);
    const only = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID)).json().data);
    expect(only.reviews.map((r) => r.id)).toEqual([polish]);
    expect(only.summary.reviewCount).toBe(1);
    expect(only.languageDisplay).toBe('page_language');
  });

  it('answers the badge from the stored basis', async () => {
    await review(SEED_PRODUCT_101_ID, { verified: true, verification_basis: 'order', created_at: ago(3) });
    await review(SEED_PRODUCT_101_ID, { source: 'import', verified: true, verification_basis: 'source', created_at: ago(2) });
    await review(SEED_PRODUCT_101_ID, { source: 'import', created_at: ago(1) });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    const page = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID)).json().data);
    expect(page.reviews.map(({ verification, imported }) => ({ verification, imported }))).toEqual([
      { verification: 'none', imported: true },
      { verification: 'source', imported: true },
      { verification: 'order', imported: false },
    ]);
    expect(page.summary.verifiedCount).toBe(2);
  });

  it('states verified buyers only when every pool channel collects so and no storefront review is unverified', async () => {
    await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
    await review(SEED_PRODUCT_101_ID, { verified: true, verification_basis: 'order' });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    expect((await read(SEED_PRODUCT_101_ID)).json().data.statementPolicy).toBe('verified_buyers');
    await review(SEED_PRODUCT_101_ID, { verified: false });
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    expect((await read(SEED_PRODUCT_101_ID)).json().data.statementPolicy).toBe('signed_in');
  });

  it('answers an unavailable product exactly as an unknown one', async () => {
    await review(unlisted);
    const unknown = await read(NOTHING);
    const hidden = await read(unlisted);
    expect(unknown.statusCode).toBe(404);
    expect(hidden.statusCode).toBe(404);
    const strip = (res: typeof unknown) => ({ ...res.json().error, requestId: undefined });
    expect(strip(unknown).code).toBe('PRODUCT_NOT_FOUND');
    expect(strip(hidden)).toEqual(strip(unknown));
  });

  it('answers 200, offered false and nothing else on a channel that offers no reviews', async () => {
    await review(SEED_PRODUCT_101_ID);
    await recountSummaries(h, [SEED_PRODUCT_101_ID]);
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
    const page = productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID)).json().data);
    expect(page).toMatchObject({
      offered: false,
      reviews: [],
      pageCount: 0,
      verificationStatement: null,
      summary: { reviewCount: 0, textReviewCount: 0, averageRating: null, distribution: [0, 0, 0, 0, 0], verifiedCount: 0 },
    });
    expect(productReviewSummariesResponseSchema.parse((await summaries([SEED_PRODUCT_101_ID])).json().data)).toEqual({ summaries: {} });
  });

  /**
   * T066a — the verification statement, its effective policy and the markers (FR-090, FR-092; research
   * R-27; review B1).
   */
  describe('the verification statement and the markers', () => {
    const statementOf = async () => productReviewsPageSchema.parse((await read(SEED_PRODUCT_101_ID)).json().data);
    const REDACTED = { redacted_at: ago(1), redacted_by_admin_user_id: '00000000-0000-4000-8000-0000000215f3', redaction_reason: 'personal_data' };

    it('answers the operator’s text for the page language, by primary language', async () => {
      // pl_retail's page language is pl-PL.
      await setReviewSetting(h, CODES.VERIFICATION_STATEMENT, { 'pl-PL': 'Sprawdzamy zamówienia.', 'en-US': 'We check orders.' }, [PR_CHANNEL_A]);
      expect((await statementOf()).verificationStatement).toBe('Sprawdzamy zamówienia.');
      await setReviewSetting(h, CODES.VERIFICATION_STATEMENT, { pl: 'Każda polska strona.' }, [PR_CHANNEL_A]);
      expect((await statementOf()).verificationStatement).toBe('Każda polska strona.');
    });

    it('answers null for a language without a text, and on a channel that offers no reviews', async () => {
      await setReviewSetting(h, CODES.VERIFICATION_STATEMENT, { 'en-US': 'We check orders.' }, [PR_CHANNEL_A]);
      expect((await statementOf()).verificationStatement).toBeNull();
      await setReviewSetting(h, CODES.VERIFICATION_STATEMENT, { 'pl-PL': 'Sprawdzamy zamówienia.' }, [PR_CHANNEL_A]);
      await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
      expect(await statementOf()).toMatchObject({ offered: false, verificationStatement: null });
    });

    it('refuses to store a statement that is not texts by language code', async () => {
      for (const value of ['We check.', { 'pl-PL': 7 }, { polish: 'Sprawdzamy.' }, { 'pl-PL': 'x'.repeat(1001) }]) {
        const res = await h.app.inject({
          method: 'PUT',
          url: `/api/v1/admin/settings/${encodeURIComponent(CODES.VERIFICATION_STATEMENT)}/value`,
          cookies: PR_ADMIN,
          payload: { scope: 'subset', salesChannelCodes: [PR_CHANNEL_A], value },
        });
        expect(res.statusCode, `${JSON.stringify(value).slice(0, 40)}: ${res.body}`).toBe(400);
      }
      expect((await statementOf()).verificationStatement).toBeNull();
    });

    it('marks each of the four kinds of review, and a redacted one (FR-092)', async () => {
      await review(SEED_PRODUCT_101_ID, { verified: true, verification_basis: 'order', created_at: ago(5) });
      await review(SEED_PRODUCT_101_ID, { source: 'import', verified: true, verification_basis: 'source', created_at: ago(4) });
      await review(SEED_PRODUCT_101_ID, { source: 'import', created_at: ago(3) });
      await review(SEED_PRODUCT_101_ID, { created_at: ago(2) });
      await review(SEED_PRODUCT_101_ID, { ...REDACTED, created_at: ago(1) });
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      const page = await statementOf();
      expect(page.reviews.map(({ verification, imported, editedByShop }) => ({ verification, imported, editedByShop }))).toEqual([
        { verification: 'none', imported: false, editedByShop: true },
        // A storefront review without a basis: *Not verified* (review B1).
        { verification: 'none', imported: false, editedByShop: false },
        { verification: 'none', imported: true, editedByShop: false },
        { verification: 'source', imported: true, editedByShop: false },
        { verification: 'order', imported: false, editedByShop: false },
      ]);
    });

    it('an own verified-buyers pool showing only verified or imported reviews states verified buyers', async () => {
      await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
      await review(SEED_PRODUCT_101_ID, { verified: true, verification_basis: 'order' });
      await review(SEED_PRODUCT_101_ID, { source: 'import' });
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      expect((await statementOf()).statementPolicy).toBe('verified_buyers');
    });

    it('a shared pool joining a signed-in channel states signed in, even when every visible review is verified', async () => {
      await setReviewSetting(h, CODES.CHANNEL_POOL, 'shared', [PR_CHANNEL_A, PR_CHANNEL_B]);
      await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
      await review(SEED_PRODUCT_101_ID, { verified: true, verification_basis: 'order' });
      await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelB, author: null, overrides: { verified: true, verification_basis: 'order' } });
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      const page = await statementOf();
      expect(page.summary.verifiedCount).toBe(2);
      expect(page.statementPolicy).toBe('signed_in');
      // Both channels collecting from verified buyers only: the statement can say so.
      await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_B]);
      expect((await statementOf()).statementPolicy).toBe('verified_buyers');
    });

    it('a channel switched to verified buyers states signed in while an unverified storefront review shows', async () => {
      const unverified = await review(SEED_PRODUCT_101_ID);
      await review(SEED_PRODUCT_101_ID, { verified: true, verification_basis: 'order' });
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      expect((await statementOf()).statementPolicy).toBe('signed_in');
      await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
      expect((await statementOf()).statementPolicy).toBe('signed_in');

      // Verified since: no unverified storefront review is visible any more.
      await readRows(h, `update "product_reviews" set "verified" = true, "verification_basis" = 'order' where "id" = ?`, [unverified]);
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      expect((await statementOf()).statementPolicy).toBe('verified_buyers');

      // Or deleted: an unverified one comes and goes.
      const later = await review(SEED_PRODUCT_101_ID);
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      expect((await statementOf()).statementPolicy).toBe('signed_in');
      await readRows(h, `delete from "product_reviews" where "id" = ?`, [later]);
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      expect((await statementOf()).statementPolicy).toBe('verified_buyers');
    });
  });

  describe('GET /summaries', () => {
    it('answers only the available products with a visible review', async () => {
      await review(SEED_PRODUCT_101_ID, { rating: 5 });
      await review(SEED_PRODUCT_101_ID, { rating: 2 });
      await review(SEED_PRODUCT_102_ID, { status: 'pending' });
      await review(unlisted, { rating: 5 });
      await recountSummaries(h, [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, unlisted]);
      const res = await summaries([SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID, unlisted, NOTHING, SEED_PRODUCT_101_ID]);
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewSummariesResponseSchema.parse(res.json().data)).toEqual({
        summaries: { [SEED_PRODUCT_101_ID]: { reviewCount: 2, averageRating: 3.5 } },
      });
    });

    it('answers nothing while listing stars are off', async () => {
      await review(SEED_PRODUCT_101_ID);
      await recountSummaries(h, [SEED_PRODUCT_101_ID]);
      await setReviewSetting(h, CODES.LISTING_STARS, false, [PR_CHANNEL_A]);
      expect((await summaries([SEED_PRODUCT_101_ID])).json().data).toEqual({ summaries: {} });
    });

    it('refuses no ids, a malformed id and more than 60', async () => {
      const many = Array.from({ length: 61 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      for (const res of [
        await h.app.inject({ method: 'GET', url: '/api/v1/product-reviews/summaries', headers: ON_A }),
        await summaries(['nope']),
        await summaries(many),
      ]) {
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('VALIDATION_FAILED');
      }
    });
  });

  describe('GET /listing (#2973)', () => {
    const listing = (headers: Record<string, string> = ON_A, cookies?: Record<string, string>) =>
      h.app.inject({ method: 'GET', url: '/api/v1/product-reviews/listing', headers, ...(cookies ? { cookies } : {}) });

    it('answers true by default, in the envelope, without a session', async () => {
      const res = await listing();
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewsListingResponseSchema.parse(res.json())).toEqual({ data: { listingStars: true } });
    });

    it('answers false while the channel’s listing stars are off, or while it offers no reviews', async () => {
      await setReviewSetting(h, CODES.LISTING_STARS, false, [PR_CHANNEL_A]);
      expect((await listing()).json()).toEqual({ data: { listingStars: false } });
      await setReviewSetting(h, CODES.LISTING_STARS, true, [PR_CHANNEL_A]);
      await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
      expect((await listing()).json()).toEqual({ data: { listingStars: false } });
    });

    it('takes no query and refuses a channel that does not resolve', async () => {
      const res = await listing({ 'x-sales-channel': 'no_such_channel' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('UNKNOWN_SALES_CHANNEL');
    });

    it('is cached as the other public reads are', async () => {
      const anonymous = await listing();
      expect(anonymous.headers['cache-control']).toBe('public, max-age=60');
      const signedIn = await listing(ON_A, { b2b_session: 'stub-customer-session' });
      expect(signedIn.statusCode, signedIn.body).toBe(200);
      expect(signedIn.headers['cache-control']).toBe('private, no-store');
    });
  });

  /**
   * contracts/storefront-api.md §1 *HTTP caching of the two public reads* (PR B3a): the answer depends
   * on the channel, the language and the audience, so a shared cache keeps one per channel and
   * language for the anonymous audience only, and never an identified reader's.
   */
  describe('HTTP caching', () => {
    const CUSTOMER = { b2b_session: 'stub-customer-session' };
    const VARY = ['x-sales-channel', 'host', 'accept-language', 'cookie', 'authorization'];
    const both = (cookies?: Record<string, string>) =>
      Promise.all([
        h.app.inject({ method: 'GET', url: `/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}`, headers: ON_A, ...(cookies ? { cookies } : {}) }),
        h.app.inject({ method: 'GET', url: `/api/v1/product-reviews/summaries?productIds=${SEED_PRODUCT_101_ID}`, headers: ON_A, ...(cookies ? { cookies } : {}) }),
      ]);

    it('an anonymous answer is public for a minute, kept apart per channel, host, language and credential', async () => {
      for (const res of await both()) {
        expect(res.statusCode, res.body).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=60');
        const vary = String(res.headers['vary']).toLowerCase().split(/\s*,\s*/);
        for (const header of VARY) expect(vary, header).toContain(header);
      }
    });

    it('keeps the cross-origin `Vary: Origin`: an answer for one shop origin is never served to another', async () => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}`,
        headers: { ...ON_A, origin: 'http://localhost:3000' },
      });
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
      const vary = String(res.headers['vary']).toLowerCase().split(/\s*,\s*/);
      expect(vary).toContain('origin');
      for (const header of VARY) expect(vary, header).toContain(header);
    });

    it('a signed-in reader’s answer is private and stored nowhere', async () => {
      for (const res of await both(CUSTOMER)) {
        expect(res.statusCode, res.body).toBe(200);
        expect(res.headers['cache-control']).toBe('private, no-store');
      }
    });

    it('a refusal is not made cacheable', async () => {
      const res = await read(NOTHING);
      expect(res.statusCode).toBe(404);
      expect(res.headers['cache-control'] ?? '').not.toMatch(/public/);
    });
  });
});
