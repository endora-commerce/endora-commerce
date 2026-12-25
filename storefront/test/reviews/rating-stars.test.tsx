import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RatingStars } from '../../components/reviews/RatingStars';
import { tForLocale } from '../../lib/i18n/messages';

const stars = (rating: number): string[] =>
  [...renderToStaticMarkup(<RatingStars rating={rating} locale="en-US" t={tForLocale('en-US')} />).matchAll(/data-star="(\w+)"/g)].map(
    (match) => match[1]!,
  );

describe('rating stars', () => {
  it('draw an average to the nearest half star, so 4.5 does not look like 5', () => {
    expect(stars(4)).toEqual(['full', 'full', 'full', 'full', 'empty']);
    expect(stars(4.5)).toEqual(['full', 'full', 'full', 'full', 'half']);
    expect(stars(4.7)).toEqual(['full', 'full', 'full', 'full', 'half']);
    expect(stars(4.8)).toEqual(['full', 'full', 'full', 'full', 'full']);
    expect(stars(1.2)).toEqual(['full', 'empty', 'empty', 'empty', 'empty']);
  });
});
