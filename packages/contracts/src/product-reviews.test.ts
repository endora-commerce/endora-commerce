import { describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES,
  PRODUCT_REVIEW_EVENTS,
  PRODUCT_REVIEW_EVENT_SCHEMAS,
  PRODUCT_REVIEW_REDACTION_REASONS,
  PRODUCT_REVIEW_REJECTION_REASONS,
  PRODUCT_REVIEW_REPORT_REASONS,
  PRODUCT_REVIEW_SOURCES,
  PRODUCT_REVIEW_STATUSES,
  PRODUCT_REVIEW_VERIFICATION_BASES,
} from './product-reviews.js';

/** `specs/215-product-reviews/` T006 — the foundation slice of the module's contract. */

const BASE = {
  eventId: '11111111-1111-4111-8111-111111111111',
  occurredAt: '2026-12-22T10:00:00.000Z',
  reviewId: '22222222-2222-4222-8222-222222222222',
  productId: '33333333-3333-4333-8333-333333333333',
  salesChannelId: '44444444-4444-4444-8444-444444444444',
};

const VALID: Record<keyof typeof PRODUCT_REVIEW_EVENTS, Record<string, unknown>> = {
  SUBMITTED: { ...BASE, status: 'pending' },
  STATUS_CHANGED: { ...BASE, from: 'pending', to: 'approved' },
  DELETED: BASE,
  VERIFICATION_CHANGED: { ...BASE, verified: false },
  REDACTED: BASE,
};

const KEYS = Object.keys(PRODUCT_REVIEW_EVENTS) as Array<keyof typeof PRODUCT_REVIEW_EVENTS>;

describe('product review vocabularies (data-model §1–§2)', () => {
  it('are the closed sets the tables check', () => {
    expect(PRODUCT_REVIEW_STATUSES).toEqual(['pending', 'approved', 'rejected']);
    expect(PRODUCT_REVIEW_REJECTION_REASONS).toEqual([
      'spam',
      'offensive',
      'off_topic',
      'personal_data',
      'not_a_product_review',
      'other',
    ]);
    expect(PRODUCT_REVIEW_REPORT_REASONS).toEqual(['spam', 'offensive', 'off_topic', 'personal_data', 'other']);
    expect(PRODUCT_REVIEW_REDACTION_REASONS).toEqual(['personal_data', 'offensive', 'other']);
    expect(PRODUCT_REVIEW_SOURCES).toEqual(['storefront', 'import']);
    expect(PRODUCT_REVIEW_VERIFICATION_BASES).toEqual(['order', 'source']);
  });

  it('names the activation control', () => {
    expect(PRODUCT_REVIEWS_SETTING_CODES).toEqual({ ENABLED: 'product_reviews.enabled' });
  });
});

describe('product review events (contracts/ports-and-events.md §4)', () => {
  it('has five versioned names', () => {
    expect(PRODUCT_REVIEW_EVENTS).toEqual({
      SUBMITTED: 'product_review.submitted.v1',
      STATUS_CHANGED: 'product_review.status_changed.v1',
      DELETED: 'product_review.deleted.v1',
      VERIFICATION_CHANGED: 'product_review.verification_changed.v1',
      REDACTED: 'product_review.redacted.v1',
    });
    expect(Object.keys(PRODUCT_REVIEW_EVENT_SCHEMAS).sort()).toEqual(Object.values(PRODUCT_REVIEW_EVENTS).sort());
  });

  it.each(KEYS)('%s carries ids and codes', (key) => {
    const schema = PRODUCT_REVIEW_EVENT_SCHEMAS[PRODUCT_REVIEW_EVENTS[key]];
    expect(schema.parse(VALID[key])).toEqual(VALID[key]);
  });

  it.each(
    KEYS.flatMap((key) =>
      ['title', 'body', 'displayName', 'rating', 'customerAccountId', 'organizationId'].map((field) => [key, field] as const),
    ),
  )('%s refuses %s', (key, field) => {
    const schema = PRODUCT_REVIEW_EVENT_SCHEMAS[PRODUCT_REVIEW_EVENTS[key]];
    expect(schema.safeParse({ ...VALID[key], [field]: 'x' }).success).toBe(false);
  });

  it('refuses a status outside the set', () => {
    const schema = PRODUCT_REVIEW_EVENT_SCHEMAS[PRODUCT_REVIEW_EVENTS.SUBMITTED];
    expect(schema.safeParse({ ...VALID.SUBMITTED, status: 'hidden' }).success).toBe(false);
  });
});
