import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { JsonLd } from '../../lib/seo/JsonLd';
import { withProductReviewsJsonLd } from '../../lib/seo/product-reviews-json-ld';
import { NO_REVIEWS, review, reviewsPage } from './fixtures';

/** `specs/215-product-reviews/` T067 — the reviews in the product's structured data (FR-038). */
const PRODUCT = { '@context': 'https://schema.org', '@type': 'Product', name: 'Bolt', offers: { '@type': 'Offer' } };

describe('withProductReviewsJsonLd', () => {
  it('changes nothing without reviews, and nothing that is not a Product', () => {
    expect(withProductReviewsJsonLd(PRODUCT, null)).toBe(PRODUCT);
    expect(withProductReviewsJsonLd(PRODUCT, reviewsPage(NO_REVIEWS))).toBe(PRODUCT);
    const organization = { '@type': 'Organization', name: 'Acme' };
    expect(withProductReviewsJsonLd(organization, reviewsPage())).toBe(organization);
  });

  it('states the rating the page states, and leaves the input alone', () => {
    const before = structuredClone(PRODUCT);
    const data = withProductReviewsJsonLd(PRODUCT, reviewsPage());
    expect(data).toMatchObject({
      ...PRODUCT,
      aggregateRating: { '@type': 'AggregateRating', ratingValue: 4.3, ratingCount: 27, reviewCount: 19, bestRating: 5, worstRating: 1 },
    });
    expect(PRODUCT).toEqual(before);
  });

  it('leaves reviewCount out when no review has a text', () => {
    const page = reviewsPage();
    const data = withProductReviewsJsonLd(PRODUCT, { ...page, summary: { ...page.summary, textReviewCount: 0 } });
    expect(data['aggregateRating']).not.toHaveProperty('reviewCount');
  });

  it('lists the page’s reviews that have a name, without what they lack', () => {
    const data = withProductReviewsJsonLd(
      PRODUCT,
      reviewsPage({ reviews: [review({ rating: 5 }), review({ displayName: null }), review({ displayName: 'Jan', title: null, body: null })] }),
    );
    expect(data['review']).toEqual([
      {
        '@type': 'Review',
        name: 'Solid',
        reviewBody: 'Works.',
        datePublished: '2026-12-01',
        author: { '@type': 'Person', name: 'Anna K.' },
        reviewRating: { '@type': 'Rating', ratingValue: 5, bestRating: 5, worstRating: 1 },
      },
      expect.not.objectContaining({ name: expect.anything(), reviewBody: expect.anything() }),
    ]);
    const anonymous = withProductReviewsJsonLd(PRODUCT, reviewsPage({ reviews: [review({ displayName: null })] }));
    expect(anonymous).toHaveProperty('aggregateRating');
    expect(anonymous).not.toHaveProperty('review');
  });

  it('cannot close its script from a review’s text', () => {
    const html = renderToString(
      <JsonLd data={withProductReviewsJsonLd(PRODUCT, reviewsPage({ reviews: [review({ body: '</script><script>alert(1)' })] }))} />,
    );
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });
});
