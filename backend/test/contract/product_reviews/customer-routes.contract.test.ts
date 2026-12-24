import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  productReviewEligibilitySchema,
  productReviewOwnPageSchema,
  productReviewOwnSchema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import {
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  insertAuthorWrite,
  insertUnlistedProduct,
  readRows,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import { OTHER_TEST_CUSTOMER_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T040 — the signed-in customer's routes (contracts/storefront-api.md §2;
 * FR-010 – FR-018). What the Commands write and record is `review-submission.test.ts`'s; the off
 * state is `off-state.test.ts`'s.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const OTHER = { b2b_session: 'stub-customer-session-other-org' };
const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const ON_B = { 'x-sales-channel': PR_CHANNEL_B };
const NOTHING = '00000000-0000-4000-8000-0000000215f0';

describe('product_reviews — customer routes (storefront-api.md §2)', () => {
  let h: BackendServerHandle;
  let unlisted: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestCustomer(h.em().fork());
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

  const submit = (payload: unknown, cookies: Record<string, string> = CUSTOMER, headers = ON_A) =>
    h.app.inject({ method: 'POST', url: '/api/v1/product-reviews', cookies, headers, payload: payload as object });
  const edit = (id: string, payload: unknown, cookies: Record<string, string> = CUSTOMER) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/me/product-reviews/${id}`, cookies, headers: ON_A, payload: payload as object });
  const remove = (id: string, cookies: Record<string, string> = CUSTOMER) =>
    h.app.inject({ method: 'DELETE', url: `/api/v1/me/product-reviews/${id}`, cookies, headers: ON_A });
  const mine = (cookies: Record<string, string> = CUSTOMER, headers = ON_A) =>
    h.app.inject({ method: 'GET', url: '/api/v1/me/product-reviews', cookies, headers });
  const eligibility = (productId: string, cookies: Record<string, string> = CUSTOMER) =>
    h.app.inject({ method: 'GET', url: `/api/v1/product-reviews/products/${productId}/eligibility`, cookies, headers: ON_A });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: Record<string, unknown> } }).error;

  it('answers 401 to every customer route without a session: there is no anonymous submission', async () => {
    const anonymous = [
      { method: 'GET' as const, url: `/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}/eligibility` },
      { method: 'POST' as const, url: '/api/v1/product-reviews', payload: { productId: SEED_PRODUCT_101_ID, rating: 5 } },
      // A malformed body too: the session is asked first.
      { method: 'POST' as const, url: '/api/v1/product-reviews', payload: { rating: 'x' } },
      { method: 'GET' as const, url: '/api/v1/me/product-reviews' },
      { method: 'PATCH' as const, url: `/api/v1/me/product-reviews/${NOTHING}`, payload: { rating: 1, expectedVersion: 1 } },
      { method: 'DELETE' as const, url: `/api/v1/me/product-reviews/${NOTHING}` },
    ];
    for (const probe of anonymous) {
      const res = await h.app.inject({ ...probe, headers: ON_A });
      expect(res.statusCode, `${probe.method} ${probe.url}`).toBe(401);
    }
    expect(await readRows(h, `select 1 from "product_reviews"`)).toEqual([]);
  });

  it('POST answers 201 with the author’s own review, stamped by the server', async () => {
    const res = await submit({ productId: SEED_PRODUCT_101_ID, rating: 4, title: 'Solid', body: 'Works.' });
    expect(res.statusCode, res.body).toBe(201);
    const review = productReviewOwnSchema.parse((res.json() as { data: unknown }).data);
    expect(review).toMatchObject({
      productId: SEED_PRODUCT_101_ID,
      rating: 4,
      title: 'Solid',
      body: 'Works.',
      displayName: 'Stub C.',
      status: 'pending',
      rejectionReason: null,
      salesChannelId: await channelIdOf(h, PR_CHANNEL_A),
      verification: 'none',
      imported: false,
      editedByShop: false,
      reply: null,
      version: 1,
      productName: expect.any(String),
      productPath: expect.stringContaining('/p/'),
    });
  });

  it('answers an unavailable product exactly as an unknown one (FR-015)', async () => {
    const unknown = await submit({ productId: NOTHING, rating: 5 });
    const hidden = await submit({ productId: unlisted, rating: 5 });
    expect(unknown.statusCode).toBe(404);
    expect(hidden.statusCode).toBe(404);
    expect(errorOf(unknown).code).toBe('PRODUCT_NOT_FOUND');
    expect({ ...errorOf(hidden), requestId: undefined }).toEqual({ ...errorOf(unknown), requestId: undefined });
    expect((await eligibility(unlisted)).statusCode).toBe(404);
  });

  it('answers 404 PRODUCT_REVIEWS_NOT_OFFERED on a channel that offers no reviews', async () => {
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
    const res = await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 });
    expect(res.statusCode).toBe(404);
    expect(errorOf(res).code).toBe('PRODUCT_REVIEWS_NOT_OFFERED');
    expect((await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 }, CUSTOMER, ON_B)).statusCode).toBe(201);
    const answer = productReviewEligibilitySchema.parse((await eligibility(SEED_PRODUCT_102_ID)).json().data);
    expect(answer).toMatchObject({ canReview: false, reason: 'not_offered' });
  });

  describe('a session an administrator opened on the customer’s behalf (FR-010a)', () => {
    const start = async (): Promise<Record<string, string>> => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
        payload: { customerAccountId: TEST_CUSTOMER_ID },
        cookies: { b2b_session: 'stub-admin-session' },
      });
      expect(res.statusCode, res.body).toBe(200);
      const session = res.cookies.find((cookie) => cookie.name === 'b2b_session')?.value;
      expect(session).toBeTruthy();
      return { b2b_session: session! };
    };
    const snapshot = () => readRows(h, `select * from "product_reviews" order by "id"`);
    const writes = () => readRows(h, `select "id" from "product_review_author_writes"`);

    it('refuses to write, edit and delete a review, and changes nothing', async () => {
      const own = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 4 })).json().data as { id: string };
      const [reviewsBefore, writesBefore] = [await snapshot(), await writes()];
      const onBehalf = await start();
      const attempts = {
        create: await submit({ productId: SEED_PRODUCT_102_ID, rating: 5 }, onBehalf),
        // Asked before anything is validated, so a malformed body answers the same.
        malformed: await submit({ rating: 'x' }, onBehalf),
        edit: await edit(own.id, { rating: 1, expectedVersion: 1 }, onBehalf),
        delete: await remove(own.id, onBehalf),
      };
      for (const [name, res] of Object.entries(attempts)) {
        expect(res.statusCode, `${name}: ${res.body}`).toBe(403);
        expect(errorOf(res).code, name).toBe('PRODUCT_REVIEW_ON_BEHALF_REFUSED');
        expect(res.headers['cache-control'], name).toBe('private, no-store');
      }
      expect(await snapshot()).toEqual(reviewsBefore);
      expect(await writes()).toEqual(writesBefore);
    });

    it('words the refusal in the reader’s language', async () => {
      const onBehalf = await start();
      const message = async (language: string) => {
        const res = await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 }, onBehalf, { ...ON_A, 'accept-language': language } as typeof ON_A);
        return (res.json() as { error: { message: string } }).error.message;
      };
      expect(await message('en')).toBe('Only the customer can write, edit, delete or report reviews. It cannot be done from a session opened on their behalf.');
      expect(await message('pl')).toBe('Opinie może pisać, zmieniać, usuwać i zgłaszać tylko klient. Nie można tego zrobić w sesji otwartej w jego imieniu.');
    });

    it('still reads the customer’s reviews, and eligibility says why the form is unavailable', async () => {
      await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
      const onBehalf = await start();
      expect((await mine(onBehalf)).statusCode).toBe(200);
      const answer = productReviewEligibilitySchema.parse((await eligibility(SEED_PRODUCT_101_ID, onBehalf)).json().data);
      expect(answer).toMatchObject({ canReview: false, reason: 'on_behalf', wouldBeVerified: null, canReport: false });
    });
  });

  it('refuses a body that names what the server decides (data-model §7)', async () => {
    for (const field of ['customerAccountId', 'organizationId', 'verified', 'status', 'salesChannelId', 'language']) {
      const res = await submit({ productId: SEED_PRODUCT_101_ID, rating: 5, [field]: field === 'verified' ? true : NOTHING });
      expect(res.statusCode, field).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_FAILED');
    }
    expect(await readRows(h, `select 1 from "product_reviews"`)).toEqual([]);
  });

  it('eligibility: ok, then already reviewed with the review’s id', async () => {
    const first = productReviewEligibilitySchema.parse((await eligibility(SEED_PRODUCT_101_ID)).json().data);
    expect(first).toEqual({
      canReview: true,
      reason: 'ok',
      existingReviewId: null,
      wouldBeVerified: null,
      defaultDisplayName: 'Stub C.',
      // A signed-in shopper may report the reviews on the page (User Story 5).
      canReport: true,
    });
    const created = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string };
    expect(productReviewEligibilitySchema.parse((await eligibility(SEED_PRODUCT_101_ID)).json().data)).toMatchObject({
      canReview: false,
      reason: 'already_reviewed',
      existingReviewId: created.id,
    });
  });

  /**
   * Review of PR B2, item 1: an account without a name is given none, in no language. The review is
   * stored without a display name, which every reader's storefront shows as *Anonymous customer*.
   */
  it('proposes no display name for an account without one, and stores the review without one', async () => {
    const account = { id: OTHER_TEST_CUSTOMER_ID };
    const [before] = await readRows<{ first_name: string; last_name: string }>(h, `select "first_name", "last_name" from "customer_accounts" where "id" = ?`, [account.id]);
    await readRows(h, `update "customer_accounts" set "first_name" = '', "last_name" = '' where "id" = ?`, [account.id]);
    try {
      const answer = productReviewEligibilitySchema.parse((await eligibility(SEED_PRODUCT_102_ID, OTHER)).json().data);
      expect(answer.defaultDisplayName).toBeNull();
      const created = await submit({ productId: SEED_PRODUCT_102_ID, rating: 4 }, OTHER);
      expect(created.statusCode, created.body).toBe(201);
      expect(productReviewOwnSchema.parse(created.json().data).displayName).toBeNull();
      expect(await readRows(h, `select "display_name" from "product_reviews" where "customer_account_id" = ?`, [account.id])).toEqual([{ display_name: null }]);
    } finally {
      await readRows(h, `update "customer_accounts" set "first_name" = ?, "last_name" = ? where "id" = ?`, [before!.first_name, before!.last_name, account.id]);
    }
  });

  it('stores no name when the author empties the field, on a new review and on an edit (FR-011)', async () => {
    const own = async (res: Awaited<ReturnType<typeof submit>>) => productReviewOwnSchema.parse((res.json() as { data: unknown }).data);
    expect((await own(await submit({ productId: SEED_PRODUCT_101_ID, rating: 5, displayName: '' }))).displayName).toBeNull();
    const named = await own(await submit({ productId: SEED_PRODUCT_102_ID, rating: 5 }));
    expect(named.displayName).toBe('Stub C.');
    const edited = await own(await edit(named.id, { displayName: ' ', expectedVersion: named.version }));
    expect(edited).toMatchObject({ displayName: null, version: named.version + 1 });
  });

  it('eligibility computes wouldBeVerified only on a verified-buyers channel (review S13)', async () => {
    await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
    expect(productReviewEligibilitySchema.parse((await eligibility(SEED_PRODUCT_103_ID)).json().data)).toMatchObject({
      canReview: false,
      reason: 'purchase_required',
      wouldBeVerified: false,
    });
  });

  it('a second review of a product is refused 409 with the first one’s id', async () => {
    const first = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string };
    // On another channel too: one review per product across channels (FR-014).
    const second = await submit({ productId: SEED_PRODUCT_101_ID, rating: 1 }, CUSTOMER, ON_B);
    expect(second.statusCode).toBe(409);
    expect(errorOf(second)).toMatchObject({ code: 'PRODUCT_REVIEW_ALREADY_EXISTS', details: { reviewId: first.id } });
  });

  it('PATCH and DELETE answer 429 once the shared cap of 30 writes a day is reached (FR-016)', async () => {
    const review = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string; version: number };
    for (let i = 0; i < 29; i += 1) await insertAuthorWrite(h, TEST_CUSTOMER_ID);
    const patched = await edit(review.id, { rating: 3, expectedVersion: review.version });
    const deleted = await remove(review.id);
    const posted = await submit({ productId: SEED_PRODUCT_102_ID, rating: 5 });
    for (const res of [patched, deleted, posted]) {
      expect(res.statusCode, res.body).toBe(429);
      expect(errorOf(res).code).toBe('PRODUCT_REVIEW_RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    }
  });

  it('GET /me lists only the caller’s reviews, across channels, with the rejection reason and never the note', async () => {
    const onA = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string };
    const onB = (await submit({ productId: SEED_PRODUCT_102_ID, rating: 2 }, CUSTOMER, ON_B)).json().data as { id: string };
    await submit({ productId: SEED_PRODUCT_103_ID, rating: 3 }, OTHER);
    await readRows(
      h,
      `update "product_reviews" set "status" = 'rejected', "rejection_reason" = 'spam', "internal_note" = 'S215-NOTE' where "id" = ?`,
      [onB.id],
    );
    const res = await mine();
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('S215-NOTE');
    const page = productReviewOwnPageSchema.parse(res.json().data);
    expect(page.reviews.map((review) => review.id).sort()).toEqual([onA.id, onB.id].sort());
    expect(page.reviews.find((review) => review.id === onB.id)).toMatchObject({ status: 'rejected', rejectionReason: 'spam' });
    expect(page.reviews[0]!.id).toBe(onB.id);
  });

  it('PATCH and DELETE of another customer’s review answer as a missing one', async () => {
    const theirs = (await submit({ productId: SEED_PRODUCT_103_ID, rating: 3 }, OTHER)).json().data as { id: string };
    for (const res of [
      await edit(theirs.id, { rating: 1, expectedVersion: 1 }),
      await edit(NOTHING, { rating: 1, expectedVersion: 1 }),
      await remove(theirs.id),
      await remove(NOTHING),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(errorOf(res).code).toBe('PRODUCT_REVIEW_NOT_FOUND');
    }
    expect((await readRows(h, `select "rating" from "product_reviews" where "id" = ?`, [theirs.id]))[0]).toEqual({ rating: 3 });
  });

  it('PATCH with a version that is not the review’s answers 409 VERSION_CONFLICT', async () => {
    const review = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string };
    const res = await edit(review.id, { rating: 2, expectedVersion: 7 });
    expect(res.statusCode).toBe(409);
    expect(errorOf(res).code).toBe('VERSION_CONFLICT');
  });

  it('PATCH answers the edited review and DELETE answers 204', async () => {
    const review = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5, title: 'Old' })).json().data as { id: string };
    const edited = await edit(review.id, { title: 'New', expectedVersion: 1 });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(productReviewOwnSchema.parse(edited.json().data)).toMatchObject({ title: 'New', version: 2 });
    const deleted = await remove(review.id);
    expect(deleted.statusCode).toBe(204);
    expect(await readRows(h, `select 1 from "product_reviews" where "id" = ?`, [review.id])).toEqual([]);
  });
});
