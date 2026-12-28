import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { cronExpressionSchema, cronExpressionWriteSchema } from '@endora-commerce/contracts';

/**
 * Issue #3271 — the write schema against the scheduler's own parser.
 *
 * A feed's schedule is evaluated by the `cron-parser` BullMQ bundles — 5.x
 * since BullMQ 6 (issue #2950) — through `upsertJobScheduler({ pattern, tz })`:
 * `CronExpressionParser.parse` refuses an expression by throwing, which the
 * scheduler only logs, and `next()` finding no date is swallowed by BullMQ's
 * repeat strategy. Either way the feed never runs. So the write schema must
 * accept an expression exactly when the parser accepts it **and** finds a next
 * run, over everything the shape regex lets through — refusing less stores
 * schedules that never run, refusing more refuses schedules that run today.
 *
 * The expressions are generated from a fixed seed, so a failure reproduces:
 * every form the regex allows (`*`, `n`, `a-b`, `*\/n`, `a/n`, `a-b/n`, lists),
 * with values and steps drawn from each field's boundaries, just outside them,
 * zero, leading zeros and large numbers. The parser is reached the way the
 * existing parity test reaches it — from BullMQ's own resolution, because it is
 * not a dependency of this module and must not become one.
 */

interface CronParser {
  CronExpressionParser: {
    parse(expression: string, options: { tz: string; currentDate: Date }): { next(): unknown };
  };
}

const fromModule = createRequire(import.meta.url);
const parser = createRequire(fromModule.resolve('bullmq'))('cron-parser') as CronParser;

const NOW = new Date('2026-12-23T00:00:00Z');

function parses(expression: string): boolean {
  try {
    parser.CronExpressionParser.parse(expression, { tz: 'UTC', currentDate: NOW });
    return true;
  } catch {
    return false;
  }
}

function runs(expression: string): boolean {
  try {
    parser.CronExpressionParser.parse(expression, { tz: 'UTC', currentDate: NOW }).next();
    return true;
  } catch {
    return false;
  }
}

