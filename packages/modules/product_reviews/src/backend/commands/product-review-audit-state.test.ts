import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ProductReview } from '../entities/product-review.entity.js';
import { PRODUCT_REVIEW_AUDIT_KEYS, changedFieldsOf, snapshotProductReview } from './product-review-audit-state.js';

/** `specs/215-product-reviews/` T015 — `specs/conventions/audit-state.md` §6 for a review. */

function review(over: Partial<ProductReview> = {}): ProductReview {
  return Object.assign(new ProductReview(), {
    productId: randomUUID(),
    salesChannelId: randomUUID(),
    language: 'pl-PL',
    rating: 1,
    ...over,
  });
}

describe('the audited shape of a review', () => {
  it('holds only classified keys', () => {
    for (const key of Object.keys(snapshotProductReview(review()))) expect(PRODUCT_REVIEW_AUDIT_KEYS).toContain(key);
  });

  it('carries the codes a reader needs', () => {
    const redactedAt = new Date('2026-12-22T10:00:00.000Z');
    expect(
      snapshotProductReview(
        review({ verified: true, verificationBasis: 'order', redactedAt, redactionReason: 'personal_data' }),
      ),
    ).toMatchObject({
      status: 'pending',
      verified: true,
      verificationBasis: 'order',
      redactionReason: 'personal_data',
      redactedAt: redactedAt.toISOString(),
      source: 'storefront',
    });
  });

  it('leaves no value, no name and no attribution behind', () => {
    const organizationId = randomUUID();
    const customerAccountId = randomUUID();
    const verifiedOrderId = randomUUID();
    const sentinel = review({
      title: 'S470-TITLE',
      body: 'S470-BODY s470@example.test',
      displayName: 'S470-NAME',
      replyBody: 'S470-REPLY',
      internalNote: 'S470-NOTE',
      externalSource: 'S470-SOURCE',
      externalId: 'S470-EXTERNAL',
      organizationId,
      customerAccountId,
      verifiedOrderId,
    });
    expectNoAuditValues(
      [{ action: 'product_review.test', stateBefore: null, stateAfter: snapshotProductReview(sentinel) }],
      [
        'S470-TITLE',
        'S470-BODY',
        's470@example.test',
        'S470-NAME',
        'S470-REPLY',
        'S470-NOTE',
        'S470-SOURCE',
        'S470-EXTERNAL',
        organizationId,
        customerAccountId,
        verifiedOrderId,
      ],
    );
    expect(Object.keys(snapshotProductReview(sentinel))).not.toContain('rating');
  });
});

describe('changedFieldsOf', () => {
  const before = { rating: 5, title: 'a', body: 'b', displayName: 'c', replyBody: null };

  it('names every changed content field, sorted, and none of the values', () => {
    expect(changedFieldsOf(before, { rating: 1, title: 'x', body: 'y', displayName: 'z', replyBody: 'r' })).toEqual([
      'body',
      'displayName',
      'rating',
      'reply',
      'title',
    ]);
  });

  it('names only what changed', () => {
    expect(changedFieldsOf(before, { ...before, body: null })).toEqual(['body']);
    expect(changedFieldsOf(before, { ...before })).toEqual([]);
  });
});
