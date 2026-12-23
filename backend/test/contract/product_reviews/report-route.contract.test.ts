import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_REVIEWS_SETTING_CODES as CODES, productReviewEligibilitySchema } from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  PR_ADMIN,
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  insertReview,
  insertUnlistedProduct,
  readRows,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import {
  OTHER_TEST_CUSTOMER_ID,
  OTHER_TEST_ORGANIZATION_ID,
  TEST_CUSTOMER_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T065 — `POST /api/v1/product-reviews/:id/reports`
 * (contracts/storefront-api.md §2; User Story 5, FR-040, FR-041). The Command's own rules are
 * `review-report.command.test.ts`'s.
 */

const AUTHOR = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const AUTHOR_SESSION = { b2b_session: 'stub-customer-session' };
const REPORTER_SESSION = { b2b_session: 'stub-customer-session-other-org' };
const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const NOTHING = '00000000-0000-4000-8000-0000000215f2';

describe('product_reviews — reporting a review (storefront-api.md §2)', () => {
  let h: BackendServerHandle;
  let channelA: string;
  let channelB: string;
  let unlisted: string;

  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
    await seedOtherTestCustomer(h.em().fork());
    channelA = await channelIdOf(h, PR_CHANNEL_A);
    channelB = await channelIdOf(h, PR_CHANNEL_B);
    unlisted = await insertUnlistedProduct(h);
  }, 120_000);

  afterEach(async () => {
    await readRows(h, `delete from "product_review_reports"`);
    await clearProductReviews(h);
    await resetReviewSettings(h);
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  /** `null` cookies: no session at all. */
  const report = (reviewId: string, payload: unknown = { reason: 'spam' }, cookies: Record<string, string> | null = REPORTER_SESSION) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/product-reviews/${reviewId}/reports`,
      headers: ON_A,
      payload: payload as object,
      ...(cookies ? { cookies } : {}),
    });
  const review = (overrides: Record<string, unknown> = {}, productId = SEED_PRODUCT_101_ID) =>
    insertReview(h, { productId, salesChannelId: channelA, author: AUTHOR, overrides });
  const reportsOf = (reviewId: string) =>
    readRows<{ customer_account_id: string; organization_id: string; reason: string; status: string }>(
      h,
      `select "customer_account_id", "organization_id", "reason", "status" from "product_review_reports" where "product_review_id" = ?`,
      [reviewId],
    );
  const openCountOf = async (reviewId: string) =>
    (await readRows<{ open_report_count: number }>(h, `select "open_report_count" from "product_reviews" where "id" = ?`, [reviewId]))[0]
      ?.open_report_count;
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error;

  it('answers 401 without a session, a malformed body too, and writes nothing', async () => {
    const id = await review();
    for (const payload of [{ reason: 'spam' }, { reason: 'nonsense' }]) {
      const res = await report(id, payload, null);
      expect(res.statusCode, res.body).toBe(401);
    }
    expect(await reportsOf(id)).toEqual([]);
  });

  it('answers 204 to the first report and to a repeat, stores one report and counts it once', async () => {
    const id = await review();
    const first = await report(id, { reason: 'offensive' });
    expect(first.statusCode, first.body).toBe(204);
    expect(first.body).toBe('');
    expect(first.headers['cache-control']).toBe('private, no-store');
    const repeat = await report(id, { reason: 'other' });
    expect(repeat.statusCode, repeat.body).toBe(204);
    expect(await reportsOf(id)).toEqual([
      { customer_account_id: OTHER_TEST_CUSTOMER_ID, organization_id: OTHER_TEST_ORGANIZATION_ID, reason: 'offensive', status: 'open' },
    ]);
    expect(await openCountOf(id)).toBe(1);
  });

  it('stores one report when the same shopper sends two at the same moment', async () => {
    const id = await review();
    const answers = await Promise.all([report(id), report(id), report(id, { reason: 'other' })]);
    expect(answers.map((res) => res.statusCode)).toEqual([204, 204, 204]);
    expect(await reportsOf(id)).toHaveLength(1);
    expect(await openCountOf(id)).toBe(1);
  });

  it('leaves the review public and its version alone: a report hides nothing (FR-041)', async () => {
    const id = await review();
    const [before] = await readRows<{ status: string; version: number }>(h, `select "status", "version" from "product_reviews" where "id" = ?`, [id]);
    expect((await report(id)).statusCode).toBe(204);
    const [after] = await readRows<{ status: string; version: number }>(h, `select "status", "version" from "product_reviews" where "id" = ?`, [id]);
    expect(after).toEqual(before);
  });

  it('answers 422 PRODUCT_REVIEW_OWN_REVIEW to the author, and writes nothing', async () => {
    const id = await review();
    const res = await report(id, { reason: 'spam' }, AUTHOR_SESSION);
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res).code).toBe('PRODUCT_REVIEW_OWN_REVIEW');
    expect(await reportsOf(id)).toEqual([]);
    expect(await openCountOf(id)).toBe(0);
  });

  it('answers 404 PRODUCT_REVIEW_NOT_FOUND for a review not visible on the request channel', async () => {
    const cases: Record<string, string> = {
      unknown: NOTHING,
      malformed: 'not-a-uuid',
      pending: await review({ status: 'pending' }, SEED_PRODUCT_102_ID),
      rejected: await insertReview(h, {
        productId: SEED_PRODUCT_101_ID,
        salesChannelId: channelA,
        author: null,
        overrides: { status: 'rejected', rejection_reason: 'spam' },
      }),
      'written on a channel outside the pool': await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelB, author: null }),
      'of an unavailable product': await insertReview(h, { productId: unlisted, salesChannelId: channelA, author: null }),
    };
    const reference = await report(NOTHING);
    for (const [name, id] of Object.entries(cases)) {
      const res = await report(id);
      expect(res.statusCode, `${name}: ${res.body}`).toBe(404);
      expect({ ...errorOf(res), requestId: undefined }, name).toEqual({ ...errorOf(reference), requestId: undefined });
      expect(errorOf(res).code, name).toBe('PRODUCT_REVIEW_NOT_FOUND');
    }
    expect(await readRows(h, `select 1 from "product_review_reports"`)).toEqual([]);
  });

  it('answers 404 on a channel that does not offer reviews', async () => {
    const id = await review();
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
    const res = await report(id);
    expect(res.statusCode).toBe(404);
    expect(errorOf(res).code).toBe('PRODUCT_REVIEW_NOT_FOUND');
  });

  it('refuses a reason outside the closed set, and a body naming anything else', async () => {
    const id = await review();
    for (const payload of [{}, { reason: 'rating' }, { reason: 'spam', customerAccountId: OTHER_TEST_CUSTOMER_ID }]) {
      const res = await report(id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_FAILED');
    }
    expect(await reportsOf(id)).toEqual([]);
  });

  it('keeps the reporter off the review screens and out of the audit state; the audit entry names its actor', async () => {
    const from = new Date(Date.now() - 1000);
    const id = await review();
    expect((await report(id, { reason: 'personal_data' })).statusCode).toBe(204);
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/admin/product-reviews/${id}`, cookies: PR_ADMIN });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.body).not.toContain(OTHER_TEST_CUSTOMER_ID);
    expect(detail.body).not.toContain(OTHER_TEST_ORGANIZATION_ID);
    expect((detail.json() as { data: { openReportCount: number; reports: unknown[] } }).data).toMatchObject({
      openReportCount: 1,
      reports: [{ reason: 'personal_data', status: 'open' }],
    });
    const entries = (await h.auditLogService.query({ action: 'product_review.report' })).filter((entry) => entry.actedAt >= from);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ objectType: 'product_review', objectId: id, actorCustomerAccountId: OTHER_TEST_CUSTOMER_ID });
    expectNoAuditValues(entries as never, [OTHER_TEST_CUSTOMER_ID, OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID]);
  });

  it('offers reporting to a signed-in shopper on a channel that offers reviews', async () => {
    const eligibility = async () =>
      productReviewEligibilitySchema.parse(
        (
          await h.app.inject({
            method: 'GET',
            url: `/api/v1/product-reviews/products/${SEED_PRODUCT_101_ID}/eligibility`,
            cookies: REPORTER_SESSION,
            headers: ON_A,
          })
        ).json().data,
      );
    expect((await eligibility()).canReport).toBe(true);
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
    expect((await eligibility()).canReport).toBe(false);
  });

  it('refuses a session an administrator opened on the shopper’s behalf, and writes nothing', async () => {
    const id = await review();
    const started = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${OTHER_TEST_ORGANIZATION_ID}/impersonate`,
      payload: { customerAccountId: OTHER_TEST_CUSTOMER_ID },
      cookies: PR_ADMIN,
    });
    expect(started.statusCode, started.body).toBe(200);
    const session = started.cookies.find((cookie) => cookie.name === 'b2b_session')?.value;
    const res = await report(id, { reason: 'spam' }, { b2b_session: session! });
    expect(res.statusCode, res.body).toBe(403);
    expect(errorOf(res).code).toBe('PRODUCT_REVIEW_ON_BEHALF_REFUSED');
    expect(await reportsOf(id)).toEqual([]);
  });

  it('answers 503 MODULE_DISABLED while the module is off, and writes nothing', async () => {
    const id = await review();
    for (const axis of ['deactivated', 'platform-unavailable'] as const) {
      await withModuleOff('product_reviews', axis, async () => {
        const res = await report(id);
        expect(res.statusCode, `${axis}: ${res.body}`).toBe(503);
        expect(errorOf(res).code).toBe('MODULE_DISABLED');
      });
    }
    expect(await reportsOf(id)).toEqual([]);
  });

  // Last: it spends the reporter's bucket, which lives in this process.
  it('limits reports per account, refused ones included', async () => {
    const id = await review();
    let last = await report(NOTHING);
    for (let sent = 1; sent < 60 && last.statusCode !== 429; sent += 1) last = await report(NOTHING);
    if (last.statusCode !== 429) last = await report(id);
    expect(last.statusCode, last.body).toBe(429);
    expect(errorOf(last).code).toBe('RATE_LIMITED');
    expect(await reportsOf(id)).toEqual([]);
    // Another account has its own limit.
    expect((await report(id, { reason: 'spam' }, AUTHOR_SESSION)).statusCode).toBe(422);
  });
});
