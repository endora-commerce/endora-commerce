import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  QUOTE_LED_TERMINAL_TRIGGERS,
  STALL_DAY_MS,
  STALL_LATE_LIMIT_MS,
  calendarDateIn,
  currentStayLateralSql,
  exceedsThresholdSql,
  isOverdue,
  isStalled,
  overdueOpportunitySql,
  overduePredicateSql,
  stallCrossingAt,
  stallOrigin,
  stallCrossingSql,
  stallOriginSql,
  stalledOpportunityJoinSql,
  stalledOpportunitySql,
  stalledPredicateSql,
} from './opportunity-stall.js';

/** `packages/modules/crm/src` — the whole module, the Admin UI included. */
const MODULE_SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const HOUR = 3_600_000;
const at = (iso: string) => new Date(iso);

describe('the stalled definition — `specs/224-crm-stalled-opportunities/` FR-001 – FR-004', () => {
  it('a day is 24 hours, so a threshold crosses at entered + n × 24 h — across a DST change too', () => {
    expect(STALL_DAY_MS).toBe(86_400_000);
    expect(STALL_LATE_LIMIT_MS).toBe(24 * HOUR);
    // Europe/Warsaw leaves summer time on 2026-10-25 at 03:00 local (01:00 UTC): that local day
    // has 25 hours. The crossing ignores it — it is 72 hours later, not the same wall clock.
    const entered = at('2026-10-24T10:00:00.000Z'); // 12:00 in Warsaw (CEST)
    expect(stallCrossingAt(entered, 3).toISOString()).toBe('2026-10-27T10:00:00.000Z'); // 11:00 CET
    expect(stallCrossingAt(entered, 1).getTime() - entered.getTime()).toBe(24 * HOUR);
  });

  it('is not stalled at exactly the threshold, and is one millisecond after', () => {
    const enteredAt = at('2026-12-01T09:00:00.000Z');
    const exactly = new Date(enteredAt.getTime() + 7 * STALL_DAY_MS);
    const base = { kind: 'open' as const, thresholdDays: 7, enteredAt, excluded: false };
    expect(isStalled({ ...base, now: exactly })).toBe(false);
    expect(isStalled({ ...base, now: new Date(exactly.getTime() + 1) })).toBe(true);
  });

  it('is never stalled for a closing status, a status without threshold, or an excluded Opportunity', () => {
    const now = at('2027-01-01T00:00:00.000Z');
    const enteredAt = at('2026-01-01T00:00:00.000Z');
    for (const kind of ['won', 'lost', 'closed'] as const) {
      expect(isStalled({ kind, thresholdDays: 1, enteredAt, now, excluded: false })).toBe(false);
    }
    expect(isStalled({ kind: 'open', thresholdDays: null, enteredAt, now, excluded: false })).toBe(false);
    expect(isStalled({ kind: 'open', thresholdDays: 1, enteredAt, now, excluded: true })).toBe(false);
  });

  it('is overdue by calendar date: open and the expected close date before today', () => {
    expect(isOverdue({ kind: 'open', expectedCloseDate: '2026-12-26', today: '2026-12-27' })).toBe(true);
    expect(isOverdue({ kind: 'open', expectedCloseDate: '2026-12-27', today: '2026-12-27' })).toBe(false);
    expect(isOverdue({ kind: 'open', expectedCloseDate: null, today: '2026-12-27' })).toBe(false);
    expect(isOverdue({ kind: 'won', expectedCloseDate: '2026-01-01', today: '2026-12-27' })).toBe(false);
  });

  it('names today in the reporting time zone, either side of its midnight', () => {
    // 23:30 UTC on the 26th is already the 27th in Warsaw (UTC+1) and in Kiritimati (UTC+14).
    const instant = at('2026-12-26T23:30:00.000Z');
    expect(calendarDateIn('UTC', instant)).toBe('2026-12-26');
    expect(calendarDateIn('Europe/Warsaw', instant)).toBe('2026-12-27');
    expect(calendarDateIn('Pacific/Kiritimati', at('2026-12-26T09:59:59.000Z'))).toBe('2026-12-26');
    expect(calendarDateIn('Pacific/Kiritimati', at('2026-12-26T10:00:00.000Z'))).toBe('2026-12-27');
  });
});

