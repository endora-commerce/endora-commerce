import { describe, expect, it } from 'vitest';
import { ERROR_CODES, PRODUCT_REVIEWS_SETTING_CODES, type SettingWriteValidationInput } from '@endora-commerce/contracts';
import { createPageSizeValidator } from './page-size.js';

/** `specs/215-product-reviews/` FR-003 — the number of reviews per page an operator may save. */
describe('the reviews page size', () => {
  const validator = createPageSizeValidator();
  const write = (proposedValue: unknown) => validator.validate({ proposedValue } as SettingWriteValidationInput);

  it('is checked for its own setting only', () => {
    expect(validator.contributorModuleId).toBe('product_reviews');
    expect(validator.codes).toEqual([PRODUCT_REVIEWS_SETTING_CODES.PAGE_SIZE]);
  });

  it.each([1, 10, 50])('takes %s', async (pageSize) => {
    await expect(write(pageSize)).resolves.toBeUndefined();
  });

  it.each([0, -1, 51, 200, 1.5, Number.NaN, '10', null])('refuses %s', async (pageSize) => {
    await expect(write(pageSize)).rejects.toMatchObject({ statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED });
  });

  it('names the permitted range and the value field', async () => {
    await expect(write(200)).rejects.toMatchObject({
      message: expect.stringMatching(/1.*50/),
      details: [{ path: 'value', issue: expect.stringMatching(/1.*50/) }],
    });
  });
});
