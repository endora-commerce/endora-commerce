/**
 * Stalled and overdue Opportunities — the one statement of both rules
 * (`specs/224-crm-stalled-opportunities/` FR-001 – FR-004, `contracts/stall-detection.md` §1).
 *
 * **Stalled.** An Opportunity is stalled when (a) its current status is of kind `open`, (b) that
 * status has an idle threshold, (c) its current stay has lasted longer than the threshold, a day
 * being **24 hours** counted from the instant the stay began, and (d) it is not excluded — while
 * quote-led mode is on, an Opportunity whose quote reached an end state that did not move it is
 * never stalled (owner ruling on OQ-7), because the operator is refused the closing move an alert
 * would ask for. The current stay begins at the latest status history row, ordered by
 * `changed_at` then `id`; a latest row that does not name the current status (which no writer
 * produces) is never stalled.
 *
 * **Overdue.** Open, and the expected close date before today's date in the reporting time zone.
 * A separate mark, never folded into stalled.
 *
 * Every consumer composes these fragments: the stall job's detection and probe, the summary
 * marks, the list and board filters, the board's per-column count and the analytics figures —
 * which is what makes the mark, the alert and the figures agree. `opportunity-stall.test.ts`
 * holds that no other file of the module spells the threshold arithmetic out again, as
 * `effective-value.test.ts` holds the value rule.
 */
import type { OpportunityStageKind } from '@endora-commerce/contracts';

/** A day, as thresholds count it: 24 hours, whatever the time zone and its offset changes. */
export const STALL_DAY_MS = 86_400_000;

/** A crossing found later than this after it happened is recorded silently (`late`, FR-024). */
export const STALL_LATE_LIMIT_MS = STALL_DAY_MS;

/**
 * The quote triggers that end a quote (`domain/quote-triggers.ts`). An Opportunity holding an
 * outcome for one of them that did not move it is excluded from stalled while quote-led mode is on.
 */
export const QUOTE_LED_TERMINAL_TRIGGERS = [
  'rejected',
  'canceled',
  'draft_discarded',
  'expired',
  'superseded',
  'converted',
] as const;

/** The trigger outcomes that left the Opportunity where it was (`crm-quote-trigger-outcome.entity.ts`). */
const NOT_MOVED_OUTCOMES = ['unmapped', 'skipped'] as const;

export type StallOrigin = 'crossed' | 'baseline' | 'late';

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

/** The instant a stay that began at `enteredAt` passes a threshold of `thresholdDays`. */
export function stallCrossingAt(enteredAt: Date, thresholdDays: number): Date {
  return new Date(enteredAt.getTime() + thresholdDays * STALL_DAY_MS);
}

/** FR-002 over loaded values. Exactly at the threshold is not stalled; one millisecond after is. */
export function isStalled(input: {
  kind: OpportunityStageKind;
  thresholdDays: number | null | undefined;
  enteredAt: Date;
  now: Date;
  excluded: boolean;
}): boolean {
  if (input.kind !== 'open' || input.thresholdDays === null || input.thresholdDays === undefined) return false;
  if (input.excluded) return false;
  return input.now.getTime() > stallCrossingAt(input.enteredAt, input.thresholdDays).getTime();
}

/** FR-004 — `today` and `expectedCloseDate` are calendar dates, `YYYY-MM-DD`. */
export function isOverdue(input: {
  kind: OpportunityStageKind;
  expectedCloseDate: string | null | undefined;
  today: string;
}): boolean {
  return input.kind === 'open' && Boolean(input.expectedCloseDate) && (input.expectedCloseDate as string) < input.today;
}

/**
 * How a fact is recorded (FR-023, FR-024): `baseline` when the stay crossed before the threshold
 * took its current value; else `late` when it is found more than 24 hours after crossing; else
 * `crossed`, the only origin anybody is told about.
 */
export function stallOrigin(input: { crossedAt: Date; thresholdSetAt: Date; foundAt: Date }): StallOrigin {
  if (input.crossedAt.getTime() < input.thresholdSetAt.getTime()) return 'baseline';
  if (input.foundAt.getTime() - input.crossedAt.getTime() > STALL_LATE_LIMIT_MS) return 'late';
  return 'crossed';
}

const calendarFormatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar date `instant` falls on in `timeZone`, `YYYY-MM-DD` — "today" for overdue. */
export function calendarDateIn(timeZone: string, instant: Date): string {
  let formatter = calendarFormatters.get(timeZone);
  if (!formatter) {
    // Throws a `RangeError` for a zone the runtime does not know.
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    calendarFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// ---------------------------------------------------------------------------
// SQL fragments
// ---------------------------------------------------------------------------

/** A piece of SQL and the values its `?` placeholders take, in order. */
export interface SqlFragment {
  sql: string;
  params: unknown[];
}

/** What the stalled predicate is evaluated against. */
export interface StallSqlInput {
  /** The application clock — every crossing is compared with it, never with the database's. */
  now: Date;
  /** Whether quote-led mode is on: the exclusion applies only then. */
  quoteLedOn: boolean;
}

/** Aliases a caller wrote: no quote, semicolon or white space. */
const SQL_ALIAS = /^[^\s"';]+$/;

function alias(name: string): string {
  if (!SQL_ALIAS.test(name)) throw new Error(`opportunity-stall: "${name}" is not a table alias.`);
  return name;
}

/**
 * The latest status history row of `crm_opportunities <o>`, as a lateral subquery aliased `cur`
 * (`id`, `changed_at`, `to_status_code`). Write it after `cross join` or `left join … on true`.
 * The index `crm_opportunity_status_history_current_stay_index` — `(opportunity_id, changed_at
 * desc, id desc) include (to_status_code)` — answers it from the index alone, so its cost follows
 * the Opportunities read, never the length of their history.
 */
export function currentStayLateralSql(o: string, cur: string): string {
  return `lateral (
    select h."id", h."changed_at", h."to_status_code"
      from "crm_opportunity_status_history" h
     where h."opportunity_id" = ${alias(o)}."id"
     order by h."changed_at" desc, h."id" desc
     limit 1
  ) ${alias(cur)}`;
}

/** The crossing instant of the current stay, over the status `s` and the stay `cur`. */
function crossingSql(s: string, cur: string): string {
  // Parenthesised: it is subtracted from (`? - crossing`), where unbracketed it would add the threshold.
  return `(${alias(cur)}."changed_at" + ${alias(s)}."stall_threshold_days" * interval '24 hours')`;
}

/** The quote-led exclusion (FR-041) over `crm_opportunities <o>`: true for an excluded Opportunity. */
function quoteLedTerminalExclusionSql(o: string): string {
  const triggers = QUOTE_LED_TERMINAL_TRIGGERS.map((trigger) => `'${trigger}'`).join(', ');
  const outcomes = NOT_MOVED_OUTCOMES.map((outcome) => `'${outcome}'`).join(', ');
  return `exists (select 1 from "crm_quote_trigger_outcomes" t where t."opportunity_id" = ${alias(o)}."id" and t."trigger_code" in (${triggers}) and t."outcome" in (${outcomes}))`;
}

/**
 * FR-002 as a predicate over `crm_opportunities <o>`, its status `crm_opportunity_statuses <s>`
 * (joined on `s.code = o.status_code`) and its current stay `<cur>` ({@link currentStayLateralSql}).
 */
export function stalledPredicateSql(
  aliases: { o: string; s: string; cur: string },
  input: StallSqlInput,
): SqlFragment {
  const o = alias(aliases.o);
  const s = alias(aliases.s);
  const cur = alias(aliases.cur);
  const exclusion = input.quoteLedOn ? ` and not ${quoteLedTerminalExclusionSql(o)}` : '';
  return {
    sql: `(${s}."kind" = 'open' and ${s}."stall_threshold_days" is not null and ${cur}."to_status_code" = ${o}."status_code" and ${crossingSql(s, cur)} < ?::timestamptz${exclusion})`,
    params: [input.now],
  };
}

/** The crossing instant as a selectable expression, for the detection's insert. */
export function stallCrossingSql(aliases: { s: string; cur: string }): string {
  return crossingSql(aliases.s, aliases.cur);
}

/**
 * "`<o>` is stalled", as one condition over the row `crm_opportunities <o>` alone — for a read
 * that does not join the status and the current stay itself (the list's and the board's
 * `stalled` filter, the board's per-column count).
 *
 * **Correlated, on purpose.** It reads the one status and the one latest history row of `<o>`,
 * through the primary key and the `(opportunity_id, changed_at)` index, so its cost follows the
 * rows the outer read reaches — the tenant's — and never the platform's. An `id in (select …
 * from crm_opportunities …)` set would be evaluated over every Organization's Opportunities on
 * each read. `<o>` may be the ORM's alias placeholder.
 */
export function stalledOpportunitySql(o: string, input: StallSqlInput): SqlFragment {
  const outer = alias(o);
  const predicate = stalledPredicateSql({ o: outer, s: 'stall_s', cur: 'stall_cur' }, input);
  return {
    sql: `exists (select 1 from "crm_opportunity_statuses" stall_s cross join ${currentStayLateralSql(outer, 'stall_cur')} where stall_s."code" = ${outer}."status_code" and ${predicate.sql})`,
    params: predicate.params,
  };
}

/**
 * The same condition as a sub-select for a `left join lateral (…) <alias> on true`, answering one
 * row `stalled = true` for a stalled `<o>` and none otherwise — for a grouped read that counts
 * the stalled among the rows it counts (`count(*) filter (where <alias>."stalled")`). A join is
 * planned per row as a nested loop rather than as a sub-plan in the aggregate, which Postgres
 * prices high enough at tens of thousands of rows to compile the statement first.
 */
export function stalledOpportunityJoinSql(o: string, input: StallSqlInput): SqlFragment {
  const outer = alias(o);
  const predicate = stalledPredicateSql({ o: outer, s: 'stall_s', cur: 'stall_cur' }, input);
  return {
    sql: `(select true as "stalled" from "crm_opportunity_statuses" stall_s cross join ${currentStayLateralSql(outer, 'stall_cur')} where stall_s."code" = ${outer}."status_code" and ${predicate.sql})`,
    params: predicate.params,
  };
}

/** FR-004 as a predicate over `crm_opportunities <o>` and its status `<s>`; `today` is `YYYY-MM-DD`. */
export function overduePredicateSql(aliases: { o: string; s: string }, input: { today: string }): SqlFragment {
  const o = alias(aliases.o);
  const s = alias(aliases.s);
  return { sql: `(${s}."kind" = 'open' and ${o}."expected_close_date" < ?::date)`, params: [input.today] };
}

/** "`<o>` is overdue", as one condition over the row `crm_opportunities <o>` (see {@link stalledOpportunitySql}). */
export function overdueOpportunitySql(o: string, input: { today: string }): SqlFragment {
  const outer = alias(o);
  const predicate = overduePredicateSql({ o: outer, s: 'overdue_s' }, input);
  return {
    sql: `exists (select 1 from "crm_opportunity_statuses" overdue_s where overdue_s."code" = ${outer}."status_code" and ${predicate.sql})`,
    params: predicate.params,
  };
}

/**
 * {@link stallOrigin} in SQL, over a crossing expression and the status `<s>`; its one parameter
 * is the instant the fact is found. The unit test holds the two to the same table of cases.
 */
export function stallOriginSql(crossing: string, s: string, foundAt: Date): SqlFragment {
  return {
    sql: `case when ${crossing} < ${alias(s)}."stall_threshold_set_at" then 'baseline' when ?::timestamptz - ${crossing} > interval '24 hours' then 'late' else 'crossed' end`,
    params: [foundAt],
  };
}

/**
 * Whether a duration in seconds is longer than a threshold in 24-hour periods — the threshold
 * column of *Time in status* (PR 2, FR-053).
 */
export function exceedsThresholdSql(durationSeconds: string, thresholdDays: string): string {
  return `(${durationSeconds}) > (${thresholdDays}) * 86400`;
}
