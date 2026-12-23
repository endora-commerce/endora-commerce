import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEW_EVENTS,
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  ProductReviewSubmittedEventV1Schema,
} from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import {
  PR_CHANNEL_A,
  channelIdOf,
  clearProductReviews,
  deletePurchases,
  insertAuthorWrite,
  insertPurchase,
  readRows,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T039 — what the author's Commands decide against Postgres: the
 * per-account lock under concurrency, one review per product, the shared cap of author writes,
 * verification from real orders, the summary recount, the audit entries and the events. The Command
 * logic over a fake `EntityManager` is `review-submission.command.test.ts`'s.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const AUTHOR = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };

describe('product_reviews — the author’s Commands against Postgres', () => {
  let h: BackendServerHandle;
  let channelA: string;
  const orders: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    channelA = await channelIdOf(h, PR_CHANNEL_A);
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
    await resetReviewSettings(h);
    await deletePurchases(h, orders.splice(0));
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const submit = (payload: Record<string, unknown>) =>
    h.app.inject({ method: 'POST', url: '/api/v1/product-reviews', cookies: CUSTOMER, headers: ON_A, payload });
  const authorWrites = async () =>
    Number((await readRows<{ n: string }>(h, `select count(*) as "n" from "product_review_author_writes"`))[0]!.n);

  it('a concurrent double submit of one product lets exactly one through; the other is told which', async () => {
    const answers = await Promise.all([submit({ productId: SEED_PRODUCT_101_ID, rating: 5 }), submit({ productId: SEED_PRODUCT_101_ID, rating: 1 })]);
    const statuses = answers.map((res) => res.statusCode).sort();
    expect(statuses).toEqual([201, 409]);
    const created = answers.find((res) => res.statusCode === 201)!.json().data as { id: string };
    const refused = answers.find((res) => res.statusCode === 409)!.json().error;
    expect(refused).toMatchObject({ code: 'PRODUCT_REVIEW_ALREADY_EXISTS', details: { reviewId: created.id } });
    expect(await readRows(h, `select "id" from "product_reviews"`)).toEqual([{ id: created.id }]);
    expect(await authorWrites()).toBe(1);
  });

  it('concurrent writes at the cap: exactly 30 are admitted', async () => {
    for (let i = 0; i < 28; i += 1) await insertAuthorWrite(h, TEST_CUSTOMER_ID);
    const answers = await Promise.all(
      [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID].map((productId) => submit({ productId, rating: 4 })),
    );
    expect(answers.map((res) => res.statusCode).sort()).toEqual([201, 201, 429]);
    expect(await authorWrites()).toBe(30);
  });

  it('two concurrent edits from one version: one lands, the other is told the review moved', async () => {
    const created = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 4 })).json().data as { id: string };
    const edit = (body: string) =>
      h.app.inject({
        method: 'PATCH',
        url: `/api/v1/me/product-reviews/${created.id}`,
        cookies: CUSTOMER,
        headers: ON_A,
        payload: { body, expectedVersion: 1 },
      });
    const answers = await Promise.all([edit('first'), edit('second')]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const landed = answers.find((res) => res.statusCode === 200)!.json().data as { body: string };
    expect(answers.find((res) => res.statusCode === 409)!.json().error).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await readRows(h, `select "body", "version" from "product_reviews"`)).toEqual([{ body: landed.body, version: 2 }]);
    expect(await authorWrites()).toBe(2);
  });

  it('two concurrent deletes of one review: one deletes it, the other finds nothing', async () => {
    const created = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 4 })).json().data as { id: string };
    const remove = () =>
      h.app.inject({ method: 'DELETE', url: `/api/v1/me/product-reviews/${created.id}`, cookies: CUSTOMER, headers: ON_A });
    const answers = await Promise.all([remove(), remove()]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([204, 404]);
    expect(await authorWrites()).toBe(2);
  });

  it('submits, edits and deletes count together: the loop hits the cap', async () => {
    for (let i = 0; i < 27; i += 1) await insertAuthorWrite(h, TEST_CUSTOMER_ID);
    const created = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 4 })).json().data as { id: string };
    const edited = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/me/product-reviews/${created.id}`,
      cookies: CUSTOMER,
      headers: ON_A,
      payload: { rating: 2, expectedVersion: 1 },
    });
    expect(edited.statusCode).toBe(200);
    const deleted = await h.app.inject({ method: 'DELETE', url: `/api/v1/me/product-reviews/${created.id}`, cookies: CUSTOMER, headers: ON_A });
    expect(deleted.statusCode).toBe(204);
    expect((await readRows(h, `select "action" from "product_review_author_writes" where "action" <> 'submit' order by "at"`)).map((r) => r['action'])).toEqual([
      'edit',
      'delete',
    ]);
    const again = await submit({ productId: SEED_PRODUCT_101_ID, rating: 4 });
    expect(again.statusCode).toBe(429);
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('verifies from a paid order the author placed, and not from one awaiting payment (ruling S2)', async () => {
    orders.push(await insertPurchase(h, { ...AUTHOR, salesChannelId: channelA, productId: SEED_PRODUCT_101_ID }));
    orders.push(
      await insertPurchase(h, { ...AUTHOR, salesChannelId: channelA, productId: SEED_PRODUCT_102_ID, paymentStatus: 'awaiting_payment' }),
    );
    const paid = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string; verification: string };
    const unpaid = (await submit({ productId: SEED_PRODUCT_102_ID, rating: 5 })).json().data as { id: string; verification: string };
    expect(paid.verification).toBe('order');
    expect(unpaid.verification).toBe('none');
    const [row] = await readRows(
      h,
      `select "verified", "verification_basis", "verified_order_id", "verified_returns_checked", "customer_account_id", "organization_id"
         from "product_reviews" where "id" = ?`,
      [paid.id],
    );
    expect(row).toEqual({
      verified: true,
      verification_basis: 'order',
      verified_order_id: orders[0],
      verified_returns_checked: true,
      customer_account_id: TEST_CUSTOMER_ID,
      organization_id: TEST_ORGANIZATION_ID,
    });

    await setReviewSetting(h, CODES.SUBMISSION_POLICY, 'verified_buyers', [PR_CHANNEL_A]);
    const refused = await submit({ productId: SEED_PRODUCT_103_ID, rating: 5 });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.code).toBe('PRODUCT_REVIEW_PURCHASE_REQUIRED');
  });

  it('an approved submit is counted at once, and the edit back to pending uncounts it', async () => {
    await setReviewSetting(h, CODES.MODERATION_MODE, 'auto_approve_all', [PR_CHANNEL_A]);
    const created = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 5 })).json().data as { id: string; status: string };
    expect(created.status).toBe('approved');
    const count = async () =>
      readRows<{ review_count: number }>(h, `select "review_count" from "product_review_rating_summaries" where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    expect(await count()).toEqual([{ review_count: 1 }]);

    await setReviewSetting(h, CODES.MODERATION_MODE, 'manual', [PR_CHANNEL_A]);
    const edited = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/me/product-reviews/${created.id}`,
      cookies: CUSTOMER,
      headers: ON_A,
      payload: { body: 'changed', expectedVersion: 1 },
    });
    expect(edited.json().data.status).toBe('pending');
    expect(await count()).toEqual([]);
  });

  it('records names only, and announces the submit after commit with ids and codes', async () => {
    const from = new Date();
    const seen: unknown[] = [];
    const off = h.eventBus.on(PRODUCT_REVIEW_EVENTS.SUBMITTED as never, (payload: unknown) => {
      seen.push(payload);
    });
    try {
      const created = (await submit({ productId: SEED_PRODUCT_101_ID, rating: 3, title: 'S215-TITLE', body: 'S215-BODY', displayName: 'S215-NAME' }))
        .json().data as { id: string };
      await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/me/product-reviews/${created.id}`,
        cookies: CUSTOMER,
        headers: ON_A,
        payload: { title: 'S215-NEW', expectedVersion: 1 },
      });
      await h.app.inject({ method: 'DELETE', url: `/api/v1/me/product-reviews/${created.id}`, cookies: CUSTOMER, headers: ON_A });

      const entries = [];
      for (const action of ['product_review.submit', 'product_review.update', 'product_review.delete']) {
        const found = (await h.auditLogService.query({ action })).filter((entry) => entry.actedAt >= from);
        expect(found, action).toHaveLength(1);
        entries.push(...found);
      }
      expectNoAuditValues(entries as never, ['S215-TITLE', 'S215-BODY', 'S215-NAME', 'S215-NEW', TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID]);
      expect(JSON.stringify(entries.map((entry) => [entry.stateBefore, entry.stateAfter]))).not.toMatch(/"rating"/);

      expect(seen).toHaveLength(1);
      const payload = ProductReviewSubmittedEventV1Schema.parse(seen[0]);
      expect(payload).toMatchObject({ reviewId: created.id, productId: SEED_PRODUCT_101_ID, salesChannelId: channelA, status: 'pending' });
    } finally {
      off();
    }
  });
});
