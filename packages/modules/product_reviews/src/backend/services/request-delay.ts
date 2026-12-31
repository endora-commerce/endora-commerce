import { ERROR_CODES, PRODUCT_REVIEWS_SETTING_CODES, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';

/** The longest delay between the order's status and the request an operator can set. */
export const REQUEST_DELAY_MAX_DAYS = 90;

/**
 * The write rule of `request_delay_days` (`specs/215-product-reviews/` FR-060), contributed to
 * `settings`' validator registry, so the number an operator sees is the number that is used.
 */
export function createRequestDelayValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'product_reviews',
    codes: [PRODUCT_REVIEWS_SETTING_CODES.REQUEST_DELAY_DAYS],
    validate: async ({ proposedValue }): Promise<void> => {
      if (Number.isInteger(proposedValue) && (proposedValue as number) >= 0 && (proposedValue as number) <= REQUEST_DELAY_MAX_DAYS) return;
      const issue = `The delay must be a whole number of days from 0 to ${REQUEST_DELAY_MAX_DAYS}.`;
      throw localizableError(
        new HttpError(400, ERROR_CODES.VALIDATION_FAILED, issue, [{ path: 'value', issue }]),
        { moduleId: 'product_reviews', key: 'settingRefusals.requestDelay', params: { max: REQUEST_DELAY_MAX_DAYS } },
      );
    },
  };
}
