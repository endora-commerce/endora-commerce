import {
  productReviewEligibilitySchema,
  productReviewPublicSchema,
  productReviewsPageSchema,
  type ProductReviewEligibility,
  type ProductReviewPublic,
  type ProductReviewsPage,
} from '@endora-commerce/contracts';

/** Every fixture goes through the API's own schema, so a test cannot rely on a shape it never answers. */

export const PRODUCT_ID = '00000000-0000-4000-8000-0000000000aa';

let next = 0;
export function review(overrides: Partial<ProductReviewPublic> = {}): ProductReviewPublic {
  next += 1;
  return productReviewPublicSchema.parse({
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    rating: 4,
    title: 'Solid',
    body: 'Works.',
    displayName: 'Anna K.',
    language: 'en',
    verification: 'order',
    imported: false,
    editedByShop: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    reply: null,
    ...overrides,
  });
}

export function reviewsPage(overrides: Partial<ProductReviewsPage> = {}): ProductReviewsPage {
  return productReviewsPageSchema.parse({
    productId: PRODUCT_ID,
    offered: true,
    statementPolicy: 'signed_in',
    moderationMode: 'manual',
    verificationStatement: null,
    languageDisplay: 'all',
    summary: { reviewCount: 27, textReviewCount: 19, averageRating: 4.3, distribution: [1, 2, 3, 4, 17], verifiedCount: 20 },
    reviews: [review()],
    page: 1,
    pageSize: 10,
    pageCount: 3,
    ...overrides,
  });
}

export const NO_REVIEWS: Partial<ProductReviewsPage> = {
  summary: { reviewCount: 0, textReviewCount: 0, averageRating: null, distribution: [0, 0, 0, 0, 0], verifiedCount: 0 },
  reviews: [],
  pageCount: 0,
};

export function eligibility(overrides: Partial<ProductReviewEligibility> = {}): ProductReviewEligibility {
  return productReviewEligibilitySchema.parse({
    canReview: true,
    reason: 'ok',
    existingReviewId: null,
    wouldBeVerified: null,
    defaultDisplayName: 'Anna K.',
    canReport: true,
    ...overrides,
  });
}
