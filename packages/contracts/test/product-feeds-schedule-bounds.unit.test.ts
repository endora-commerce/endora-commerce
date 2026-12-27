import { describe, expect, it } from 'vitest';
import {
  CRON_EXPRESSION_PROBLEM_MESSAGES,
  createProductFeedRequestSchema,
  cronExpressionProblem,
  cronExpressionSchema,
  cronExpressionWriteSchema,
  feedScheduleSchema,
  isValidCronExpression,
  productFeedSchema,
  updateProductFeedRequestSchema,
  type CronExpressionProblemCode,
} from '../src/product-feeds.js';
import { ERROR_CODES } from '../src/errors.js';

/**
 * Issue #3271 — a feed schedule that can never run was accepted by the
 * contract, which checked only the shape of each field. A write now refuses it
 * and names the field; a read still carries one already stored, so the feed
 * loads, lists and can be edited.
 */

const BASE_FEED_BODY = {
  name: 'Google',
  slug: 'google',
  feedTemplateId: '11111111-1111-4111-8111-111111111111',
  salesChannelId: '22222222-2222-4222-8222-222222222222',
  languageCode: 'en',
  currencyCode: 'EUR',
  pricePresentation: 'net',
};

function problemCode(expression: string): CronExpressionProblemCode | null {
  return cronExpressionProblem(expression)?.code ?? null;
}

