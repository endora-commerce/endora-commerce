import type { ReactNode } from 'react';
import type { ProductReviewPublic } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import type { MessageKey, Translator } from '../../lib/i18n/messages';
import { RatingStars } from './RatingStars';
import { formatDay } from '../../lib/i18n/moment';

/** The one verification marker every review carries (`specs/215-product-reviews/` FR-092). */
function markerOf({ verification, imported }: ProductReviewPublic): 'order' | 'source' | 'imported' | 'none' {
  return verification === 'none' && imported ? 'imported' : verification;
}
const MARKER: Record<ReturnType<typeof markerOf>, MessageKey> = {
  order: 'reviews.marker.order',
  source: 'reviews.marker.source',
  imported: 'reviews.marker.imported',
  none: 'reviews.marker.none',
};

/** One published review. Its texts are shown as typed: no markup and no links are made of them. */
export function ReviewItem({
  review,
  locale,
  timeZone,
  t,
  children,
}: {
  review: ProductReviewPublic;
  locale: string;
  timeZone: string;
  t: Translator;
  /** What the viewer may do with it. */
  children?: ReactNode;
}): ReactNode {
  const marker = markerOf(review);
  const verified = marker === 'order' || marker === 'source';
  const otherLanguage = primary(review.language) !== primary(locale);
  return (
    <article className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
        <RatingStars rating={review.rating} locale={locale} t={t} />
        <span className="font-medium text-fg-soft [overflow-wrap:anywhere]">{review.displayName ?? t('reviews.anonymous')}</span>
        <time dateTime={review.createdAt}>{formatDay(review.createdAt, locale, timeZone)}</time>
        <span data-review-marker={marker} className={`b2b-badge ${verified ? 'text-ok' : ''}`}>
          {verified ? <Tick /> : null}
          {t(MARKER[marker])}
        </span>
        {review.editedByShop ? <span>{t('reviews.editedByShop')}</span> : null}
        {otherLanguage ? <span>{format(t('reviews.section.language'), { language: languageName(review.language, locale) })}</span> : null}
      </div>
      {review.title ? (
        <h3 lang={review.language} className="m-0 text-[15px] font-semibold text-fg [overflow-wrap:anywhere]">
          {review.title}
        </h3>
      ) : null}
      {review.body ? (
        <p lang={review.language} className="m-0 whitespace-pre-line text-[14px] [overflow-wrap:anywhere]">
          {review.body}
        </p>
      ) : null}
      {review.reply ? (
        <div className="rounded-sm bg-surface-alt p-3 text-[14px]">
          <p className="m-0 text-[13px] font-semibold">{t('reviews.shopReply')}</p>
          <p className="m-0 whitespace-pre-line [overflow-wrap:anywhere]">{review.reply.body}</p>
        </div>
      ) : null}
      {children}
    </article>
  );
}

function primary(language: string): string {
  return language.split('-')[0]!.toLowerCase();
}

/** The language's name in the page's language, or its code when the runtime has no name for it. */
function languageName(language: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
}

function Tick(): ReactNode {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden="true" focusable="false">
      <path d="M5 12.5l4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
