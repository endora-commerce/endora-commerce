import { raw, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OpportunityStallMark } from '@endora-commerce/contracts';
import {
  calendarDateIn,
  currentStayLateralSql,
  overdueOpportunitySql,
  overduePredicateSql,
  stallCrossingAt,
  stalledOpportunityJoinSql,
  stalledOpportunitySql,
  stalledPredicateSql,
  type SqlFragment,
  type StallSqlInput,
} from '../domain/opportunity-stall.js';
import type { CrmOpportunity } from '../entities/crm-opportunity.entity.js';

export interface OpportunityStallMarksDeps {
  /** The reporting time zone — the calendar "today" is counted in for overdue (FR-004). */
  reportingTimeZone: () => Promise<string>;
  /** Whether quote-led mode is on: the definition's exclusion applies only then (FR-041). */
  quoteLedOn: () => Promise<boolean>;
  /** The application clock; a test hands its own. */
  now?: () => Date;
}

/** The marks of one Opportunity summary; an empty object when neither applies. */
export interface OpportunityMarks {
  stall?: OpportunityStallMark;
  overdue?: true;
}

/** What the definition is evaluated against at one moment. */
export interface StallMoment extends StallSqlInput {
  /** The reporting time zone. */
  timeZone: string;
  /** Today in the reporting time zone, `YYYY-MM-DD`. */
  today: string;
}

interface MarkRow {
  id: string;
  entered_at: Date | string | null;
  stall_threshold_days: number | null;
  stalled: boolean | null;
  overdue: boolean | null;
}

/**
 * The stalled and overdue marks of Opportunity summaries, and the list's and the board's
 * `stalled` / `overdue` filters (`specs/224-crm-stalled-opportunities/` FR-030 – FR-033) — each
 * composed from `domain/opportunity-stall.ts` and nothing else, which is what keeps a mark, a
 * filter, a column count and an alert in agreement.
 *
 * **Tenant scope is the caller's.** {@link marks} reads only the ids it is handed, which the
 * caller has read through the scoped EntityManager; {@link conditions} narrows a read that is
 * already scoped. Every condition is about the row it is asked of — an `exists` correlated with
 * it — so a read costs what the caller reaches, never what the platform holds.
 */
export class OpportunityStallMarks {
  constructor(private readonly deps: OpportunityStallMarksDeps) {}

  /** The clock, the calendar day and the mode, read once for one answer. */
  async moment(): Promise<StallMoment> {
    const now = this.deps.now?.() ?? new Date();
    const [timeZone, quoteLedOn] = await Promise.all([this.deps.reportingTimeZone(), this.deps.quoteLedOn()]);
    return { now, quoteLedOn, timeZone, today: calendarDateIn(timeZone, now) };
  }

  /** The marks of a page of Opportunities, in **one** statement for the page. */
  async marks(em: EntityManager, ids: readonly string[]): Promise<Map<string, OpportunityMarks>> {
    const found = new Map<string, OpportunityMarks>();
    if (ids.length === 0) return found;
    const moment = await this.moment();
    const stalled = stalledPredicateSql({ o: 'o', s: 's', cur: 'cur' }, moment);
    const overdue = overduePredicateSql({ o: 'o', s: 's' }, moment);
    const rows = (await em.execute(
      `select o."id", cur."changed_at" as entered_at, s."stall_threshold_days",
              coalesce(${stalled.sql}, false) as stalled, coalesce(${overdue.sql}, false) as overdue
         from "crm_opportunities" o
         join "crm_opportunity_statuses" s on s."code" = o."status_code"
         left join ${currentStayLateralSql('o', 'cur')} on true
        where o."id" in (${ids.map(() => '?').join(', ')})`,
      [...stalled.params, ...overdue.params, ...ids],
    )) as MarkRow[];
    for (const row of rows) {
      const marks: OpportunityMarks = {};
      if (row.stalled && row.entered_at !== null && row.stall_threshold_days !== null) {
        const enteredAt = new Date(row.entered_at);
        marks.stall = {
          enteredAt: enteredAt.toISOString(),
          thresholdDays: Number(row.stall_threshold_days),
          stalledSince: stallCrossingAt(enteredAt, Number(row.stall_threshold_days)).toISOString(),
        };
      }
      if (row.overdue) marks.overdue = true;
      found.set(row.id, marks);
    }
    return found;
  }

  /**
   * The `stalled` / `overdue` filters as conditions on `CrmOpportunity`: `true` keeps the
   * Opportunities the definition selects, `false` the others, absent adds nothing. `moment`
   * lets a caller that states its filters twice (the board) evaluate both at one instant.
   */
  async conditions(
    filter: { stalled?: boolean | undefined; overdue?: boolean | undefined },
    moment?: StallMoment,
  ): Promise<FilterQuery<CrmOpportunity>[]> {
    if (filter.stalled === undefined && filter.overdue === undefined) return [];
    const at = moment ?? (await this.moment());
    const conditions: FilterQuery<CrmOpportunity>[] = [];
    const onTheRow = (fragment: (o: string) => SqlFragment, wanted: boolean): FilterQuery<CrmOpportunity> => {
      // The ORM hands the callback the read's own alias, so the condition is correlated with it.
      const params = fragment('o').params;
      return { [raw((o: string) => `${wanted ? '' : 'not '}${fragment(o).sql}`, params)]: [] } as FilterQuery<CrmOpportunity>;
    };
    if (filter.stalled !== undefined) conditions.push(onTheRow((o) => stalledOpportunitySql(o, at), filter.stalled));
    if (filter.overdue !== undefined) conditions.push(onTheRow((o) => overdueOpportunitySql(o, at), filter.overdue));
    return conditions;
  }

  /**
   * "Stalled" over the row `crm_opportunities <o>` at `moment`, as the sub-select of a lateral
   * join, for a grouped count (the board's `stalledCount`).
   */
  stalledJoinSql(o: string, moment: StallMoment): SqlFragment {
    return stalledOpportunityJoinSql(o, moment);
  }
}
