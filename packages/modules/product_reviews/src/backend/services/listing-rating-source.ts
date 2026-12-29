import type { ListingRatedProducts, ListingRatingSource } from '@endora-commerce/contracts';
import { languageFilterOf, type ReviewScope } from './review-scope.js';

/**
 * Issue #2678 — the source of the catalogue's `-rating` order: the products with an approved review,
 * as this channel shows them, and the score each is ordered by.
 *
 * A read, not a copy: the counts are the rating summaries', summed over the channel's pool and, where
 * the channel shows only the page's language, over that language. So a changed setting or a decided
 * review counts from the next read, and nothing has to be recounted for the order.
 */

/**
 * The score is an average in which every product starts with {@link PRIOR_REVIEWS} reviews of
 * {@link PRIOR_RATING} stars, so few reviews weigh little: one review of 5 stars scores 3.75 and
 * fifty averaging 4.8 score 4.68. Constants, and not the shop's own mean: a mean moves with every
 * review of any product, and a buyer on page 2 would meet products of page 1 again.
 */
export const PRIOR_REVIEWS = 5;
export const PRIOR_RATING = 3.5;

/**
 * The score in millionths, rounded down: whole numbers, because the order is worked out over every
 * rated product at each read, and PostgreSQL divides and sorts decimals several times slower.
 */
const SCORE = `(${PRIOR_REVIEWS * PRIOR_RATING * 1_000_000} + 1000000 * sum("rating_sum")) / (${PRIOR_REVIEWS} + sum("review_count"))`;

export interface ListingRatingSourceDeps {
  readonly scope: Pick<ReviewScope, 'listingStarsShown' | 'channelSettings' | 'poolOf'>;
}

export function createListingRatingSource(deps: () => ListingRatingSourceDeps): ListingRatingSource {
  return {
    contributorModuleId: 'product_reviews',
    offered: (channelId) => deps().scope.listingStarsShown(channelId),
    async ratedProducts({ channelId, languageCode }): Promise<ListingRatedProducts | null> {
      const { scope } = deps();
      const [settings, pool] = await Promise.all([scope.channelSettings(channelId), scope.poolOf(channelId)]);
      if (!settings.offered || !settings.listingStars) return null;
      const language = languageFilterOf(settings.languageDisplay, languageCode);
      return {
        sql:
          `select "product_id", ${SCORE} as "score" from "product_review_rating_summaries" ` +
          `where "sales_channel_id" in (${pool.map(() => '?').join(', ')})` +
          // `primaryLanguage` of the row, as SQL.
          `${language === null ? '' : ` and lower(split_part("language", '-', 1)) = ?`} group by "product_id"`,
        params: [...pool, ...(language === null ? [] : [language])],
      };
    },
  };
}
