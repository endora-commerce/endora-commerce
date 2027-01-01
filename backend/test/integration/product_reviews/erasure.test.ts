import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS,
  type CustomerAccountAnonymizedEventV1,
} from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import {
  clearProductReviews,
  insertAuthorWrite,
  insertReport,
  insertRequest,
  insertReview,
  readRows,
  type ReviewAuthor,
} from '../../helpers/seed-product-reviews.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import type { RatingSummaryService } from '../../../../packages/modules/product_reviews/src/backend/services/rating-summary.service.js';
import {
  runProductReviewsMaintenanceJob,
  type ProductReviewsMaintenanceJobDeps,
} from '../../../../packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.js';

const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const ERASE = 'product_review.erase_personal_data';
const DAY = 24 * 60 * 60 * 1000;

/**
 * `specs/215-product-reviews/` T021, T022, T024 — what the erasure of an anonymised account and the
 * maintenance run do to the rows (FR-070, research R-15, R-30).
 */
describe('product_reviews — erasure and maintenance', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  const revalidate = vi.fn(async (_tags: string[]) => undefined);
  let organizationId: string;

  beforeAll(async () => {
    h = await setupBackendServer({
      moduleOverrides: { productReviewsStorefrontRevalidator: { revalidate, setLogger: () => undefined } },
    });
    organizationId = await seedCrmOrganization(h.em(), `product-reviews-erasure-${RUN}`);
  }, 90_000);

  afterEach(async () => {
    await clearProductReviews(h);
    revalidate.mockClear();
  });

  afterAll(async () => {
    if (h && accounts.length > 0) {
      await readRows(h, `delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
    }
    await teardownBackendServer(h);
  });

  async function account(anonymized: boolean): Promise<ReviewAuthor> {
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email: `${randomUUID()}@product-reviews-erasure.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Erasure',
      lastName: RUN,
      deletedAt: anonymized ? new Date() : null,
      anonymizedAt: anonymized ? new Date() : null,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return { customerAccountId: row.id, organizationId };
  }

  async function announce(customerAccountId: string): Promise<void> {
    const payload: CustomerAccountAnonymizedEventV1 = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      customerAccountId,
      organizationId,
    };
    // In a bus scope that is awaited, as `customer_accounts` announces it.
    await h.eventBus.run(async () => {
      h.eventBus.emit(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT as never, payload as never);
    });
  }

  const maintain = (now = new Date()): Promise<void> =>
    runWithoutTenantContext(() =>
      runProductReviewsMaintenanceJob(
        h.container.resolve<ProductReviewsMaintenanceJobDeps>('productReviewsMaintenanceDeps'),
        now,
      ),
    );

  const reviewRow = async (id: string) => (await readRows(h, `select * from "product_reviews" where "id" = ?`, [id]))[0]!;
  const count = async (table: string): Promise<number> =>
    (await readRows<{ n: number }>(h, `select count(*)::int as "n" from "${table}"`))[0]!.n;
  /** The audit entries of `action` written since `from`. */
  const audited = async (action: string, from: Date) =>
    (await h.auditLogService.query({ action })).filter((entry) => entry.actedAt >= from);

  it('takes the name and the attribution off the account’s reviews, and its reports and log away', async () => {
    const from = new Date();
    const leaving = await account(true);
    const staying = await account(false);
    const [productId, salesChannelId] = [randomUUID(), randomUUID()];
    const verifiedOrderId = randomUUID();
    const content = {
      rating: 2,
      title: 'S470-TITLE',
      body: 'S470-BODY',
      display_name: 'S470-NAME',
      verified: true,
      verification_basis: 'order',
      verified_order_id: verifiedOrderId,
    };
    const erased = await insertReview(h, { productId, salesChannelId, author: leaving, overrides: content });
    const kept = await insertReview(h, {
      productId,
      salesChannelId,
      author: staying,
      overrides: { ...content, open_report_count: 2 },
    });
    await insertReport(h, kept, leaving);
    const otherReport = await insertReport(h, kept, { customerAccountId: randomUUID(), organizationId });
    await insertAuthorWrite(h, leaving.customerAccountId);
    const otherWrite = await insertAuthorWrite(h, staying.customerAccountId);
    await insertRequest(h, leaving);
    const otherRequest = await insertRequest(h, staying);
    const summaries = h.container.resolve<RatingSummaryService>('productReviewsRatingSummaryService');
    await withSystemScope('product_reviews test: count', () =>
      h.em().fork().transactional((em) => summaries.recomputeProduct(em as never, productId)),
    );
    const counted = () => readRows(h, `select * from "product_review_rating_summaries" where "product_id" = ?`, [productId]);
    const [before, keptBefore, countedBefore] = [await reviewRow(erased), await reviewRow(kept), await counted()];

    await announce(leaving.customerAccountId);

    expect(await reviewRow(erased)).toEqual({
      ...before,
      customer_account_id: null,
      organization_id: null,
      display_name: null,
      verified_order_id: null,
      updated_at: expect.anything(),
    });
    expect(await reviewRow(kept)).toEqual({ ...keptBefore, open_report_count: 1 });
    expect((await readRows(h, `select "id" from "product_review_reports"`)).map((row) => row['id'])).toEqual([otherReport]);
    expect((await readRows(h, `select "id" from "product_review_author_writes"`)).map((row) => row['id'])).toEqual([
      otherWrite,
    ]);
    expect((await readRows(h, `select "id" from "product_review_requests"`)).map((row) => row['id'])).toEqual([otherRequest]);
    expect(countedBefore).toHaveLength(1);
    expect(await counted()).toEqual(countedBefore);
    expect(revalidate.mock.calls).toEqual([[[PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.product(productId)]]]);

    const entries = await audited(ERASE, from);
    expect(entries.map((entry) => [entry.stateBefore ?? null, entry.stateAfter])).toEqual([[null, { reviews: 1, reports: 1, requests: 1 }]]);
    expect(JSON.stringify(entries)).not.toContain(leaving.customerAccountId);
    expectNoAuditValues(entries as never, [
      'S470-TITLE',
      'S470-BODY',
      'S470-NAME',
      verifiedOrderId,
      organizationId,
      leaving.customerAccountId,
    ]);
  });

  it('records nothing the second time, and nothing for an account that never wrote', async () => {
    const leaving = await account(true);
    await insertReview(h, { productId: randomUUID(), author: leaving, overrides: { display_name: 'Ada' } });
    await announce(leaving.customerAccountId);
    const from = new Date();
    revalidate.mockClear();
    await announce(leaving.customerAccountId);
    await announce(randomUUID());
    expect(await audited(ERASE, from)).toEqual([]);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it.each(AXES)('with the module off (%s) the name stays; the first maintenance run after its return erases it', async (axis) => {
    const missed = await account(true);
    const live = await account(false);
    // Neither the event nor the lookup finds these: an account that no longer resolves says nothing.
    const unknown = { customerAccountId: randomUUID(), organizationId };
    const [missedReview, liveReview, unknownReview] = [
      await insertReview(h, { productId: randomUUID(), author: missed, overrides: { display_name: 'Missed' } }),
      await insertReview(h, { productId: randomUUID(), author: live, overrides: { display_name: 'Live' } }),
      await insertReview(h, { productId: randomUUID(), author: unknown, overrides: { display_name: 'Unknown' } }),
    ];
    await withModuleOff('product_reviews', axis, async () => {
      await announce(missed.customerAccountId);
      await maintain();
      expect((await reviewRow(missedReview))['display_name']).toBe('Missed');
    });
    expect((await reviewRow(missedReview))['display_name']).toBe('Missed');

    await maintain();

    expect(await reviewRow(missedReview)).toMatchObject({ display_name: null, customer_account_id: null });
    expect((await reviewRow(liveReview))['display_name']).toBe('Live');
    expect((await reviewRow(unknownReview))['display_name']).toBe('Unknown');
  });

  it('reconciles an account that left only a report, a rate-limit row or a review request', async () => {
    const [reporter, writer, buyer] = [await account(true), await account(true), await account(true)];
    await insertRequest(h, buyer);
    const reviewId = await insertReview(h, { productId: randomUUID(), author: null, overrides: { open_report_count: 1 } });
    await insertReport(h, reviewId, reporter);
    await insertAuthorWrite(h, writer.customerAccountId);
    await maintain();
    expect(await count('product_review_reports')).toBe(0);
    expect(await count('product_review_author_writes')).toBe(0);
    expect(await count('product_review_requests')).toBe(0);
    expect((await reviewRow(reviewId))['open_report_count']).toBe(0);
  });

  it('repairs a drifted summary and drops the cached answers it changed', async () => {
    const productId = randomUUID();
    await insertReview(h, { productId });
    await maintain();
    expect(await count('product_review_rating_summaries')).toBe(1);
    expect(revalidate.mock.calls).toEqual([
      [[PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.product(productId), PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.summaries]],
    ]);
    revalidate.mockClear();
    await maintain();
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('deletes what is past its retention period and nothing younger (research R-30)', async () => {
    const now = new Date();
    const from = new Date();
    const ago = (days: number): Date => new Date(now.getTime() - days * DAY);
    const review = (overrides: Record<string, unknown>) =>
      insertReview(h, { productId: randomUUID(), overrides: { internal_note: 'S470-NOTE', ...overrides } });
    const oldRejection = await review({ status: 'rejected', rejection_reason: 'spam', status_changed_at: ago(366) });
    const newRejection = await review({ status: 'rejected', rejection_reason: 'spam', status_changed_at: ago(364) });
    const oldApproval = await review({ status_changed_at: ago(400) });
    const report = (overrides: Record<string, unknown>) =>
      insertReport(h, oldApproval, { customerAccountId: randomUUID(), organizationId }, overrides);
    await report({ status: 'dismissed', resolved_at: ago(181) });
    await report({ status: 'closed', resolved_at: ago(181) });
    const youngReport = await report({ status: 'dismissed', resolved_at: ago(179) });
    const openReport = await report({ created_at: ago(900) });
    await insertAuthorWrite(h, randomUUID(), ago(1.1));
    const youngWrite = await insertAuthorWrite(h, randomUUID(), ago(0.9));

    const request = (overrides: Record<string, unknown>) =>
      insertRequest(h, { customerAccountId: randomUUID(), organizationId, overrides });
    await request({ status: 'sent', sent_at: ago(181), updated_at: ago(181) });
    await request({ status: 'skipped', skip_reason: 'late', updated_at: ago(181) });
    const youngRequest = await request({ status: 'cancelled', skip_reason: 'order_cancelled', updated_at: ago(179) });
    // Closed long ago or not, one that is still scheduled is the sweep's.
    const openRequest = await request({ created_at: ago(400), updated_at: ago(400) });

    await maintain(now);

    expect(await reviewRow(oldRejection)).toMatchObject({ internal_note: null, rejection_reason: 'spam' });
    // A cleared note is a changed row: a screen still holding version 1 cannot write it back.
    expect((await reviewRow(oldRejection))['version']).toBe(2);
    expect(new Date((await reviewRow(oldRejection))['updated_at'] as string).getTime()).toBeGreaterThanOrEqual(now.getTime());
    expect((await reviewRow(newRejection))['version']).toBe(1);
    expect((await reviewRow(newRejection))['internal_note']).toBe('S470-NOTE');
    expect((await reviewRow(oldApproval))['internal_note']).toBe('S470-NOTE');
    const ids = async (table: string) => (await readRows(h, `select "id" from "${table}"`)).map((row) => row['id']).sort();
    expect(await ids('product_review_reports')).toEqual([youngReport, openReport].sort());
    expect(await ids('product_review_author_writes')).toEqual([youngWrite]);
    expect(await ids('product_review_requests')).toEqual([youngRequest, openRequest].sort());
    const prune = () => audited('product_review.retention_prune', from);
    expect((await prune()).map((entry) => entry.stateAfter)).toEqual([{ reports: 2, internalNotes: 1, authorWrites: 1, requests: 2 }]);
    expectNoAuditValues((await prune()) as never, ['S470-NOTE']);

    await maintain(now);
    expect(await prune()).toHaveLength(1);
  });
});
