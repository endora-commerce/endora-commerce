import { describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEW_ADMIN_SORTS,
  PRODUCT_REVIEW_BULK_MAX_IDS,
  PRODUCT_REVIEW_REJECTION_REASONS,
  PRODUCT_REVIEWS_PERMISSIONS,
  productReviewAdminDetailSchema,
  productReviewAdminListQuerySchema,
  productReviewAdminListResponseSchema,
  productReviewAdminRowSchema,
  productReviewAdminSummariesQuerySchema,
  productReviewAdminSummariesResponseSchema,
  productReviewApproveInputSchema,
  productReviewBulkModerateInputSchema,
  productReviewBulkModerateResponseSchema,
  productReviewRedactInputSchema,
  productReviewRejectInputSchema,
  productReviewReplyInputSchema,
} from './product-reviews.js';

/** `specs/215-product-reviews/` T033 (admin half) — contracts/admin-api.md, FR-020 – FR-028, FR-094. */

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const CHANNEL = '44444444-4444-4444-8444-444444444444';
const AT = '2026-12-22T10:00:00.000Z';

const ROW = {
  id: ID,
  rating: 2,
  title: 'Title',
  body: 'Body',
  displayName: null,
  language: 'pl-PL',
  verification: 'order',
  imported: false,
  editedByShop: false,
  createdAt: AT,
  reply: null,
  productId: PRODUCT,
  productName: 'Chair',
  productSku: 'CH-1',
  salesChannelId: CHANNEL,
  status: 'pending',
  rejectionReason: null,
  internalNote: null,
  source: 'storefront',
  verificationBasis: 'order',
  verifiedOrderId: OTHER,
  verifiedCheckedAt: AT,
  verificationLost: false,
  redactedAt: null,
  redactionReason: null,
  externalSource: null,
  externalId: null,
  customerAccountId: OTHER,
  customerName: 'Ada Lovelace',
  openReportCount: 0,
  moderatedByAdminUserId: null,
  statusChangedAt: AT,
  updatedAt: AT,
  version: 1,
};

/** Every key of every admin request schema, at any depth of its shape. */
function requestKeys(): string[] {
  const schemas = [
    productReviewAdminListQuerySchema,
    productReviewApproveInputSchema,
    productReviewRejectInputSchema,
    productReviewBulkModerateInputSchema,
    productReviewRedactInputSchema,
    productReviewReplyInputSchema,
  ];
  const keys: string[] = [];
  for (const schema of schemas) {
    // A `.transform` wraps the object in a pipe; unwrap to its shape.
    let current = schema as unknown as { shape?: object; _def: { schema?: unknown; in?: unknown } };
    while (current.shape === undefined && (current._def.schema ?? current._def.in) !== undefined) {
      current = (current._def.schema ?? current._def.in) as typeof current;
    }
    keys.push(...Object.keys(current.shape ?? {}));
  }
  return keys;
}

describe('admin permissions (contracts/admin-api.md)', () => {
  it('names a read, a moderation and an import code', () => {
    expect(PRODUCT_REVIEWS_PERMISSIONS).toEqual({ READ: 'product_reviews:read', MODERATE: 'product_reviews:moderate', IMPORT: 'product_reviews:import' });
  });
});

