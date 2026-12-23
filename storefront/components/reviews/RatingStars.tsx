import type { ReactNode } from 'react';
import type { Translator } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';

const STAR = 'M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z';
const LEFT_HALF = 'M12 2.6v15.2l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z';

type Fill = 'full' | 'half' | 'empty';

/** One star. The empty part is an outline, so the rating does not rest on colour alone. */
export function Star({ fill }: { fill: Fill }): ReactNode {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-star={fill}
      className={fill === 'empty' ? 'text-muted' : 'text-warn'}
    >
      {fill === 'half' ? <path d={LEFT_HALF} fill="currentColor" stroke="none" /> : null}
      <path d={STAR} fill={fill === 'full' ? 'currentColor' : 'none'} />
    </svg>
  );
}

/** The star's fill for a rating drawn to the nearest half. */
function fillOf(star: number, rating: number): Fill {
  const missing = star - Math.round(rating * 2) / 2;
  return missing <= 0 ? 'full' : missing < 1 ? 'half' : 'empty';
}

/** A rating from 1 to 5 as stars, drawn to the nearest half and read out as *Rated 4 out of 5*. */
export function RatingStars({ rating, locale, t }: { rating: number; locale: string; t: Translator }): ReactNode {
  return (
    <span
      role="img"
      aria-label={format(t('reviews.rated'), { rating: rating.toLocaleString(locale) })}
      className="inline-flex items-center gap-[2px]"
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <Star key={star} fill={fillOf(star, rating)} />
      ))}
    </span>
  );
}
