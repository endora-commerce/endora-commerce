import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ProductReviewEligibility, ProductReviewsPage } from '@endora-commerce/contracts';
import { ProductReviewsView } from '../../components/reviews/ProductReviewsView';
import { RatingSummaryInline } from '../../components/reviews/RatingSummary';
import { tForLocale } from '../../lib/i18n/messages';
import { NO_REVIEWS, eligibility, review, reviewsPage } from './fixtures';

/** `specs/215-product-reviews/` T068 — the reviews on the product page (FR-032 – FR-036, FR-090, FR-092). */
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

function render(
  page: Partial<ProductReviewsPage> = {},
  viewer: { signedIn?: boolean; eligibility?: ProductReviewEligibility | null; locale?: string; variant?: string } = {},
): string {
  return renderToString(
    <ProductReviewsView timeZone="Europe/Warsaw"
      data={{ page: reviewsPage(page), signedIn: viewer.signedIn ?? false, eligibility: viewer.eligibility ?? null }}
      productPath="/p/bolt"
      variant={viewer.variant ?? null}
      locale={viewer.locale ?? 'en-US'}
    />,
  ).replaceAll('<!-- -->', '');
}

describe('the reviews section', () => {
  it('states the average, the count and the distribution in words', () => {
    const html = render();
    expect(html).toContain('<section id="reviews" aria-labelledby="reviews-heading"');
    expect(html).toContain('aria-label="Rated 4.3 out of 5"');
    expect(html).toContain('27 reviews');
    expect(html).toContain('5 out of 5: 17 reviews');
    expect(html).toContain('1 out of 5: 1 review');
    expect(html.indexOf('5 out of 5: 17')).toBeLessThan(html.indexOf('1 out of 5: 1 review'));
  });

  it('marks up a review, with its text as typed', () => {
    const html = render({
      reviews: [review({ body: 'Line one\nhttps://example.test <b>x</b>', editedByShop: true, reply: { body: 'Thank you!', repliedAt: '2026-12-02T10:00:00.000Z' } })],
    });
    expect(html).toMatch(/<article[^>]*>.*<h3[^>]*>Solid<\/h3>/s);
    expect(html).toContain('aria-label="Rated 4 out of 5"');
    expect(html).toMatch(/<time dateTime="2026-12-01T10:00:00.000Z"/i);
    expect(html).toContain('Line one\nhttps://example.test &lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('whitespace-pre-line');
    expect(html).not.toContain('href="https://example.test');
    expect(html).toContain('Edited by the shop');
    expect(html).toContain('Reply from the shop');
    expect(html).toContain('Thank you!');
  });

  it.each([
    ['order', false, 'Verified purchase'],
    ['source', true, 'Verified purchase (previous shop)'],
    ['none', true, 'Imported, not verified'],
    ['none', false, 'Not verified'],
  ] as const)('a review verified by %s, imported %s, carries the one marker %s', (verification, imported, label) => {
    const html = render({ reviews: [review({ verification, imported })] });
    const markers = [...html.matchAll(/data-review-marker="[^"]*"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)</g)].map((match) => match[1]);
    expect(markers).toEqual([label]);
  });

  it('names the language of a review only when it is another one', () => {
    const html = render({ reviews: [review({ language: 'en' }), review({ language: 'pl', body: 'Dobre.' })] });
    expect(html.match(/Written in/g)).toHaveLength(1);
    expect(html).toContain('Written in Polish');
    expect(html).toContain('lang="pl"');
  });

  it('shows Anonymous customer for a review without a name', () => {
    expect(render({ reviews: [review({ displayName: null })] })).toContain('Anonymous customer');
  });

  it('puts the verification statement above the list, the shop’s own when there is one', () => {
    const builtIn = render();
    expect(builtIn).toContain('An order counts once it is paid');
    expect(builtIn.indexOf('An order counts once')).toBeLessThan(builtIn.indexOf('<article'));
    const own = render({ verificationStatement: 'We check each order.\nAlways.' });
    expect(own).toContain('We check each order.\nAlways.');
    expect(own).not.toContain('An order counts once');
    expect(render({}, { locale: 'pl-PL' })).toContain('Zamówienie jest brane pod uwagę');
    expect(render({ statementPolicy: 'verified_buyers' })).toContain('Only customers who bought this product');
  });

  it('shows the statement also without any review, and no rating', () => {
    const html = render(NO_REVIEWS);
    expect(html).toContain('No reviews yet');
    expect(html).toContain('An order counts once it is paid');
    expect(html).not.toContain('Rated');
  });

  it('links its pages by address, keeping the chosen variant', () => {
    const html = render({ page: 2 });
    expect(html).toContain('href="/p/bolt#reviews"');
    expect(html).toContain('href="/p/bolt?reviewsPage=3#reviews"');
    expect(html).toContain('Page 2 of 3');
    expect(render({ page: 2 }, { variant: 'M8' })).toContain('href="/p/bolt?variant=M8&amp;reviewsPage=3#reviews"');
  });
});

describe('what the viewer may do', () => {
  it('a visitor is asked to sign in, and returns here', () => {
    const html = render();
    expect(html).toContain('href="/login?next=%2Fp%2Fbolt%3Fat%3Dreviews"');
    expect(html).toContain('Sign in to write a review');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('Report');
  });

  it('a customer who may write gets the form, with the proposed name', () => {
    const html = render({ reviews: [] }, { signedIn: true, eligibility: eligibility() });
    expect(html).toContain('value="Anna K."');
    expect(html).toContain('name="productId"');
    expect(html).not.toContain('Sign in to write');
  });

  it.each([
    ['already_reviewed', 'You have already reviewed this product.'],
    ['purchase_required', 'Only customers who bought this product here can review it.'],
    ['on_behalf', 'Only the customer can write, edit or delete reviews.'],
  ] as const)('%s: no form, and why', (reason, text) => {
    const html = render({ reviews: [] }, { signedIn: true, eligibility: eligibility({ canReview: false, reason, canReport: reason !== 'on_behalf' }) });
    expect(html).toContain(text);
    expect(html).not.toContain('<form');
    expect(html.includes('href="/account/reviews"')).toBe(reason === 'already_reviewed');
  });

  it('a customer can report a review that is not theirs; nobody can on their behalf', () => {
    const mine = review();
    const page = { reviews: [mine, review()] };
    const signedIn = eligibility({ canReview: false, reason: 'already_reviewed', existingReviewId: mine.id });
    expect(render(page, { signedIn: true, eligibility: signedIn }).match(/name="reviewId"/g)).toHaveLength(1);
    expect(render(page, { signedIn: true, eligibility: { ...signedIn, canReport: false } })).not.toContain('name="reviewId"');
  });

  it('a customer whose rights could not be read sees the reviews and no action', () => {
    const html = render({}, { signedIn: true, eligibility: null });
    expect(html).toContain('<article');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('Sign in to write');
  });
});

describe('the summary near the title', () => {
  it('leads to the reviews, and is absent without any', () => {
    const t = tForLocale('en-US');
    const inline = (page: ProductReviewsPage): string =>
      renderToString(<RatingSummaryInline summary={page.summary} href="#reviews" locale="en-US" t={t} />).replaceAll('<!-- -->', '');
    const html = inline(reviewsPage());
    expect(html).toContain('href="#reviews"');
    expect(html).toContain('Rated 4.3 out of 5');
    expect(html).toContain('27 reviews');
    expect(inline(reviewsPage(NO_REVIEWS))).toBe('');
  });
});
