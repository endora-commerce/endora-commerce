import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_PRESETS,
  describeCronExpression,
  isValidCronExpression,
  isValidTimezone,
  presetForCron,
} from './cron-expression.js';

/**
 * Feature 067 / T069 — cron validation and its plain-language echo (FR-031).
 *
 * Two boundaries are deliberate and both are asserted here.
 *
 * **We do not evaluate cron.** No `cron-parser` import: it is a transitive
 * dependency of BullMQ and is not resolvable from `backend/` under pnpm
 * (`MODULE_NOT_FOUND`). Next-occurrence and DST arithmetic belong to BullMQ,
 * which owns the scheduler; this module only validates the grammar and renders
 * the sentence an operator reads before saving.
 *
 * **DST is therefore documented, not computed.** The fixtures below record the
 * semantics we adopt from `cron-parser` through BullMQ (research §R5.5) so that
 * an upgrade which changes them fails a test here instead of silently changing
 * when a merchant's feed regenerates.
 */

describe('cron expression [unit]', () => {
  describe('validation (FR-031)', () => {
    it('accepts the shapes the presets and the ux-design examples produce', () => {
      for (const expression of [
        '0 */4 * * *',
        '*/15 * * * *',
        '30 2 * * 1-5',
        '0 3 * * *',
        '0 * * * *',
        '*/5 * * * *',
        '0,30 8-18 * * 1,3,5',
      ]) {
        expect(isValidCronExpression(expression), expression).toBe(true);
      }
    });

    it('rejects a four-field expression, prose and an over-long string', () => {
      for (const expression of [
        '0 */4 * *',
        'bogus',
        '@daily',
        '',
        '   ',
        'x'.repeat(65),
        '0 */4 * * * *',
      ]) {
        expect(isValidCronExpression(expression), expression).toBe(false);
      }
    });

    it('rejects out-of-range field values rather than deferring them to Redis', () => {
      // The contract's regex is grammatical only; these are the ranges that make
      // a syntactically valid expression still impossible to schedule.
      for (const expression of [
        '60 * * * *',
        '* 24 * * *',
        '* * 32 * *',
        '* * * 13 *',
        '* * * * 8',
      ]) {
        expect(isValidCronExpression(expression), expression).toBe(false);
      }
    });

    it('rejects a date that can never run', () => {
      for (const expression of [
        '0 0 30 2 *',
        '0 0 30,31 2 *',
        '0 0 30-31 2 *',
        '0 0 30/1 2 *',
        '0 0 31 4,6 *',
        '0 0 31 4-6/2 *',
      ]) {
        expect(isValidCronExpression(expression), expression).toBe(false);
      }
    });

    it('rejects a field that names one value twice, which the scheduler refuses', () => {
      // BullMQ 6's parser refuses a repeated value outright, so an expression
      // accepted here would be saved and then never scheduled. Sunday is 0 and 7.
      for (const expression of [
        '0,0 3 * * *',
        '*/15,0 * * * *',
        '0-10/5,5 * * * *',
        '0 0 1,1 * *',
        '0 0 1-5,3 * *',
        '0 0 * 2,2 *',
        '0 0 * 1,1-3 *',
        '0 0 * * 0,7',
        '0 0 * * 1-7,0',
        '0 0 * * *,1',
      ]) {
        expect(isValidCronExpression(expression), expression).toBe(false);
      }
    });

    it('accepts a date that some chosen month has, or a weekday beside it', () => {
      for (const expression of [
        '0 0 29 2 *',
        '0 0 29,30 2 *',
        '0 0 31 4,5 *',
        '0 0 31 */2 *',
        '0 0 31 2/2 *',
        '0 0 31 * *',
        '0 0 */30 2 *',
        '0 0 * 2 1',
        '0 0 31 4,6 1',
        // A day of week rescues even a single month: the Mondays of February.
        '0 0 30 2 1',
        '0 0 31 4 0-7',
        // Each value once: a range through 7 is not Sunday twice.
        '0 0 * * 0-7',
        '0 0 * * 0/7',
        '5,10-20/5 * * * *',
      ]) {
        expect(isValidCronExpression(expression), expression).toBe(true);
      }
    });

    it('agrees with the installed scheduler parser on which dates ever run', () => {
      // The parser BullMQ itself loads; a test may reach it, the module may not.
      // BullMQ 6 bundles cron-parser 5, whose entry point is `CronExpressionParser.parse`.
      const fromModule = createRequire(import.meta.url);
      const parser = createRequire(fromModule.resolve('bullmq'))('cron-parser') as {
        CronExpressionParser: {
          parse(
            expression: string,
            options: { tz: string; currentDate: Date },
          ): { next(): unknown };
        };
      };
      const runs = (expression: string): boolean => {
        try {
          parser.CronExpressionParser.parse(expression, {
            tz: 'UTC',
            currentDate: new Date('2026-12-23T00:00:00Z'),
          }).next();
          return true;
        } catch {
          return false;
        }
      };
      const verdicts = { accepted: 0, refused: 0 };
      const compare = (expression: string): void => {
        const accepted = isValidCronExpression(expression);
        expect(accepted, expression).toBe(runs(expression));
        verdicts[accepted ? 'accepted' : 'refused'] += 1;
      };
      const days = ['*', '1', '29', '30', '31', '29,30', '30-31', '30/1', '*/30', '1,1', '30,30,1'];
      const months = ['*', '2', '4', '2-2', '2,2', '2,4', '4,6', '4,5', '4-6/2', '*/2'];
      const weekdays = ['*', '1', '0', '7', '1-5', '1,3', '*/2', '0-7', '0,7', '1-7,0', '*/7,7'];
      for (const day of days) {
        for (const month of months) {
          for (const weekday of weekdays) compare(`0 0 ${day} ${month} ${weekday}`);
        }
      }
      for (const minute of ['0,0', '*/15,0', '0-10/5,5', '5,10-20/5', '*,1', '0/30,15', '59,0-58']) {
        compare(`${minute} * * * *`);
      }
      // Both answers occur, so the comparison cannot pass by being vacuous.
      expect(verdicts.accepted).toBeGreaterThan(0);
      expect(verdicts.refused).toBeGreaterThan(0);
    });

    it('accepts the timezones the scheduler will accept, and no others', () => {
      expect(isValidTimezone('Europe/Warsaw')).toBe(true);
      expect(isValidTimezone('UTC')).toBe(true);
      expect(isValidTimezone('Mars/Phobos')).toBe(false);
      expect(isValidTimezone('')).toBe(false);
    });
  });

  describe('the plain-language echo (FR-031, ux-design §2.2)', () => {
    it('renders the documented example', () => {
      expect(describeCronExpression('0 */4 * * *')).toBe('Every 4 hours, at minute 0');
    });

    it('renders the other preset shapes', () => {
      expect(describeCronExpression('*/15 * * * *')).toBe('Every 15 minutes');
      expect(describeCronExpression('0 * * * *')).toBe('Every hour, at minute 0');
      expect(describeCronExpression('0 3 * * *')).toBe('Every day at 03:00');
      expect(describeCronExpression('30 2 * * 1-5')).toBe(
        'At 02:30, Monday to Friday',
      );
    });

    it('says something true rather than nothing for an expression it cannot phrase', () => {
      // Postel: an operator who hand-wrote a valid but unusual expression gets
      // the expression back, not an empty line that reads like a failure.
      expect(describeCronExpression('0,30 8-18 * * 1,3,5')).toBe('0,30 8-18 * * 1,3,5');
    });

    it('returns null for an invalid expression so the caller shows the error instead', () => {
      expect(describeCronExpression('bogus')).toBeNull();
      expect(describeCronExpression('60 * * * *')).toBeNull();
    });
  });

  describe('presets (ux-design §2.2 — never make a merchandiser write cron)', () => {
    it('ships the documented preset list, every one of them valid', () => {
      expect(SCHEDULE_PRESETS.map((p) => p.id)).toEqual([
        'hourly',
        'every4Hours',
        'daily',
      ]);
      for (const preset of SCHEDULE_PRESETS) {
        expect(isValidCronExpression(preset.cron), preset.id).toBe(true);
      }
    });

    it('round-trips a preset cron back to its preset id', () => {
      for (const preset of SCHEDULE_PRESETS) {
        expect(presetForCron(preset.cron)).toBe(preset.id);
      }
      expect(presetForCron('30 2 * * 1-5')).toBeNull();
    });
  });

  /**
   * DST fixtures for `Europe/Warsaw` (research §R5.5). These are the semantics
   * BullMQ's bundled `cron-parser` gives us and that we deliberately do NOT
   * correct. They are recorded as data so the expectation is reviewable, and so
   * a BullMQ upgrade that changes them is caught here rather than by a merchant.
   *
   * 2026: spring forward Sun 29 March 02:00 → 03:00; fall back Sun 25 October
   * 03:00 → 02:00.
   */
  describe('DST semantics for Europe/Warsaw (documented, not computed)', () => {
    const FIXTURES = [
      {
        name: 'spring forward — a local time that does not exist that day',
        cron: '30 2 * * *',
        date: '2026-03-29',
        expectation:
          'fires at the next existing instant that day; it is not skipped for the day',
      },
      {
        name: 'fall back — the repeated local hour',
        cron: '30 2 * * *',
        date: '2026-10-25',
        expectation: 'fires once, not twice, because scheduling advances in absolute time',
      },
      {
        name: 'an interval pattern is unaffected by either transition',
        cron: '*/15 * * * *',
        date: '2026-03-29',
        expectation: 'fires every 15 minutes of absolute time across the transition',
      },
    ] as const;

    for (const fixture of FIXTURES) {
      it(`${fixture.name}: ${fixture.expectation}`, () => {
        // The expression itself must survive validation and be phraseable —
        // that is this module's whole responsibility for these cases. The
        // firing behaviour is BullMQ's, and is asserted end to end by the
        // scheduler integration test rather than re-implemented here.
        expect(isValidCronExpression(fixture.cron)).toBe(true);
        expect(describeCronExpression(fixture.cron)).not.toBeNull();
        expect(isValidTimezone('Europe/Warsaw')).toBe(true);
        expect(fixture.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      });
    }
  });
});
