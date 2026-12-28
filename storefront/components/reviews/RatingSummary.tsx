import type { ReactNode } from 'react';
import type { ProductReviewSummary } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import type { Translator } from '../../lib/i18n/messages';
import { RatingStars } from './RatingStars';

interface Rating {
  averageRating: number;
  reviewCount: number;
}

/** Stars and the number of reviews as one link to the reviews, where their statement is (FR-037). */
export function ProductRating({ rating, href, locale, t }: { rating: Rating; href: string; locale: string; t: Translator }): ReactNode {
  return (
    <LocalizedLink href={href} className="inline-flex min-h-[24px] items-center gap-[6px] self-start font-sans text-[12px] text-muted hover:underline">
      <RatingStars rating={rating.averageRating} locale={locale} t={t} />
      <span>{t.plural('reviews.section.count', rating.reviewCount)}</span>
    </LocalizedLink>
  );
}

/** The same link beside the product's title; nothing for a product without reviews. */
export function RatingSummaryInline({ summary, href, locale, t }: { summary: ProductReviewSummary; href: string; locale: string; t: Translator }): ReactNode {
  if (summary.averageRating === null || summary.reviewCount === 0) return null;
  return <ProductRating rating={{ averageRating: summary.averageRating, reviewCount: summary.reviewCount }} href={href} locale={locale} t={t} />;
}

/** The average, the count, and how many reviews gave each rating, from five stars down. */
export function RatingSummary({ summary, locale, t }: { summary: ProductReviewSummary; locale: string; t: Translator }): ReactNode {
  if (summary.averageRating === null || summary.reviewCount === 0) return null;
  return (
    <div className="grid content-start gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[28px] font-semibold leading-none text-fg" aria-hidden="true">
          {summary.averageRating.toLocaleString(locale, { minimumFractionDigits: 1 })}
        </span>
        <RatingStars rating={summary.averageRating} locale={locale} t={t} />
        <span className="text-[13px] text-muted">{t.plural('reviews.section.count', summary.reviewCount)}</span>
      </div>
      <ul className="m-0 grid list-none gap-1 p-0 text-[13px] text-fg-soft">
        {[5, 4, 3, 2, 1].map((rating) => {
          const count = summary.distribution[rating - 1] ?? 0;
          return (
            <li key={rating} className="grid grid-cols-[minmax(0,150px)_minmax(0,1fr)] items-center gap-2">
              <span>
                {format(t('reviews.section.share'), { rating: String(rating), count: t.plural('reviews.section.count', count) })}
              </span>
              <span aria-hidden="true" className="h-[6px] overflow-hidden rounded-full bg-surface-alt">
                <span className="block h-full bg-warn" style={{ width: `${(100 * count) / summary.reviewCount}%` }} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
