import { Suspense, type ReactNode } from 'react';
import { tForLocale } from '../../lib/i18n/messages';
import type { ProductRatings } from '../../lib/reviews/product-reviews-read';
import { ProductRating } from './RatingSummary';

interface Props {
  /** The started read of the page's tiles (`startProductRatings`), one for all of them. */
  ratings: Promise<ProductRatings>;
  productId: string;
  href: string;
  locale: string;
}

/**
 * A tile's average, streamed into it once the read answers. Its line is part of the tile from the
 * start and stays when there is no average: nothing under it moves, as on the product page
 * (`ProductReviewsSummaryLink`).
 */
export function StreamedRating(props: Props): ReactNode {
  return (
    <span data-tile-rating="" className="flex min-h-[24px] items-center">
      <Suspense fallback={null}>
        <Rating {...props} />
      </Suspense>
    </span>
  );
}

async function Rating({ ratings, productId, href, locale }: Props): Promise<ReactNode> {
  const rating = (await ratings)[productId];
  return rating ? <ProductRating rating={rating} href={href} locale={locale} t={tForLocale(locale)} /> : null;
}
