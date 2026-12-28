import { describe, expect, it } from 'vitest';
import type { SettingWriteValidationInput } from '@endora-commerce/contracts';
import { DEFAULT_TAXONOMY_FETCH_CRON } from '../../manifest.js';
import { createTaxonomyScheduleValidator } from './taxonomy-schedule-validator.js';

const validator = createTaxonomyScheduleValidator();
const write = (proposedValue: unknown) =>
  validator.validate({ proposedValue } as SettingWriteValidationInput);

describe('the taxonomy check schedule setting', () => {
  it('is judged for its own code only', () => {
    expect(validator.codes).toEqual(['product_feeds.taxonomy_fetch_cron']);
  });

  it.each([DEFAULT_TAXONOMY_FETCH_CRON, '0 3 * * *', '30 2 * * 1-5'])('accepts %s', async (value) => {
    await expect(write(value)).resolves.toBeUndefined();
  });

  it.each([
    ['prose', 'every monday'],
    ['an empty value', ''],
    ['six fields', '* * * * * *'],
    ['a value out of range', '60 * * * *'],
    ['a date that never comes', '0 0 30 2 *'],
    ['an over-long list', `${Array(200).fill('1').join(',')} * * * *`],
    ['a value that is not text', 5],
  ])('refuses %s', async (_name, value) => {
    await expect(write(value)).rejects.toMatchObject({
      statusCode: 422,
      code: 'PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID',
    });
  });
});
