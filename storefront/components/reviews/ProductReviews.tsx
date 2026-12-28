import { Suspense, type ReactNode } from 'react';
import { JsonLd } from '../../lib/seo/JsonLd';
import { withProductReviewsJsonLd } from '../../lib/seo/product-reviews-json-ld';
import { tForLocale } from '../../lib/i18n/messages';
import type { ProductReviewsRead } from '../../lib/reviews/product-reviews-read';
import { ProductReviewsView } from './ProductReviewsView';
import { RatingSummaryInline } from './RatingSummary';

/**
 * The three places a product page shows its reviews, all fed by one started read
 * (`startProductReviews`). Each is streamed into the page once the read answers, so the page is sent
 * without waiting for it; a read that fails leaves the place empty. `reviews` is `null` while the
 * module is off, and then nothing is rendered or streamed.
 */
interface Props {
  reviews: ProductReviewsRead | null;
  locale: string;
}

/**
 * Stars and count beside the product's number, leading to the section. Their place is part of the page
 * from the start, as large as they can get, and stays when there are none: the price and the buy button
 * under it never move when the read answers.
 */
export function ProductReviewsSummaryLink({ reviews, locale }: Props): ReactNode {
  if (reviews === null) return null;
  return (
    <span data-reviews-summary="" className="inline-flex h-[24px] min-w-[180px] items-center whitespace-nowrap">
      <Suspense fallback={null}>
        <SummaryLink reviews={reviews} locale={locale} />
      </Suspense>
    </span>
  );
}

async function SummaryLink({ reviews, locale }: { reviews: ProductReviewsRead; locale: string }): Promise<ReactNode> {
  const data = await reviews;
  if (data === null) return null;
  return <RatingSummaryInline summary={data.page.summary} href="#reviews" locale={locale} t={tForLocale(locale)} />;
}

export function ProductReviewsSection({ reviews, ...page }: Props & { productPath: string; variant: string | null; timeZone: string }): ReactNode {
  if (reviews === null) return null;
  return (
    <Suspense fallback={null}>
      <Section reviews={reviews} {...page} />
    </Suspense>
  );
}

async function Section({
  reviews,
  ...page
}: {
  reviews: ProductReviewsRead;
  productPath: string;
  variant: string | null;
  locale: string;
  timeZone: string;
}): Promise<ReactNode> {
  const data = await reviews;
  return data === null ? null : <ProductReviewsView data={data} {...page} />;
}

/**
 * The catalogue's `Product`, with the rating the page shows. One object, so it is written once: at
 * the end of the page, when the reviews are known.
 */
export function ProductJsonLd({ product, reviews }: { product: Record<string, unknown>; reviews: ProductReviewsRead | null }): ReactNode {
  if (reviews === null) return <JsonLd data={product} />;
  return (
    <Suspense fallback={null}>
      <RatedProductJsonLd product={product} reviews={reviews} />
    </Suspense>
  );
}

async function RatedProductJsonLd({ product, reviews }: { product: Record<string, unknown>; reviews: ProductReviewsRead }): Promise<ReactNode> {
  return <JsonLd data={withProductReviewsJsonLd(product, (await reviews)?.page ?? null)} />;
}
