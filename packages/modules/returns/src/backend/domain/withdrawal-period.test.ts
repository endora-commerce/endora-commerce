import { describe, expect, it } from 'vitest';
import {
  STATUTORY_WITHDRAWAL_DAYS,
  WITHDRAWAL_GRACE_DAYS,
  isWithdrawalAvailableAt,
  isWithinStatutoryPeriod,
  periodEndAfter,
  startOfDay,
  withdrawalPeriod,
  withdrawalPeriodAnchor,
  longerShopPeriodEnd,
} from './withdrawal-period.js';

/**
 * Issue #905 (PR 1, design D3.4 and D3.5) — the consumer's withdrawal period
 * counted in calendar days in `returns.time_zone`, from the moment the order
 * entered its completing status, with a last day on a Saturday or Sunday moved
 * to the Monday, and a 7-day grace before the withdrawal function closes.
 */
const WARSAW = 'Europe/Warsaw';
const at = (iso: string) => new Date(iso);
const later = (date: Date, ms = 1) => new Date(date.getTime() + ms);

describe('the constants', () => {
  it('are 14 statutory days (Directive 2011/83 art. 9) and a 7-day grace (owner ruling on #905)', () => {
    expect(STATUTORY_WITHDRAWAL_DAYS).toBe(14);
    expect(WITHDRAWAL_GRACE_DAYS).toBe(7);
  });
});

describe('withdrawalPeriodAnchor', () => {
  it('is the moment the order entered its completing status', () => {
    const completed = at('2026-10-20T10:00:00Z');
    expect(withdrawalPeriodAnchor({ completingStatusEnteredAt: completed })).toEqual(completed);
  });

  it('is null for an order that has not been completed', () => {
    expect(withdrawalPeriodAnchor({ completingStatusEnteredAt: null })).toBeNull();
  });
});

describe('periodEndAfter — calendar days in the returns time zone', () => {
  it('ends at the end of the 14th calendar day after the anchor’s day, across the October DST switch', () => {
    // Tuesday 20 Oct (12:00 CEST); 14 days later is Tuesday 3 Nov, after the
    // switch to CET on Sunday 25 Oct: the day ends at 23:00 UTC.
    expect(periodEndAfter(at('2026-10-20T10:00:00Z'), 14, WARSAW)).toEqual(at('2026-11-03T22:59:59.999Z'));
  });

  it('counts from the anchor’s calendar day in the zone, not in UTC', () => {
    // 22:30 UTC on 1 June is 00:30 on 2 June in Warsaw.
    expect(periodEndAfter(at('2026-06-01T22:30:00Z'), 14, WARSAW)).toEqual(at('2026-06-16T21:59:59.999Z'));
    expect(periodEndAfter(at('2026-06-01T22:30:00Z'), 14, 'UTC')).toEqual(at('2026-06-15T23:59:59.999Z'));
  });

  it('moves a last day on a Saturday to the following Monday', () => {
    // Saturday 10 Oct + 14 = Saturday 24 Oct → Monday 26 Oct, in CET.
    expect(periodEndAfter(at('2026-10-10T08:00:00Z'), 14, WARSAW)).toEqual(at('2026-10-26T22:59:59.999Z'));
  });

  it('moves a last day on a Sunday to the following Monday', () => {
    // Sunday 25 Oct + 14 = Sunday 8 Nov → Monday 9 Nov.
    expect(periodEndAfter(at('2026-10-25T09:00:00Z'), 14, WARSAW)).toEqual(at('2026-11-09T22:59:59.999Z'));
  });

  it('ends with the day before one whose midnight the clock skips', () => {
    // Cairo goes from 24:00 on Thursday 23 April to 01:00 on Friday.
    expect(periodEndAfter(at('2026-04-09T10:00:00.000Z'), 14, 'Africa/Cairo')).toEqual(at('2026-04-23T21:59:59.999Z'));
  });

  it('refuses a zone the runtime does not know', () => {
    expect(() => periodEndAfter(at('2026-10-20T10:00:00Z'), 14, 'Mars/Olympus')).toThrow(RangeError);
  });
});

