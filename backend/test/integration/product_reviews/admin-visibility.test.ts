import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  productReviewAdminListResponseSchema,
  productReviewAdminSummariesResponseSchema,
  productReviewBulkModerateResponseSchema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { clearProductReviews, insertReview } from '../../helpers/seed-product-reviews.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { roleWith, setRolePermissions, type TestRole } from '../product_visibility_rules/fixtures.js';
import { randomUUID } from 'node:crypto';

/**
 * `specs/215-product-reviews/` T048 (review S8) — with `product_visibility_rules` present, the admin
 * list, summaries, detail and writes see only the products the administrator may see; with it absent,
 * on either axis, nobody is narrowed and its port is never asked.
 *
 * The fixture's category is "EUR > 0": `101` is in it, `102` is not.
 */

const BASE = '/api/v1/admin/product-reviews';
const REVIEWS = ['product_reviews:read', 'product_reviews:moderate'];

describe('product_reviews — admin reads and writes narrowed by product visibility (spec 202)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let noCategory: TestRole;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    await setRolePermissions(h, fx.restricted.roleId, ['rfqs:handle', 'orders:read', 'orders:write', 'catalog:read', ...REVIEWS]);
    // Subject to the rules and mapped to nothing: sees no product at all (FR-023 of spec 202).
    noCategory = await roleWith(h, ['rfqs:handle', ...REVIEWS], 'prv');
  }, 180_000);

  afterEach(async () => {
    await clearProductReviews(h);
  });

  afterAll(async () => {
    await fx?.teardown();
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const call = (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown) =>
    h.app.inject({ method, url: `${BASE}${url}`, cookies, ...(payload === undefined ? {} : { payload: payload as object }) });
  const review = (productId: string) =>
    insertReview(h, {
      productId,
      salesChannelId: fx.channelId,
      author: { customerAccountId: randomUUID(), organizationId: TEST_ORGANIZATION_ID },
      overrides: { status: 'pending', version: 1 },
    });
  const listed = async (cookies: Record<string, string>) =>
    productReviewAdminListResponseSchema
      .parse((await call('GET', '?status=all', cookies)).json().data)
      .reviews.map((row) => row.id)
      .sort();

  it('a restricted administrator sees and decides the reviews of the products in their category only', async () => {
    const visible = await review(SEED_PRODUCT_101_ID);
    const hidden = await review(SEED_PRODUCT_102_ID);
    const cookies = fx.restricted.cookies;
    expect(await listed(cookies)).toEqual([visible]);
    for (const res of [
      await call('GET', `/${hidden}`, cookies),
      await call('POST', `/${hidden}/approve`, cookies, { expectedVersion: 1 }),
      await call('POST', `/${hidden}/reports/dismiss`, cookies),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json().error.code).toBe('PRODUCT_REVIEW_NOT_FOUND');
    }
    expect((await call('GET', `/${visible}`, cookies)).statusCode).toBe(200);
    const bulk = await call('POST', '/bulk-moderate', cookies, { action: 'approve', ids: [visible, hidden].map((id) => ({ id, expectedVersion: 1 })) });
    expect(productReviewBulkModerateResponseSchema.parse(bulk.json().data)).toEqual({
      succeeded: [visible],
      failed: [{ id: hidden, code: 'PRODUCT_REVIEW_NOT_FOUND' }],
    });
    const summaries = await call('GET', `/summaries?productId=${SEED_PRODUCT_102_ID}`, cookies);
    expect(productReviewAdminSummariesResponseSchema.parse(summaries.json().data).channels).toEqual([]);
  });

  it('an administrator mapped to no category sees no review', async () => {
    const id = await review(SEED_PRODUCT_101_ID);
    expect(await listed(noCategory.cookies)).toEqual([]);
    expect((await call('GET', `/${id}`, noCategory.cookies)).statusCode).toBe(404);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)('with the module off (%s), nobody is narrowed', async (axis) => {
    const ids = [await review(SEED_PRODUCT_101_ID), await review(SEED_PRODUCT_102_ID)].sort();
    await withModuleOff('product_visibility_rules', axis, async () => {
      expect(await listed(noCategory.cookies)).toEqual(ids);
      expect(await listed(fx.restricted.cookies)).toEqual(ids);
    });
  });
});
