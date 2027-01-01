import { ERROR_CODES, PRODUCT_REVIEWS_SETTING_CODES, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import { PAGE_SIZE_MAX, PAGE_SIZE_MIN } from './review-scope.js';

/** The write rule for reviews per page (`specs/215-product-reviews/` FR-003). */
export function createPageSizeValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'product_reviews',
    codes: [PRODUCT_REVIEWS_SETTING_CODES.PAGE_SIZE],
    validate: async ({ proposedValue }): Promise<void> => {
      if (typeof proposedValue === 'number' && Number.isInteger(proposedValue) && proposedValue >= PAGE_SIZE_MIN && proposedValue <= PAGE_SIZE_MAX) return;
      const issue = `Reviews per page must be a whole number from ${PAGE_SIZE_MIN} to ${PAGE_SIZE_MAX}.`;
      throw localizableError(
        new HttpError(400, ERROR_CODES.VALIDATION_FAILED, issue, [{ path: 'value', issue }]),
        { moduleId: 'product_reviews', key: 'settingRefusals.pageSize', params: { min: PAGE_SIZE_MIN, max: PAGE_SIZE_MAX } },
      );
    },
  };
}
