import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import { PR_ADMIN, PR_CHANNEL_A, channelIdOf, clearProductReviews, insertReview, readRows, recountSummaries } from '../../helpers/seed-product-reviews.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T047/T051 against Postgres — what the row lock decides
 * (contracts/admin-api.md *Writes*): two operators at once, an operator against the author's own
 * edit, and the lock order, which must not let an author's Command and an operator's wait on each
 * other. The Command logic is `review-moderation.command.test.ts`'s.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ON_A = { 'x-sales-channel': PR_CHANNEL_A };
const AUTHOR = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const BASE = '/api/v1/admin/product-reviews';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('product_reviews — moderation against Postgres', () => {
  let h: BackendServerHandle;
  let channelA: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelA = await channelIdOf(h, PR_CHANNEL_A);
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const authorsReview = (overrides: Record<string, unknown> = {}, productId = SEED_PRODUCT_101_ID) =>
    insertReview(h, { productId, salesChannelId: channelA, author: AUTHOR, overrides: { status: 'pending', version: 1, ...overrides } });
  const operator = (method: 'POST' | 'PUT', url: string, payload: unknown) =>
    h.app.inject({ method, url: `${BASE}${url}`, cookies: PR_ADMIN, payload: payload as object });
  const authorEdit = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/me/product-reviews/${id}`, cookies: CUSTOMER, headers: ON_A, payload });
  const row = async (id: string) =>
    (await readRows<{ status: string; version: number; body: string | null }>(h, `select "status", "version", "body" from "product_reviews" where "id" = ?`, [id]))[0];

  it('an operator who read a version another writer is replacing waits for it and is told the review moved', async () => {
    const id = await authorsReview({ body: 'Original' });
    let decision: ReturnType<typeof operator> | undefined;
    // Another writer holds the row and moves it on; the operator's Command must wait and compare the
    // version it then finds, not the one it would have read without the lock.
    await h
      .em()
      .fork()
      .transactional(async (tx) => {
        await tx.getConnection().execute(`select 1 from "product_reviews" where "id" = ? for update`, [id], 'all', tx.getTransactionContext());
        decision = operator('POST', `/${id}/approve`, { expectedVersion: 1 });
        await sleep(300);
        await tx
          .getConnection()
          .execute(`update "product_reviews" set "version" = 2, "body" = 'Edited meanwhile' where "id" = ?`, [id], 'run', tx.getTransactionContext());
      });
    const res = await decision!;
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT');
    expect(await row(id)).toEqual({ status: 'pending', version: 2, body: 'Edited meanwhile' });
  });

  it('two operators at once from one version: one decision lands, the other is told', async () => {
    const id = await authorsReview();
    const answers = await Promise.all([
      operator('POST', `/${id}/approve`, { expectedVersion: 1 }),
      operator('POST', `/${id}/reject`, { expectedVersion: 1, reason: 'spam' }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const landed = (answers.find((res) => res.statusCode === 200)!.json() as { data: { status: string } }).data.status;
    expect(await row(id)).toMatchObject({ status: landed, version: 2 });
  });

  it('two redactions at once from one version: one lands, the other is told', async () => {
    const id = await authorsReview({ status: 'approved', body: 'S215-PHONE-600100200' });
    const answers = await Promise.all([
      operator('PUT', `/${id}/content`, { expectedVersion: 1, reason: 'personal_data', body: 'A' }),
      operator('PUT', `/${id}/content`, { expectedVersion: 1, reason: 'personal_data', body: 'B' }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect((await row(id))?.version).toBe(2);
  });

  it('an operator against the author’s own edit from one version: one lands, the other is told', async () => {
    const id = await authorsReview({ body: 'Original' });
    const answers = await Promise.all([
      operator('POST', `/${id}/reject`, { expectedVersion: 1, reason: 'off_topic' }),
      authorEdit(id, { expectedVersion: 1, body: 'My correction' }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect((await row(id))?.version).toBe(2);
  });

  it('authors and operators writing the same reviews at once never deadlock', async () => {
    const products = [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID];
    const ids = await Promise.all(products.map((productId) => authorsReview({ status: 'approved' }, productId)));
    await recountSummaries(h, products);
    // The author edits every review (account lock, then row, then summary) while an operator replies
    // to and redacts them (row, then summary), in the opposite order.
    const answers = await Promise.all([
      ...ids.map((id, index) => authorEdit(id, { expectedVersion: 1, body: `Author ${index}` })),
      ...[...ids].reverse().map((id) => operator('PUT', `/${id}/reply`, { body: 'Thanks' })),
      ...[...ids].reverse().map((id) => operator('PUT', `/${id}/content`, { expectedVersion: 1, reason: 'offensive', title: 'Shop title' })),
    ]);
    for (const res of answers) expect([200, 409], res.body).toContain(res.statusCode);
    const summaries = await readRows<{ review_count: number }>(
      h,
      `select "review_count" from "product_review_rating_summaries" where "sales_channel_id" = ? and "product_id" = any(?::uuid[])`,
      [channelA, `{${products.join(',')}}`],
    );
    const approved = await readRows(h, `select 1 from "product_reviews" where "status" = 'approved'`);
    expect(summaries.reduce((sum, summary) => sum + summary.review_count, 0)).toBe(approved.length);
  });
});