/** Mulberry32: small, seedable, and the same sequence on every runtime. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
] as const;

type Field = (typeof FIELDS)[number];

function generator(seed: number): () => string {
  const rng = seeded(seed);
  const int = (below: number): number => Math.floor(rng() * below);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)]!;

  const number = (n: number): string => (rng() < 0.05 ? `0${n}` : String(n));
  const value = (f: Field): string => {
    if (rng() < 0.6) {
      return number(pick([0, f.min, f.min + 1, f.max - 1, f.max, f.max + 1, f.max + 2, 6, 7, 8, 13, 24, 29, 30, 31, 32, 60, 99, 100, 999]));
    }
    return number(int(f.max + 10));
  };
  const step = (): string => {
    if (rng() < 0.6) return pick(['0', '00', '1', '01', '2', '3', '5', '7', '12', '13', '24', '31', '32', '59', '60', '90', '1000']);
    return String(int(120));
  };
  const range = (f: Field): string => `${value(f)}-${value(f)}`;
  const firstTerm = (f: Field): string => {
    switch (int(6)) {
      case 0:
        return '*';
      case 1:
        return value(f);
      case 2:
        return range(f);
      case 3:
        return `*/${step()}`;
      case 4:
        return `${value(f)}/${step()}`;
      default:
        return `${range(f)}/${step()}`;
    }
  };
  const listTerm = (f: Field): string => {
    switch (int(4)) {
      case 0:
        return value(f);
      case 1:
        return range(f);
      case 2:
        return `${value(f)}/${step()}`;
      default:
        return `${range(f)}/${step()}`;
    }
  };
  const field = (f: Field, index: number): string => {
    // Mostly one term, and mostly `*` outside the field under test, so each
    // expression tends to carry one interesting field rather than five.
    if (rng() < 0.45 && index !== 0) return '*';
    const terms = [firstTerm(f)];
    if (rng() < 0.3) for (let n = 1 + int(3); n > 0; n -= 1) terms.push(listTerm(f));
    return terms.join(',');
  };
  return () => FIELDS.map(field).join(' ');
}

/** Every single-term form at every boundary value, one field at a time. */
function boundarySweep(): string[] {
  const out: string[] = [];
  // Below one, one, a real step, and one wider than every field.
  const steps = ['0', '1', '2', '90'];
  FIELDS.forEach((f, index) => {
    const values = [...new Set([0, f.min, f.max - 1, f.max, f.max + 1])];
    const terms: string[] = ['*', ...steps.map((s) => `*/${s}`)];
    for (const a of values) {
      terms.push(String(a), ...steps.map((s) => `${a}/${s}`));
      for (const b of values) terms.push(`${a}-${b}`, ...steps.map((s) => `${a}-${b}/${s}`));
    }
    for (const term of terms) {
      const fields = ['0', '0', '*', '*', '*'];
      fields[index] = term;
      out.push(fields.join(' '));
    }
  });
  return out;
}

/**
 * Days a month may lack, against month sets and day-of-week forms, with the
 * repeats the scheduler counts after it drops the days a single month lacks.
 * The random corpus seldom draws a day no chosen month has, so it is swept.
 */
function dateSweep(): string[] {
  const days = ['*', '1', '29', '30', '31', '30,31', '1,1', '30,30,1'];
  const months = ['*', '2', '4', '2,2', '2,4', '4,6', '*/12', '4-6/2'];
  const weekdays = ['*', '1', '0-6', '0-7', '1-7', '*/1', '0,7', '1-7,0'];
  return days.flatMap((day) => months.flatMap((month) => weekdays.map((weekday) => `0 0 ${day} ${month} ${weekday}`)));
}

/**
 * Large enough that both verdicts occur in volume, small enough to run in a second or two on a
 * loaded CI runner: the two sweeps and the rest drawn at random. The same generator agreed with
 * cron-parser 5 on all of 2,005,509 expressions when issue #2950 moved BullMQ to 6, and the
 * 2,003,024-expression run of issue #3271 used it against cron-parser 4.
 */
const CORPUS_SIZE = 2_000;

function corpus(): string[] {
  const next = generator(3271);
  const out = [...boundarySweep(), ...dateSweep()];
  while (out.length < CORPUS_SIZE) {
    const expression = next();
    if (expression.length <= 64) out.push(expression);
  }
  return out;
}

/** Each verdict must occur at least this often, so neither side of the agreement is vacuous. */
const VERDICT_FLOOR = 300;

describe('cron write schema against the scheduler parser (issue #3271)', () => {
  const expressions = corpus();

  it('generates only what the shape regex accepts, so the comparison is over its whole domain', () => {
    const outside = expressions.filter((expression) => !cronExpressionSchema.safeParse(expression).success);
    expect(outside).toEqual([]);
  });

  it('accepts an expression exactly when the parser accepts it and finds a next run', () => {
    const disagreements: string[] = [];
    const verdicts = { accepted: 0, refused: 0 };
    for (const expression of expressions) {
      const accepted = cronExpressionWriteSchema.safeParse(expression).success;
      if (accepted !== runs(expression)) disagreements.push(`${expression} → schema ${accepted ? 'accepts' : 'refuses'}`);
      verdicts[accepted ? 'accepted' : 'refused'] += 1;
    }
    expect(disagreements).toEqual([]);
    // Both answers occur in volume, so the agreement cannot be vacuous.
    expect(verdicts.accepted).toBeGreaterThan(VERDICT_FLOOR);
    expect(verdicts.refused).toBeGreaterThan(VERDICT_FLOOR);
  });

  it('meets a refusal in the parser itself: cron-parser 5 throws on what it could never run', () => {
    // cron-parser 4 parsed `0 0 31 4,6 *` and then found no run; 5 refuses it
    // when it parses, as it does a value named twice. So the schema departs
    // from neither half, and no saved schedule idles without a logged refusal.
    const departures = expressions.filter((expression) => parses(expression) !== runs(expression));
    expect(departures).toEqual([]);
  });
});
