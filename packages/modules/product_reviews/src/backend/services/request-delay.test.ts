import { describe, expect, it } from 'vitest';
import { ERROR_CODES, PRODUCT_REVIEWS_SETTING_CODES, type SettingWriteValidationInput } from '@endora-commerce/contracts';
import { createRequestDelayValidator } from './request-delay.js';

/** `specs/215-product-reviews/` FR-060 — the days before a review request: what is stored is what is used. */
describe('the days before a review request', () => {
  const validator = createRequestDelayValidator();
  const write = (proposedValue: unknown) => validator.validate({ proposedValue } as SettingWriteValidationInput);

  it('is checked for its own setting only', () => {
    expect(validator.contributorModuleId).toBe('product_reviews');
    expect(validator.codes).toEqual([PRODUCT_REVIEWS_SETTING_CODES.REQUEST_DELAY_DAYS]);
  });

  it.each([0, 7, 90])('takes %s', async (days) => {
    await expect(write(days)).resolves.toBeUndefined();
  });

  it.each([-1, 91, 500, 1.5, Number.NaN, '7', null])('refuses %s', async (days) => {
    await expect(write(days)).rejects.toMatchObject({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED });
  });
});
