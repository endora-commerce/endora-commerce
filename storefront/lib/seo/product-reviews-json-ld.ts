import type { ProductReviewsPage } from '@endora-commerce/contracts';

const SCALE = { bestRating: 5, worstRating: 1 } as const;

/**
 * The catalogue's `Product` with the reviews this page shows
 * (`specs/215-product-reviews/contracts/storefront-rendering.md` §3, FR-038).
 *
 * The rating is stated only when the page shows reviews, with the figures it shows; an anonymous
 * review counts, but is not listed, because a `Review` needs an author. The input is not changed, and
 * no other object ever gets a rating.
 */
export function withProductReviewsJsonLd(
  product: Record<string, unknown>,
  page: ProductReviewsPage | null,
): Record<string, unknown> {
  if (page === null || page.summary.reviewCount === 0 || product['@type'] !== 'Product') return product;
  const { averageRating, reviewCount, textReviewCount } = page.summary;
  const listed = page.reviews.filter((review) => review.displayName !== null);
  return {
    ...product,
    aggregateRating: {
      '@type': 'AggregateRating',
      ratingValue: averageRating,
      ratingCount: reviewCount,
      ...(textReviewCount > 0 ? { reviewCount: textReviewCount } : {}),
      ...SCALE,
    },
    ...(listed.length > 0
      ? {
          review: listed.map((review) => ({
            '@type': 'Review',
            ...(review.title ? { name: review.title } : {}),
            ...(review.body ? { reviewBody: review.body } : {}),
            datePublished: review.createdAt.slice(0, 10),
            author: { '@type': 'Person', name: review.displayName },
            reviewRating: { '@type': 'Rating', ratingValue: review.rating, ...SCALE },
          })),
        }
      : {}),
  };
}
