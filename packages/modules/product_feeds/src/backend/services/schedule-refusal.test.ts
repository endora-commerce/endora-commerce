import { describe, expect, it } from 'vitest';
import {
  CRON_EXPRESSION_PROBLEM_MESSAGES,
  ERROR_CODES,
  createProductFeedRequestSchema,
  updateProductFeedRequestSchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { parseOrThrow } from '../routes.admin.js';
import { scheduleInvalidError } from './schedule-refusal.js';

/**
 * Issue #3271 — a feed schedule that can never run is refused with its own
 * code, naming the field that is wrong, and placed under the schedule.
 */

const BODY = {
  name: 'Google',
  slug: 'google',
  feedTemplateId: '11111111-1111-4111-8111-111111111111',
  salesChannelId: '22222222-2222-4222-8222-222222222222',
  languageCode: 'en',
  currencyCode: 'EUR',
  pricePresentation: 'net',
};

function refusal(run: () => unknown): HttpError {
  try {
    run();
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('a schedule that can never run (issue #3271)', () => {
  it('answers 400 PRODUCT_FEED_SCHEDULE_INVALID on create, naming the hour', () => {
    const error = refusal(() =>
      parseOrThrow(createProductFeedRequestSchema, { ...BODY, schedule: { cron: '0 24 * * *', timezone: 'UTC' } }),
    );
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe(ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID);
    expect(error.message).toBe('The hour must be between 0 and 23.');
    expect(error.details).toEqual({ field: 'schedule.cron', code: 'hour_out_of_range', cronField: 'hour' });
  });

  it.each([
    ['99 * * * *', 'minute_out_of_range'],
    ['0 0 32 * *', 'day_of_month_out_of_range'],
    ['0 0 * 13 *', 'month_out_of_range'],
    ['0 0 * * 9', 'weekday_out_of_range'],
    ['*/0 * * * *', 'minute_step_below_one'],
    ['5-1 * * * *', 'minute_range_reversed'],
    ['0 0 30 2 *', 'date_never_occurs'],
    ['0 0 * * 0,7', 'weekday_value_repeated'],
    ['0,0 3 * * *', 'minute_value_repeated'],
    ['0 0 * JAN *', 'invalid_cron_expression'],
  ] as const)('answers %s on update with details.code %s', (cron, code) => {
    const error = refusal(() => parseOrThrow(updateProductFeedRequestSchema, { schedule: { cron, timezone: 'UTC' } }));
    expect(error.code).toBe(ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID);
    expect(error.details).toMatchObject({ field: 'schedule.cron', code });
    expect(error.message).toBe(CRON_EXPRESSION_PROBLEM_MESSAGES[code]);
  });

  it('leaves every other refusal as it was', () => {
    const error = refusal(() => parseOrThrow(updateProductFeedRequestSchema, { name: '' }));
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual({ field: 'name' });
  });

  it('accepts a schedule the scheduler runs, and a body without one', () => {
    expect(parseOrThrow(updateProductFeedRequestSchema, { schedule: { cron: '*/90 * * * 7', timezone: 'UTC' } })).toEqual({
      schedule: { cron: '*/90 * * * 7', timezone: 'UTC' },
    });
    expect(parseOrThrow(updateProductFeedRequestSchema, { name: 'Renamed' })).toEqual({ name: 'Renamed' });
  });

  it('carries no cron field for an expression that is not five fields', () => {
    expect(scheduleInvalidError({ code: 'invalid_cron_expression', field: null }).details).toEqual({
      field: 'schedule.cron',
      code: 'invalid_cron_expression',
    });
  });
});
