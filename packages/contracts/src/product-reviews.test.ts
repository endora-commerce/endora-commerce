import { describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES,
  PRODUCT_REVIEW_EVENTS,
  PRODUCT_REVIEW_EVENT_SCHEMAS,
  PRODUCT_REVIEW_CSV_COLUMNS,
  PRODUCT_REVIEW_IMPORT_REFUSALS,
  PRODUCT_REVIEW_REDACTION_REASONS,
  PRODUCT_REVIEW_REJECTION_REASONS,
  PRODUCT_REVIEW_REPORT_REASONS,
  PRODUCT_REVIEW_SOURCES,
  PRODUCT_REVIEW_STATUSES,
  PRODUCT_REVIEW_VERIFICATION_BASES,
  PRODUCT_REVIEW_VERIFICATION_RULE,
  productReviewCreateInputSchema,
  productReviewEligibilitySchema,
  productReviewImportQuerySchema,
  productReviewOwnPageSchema,
  productReviewOwnSchema,
  productReviewPublicSchema,
  productReviewReportInputSchema,
  productReviewsPageQuerySchema,
  productReviewsPageSchema,
  productReviewRequestConsentGrantSchema,
  productReviewRequestConsentStateSchema,
  productReviewSummariesQuerySchema,
  productReviewSummariesResponseSchema,
  productReviewSummarySchema,
  productReviewsListingResponseSchema,
  productReviewsListingSchema,
  productReviewUpdateInputSchema,
  type ProductReviewImportReport,
  type ProductReviewImportRow,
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
    expect(PRODUCT_REVIEWS_SETTING_CODES.ENABLED).toBe('product_reviews.enabled');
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

// --- PR B2: the storefront API (contracts/storefront-api.md §1–§2), T033 and T035c --------------

const REVIEW_ID = '55555555-5555-4555-8555-555555555555';
const PRODUCT_ID = '33333333-3333-4333-8333-333333333333';
const CHANNEL_ID = '44444444-4444-4444-8444-444444444444';

/** The server derives every one of these; a body naming one is refused (data-model §7). */
const SERVER_FIELDS = [
  'customerAccountId',
  'organizationId',
  'verified',
  'verificationBasis',
  'status',
  'salesChannelId',
  'language',
] as const;

const PUBLIC_REVIEW = {
  id: REVIEW_ID,
  rating: 4,
  title: 'Solid',
  body: 'Works as described.',
  displayName: 'Ada L.',
  language: 'en-US',
  verification: 'order',
  imported: false,
  editedByShop: false,
  createdAt: '2026-12-22T10:00:00.000Z',
  reply: { body: 'Thank you.', repliedAt: '2026-12-22T11:00:00.000Z' },
};

const SUMMARY = {
  reviewCount: 2,
  textReviewCount: 1,
  averageRating: 4.5,
  distribution: [0, 0, 0, 1, 1],
  verifiedCount: 1,
};

describe('public review shapes (storefront-api.md §1, FR-034)', () => {
  it('a public review carries no id of a person or an organisation', () => {
    expect(productReviewPublicSchema.parse(PUBLIC_REVIEW)).toEqual(PUBLIC_REVIEW);
    expect(Object.keys(productReviewPublicSchema.shape)).not.toEqual(
      expect.arrayContaining(['customerAccountId']),
    );
    for (const field of ['customerAccountId', 'organizationId', 'email', 'internalNote', 'status']) {
      expect(productReviewPublicSchema.safeParse({ ...PUBLIC_REVIEW, [field]: 'x' }).success, field).toBe(false);
    }
  });

  it('a summary carries counts only, and not the unverified-storefront count', () => {
    expect(productReviewSummarySchema.parse(SUMMARY)).toEqual(SUMMARY);
    expect(productReviewSummarySchema.safeParse({ ...SUMMARY, unverifiedStorefrontCount: 0 }).success).toBe(false);
    expect(productReviewSummarySchema.safeParse({ ...SUMMARY, organizationId: CHANNEL_ID }).success).toBe(false);
  });

  it('a page answers its policy, mode, language rule and paging', () => {
    const page = {
      productId: PRODUCT_ID,
      offered: true,
      statementPolicy: 'signed_in',
      moderationMode: 'manual',
      verificationStatement: null,
      languageDisplay: 'all',
      summary: SUMMARY,
      reviews: [PUBLIC_REVIEW],
      page: 1,
      pageSize: 10,
      pageCount: 1,
    };
    expect(productReviewsPageSchema.parse(page)).toEqual(page);
    expect(productReviewsPageSchema.safeParse({ ...page, pageSize: 51 }).success).toBe(false);
    expect(productReviewsPageSchema.safeParse({ ...page, salesChannelId: CHANNEL_ID }).success).toBe(false);
  });

  it('the page query takes a page from 1, defaulting to 1', () => {
    expect(productReviewsPageQuerySchema.parse({})).toEqual({ page: 1 });
    expect(productReviewsPageQuerySchema.parse({ page: '3' })).toEqual({ page: 3 });
    expect(productReviewsPageQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(productReviewsPageQuerySchema.safeParse({ page: 'x' }).success).toBe(false);
  });

  it('the summaries query takes 1–60 product ids, comma-separated', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`);
    expect(productReviewSummariesQuerySchema.parse({ productIds: ids(2).join(',') })).toEqual({ productIds: ids(2) });
    expect(productReviewSummariesQuerySchema.parse({ productIds: ids(60).join(',') }).productIds).toHaveLength(60);
    expect(productReviewSummariesQuerySchema.safeParse({ productIds: ids(61).join(',') }).success).toBe(false);
    expect(productReviewSummariesQuerySchema.safeParse({ productIds: '' }).success).toBe(false);
    expect(productReviewSummariesQuerySchema.safeParse({}).success).toBe(false);
    expect(productReviewSummariesQuerySchema.safeParse({ productIds: 'not-a-uuid' }).success).toBe(false);
    // A repeated id is asked once.
    expect(productReviewSummariesQuerySchema.parse({ productIds: `${PRODUCT_ID},${PRODUCT_ID}` })).toEqual({
      productIds: [PRODUCT_ID],
    });
  });

  it('the listing setting is one boolean, in the API envelope (#2973)', () => {
    expect(productReviewsListingSchema.parse({ listingStars: true })).toEqual({ listingStars: true });
    expect(productReviewsListingSchema.parse({ listingStars: false })).toEqual({ listingStars: false });
    expect(productReviewsListingSchema.safeParse({}).success).toBe(false);
    expect(productReviewsListingSchema.safeParse({ listingStars: 'true' }).success).toBe(false);
    expect(productReviewsListingSchema.safeParse({ listingStars: true, offered: true }).success).toBe(false);
    expect(productReviewsListingResponseSchema.parse({ data: { listingStars: false } })).toEqual({ data: { listingStars: false } });
    expect(productReviewsListingResponseSchema.safeParse({ listingStars: false }).success).toBe(false);
  });

  it('a listing summary is a positive count and an average', () => {
    const answer = { summaries: { [PRODUCT_ID]: { reviewCount: 3, averageRating: 4.3 } } };
    expect(productReviewSummariesResponseSchema.parse(answer)).toEqual(answer);
    expect(
      productReviewSummariesResponseSchema.safeParse({ summaries: { [PRODUCT_ID]: { reviewCount: 0, averageRating: 4 } } })
        .success,
    ).toBe(false);
  });
});

describe('customer inputs (storefront-api.md §2, data-model §7)', () => {
  const CREATE = { productId: PRODUCT_ID, rating: 5, title: ' Great ', body: 'Really.', displayName: ' Ada L. ' };

  it('a create input is trimmed and bounded', () => {
    expect(productReviewCreateInputSchema.parse(CREATE)).toEqual({ ...CREATE, title: 'Great', displayName: 'Ada L.' });
    expect(productReviewCreateInputSchema.parse({ productId: PRODUCT_ID, rating: 1 })).toEqual({ productId: PRODUCT_ID, rating: 1 });
    for (const rating of [0, 6, 4.5, '4']) {
      expect(productReviewCreateInputSchema.safeParse({ ...CREATE, rating }).success, String(rating)).toBe(false);
    }
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, title: 'x'.repeat(121) }).success).toBe(false);
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, body: 'x'.repeat(5001) }).success).toBe(false);
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, body: 'x'.repeat(5000) }).success).toBe(true);
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, displayName: 'x'.repeat(61) }).success).toBe(false);
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, productId: 'p-1' }).success).toBe(false);
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, rating: undefined }).success).toBe(false);
  });

  it('an emptied display name is accepted as such: the review is shown without one (FR-011)', () => {
    expect(productReviewCreateInputSchema.parse({ ...CREATE, displayName: '   ' }).displayName).toBe('');
    expect(productReviewUpdateInputSchema.parse({ displayName: '', expectedVersion: 1 })).toEqual({ displayName: '', expectedVersion: 1 });
  });

  it('a display name holding an e-mail sign is refused', () => {
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, displayName: 'ada@example.test' }).success).toBe(false);
  });

  it.each(SERVER_FIELDS)('a create input naming %s is refused', (field) => {
    expect(productReviewCreateInputSchema.safeParse({ ...CREATE, [field]: field === 'verified' ? true : 'x' }).success).toBe(
      false,
    );
  });

  it('an update names at least one field and the version it read', () => {
    expect(productReviewUpdateInputSchema.parse({ rating: 2, expectedVersion: 3 })).toEqual({ rating: 2, expectedVersion: 3 });
    expect(productReviewUpdateInputSchema.parse({ title: '', expectedVersion: 1 })).toEqual({ title: '', expectedVersion: 1 });
    expect(productReviewUpdateInputSchema.safeParse({ expectedVersion: 3 }).success).toBe(false);
    expect(productReviewUpdateInputSchema.safeParse({ rating: 2 }).success).toBe(false);
    expect(productReviewUpdateInputSchema.safeParse({ rating: 2, expectedVersion: 0 }).success).toBe(false);
    expect(productReviewUpdateInputSchema.safeParse({ displayName: 'a@b', expectedVersion: 1 }).success).toBe(false);
    expect(productReviewUpdateInputSchema.safeParse({ productId: PRODUCT_ID, rating: 2, expectedVersion: 1 }).success).toBe(
      false,
    );
  });

  it.each(SERVER_FIELDS)('an update naming %s is refused', (field) => {
    expect(
      productReviewUpdateInputSchema.safeParse({ rating: 2, expectedVersion: 1, [field]: field === 'verified' ? true : 'x' })
        .success,
    ).toBe(false);
  });

  it('the author reads status and rejection reason, never the internal note', () => {
    const own = {
      ...PUBLIC_REVIEW,
      productId: PRODUCT_ID,
      productName: 'Drill',
      productPath: '/p/drill',
      status: 'rejected',
      rejectionReason: 'spam',
      salesChannelId: CHANNEL_ID,
      version: 2,
    };
    expect(productReviewOwnSchema.parse(own)).toEqual(own);
    expect(productReviewOwnSchema.safeParse({ ...own, internalNote: 'x' }).success).toBe(false);
    expect(productReviewOwnSchema.safeParse({ ...own, organizationId: CHANNEL_ID }).success).toBe(false);
    const list = { reviews: [own], page: 1, pageSize: 20, pageCount: 1 };
    expect(productReviewOwnPageSchema.parse(list)).toEqual(list);
  });

  it('eligibility answers a reason and, off a verified-buyers channel, no verification', () => {
    const eligibility = {
      canReview: true,
      reason: 'ok',
      existingReviewId: null,
      wouldBeVerified: null,
      defaultDisplayName: 'Ada L.',
      canReport: true,
    };
    expect(productReviewEligibilitySchema.parse(eligibility)).toEqual(eligibility);
    for (const reason of ['already_reviewed', 'purchase_required', 'not_offered', 'on_behalf']) {
      expect(productReviewEligibilitySchema.safeParse({ ...eligibility, reason }).success).toBe(true);
    }
    expect(productReviewEligibilitySchema.safeParse({ ...eligibility, reason: 'rate_limited' }).success).toBe(false);
  });

  it('eligibility proposes no name for an account without one, so nothing is stored in one language', () => {
    const eligibility = {
      canReview: true,
      reason: 'ok',
      existingReviewId: null,
      wouldBeVerified: null,
      defaultDisplayName: null,
      canReport: false,
    };
    expect(productReviewEligibilitySchema.parse(eligibility)).toEqual(eligibility);
  });
});

describe('the abuse report input (storefront-api.md §2, User Story 5)', () => {
  it('takes one reason of the closed set', () => {
    for (const reason of PRODUCT_REVIEW_REPORT_REASONS) expect(productReviewReportInputSchema.parse({ reason })).toEqual({ reason });
  });

  it('refuses no reason, another reason, and a body naming the reporter', () => {
    for (const body of [{}, { reason: 'rating' }, { reason: 'not_a_product_review' }, { reason: 'spam', customerAccountId: BASE.eventId }]) {
      expect(productReviewReportInputSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});

describe('PRODUCT_REVIEW_VERIFICATION_RULE (FR-091, rulings OQ-7, S2; review S1)', () => {
  it('lists what removes or withholds the badge and what keeps or grants it', () => {
    expect(PRODUCT_REVIEW_VERIFICATION_RULE.excludes).toEqual([
      'awaiting_payment',
      'payment_failed',
      'cancelled',
      'refunded_in_full',
      'returned_in_full',
    ]);
    expect(PRODUCT_REVIEW_VERIFICATION_RULE.keeps).toEqual([
      'deferred_payment',
      'organisation_order',
      'complaint_money_goods_kept',
      'partial_return',
    ]);
  });

  it('the two lists are disjoint', () => {
    const keeps = new Set<string>(PRODUCT_REVIEW_VERIFICATION_RULE.keeps);
    expect(PRODUCT_REVIEW_VERIFICATION_RULE.excludes.filter((term) => keeps.has(term))).toEqual([]);
  });

  it('is frozen, so a term is added in the source or not at all', () => {
    expect(Object.isFrozen(PRODUCT_REVIEW_VERIFICATION_RULE)).toBe(true);
    expect(Object.isFrozen(PRODUCT_REVIEW_VERIFICATION_RULE.excludes)).toBe(true);
    expect(Object.isFrozen(PRODUCT_REVIEW_VERIFICATION_RULE.keeps)).toBe(true);
  });
});

describe('PRODUCT_REVIEWS_SETTING_CODES (data-model §6)', () => {
  it('names the settings the storefront API reads, none of them about the rating', () => {
    expect(PRODUCT_REVIEWS_SETTING_CODES).toEqual({
      ENABLED: 'product_reviews.enabled',
      CHANNEL_ENABLED: 'product_reviews.channel_enabled',
      SUBMISSION_POLICY: 'product_reviews.submission_policy',
      MODERATION_MODE: 'product_reviews.moderation_mode',
      CHANNEL_POOL: 'product_reviews.channel_pool',
      LANGUAGE_DISPLAY: 'product_reviews.language_display',
      PAGE_SIZE: 'product_reviews.page_size',
      LISTING_STARS: 'product_reviews.listing_stars',
      VERIFICATION_STATEMENT: 'product_reviews.verification_statement',
      BLOCKED_TERMS: 'product_reviews.blocked_terms',
      NOTIFY_PENDING: 'product_reviews.notify_pending',
      REQUESTS_ENABLED: 'product_reviews.requests_enabled',
      REQUEST_TRIGGER_STATUS: 'product_reviews.request_trigger_status',
      REQUEST_DELAY_DAYS: 'product_reviews.request_delay_days',
    });
  });
});

describe('the review-request consent (contracts/storefront-api.md §2)', () => {
  const textHash = 'a'.repeat(64);
  const orderId = '55555555-5555-4555-8555-555555555555';

  it.each([
    [{ source: 'checkout', orderId, textHash }],
    [{ source: 'checkout', textHash }],
    [{ source: 'account', textHash }],
  ])('accepts %j', (body) => {
    expect(productReviewRequestConsentGrantSchema.parse(body)).toEqual(body);
  });

  it.each([
    ['an order without a checkout', { source: 'account', orderId, textHash }],
    ['another source', { source: 'phone', textHash }],
    ['no hash of the text shown', { source: 'account' }],
    ['a text instead of its hash', { source: 'account', textHash, text: 'I agree' }],
    ['an account named by the body', { source: 'account', textHash, customerAccountId: orderId }],
  ])('refuses %s', (_name, body) => {
    expect(productReviewRequestConsentGrantSchema.safeParse(body).success).toBe(false);
  });

  it('answers the state and nothing about whose it is', () => {
    const state = { offered: true, active: false, grantedAt: null, source: null, wording: { text: 'I agree', notice: 'N', privacyPolicyUrl: 'https://a.test/p', textHash } };
    expect(productReviewRequestConsentStateSchema.parse(state)).toEqual(state);
    const unnamed = { ...state, offered: false, wording: null };
    expect(productReviewRequestConsentStateSchema.parse(unnamed)).toEqual(unnamed);
    expect(productReviewRequestConsentStateSchema.safeParse({ ...state, customerAccountId: orderId }).success).toBe(false);
  });
});

describe('the import file (T085)', () => {
  it('names the columns of contracts/import-csv.md §1, in its order', () => {
    expect(PRODUCT_REVIEW_CSV_COLUMNS.join(',')).toBe(
      'sku,rating,title,body,author_name,created_at,language,channel,status,verified_at_source,source,external_id,reply,reply_at',
    );
  });

  it('has a row of text cells and a report that names each refused row', () => {
    const row = Object.fromEntries(PRODUCT_REVIEW_CSV_COLUMNS.map((column) => [column, ''])) as ProductReviewImportRow;
    expect(Object.keys(row)).toHaveLength(14);
    const report: ProductReviewImportReport = { imported: 1, skippedDuplicates: 0, errors: [{ index: 0, code: 'unknown_sku', reason: 'x' }] };
    expect(PRODUCT_REVIEW_IMPORT_REFUSALS).toContain(report.errors[0]!.code);
    expect(new Set(PRODUCT_REVIEW_IMPORT_REFUSALS).size).toBe(PRODUCT_REVIEW_IMPORT_REFUSALS.length);
  });

  it('takes a dry run and a file name, and nothing else', () => {
    expect(productReviewImportQuerySchema.parse({ dryRun: 'true', fileName: ' reviews.csv ' })).toEqual({ dryRun: 'true', fileName: 'reviews.csv' });
    expect(productReviewImportQuerySchema.safeParse({ flattenChains: 'true' }).success).toBe(false);
  });
});