describe('the origin of a stall fact — FR-023, FR-024', () => {
  const setAt = at('2026-12-10T12:00:00.000Z');
  const cases: Array<{ name: string; crossedAt: Date; foundAt: Date; origin: 'crossed' | 'baseline' | 'late' }> = [
    { name: 'crossed before the threshold took its value', crossedAt: at('2026-12-10T11:59:59.999Z'), foundAt: setAt, origin: 'baseline' },
    { name: 'crossed at the very moment it took its value', crossedAt: setAt, foundAt: setAt, origin: 'crossed' },
    { name: 'found 2 hours after crossing', crossedAt: at('2026-12-11T00:00:00.000Z'), foundAt: at('2026-12-11T02:00:00.000Z'), origin: 'crossed' },
    { name: 'found exactly 24 hours after crossing', crossedAt: at('2026-12-11T00:00:00.000Z'), foundAt: at('2026-12-12T00:00:00.000Z'), origin: 'crossed' },
    { name: 'found 24 hours and 1 ms after crossing', crossedAt: at('2026-12-11T00:00:00.000Z'), foundAt: at('2026-12-12T00:00:00.001Z'), origin: 'late' },
    { name: 'found 3 days late', crossedAt: at('2026-12-11T00:00:00.000Z'), foundAt: at('2026-12-14T00:00:00.000Z'), origin: 'late' },
    { name: 'baseline wins over late', crossedAt: at('2026-11-01T00:00:00.000Z'), foundAt: at('2026-12-14T00:00:00.000Z'), origin: 'baseline' },
  ];

  for (const { name, crossedAt, foundAt, origin } of cases) {
    it(`${name} → ${origin}`, () => {
      expect(stallOrigin({ crossedAt, thresholdSetAt: setAt, foundAt })).toBe(origin);
    });
  }

  it('the SQL rendering states the same three branches, in the same order and at the same boundaries', () => {
    const foundAt = at('2026-12-12T00:00:00.000Z');
    const fragment = stallOriginSql('x."crossed"', 's', foundAt);
    expect(fragment.sql.replace(/\s+/g, ' ')).toBe(
      `case when x."crossed" < s."stall_threshold_set_at" then 'baseline' ` +
        `when ?::timestamptz - x."crossed" > interval '24 hours' then 'late' else 'crossed' end`,
    );
    expect(fragment.params).toEqual([foundAt]);
  });

  it('over the real crossing, subtracts the whole crossing — not the stay start plus the threshold', () => {
    const fragment = stallOriginSql(stallCrossingSql({ s: 's', cur: 'cur' }), 's', at('2026-12-12T00:00:00.000Z'));
    expect(fragment.sql).toContain(`?::timestamptz - (cur."changed_at" + s."stall_threshold_days" * interval '24 hours') >`);
  });
});