describe('withdrawalPeriod', () => {
  const anchor = at('2026-10-20T10:00:00Z');

  it('has not started for an order that has not been completed', () => {
    const period = withdrawalPeriod(null, { timeZone: WARSAW, freeReturnDays: 14 });
    expect(period).toEqual({ startsAt: null, endsAt: null, freeWindowEndsAt: null, availableUntil: null });
    expect(isWithinStatutoryPeriod(period, at('2030-01-01T00:00:00Z'))).toBe(true);
    expect(isWithdrawalAvailableAt(period, at('2030-01-01T00:00:00Z'))).toBe(true);
  });

  it('keeps the function available for 7 days after the statutory end', () => {
    const period = withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 14 });
    expect(period.startsAt).toEqual(anchor);
    expect(period.endsAt).toEqual(at('2026-11-03T22:59:59.999Z'));
    expect(period.freeWindowEndsAt).toEqual(at('2026-11-03T22:59:59.999Z'));
    expect(period.availableUntil).toEqual(at('2026-11-10T22:59:59.999Z'));
  });

  it('counts the grace from the channel’s longer free-return window', () => {
    // 20 Oct + 30 = Thursday 19 Nov; + 7 = Thursday 26 Nov.
    const period = withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 30 });
    expect(period.endsAt).toEqual(at('2026-11-03T22:59:59.999Z'));
    expect(period.freeWindowEndsAt).toEqual(at('2026-11-19T22:59:59.999Z'));
    expect(period.availableUntil).toEqual(at('2026-11-26T22:59:59.999Z'));
  });

  it('never lets a shorter or absent free-return window shorten the statutory period', () => {
    for (const freeReturnDays of [0, 7]) {
      const period = withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays });
      expect(period.endsAt).toEqual(at('2026-11-03T22:59:59.999Z'));
      expect(period.availableUntil).toEqual(at('2026-11-10T22:59:59.999Z'));
    }
    expect(withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 0 }).freeWindowEndsAt).toBeNull();
  });

  it('is within the statutory period up to and including its last instant', () => {
    const period = withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 14 });
    expect(isWithinStatutoryPeriod(period, anchor)).toBe(true);
    expect(isWithinStatutoryPeriod(period, at('2026-11-03T22:59:59.999Z'))).toBe(true);
    expect(isWithinStatutoryPeriod(period, at('2026-11-03T23:00:00.000Z'))).toBe(false);
  });

  it('treats the grace boundary as inclusive', () => {
    const period = withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 14 });
    expect(isWithdrawalAvailableAt(period, period.availableUntil!)).toBe(true);
    expect(isWithdrawalAvailableAt(period, later(period.availableUntil!))).toBe(false);
  });

  it('accepts a statement inside the grace, outside the statutory period', () => {
    const period = withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 14 });
    const inGrace = at('2026-11-05T09:00:00Z');
    expect(isWithdrawalAvailableAt(period, inGrace)).toBe(true);
    expect(isWithinStatutoryPeriod(period, inGrace)).toBe(false);
  });
});

describe('longerShopPeriodEnd', () => {
  const anchor = at('2026-10-20T10:00:00Z');
  const endWith = (freeReturnDays: number, from: Date | null = anchor) => longerShopPeriodEnd(withdrawalPeriod(from, { timeZone: WARSAW, freeReturnDays }));

  it('is the end of the free-return window only when the shop gives more than the law', () => {
    expect(endWith(30)).toEqual(withdrawalPeriod(anchor, { timeZone: WARSAW, freeReturnDays: 30 }).freeWindowEndsAt);
    for (const days of [0, 7, 14]) expect(endWith(days)).toBeNull();
    expect(endWith(30, null)).toBeNull();
  });
});

describe('startOfDay', () => {
  it('is midnight in the zone, also on the days the clock changes', () => {
    expect(startOfDay('2026-12-01', WARSAW)).toEqual(at('2026-11-30T23:00:00.000Z'));
    expect(startOfDay('2026-07-01', WARSAW)).toEqual(at('2026-06-30T22:00:00.000Z'));
    expect(startOfDay('2026-03-29', WARSAW)).toEqual(at('2026-03-28T23:00:00.000Z'));
    expect(startOfDay('2026-10-25', WARSAW)).toEqual(at('2026-10-24T22:00:00.000Z'));
  });

  it('is the first moment of a day whose midnight the clock skips (#3802)', () => {
    expect(startOfDay('2026-09-06', 'America/Santiago')).toEqual(at('2026-09-06T04:00:00.000Z'));
    expect(startOfDay('2026-03-29', 'Asia/Beirut')).toEqual(at('2026-03-28T22:00:00.000Z'));
  });

  it.each(['America/Santiago', 'America/Havana', 'Asia/Beirut', 'Africa/Cairo', 'Atlantic/Azores', WARSAW])(
    'begins each day of 2026 where the day before ends, in %s',
    (timeZone) => {
      const dayOf = (instant: Date) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(instant);
      for (let n = 0; n < 365; n += 1) {
        const day = new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
        const start = startOfDay(day, timeZone);
        expect(dayOf(start), day).toBe(day);
        expect(dayOf(later(start, -1)) < day, day).toBe(true);
      }
    },
  );
});
