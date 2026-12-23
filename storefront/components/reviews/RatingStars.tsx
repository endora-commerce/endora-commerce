import type { ReactNode } from 'react';
import type { Translator } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';

const STAR = 'M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z';

/** One star. The empty one is an outline, so the rating does not rest on colour alone. */
export function Star({ filled }: { filled: boolean }): ReactNode {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={filled ? 'text-warn' : 'text-muted'}
    >
      <path d={STAR} />
    </svg>
  );
}

/** A rating from 1 to 5 as stars, read out as *Rated 4 out of 5*. */
export function RatingStars({ rating, locale, t }: { rating: number; locale: string; t: Translator }): ReactNode {
  return (
    <span
      role="img"
      aria-label={format(t('reviews.rated'), { rating: rating.toLocaleString(locale) })}
      className="inline-flex items-center gap-[2px]"
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <Star key={star} filled={star <= Math.round(rating)} />
      ))}
    </span>
  );
}