describe('cronExpressionProblem — the field that is wrong (issue #3271)', () => {
  it.each([
    ['99 * * * *', 'minute_out_of_range', 'minute'],
    ['60 * * * *', 'minute_out_of_range', 'minute'],
    ['0 24 * * *', 'hour_out_of_range', 'hour'],
    ['0 0 32 * *', 'day_of_month_out_of_range', 'dayOfMonth'],
    ['0 0 0 * *', 'day_of_month_out_of_range', 'dayOfMonth'],
    ['0 0 * 13 *', 'month_out_of_range', 'month'],
    ['0 0 * 0 *', 'month_out_of_range', 'month'],
    ['0 0 * * 9', 'weekday_out_of_range', 'dayOfWeek'],
    ['0 0 * * 8', 'weekday_out_of_range', 'dayOfWeek'],
    ['*/0 * * * *', 'minute_step_below_one', 'minute'],
    ['0 1-5/0 * * *', 'hour_step_below_one', 'hour'],
    ['0 0 1/00 * *', 'day_of_month_step_below_one', 'dayOfMonth'],
    ['0 0 * */0 *', 'month_step_below_one', 'month'],
    ['0 0 * * 1,2/0', 'weekday_step_below_one', 'dayOfWeek'],
    ['5-1 * * * *', 'minute_range_reversed', 'minute'],
    ['0 20-10 * * *', 'hour_range_reversed', 'hour'],
    ['0 0 20-10 * *', 'day_of_month_range_reversed', 'dayOfMonth'],
    ['0 0 * 12-1 *', 'month_range_reversed', 'month'],
    ['0 0 * * 5-1', 'weekday_range_reversed', 'dayOfWeek'],
  ] as const)('%s → %s', (expression, code, field) => {
    expect(cronExpressionProblem(expression)).toMatchObject({ code, field });
  });

  it('names the first field that is wrong, in field order', () => {
    expect(problemCode('99 99 99 99 99')).toBe('minute_out_of_range');
    expect(problemCode('0 99 99 99 99')).toBe('hour_out_of_range');
  });

  it('refuses a day that no chosen month has, as the scheduler never runs it', () => {
    expect(cronExpressionProblem('0 0 30 2 *')).toMatchObject({ code: 'date_never_occurs', field: 'dayOfMonth' });
    expect(problemCode('0 0 31 4,6 *')).toBe('date_never_occurs');
  });

  it('lets any day of week but `*` stand in for a day no chosen month has, as the scheduler does', () => {
    // BullMQ 6's cron-parser 5 checks the day of the month alone only when the
    // day of week is written `*`; any other day of week is ORed with it and
    // runs, even with a single month and even when it names every day.
    for (const weekday of ['1', '0-6', '0-7', '1-7', '*/1', '1-3,4-7', '7', '1-5', '0-7/2']) {
      expect(problemCode(`0 0 31 4,6 ${weekday}`), weekday).toBeNull();
      expect(problemCode(`0 0 30 2 ${weekday}`), weekday).toBeNull();
    }
    expect(problemCode('0 0 31 4 *')).toBe('date_never_occurs');
  });

  it.each([
    ['0,0 3 * * *', 'minute_value_repeated', 'minute'],
    ['*/15,0 * * * *', 'minute_value_repeated', 'minute'],
    ['0-10/5,5 * * * *', 'minute_value_repeated', 'minute'],
    ['*,5 * * * *', 'minute_value_repeated', 'minute'],
    ['0 8,8 * * *', 'hour_value_repeated', 'hour'],
    ['0 0 1,1 * *', 'day_of_month_value_repeated', 'dayOfMonth'],
    ['0 0 1-5,3 * *', 'day_of_month_value_repeated', 'dayOfMonth'],
    ['0 0 30,30 2 1', 'day_of_month_value_repeated', 'dayOfMonth'],
    ['0 0 * 2,2 *', 'month_value_repeated', 'month'],
    ['0 0 * 1,1-3 *', 'month_value_repeated', 'month'],
    ['0 0 * * 1,1', 'weekday_value_repeated', 'dayOfWeek'],
    ['0 0 * * 0,7', 'weekday_value_repeated', 'dayOfWeek'],
    ['0 0 * * 1-7,0', 'weekday_value_repeated', 'dayOfWeek'],
    ['0 0 * * */7,7', 'weekday_value_repeated', 'dayOfWeek'],
    ['0 0 * * 0,1,2,3,4,5,6,7', 'weekday_value_repeated', 'dayOfWeek'],
  ] as const)('refuses a value named twice in one field, which the scheduler refuses: %s → %s', (expression, code, field) => {
    expect(cronExpressionProblem(expression)).toMatchObject({ code, field });
  });

  it('counts a value once per field the way the scheduler expands it', () => {
    // A range through 7 is Sunday once, though it holds both 0 and 7; with a
    // single month the days it lacks are dropped before the count.
    for (const expression of ['0 0 * * 0-7', '0 0 * * 7-7', '0 0 * * 0/7', '0 0 * * 1-3,4-7', '5,10-20/5 * * * *', '0 0 30,30,1 2 *']) {
      expect(problemCode(expression), expression).toBeNull();
    }
  });

  it('checks every range before any repeat, then the date', () => {
    expect(problemCode('0,0 99 * * *')).toBe('hour_out_of_range');
    expect(problemCode('0 0,0 30 2 *')).toBe('hour_value_repeated');
  });

  it('refuses what is not five numeric fields, month and day names included', () => {
    for (const expression of ['bogus', '0 */4 * *', '0 0 * JAN *', '0 0 * * MON', '@daily', '0  0 * * *', '']) {
      expect(problemCode(expression), expression).toBe('invalid_cron_expression');
    }
  });

  it('keeps every form that runs today', () => {
    for (const expression of [
      '0 */4 * * *',
      '*/15 * * * *',
      '30 2 * * 1-5',
      '0 0 * * 7',
      '0 0 * * 0-7',
      '0 0 * * 7-7',
      '*/90 * * * *',
      '0 */90 * * *',
      '0 0 */90 * *',
      '0 0 * */90 *',
      '0 0 * * */90',
      '5/90 * * * *',
      '0 1-23/5 * * *',
      '0,30 8-18 * * 1,3,5',
      '0 0 30 2 1',
      '00 00 01 01 07',
      '0 0 29 2 *',
      '0 0 31 4,6 1',
      '  0 3 * * *  ',
    ]) {
      expect(problemCode(expression), expression).toBeNull();
      expect(isValidCronExpression(expression), expression).toBe(true);
    }
  });

  it('has an English sentence for every problem it can answer', () => {
    expect(CRON_EXPRESSION_PROBLEM_MESSAGES.hour_out_of_range).toBe('The hour must be between 0 and 23.');
    for (const message of Object.values(CRON_EXPRESSION_PROBLEM_MESSAGES)) {
      expect(message).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe('cronExpressionWriteSchema (issue #3271)', () => {
  it('refuses an out-of-range field with the sentence and the code the API answers with', () => {
    const parsed = cronExpressionWriteSchema.safeParse('0 24 * * *');
    expect(parsed.success).toBe(false);
    const issue = parsed.error!.issues[0]!;
    expect(parsed.error!.issues).toHaveLength(1);
    expect(issue.message).toBe('The hour must be between 0 and 23.');
    expect((issue as { params?: unknown }).params).toEqual({
      code: ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID,
      token: 'hour_out_of_range',
      cronField: 'hour',
    });
  });

  it('answers one issue for a shape error, not the regex and a range on top of it', () => {
    const parsed = cronExpressionWriteSchema.safeParse('99 *');
    expect(parsed.error!.issues).toHaveLength(1);
    expect((parsed.error!.issues[0] as { params?: { token?: string } }).params?.token).toBe('invalid_cron_expression');
  });

  it('trims what it accepts', () => {
    expect(cronExpressionWriteSchema.parse(' 0 3 * * * ')).toBe('0 3 * * *');
  });
});

describe('feed write schemas bound the schedule; the read schema does not (issue #3271)', () => {
  it('refuses a create with a schedule that can never run, at schedule.cron', () => {
    const parsed = createProductFeedRequestSchema.safeParse({
      ...BASE_FEED_BODY,
      schedule: { cron: '99 * * * *', timezone: 'UTC' },
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues[0]!.path).toEqual(['schedule', 'cron']);
  });

  it('refuses an update with a schedule that can never run', () => {
    expect(updateProductFeedRequestSchema.safeParse({ schedule: { cron: '5-1 * * * *', timezone: 'UTC' } }).success).toBe(false);
    expect(updateProductFeedRequestSchema.safeParse({ schedule: { cron: '5 1 * * *', timezone: 'UTC' } }).success).toBe(true);
    expect(updateProductFeedRequestSchema.safeParse({ schedule: null }).success).toBe(true);
    expect(updateProductFeedRequestSchema.safeParse({ name: 'Renamed' }).success).toBe(true);
  });

  it('still reads a feed stored with such a schedule', () => {
    expect(cronExpressionSchema.safeParse('99 * * * *').success).toBe(true);
    expect(feedScheduleSchema.safeParse({ cron: '0 0 * 13 *', timezone: 'UTC' }).success).toBe(true);
    const scheduleOnly = productFeedSchema.pick({ schedule: true });
    expect(scheduleOnly.safeParse({ schedule: { cron: '*/0 * * * *', timezone: 'UTC' } }).success).toBe(true);
  });
});
