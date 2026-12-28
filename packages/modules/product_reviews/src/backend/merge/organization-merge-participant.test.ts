import { describe, expect, it } from 'vitest';
import { createMemoryMergeWorld, expectMergeParticipant } from '@endora-commerce/test-kit/merge';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { ProductReviewRequest } from '../entities/product-review-request.entity.js';
import { ReviewOrganizationMergeParticipant } from './organization-merge-participant.js';

/**
 * `specs/215-product-reviews/` T026 — `product_reviews` in an Organization merge: the reviews,
 * the reports and the review requests attributed to the loser are re-pointed to the survivor, in
 * `product_review.merge_reassign`.
 */
const SENTINEL = 'SENTINEL-product-reviews-4711';

function world() {
  const w = createMemoryMergeWorld();
  return { w, participant: new ReviewOrganizationMergeParticipant({ emFactory: w.emFactory, commandBus: w.commandBus }) };
}

describe('product_reviews — Organization merge participant', () => {
  it('conforms to the merge-participant contract (re-point)', async () => {
    const { w, participant } = world();
    await expectMergeParticipant({
      participant,
      seed: async ({ survivorId, loserId }) => {
        for (let i = 0; i < 4; i += 1) {
          w.insert(ProductReview, { id: `l-${i}`, organizationId: loserId, title: SENTINEL, displayName: SENTINEL });
        }
        for (let i = 0; i < 3; i += 1) w.insert(ProductReviewReport, { id: `r-${i}`, organizationId: loserId });
        for (let i = 0; i < 2; i += 1) w.insert(ProductReviewRequest, { id: `q-${i}`, organizationId: loserId });
        w.insert(ProductReview, { id: 's-0', organizationId: survivorId, title: SENTINEL });
        w.insert(ProductReview, { id: 'x-0', organizationId: 'another-organization', title: SENTINEL });
        w.insert(ProductReview, { id: 'a-0', organizationId: null, title: SENTINEL });
      },
      snapshot: async () =>
        [...w.rows(ProductReview), ...w.rows(ProductReviewReport), ...w.rows(ProductReviewRequest)].map((row) => `${row.id}:${row.organizationId}`).sort(),
      events: w.events,
      audit: { entries: w.audit.entries, sentinels: [SENTINEL] },
      injectFailure: w.injectFailure,
    });
    const entries = w.audit.entries();
    expect(entries.length).toBeGreaterThan(0);
    expect(
      entries.every((entry) => entry.action === 'product_review.merge_reassign' && entry.objectType === 'organization'),
    ).toBe(true);
    // Another organisation's review and an authorless one are nobody's to move.
    expect(w.rows(ProductReview).find((row) => row.id === 'x-0')?.organizationId).toBe('another-organization');
    expect(w.rows(ProductReview).find((row) => row.id === 'a-0')?.organizationId).toBeNull();
  });

  it('counts each kind, and fills one batch across them', async () => {
    const { w, participant } = world();
    const input = { host: 'organization', hostType: 'organization', mergeId: 'm', survivorId: 's', loserId: 'l', batchSize: 3 } as never;
    for (const id of ['1', '2']) w.insert(ProductReview, { id: `review-${id}`, organizationId: 'l' });
    for (const id of ['1', '2']) w.insert(ProductReviewReport, { id: `report-${id}`, organizationId: 'l' });
    w.insert(ProductReviewRequest, { id: 'request-1', organizationId: 'l' });
    expect((await participant.preview(input)).counts).toEqual({
      'ProductReview.organizationId': 2,
      'ProductReviewReport.organizationId': 2,
      'ProductReviewRequest.organizationId': 1,
    });
    expect(await participant.applyBatch(input)).toEqual({ moved: 3 });
    expect(await participant.applyBatch(input)).toEqual({ moved: 2 });
    expect(await participant.applyBatch(input)).toEqual({ moved: 0 });
    expect(w.audit.entries().map((entry) => (entry.stateAfter as { ids: string[] }).ids)).toEqual([
      ['review-1', 'review-2', 'report-1'],
      ['report-2', 'request-1'],
    ]);
  });
});