describe('the SQL fragments', () => {
  const now = at('2026-12-27T10:00:00.000Z');

  it('reads the current stay as the latest history row by changed_at, then id — the time-in-status order reversed', () => {
    const lateral = currentStayLateralSql('o', 'cur').replace(/\s+/g, ' ');
    expect(lateral).toContain('h."opportunity_id" = o."id"');
    expect(lateral).toContain('order by h."changed_at" desc, h."id" desc limit 1');
    expect(lateral).toMatch(/\) cur$/);
  });

  it('the stalled predicate: open, thresholded, the latest row is the current status, past n × 24 h', () => {
    const off = stalledPredicateSql({ o: 'o', s: 's', cur: 'cur' }, { now, quoteLedOn: false });
    const sql = off.sql.replace(/\s+/g, ' ');
    expect(sql).toContain(`s."kind" = 'open'`);
    expect(sql).toContain('s."stall_threshold_days" is not null');
    expect(sql).toContain('cur."to_status_code" = o."status_code"');
    expect(sql).toContain(`(cur."changed_at" + s."stall_threshold_days" * interval '24 hours') < ?::timestamptz`);
    expect(sql).not.toContain('crm_quote_trigger_outcomes');
    expect(off.params).toEqual([now]);
  });

  it('excludes, while quote-led mode is on, an Opportunity whose quote ended without moving it (OQ-7)', () => {
    const on = stalledPredicateSql({ o: 'o', s: 's', cur: 'cur' }, { now, quoteLedOn: true });
    const sql = on.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('not exists (select 1 from "crm_quote_trigger_outcomes" t where t."opportunity_id" = o."id"');
    for (const trigger of QUOTE_LED_TERMINAL_TRIGGERS) expect(sql).toContain(`'${trigger}'`);
    expect(sql).toContain(`t."outcome" in ('unmapped', 'skipped')`);
    expect([...QUOTE_LED_TERMINAL_TRIGGERS].sort()).toEqual(
      ['canceled', 'converted', 'draft_discarded', 'expired', 'rejected', 'superseded'],
    );
  });

  it('the stalled and overdue conditions are tied to the outer row, never a set over every opportunity', () => {
    // An uncorrelated `id in (select … from crm_opportunities …)` is evaluated over the whole
    // platform, whichever tenant reads: the condition must be about the one row it is asked of.
    const stalled = stalledOpportunitySql('x', { now, quoteLedOn: true });
    const stalledText = stalled.sql.replace(/\s+/g, ' ');
    expect(stalledText).toMatch(/^exists \(select 1 from "crm_opportunity_statuses" /);
    expect(stalledText).toContain('= x."status_code"');
    expect(stalledText).toContain('h."opportunity_id" = x."id"');
    expect(stalledText).toContain('t."opportunity_id" = x."id"');
    expect(stalledText).not.toContain('"crm_opportunities"');
    expect(stalled.params).toEqual([now]);

    const overdue = overdueOpportunitySql('x', { today: '2026-12-27' });
    expect(overdue.sql).toMatch(/^exists \(select 1 from "crm_opportunity_statuses" /);
    expect(overdue.sql).toContain('= x."status_code"');
    expect(overdue.sql).toContain('x."expected_close_date" < ?::date');
    expect(overdue.sql).not.toContain('"crm_opportunities"');
    expect(overdue.params).toEqual(['2026-12-27']);
    expect(overduePredicateSql({ o: 'o', s: 's' }, { today: '2026-12-27' }).sql).toBe(
      `(s."kind" = 'open' and o."expected_close_date" < ?::date)`,
    );
    // The grouped count's form: one `stalled = true` row for the outer row, through a lateral join.
    const joined = stalledOpportunityJoinSql('x', { now, quoteLedOn: false }).sql.replace(/\s+/g, ' ');
    expect(joined).toMatch(/^\(select true as "stalled" from "crm_opportunity_statuses" /);
    expect(joined).toContain('= x."status_code"');
    expect(joined).toContain('h."opportunity_id" = x."id"');
    expect(joined).not.toContain('"crm_opportunities"');
    // The ORM's alias placeholder is an alias too.
    expect(stalledOpportunitySql('[::alias::]', { now, quoteLedOn: false }).sql).toContain('[::alias::]."id"');
  });

  it('compares a duration in seconds with a threshold in 24-hour periods', () => {
    expect(exceedsThresholdSql('x.seconds', 's."stall_threshold_days"')).toBe(
      '(x.seconds) > (s."stall_threshold_days") * 86400',
    );
  });

  it('refuses an alias that could end the identifier — the fragments are spliced into statements', () => {
    expect(() => currentStayLateralSql('o"; drop table x; --', 'cur')).toThrow();
    expect(() => stalledPredicateSql({ o: 'o', s: 's s', cur: 'cur' }, { now, quoteLedOn: false })).toThrow();
    expect(() => overduePredicateSql({ o: '', s: 's' }, { today: '2026-12-27' })).toThrow();
    expect(() => stalledOpportunitySql('o o', { now, quoteLedOn: false })).toThrow();
    expect(() => overdueOpportunitySql("o'", { today: '2026-12-27' })).toThrow();
  });
});

describe('the definition is stated once (FR-001)', () => {
  it('no other file of the module multiplies the threshold by an interval or by 86 400', () => {
    // The job's detection, the marks, the filters, the board's count and every figure read the
    // threshold through the fragments above. A second copy is how a mark and an alert would
    // come to disagree about one Opportunity.
    const restated = sources(MODULE_SRC)
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return (
          /stall_threshold_days[^;\n]*(interval|86_?400)|(interval|86_?400)[^;\n]*stall_threshold_days/.test(text) ||
          /(stallThresholdDays|thresholdDays)\s*\*\s*(STALL_DAY_MS|86_?400)/.test(text)
        );
      })
      .map((path) => relative(MODULE_SRC, path));
    expect(restated).toEqual(['backend/domain/opportunity-stall.ts']);
  });
});
