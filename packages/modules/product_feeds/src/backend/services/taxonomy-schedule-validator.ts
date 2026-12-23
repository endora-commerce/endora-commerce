import {
  ERROR_CODES,
  PRODUCT_FEED_SETTING_CODES,
  isValidCronExpression,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * `product_feeds.taxonomy_fetch_cron` must be a five-field cron expression, the
 * rule a feed's own schedule is held to. `settings` checks a value against its
 * declared `valueType` only, so the rule reaches this one through its
 * write-validator registry and covers every write path.
 */
export function createTaxonomyScheduleValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'product_feeds',
    codes: [PRODUCT_FEED_SETTING_CODES.TAXONOMY_FETCH_CRON],
    async validate({ proposedValue }) {
      if (typeof proposedValue === 'string' && isValidCronExpression(proposedValue)) return;
      throw new HttpError(
        422,
        ERROR_CODES.PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID,
        'The schedule must be a cron expression with five fields, such as 0 4 * * 1.',
        { setting: PRODUCT_FEED_SETTING_CODES.TAXONOMY_FETCH_CRON },
      );
    },
  };
}
