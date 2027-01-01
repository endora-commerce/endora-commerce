import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  MissingTenantContextError,
  runWithTenantContext,
  runWithoutTenantContext,
} from '../../../src/tenancy/tenant-context.js';
import { tenantClassifications } from '../../../src/tenancy/org-scoped.decorator.js';
import { ProductReview, ProductReviewReport } from '../../helpers/package-entities.js';
import { clearProductReviews, insertReport, insertReview } from '../../helpers/seed-product-reviews.js';

/**
 * `specs/215-product-reviews/` T009 — the Principle XI review of research R-3, held at the data
 * layer. The guard alone decides who reads which review: no query here names an organisation.
 */
describe('product_reviews tenancy (Principle XI, research R-3)', () => {
  let h: BackendServerHandle;
  const authorA = { customerAccountId: randomUUID(), organizationId: randomUUID() };
  const authorB = { customerAccountId: randomUUID(), organizationId: randomUUID() };
  const productId = randomUUID();
  let reviewA: string;
  let reviewB: string;
  let authorless: string;
  let reportByB: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    reviewA = await insertReview(h, { productId, author: authorA });
    reviewB = await insertReview(h, { productId, author: authorB });
    authorless = await insertReview(h, { productId, author: null, overrides: { source: 'import' } });
    reportByB = await insertReport(h, reviewA, authorB);
  }, 90_000);

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const read = async () => ({
    reviews: (await h.em().fork().find(ProductReview, { productId })).map((review) => review.id).sort(),
    reports: (await h.em().fork().find(ProductReviewReport, { productReviewId: reviewA })).map((report) => report.id),
  });
  const admin = { kind: 'admin', adminUserId: randomUUID() } as const;

  it('an unrestricted admin reads every review, the authorless one included', async () => {
    const seen = await runWithTenantContext(resolveTenantContext(admin, { allowAll: true }), read);
    expect(seen).toEqual({ reviews: [reviewA, reviewB, authorless].sort(), reports: [reportByB] });
  });

  it('an admin scoped to A reads A’s review, never the authorless one, and not B’s report of it', async () => {
    const scoped = resolveTenantContext(admin, { allowAll: false, allowedOrganizationIds: [authorA.organizationId] });
    expect(await runWithTenantContext(scoped, read)).toEqual({ reviews: [reviewA], reports: [] });
  });

  it('a customer reads only their own', async () => {
    const customer = resolveTenantContext({ kind: 'customer', ...authorB });
    expect(await runWithTenantContext(customer, read)).toEqual({ reviews: [reviewB], reports: [reportByB] });
  });

  it('no ambient context fails closed', async () => {
    await runWithoutTenantContext(async () => {
      await expect(h.em().fork().find(ProductReview, { productId })).rejects.toThrow(MissingTenantContextError);
      await expect(h.em().fork().find(ProductReviewReport, {})).rejects.toThrow(MissingTenantContextError);
    });
  });

  it('classifies the entities as the review records', () => {
    const scopes = new Map(tenantClassifications().map((meta) => [meta.className, meta.scope]));
    expect(scopes.get('ProductReview')).toBe('customer');
    expect(scopes.get('ProductReviewReport')).toBe('customer');
    expect(scopes.get('ProductReviewAuthorWrite')).toBe('customer');
    expect(scopes.get('ProductReviewRatingSummary')).toBe('global');
  });
});