describe('the admin list query (FR-020, review S7)', () => {
  it('defaults to the pending queue, oldest first, page 1 of 25', () => {
    expect(productReviewAdminListQuerySchema.parse({})).toEqual({ status: 'pending', sort: 'oldest', page: 1, pageSize: 25 });
  });

  it('defaults to newest first on every other tab', () => {
    for (const status of ['approved', 'rejected', 'all']) {
      expect(productReviewAdminListQuerySchema.parse({ status }).sort).toBe('newest');
    }
  });

  it('parses the filters from query strings', () => {
    const parsed = productReviewAdminListQuerySchema.parse({
      status: 'approved',
      salesChannelId: CHANNEL,
      language: 'pl',
      rating: '1',
      verified: 'true',
      reported: 'false',
      verification: 'none',
      source: 'import',
      productId: PRODUCT,
      customerAccountId: OTHER,
      redacted: 'true',
      q: 'chair',
      sort: 'rating_asc',
      page: '3',
      pageSize: '100',
    });
    expect(parsed).toEqual({
      status: 'approved',
      salesChannelId: CHANNEL,
      language: 'pl',
      rating: 1,
      verified: true,
      reported: false,
      verification: 'none',
      source: 'import',
      productId: PRODUCT,
      customerAccountId: OTHER,
      redacted: true,
      q: 'chair',
      sort: 'rating_asc',
      page: 3,
      pageSize: 100,
    });
  });

  it('refuses a rating filter and a rating sort on the pending queue', () => {
    expect(productReviewAdminListQuerySchema.safeParse({ rating: '1' }).success).toBe(false);
    expect(productReviewAdminListQuerySchema.safeParse({ status: 'pending', rating: '5' }).success).toBe(false);
    expect(productReviewAdminListQuerySchema.safeParse({ sort: 'rating_asc' }).success).toBe(false);
    expect(productReviewAdminListQuerySchema.safeParse({ status: 'pending', sort: 'rating_desc' }).success).toBe(false);
    expect(productReviewAdminListQuerySchema.safeParse({ status: 'pending', sort: 'reports_desc' }).success).toBe(true);
  });

  it('bounds the page, the size, the rating and the search text, and refuses an unknown key', () => {
    for (const query of [{ pageSize: '101' }, { page: '0' }, { status: 'all', rating: '6' }, { q: 'a' }, { status: 'hidden' }, { foo: 'x' }]) {
      expect(productReviewAdminListQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(false);
    }
  });

  it('offers five sorts, two of them by rating', () => {
    expect(PRODUCT_REVIEW_ADMIN_SORTS).toEqual(['oldest', 'newest', 'rating_asc', 'rating_desc', 'reports_desc']);
  });
});

describe('admin answers', () => {
  it('a row carries the public shape and what an operator needs', () => {
    expect(productReviewAdminRowSchema.parse(ROW)).toEqual(ROW);
  });

  it('a list answers its page and the age of the oldest pending review', () => {
    const list = { reviews: [ROW], page: 1, pageSize: 25, total: 1, pageCount: 1, oldestPendingAt: AT };
    expect(productReviewAdminListResponseSchema.parse(list)).toEqual(list);
    expect(productReviewAdminListResponseSchema.parse({ ...list, reviews: [], total: 0, pageCount: 0, oldestPendingAt: null }).oldestPendingAt).toBeNull();
  });

  it('a detail adds the reports by reason, and names no reporter', () => {
    const detail = { ...ROW, reports: [{ id: OTHER, reason: 'spam', status: 'open', createdAt: AT }] };
    expect(productReviewAdminDetailSchema.parse(detail)).toEqual(detail);
    const named = { ...detail, reports: [{ ...detail.reports[0], customerAccountId: ID }] };
    expect(productReviewAdminDetailSchema.safeParse(named).success).toBe(false);
  });

  it('the summaries carry the rejected distribution beside the approved one, per writing channel (FR-028)', () => {
    const summaries = {
      productId: PRODUCT,
      channels: [
        {
          salesChannelId: CHANNEL,
          reviewCount: 2,
          averageRating: 4.5,
          distribution: [0, 0, 0, 1, 1],
          verifiedCount: 1,
          pendingCount: 1,
          rejectedDistribution: [3, 0, 0, 0, 0],
          oldestPendingAt: AT,
        },
      ],
    };
    expect(productReviewAdminSummariesResponseSchema.parse(summaries)).toEqual(summaries);
    expect(productReviewAdminSummariesQuerySchema.parse({ productId: PRODUCT })).toEqual({ productId: PRODUCT });
    expect(productReviewAdminSummariesQuerySchema.safeParse({}).success).toBe(false);
  });

  it('a bulk answer lists what succeeded and what failed, with its code', () => {
    const answer = { succeeded: [ID], failed: [{ id: OTHER, code: 'PRODUCT_REVIEW_NOT_FOUND' }] };
    expect(productReviewBulkModerateResponseSchema.parse(answer)).toEqual(answer);
  });
});

describe('moderation inputs (FR-021 – FR-023, FR-027, FR-094)', () => {
  it('approve takes the version read', () => {
    expect(productReviewApproveInputSchema.parse({ expectedVersion: 3 })).toEqual({ expectedVersion: 3 });
    expect(productReviewApproveInputSchema.safeParse({}).success).toBe(false);
  });

  it('reject needs a reason from the closed set; the note is optional and bounded', () => {
    expect(productReviewRejectInputSchema.parse({ expectedVersion: 1, reason: 'spam' })).toEqual({ expectedVersion: 1, reason: 'spam' });
    expect(productReviewRejectInputSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(productReviewRejectInputSchema.safeParse({ expectedVersion: 1, reason: 'low_rating' }).success).toBe(false);
    expect(productReviewRejectInputSchema.safeParse({ expectedVersion: 1, reason: 'other', internalNote: 'x'.repeat(1001) }).success).toBe(false);
    // `other` without a note is the Command's 422, not a schema refusal (admin-api.md).
    expect(productReviewRejectInputSchema.safeParse({ expectedVersion: 1, reason: 'other' }).success).toBe(true);
  });

  const read = (id: string, expectedVersion = 1) => ({ id, expectedVersion });

  it('bulk takes 1–200 distinct ids, and a reason when it rejects', () => {
    const ids = Array.from({ length: PRODUCT_REVIEW_BULK_MAX_IDS }, (_, i) => read(`11111111-1111-4111-8111-${String(i).padStart(12, '0')}`));
    expect(PRODUCT_REVIEW_BULK_MAX_IDS).toBe(200);
    // Each id carries the version the operator read, so a review edited since is refused, not decided.
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids: [ID] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids: [{ id: ID }] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids: [read(ID, 1), read(ID, 2)] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids }).success).toBe(true);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids: [...ids, read(OTHER)] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids: [] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'approve', ids: [read(ID), read(ID)] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'reject', ids: [read(ID)] }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'reject', ids: [read(ID)], reason: 'spam' }).success).toBe(true);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'delete', ids: [read(ID)] }).success).toBe(false);
  });

  it('bulk is addressed by ids only: no filter can stand in for them', () => {
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'reject', reason: 'spam', ids: [read(ID)], filter: { rating: 1 } }).success).toBe(false);
    expect(productReviewBulkModerateInputSchema.safeParse({ action: 'reject', reason: 'spam', rating: 1 }).success).toBe(false);
  });

  it('a redaction names a reason and at least one text, and never the rating', () => {
    expect(productReviewRedactInputSchema.parse({ expectedVersion: 2, reason: 'personal_data', body: '  [removed]  ' })).toEqual({
      expectedVersion: 2,
      reason: 'personal_data',
      body: '[removed]',
    });
    expect(productReviewRedactInputSchema.parse({ expectedVersion: 2, reason: 'offensive', displayName: null }).displayName).toBeNull();
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'personal_data' }).success).toBe(false);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'personal_data', body: 'x', rating: 5 }).success).toBe(false);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'spam', body: 'x' }).success).toBe(false);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'other', body: 'x' }).success).toBe(false);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'other', internalNote: 'why', body: 'x' }).success).toBe(true);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'personal_data', displayName: 'a@b.c' }).success).toBe(false);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 2, reason: 'personal_data', title: 'x'.repeat(121) }).success).toBe(false);
  });

  it('a reply is 1–2 000 characters after trimming', () => {
    expect(productReviewReplyInputSchema.parse({ body: '  Thanks  ' })).toEqual({ body: 'Thanks' });
    expect(productReviewReplyInputSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(productReviewReplyInputSchema.safeParse({ body: 'x'.repeat(2001) }).success).toBe(false);
  });

  it('no request field and no reason code names the rating, except the list filter that reads it', () => {
    expect(requestKeys().filter((key) => /rating/i.test(key))).toEqual(['rating']);
    expect(PRODUCT_REVIEW_REJECTION_REASONS.filter((reason) => /rating|star|negative/i.test(reason))).toEqual([]);
  });
});
