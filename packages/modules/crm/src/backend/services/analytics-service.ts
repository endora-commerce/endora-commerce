import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type AdminUserReadPort,
  type OpportunityAnalyticsQuery,
  type OpportunityAverageValueRow,
  type OpportunityCurrencyTotal,
  type OpportunityHandlingTime,
  type OpportunityRepEffectivenessRow,
  type OpportunityStallBucket,
  type OpportunityStallGroupKey,
  type OpportunityStalledNow,
  type OpportunityStalledNowQuery,
  type OpportunityStallOutcomes,
  type OpportunityStallOutcomesQuery,
  type OpportunityStallTrend,
  type OpportunityStallTrendQuery,
  type OpportunitySummary,
  type OpportunityTimeInStatusQuery,
  type OpportunityTimeInStatusRow,
  type OrganizationDetailsPort,
  type StallGroupBy,
  type TopOpportunitiesQuery,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  getTenantContext,
  orgConstraintFor,
  orgScopeSql,
  reachesNoOrganization,
  type OrgConstraint,
} from '@endora-commerce/platform/tenancy';
import { analyticsRange as rangeInZone } from '../domain/analytics-range.js';
import { effectiveOpportunityValueSql } from '../domain/effective-value.js';
import {
  currentStayLateralSql,
  exceedsThresholdSql,
  overduePredicateSql,
  stalledPredicateSql,
} from '../domain/opportunity-stall.js';
import { resolveOpportunityStatusName } from '../domain/opportunity-status-graph.js';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import type { StallMoment } from './opportunity-stall-marks.js';
import type { WorkflowReadService } from './workflow-read-service.js';

export interface AnalyticsServiceDeps {
  emFactory: () => EntityManager;
  workflowRead: WorkflowReadService;
  /** `admin_users`' port — lazy, resolved per call, never captured. */
  adminUsers: AdminUserReadPort;
  /**
   * The list's own rendering of Opportunities already read through the scoped
   * EntityManager, so a row of "most valuable" is the card the list shows.
   */
  summarize: (rows: readonly CrmOpportunity[]) => Promise<OpportunitySummary[]>;
  /**
   * The calendar every range is counted in (`reporting-time-zone.ts`): the
   * `analytics` module's reporting time zone, `UTC` without it (issue #474).
   */
  reportingTimeZone: () => Promise<string>;
  /**
   * `organizations`' port — lazy, resolved per call — for the names of the organization
   * breakdown of the stall figures (`specs/224-crm-stalled-opportunities/` FR-050, FR-052).
   */
  organizations: OrganizationDetailsPort;
  /**
   * The clock, the reporting calendar's today and quote-led mode, read once per answer — what
   * the one definition of stalled and overdue is evaluated against (`opportunity-stall.ts`).
   */
  stallMoment: () => Promise<StallMoment>;
}

/**
 * Every figure's answer: the figure, and the time zone its days and months
 * were counted in (issue #475), so the screen can say which and take its
 * presets from that zone's calendar.
 */
export interface AnalyticsAnswer<T> {
  data: T;
  timeZone: string;
}

/** One SQL fragment and the values of its placeholders, in order. */
export interface SqlFragment {
  sql: string;
  params: unknown[];
}

/**
 * The effective value of a row of `crm_opportunities o` — the module's one
 * statement of the rule, shared with the list's sort and the board's totals.
 */
const EFFECTIVE_VALUE = effectiveOpportunityValueSql('o');

/**
 * The tenant predicate over `crm_opportunities o`, or `null` for a reader who
 * reaches no Organization.
 *
 * These are aggregates handed to the connection as SQL, which the entity
 * filter never sees — so the predicate is written here, from the constraint
 * the ambient context implies (`orgConstraintFor`), and from nothing else: a
 * reader who reaches every Organization gets none, any other reader gets the
 * platform's predicate for its reach (`orgScopeSql`; a sales representative's
 * is every Organization nobody else governs, issue #305), and for a reader who
 * reaches none no statement runs.
 */
export function analyticsScopePredicate(scope: OrgConstraint): SqlFragment | null {
  if (scope.kind === 'all') return { sql: '', params: [] };
  if (reachesNoOrganization(scope)) return null;
  const reach = orgScopeSql('o."organization_id"', scope);
  return { sql: ` and ${reach.sql}`, params: [...reach.params] as string[] };
}

/**
 * A range of whole days in `timeZone`, `to` included: `[from 00:00, the day
 * after to 00:00)`, both midnights in that zone (`domain/analytics-range.ts`).
 * 422 for a range that ends before it begins.
 */
export function analyticsRange(query: { from: string; to: string }, timeZone: string): { start: Date; end: Date } {
  const first = new Date(`${query.from}T00:00:00.000Z`);
  const last = new Date(`${query.to}T00:00:00.000Z`);
  if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime()) || last < first) {
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      'The range must be two calendar dates, the first not after the second.',
    );
  }
  return rangeInZone(query, timeZone);
}

interface Selection {
  /** ` and …` conditions over `o`: the tenant predicate and the two filters. */
  where: SqlFragment;
  start: Date;
  end: Date;
}

const average = (totalSeconds: number, count: number): number | null => (count > 0 ? totalSeconds / count : null);

/**
 * CRM analytics (`specs/143-crm-sales-opportunities/contracts/admin-api.md`
 * §12; research R-18, N-F2): five figures over a range of days, computed live —
 * and three about stalled Opportunities (`specs/224-crm-stalled-opportunities/`
 * `contracts/admin-api.md` §4): stalled now, from the one definition, and the
 * trend and the outcomes of the stall facts recorded in a range.
 *
 * **Each figure is one grouped statement** over `crm_opportunities` — and, for
 * the time spent in a status, over `crm_opportunity_status_history` — so its
 * cost does not grow with the number of Opportunities beyond what the database
 * does with an index. Nothing is read row by row.
 *
 * **Tenant scope is in every statement**, as {@link analyticsScopePredicate}
 * builds it: a manager confined to some Organizations gets figures over those
 * and nothing else. The status history carries no Organization of its own and
 * is only ever read joined to its Opportunity.
 *
 * **Money is never added across currencies.** Every figure about value is per
 * currency; there is no rate to convert with, and a sum of PLN and EUR is not
 * a number.
 *
 * **Which Opportunities a range selects** depends on the figure, and is said
 * on each method: closed in the range for handling time and for the ranking of
 * Sales Reps, created in it for the average value, either for the most
 * valuable, and — for time in a status — the stays that began in it.
 *
 * **Days and months are the reporting time zone's** — the `analytics`
 * module's setting `analytics.reporting_time_zone`, `UTC` by default and `UTC`
 * while `analytics` is off (issue #474) — and every answer names the zone it
 * was counted in (issue #475). The list's and the board's `createdFrom` / `createdTo` are
 * counted in the same zone since `specs/224-crm-stalled-opportunities/` FR-035.
 */
export class AnalyticsService {
  constructor(private readonly deps: AnalyticsServiceDeps) {}

  /**
   * Creation to closing, averaged over the Opportunities **closed in the
   * range** — and still closed: reopening clears the closing date, so a
   * reopened Opportunity is not counted until it closes again.
   */
  async handlingTime(query: OpportunityAnalyticsQuery): Promise<AnalyticsAnswer<OpportunityHandlingTime>> {
    const timeZone = await this.deps.reportingTimeZone();
    const selection = this.#selection(query, timeZone);
    // `specs/209-quote-led-crm/` FR-054 — a `closed` (not lost) Opportunity counts in the total
    // only, in neither the won nor the lost split.
    const outcome = { won: { total: 0, count: 0 }, lost: { total: 0, count: 0 }, closed: { total: 0, count: 0 } };
    if (selection) {
      const rows = await this.#rows<{ closed_kind: 'won' | 'lost' | 'closed'; closed_count: number; total_seconds: number }>(
        `select o."closed_kind" as closed_kind,
                count(*)::int as closed_count,
                sum(extract(epoch from (o."closed_at" - o."created_at")))::float8 as total_seconds
           from "crm_opportunities" o
          where o."closed_kind" is not null
            and o."closed_at" >= ? and o."closed_at" < ?${selection.where.sql}
          group by o."closed_kind"`,
        [selection.start, selection.end, ...selection.where.params],
      );
      for (const row of rows) {
        const bucket = outcome[row.closed_kind];
        if (!bucket) continue;
        bucket.total += Number(row.total_seconds);
        bucket.count += Number(row.closed_count);
      }
    }
    const closedCount = outcome.won.count + outcome.lost.count + outcome.closed.count;
    return {
      timeZone,
      data: {
        averageSeconds: average(outcome.won.total + outcome.lost.total + outcome.closed.total, closedCount),
        closedCount,
        byOutcome: {
          won: { averageSeconds: average(outcome.won.total, outcome.won.count), closedCount: outcome.won.count },
          lost: { averageSeconds: average(outcome.lost.total, outcome.lost.count), closedCount: outcome.lost.count },
        },
      },
    };
  }

  /**
   * How long an Opportunity stays in a status, averaged over the **stays that
   * began in the range**. A stay runs from the status change that entered the
   * status to the next change of the same Opportunity; one that has not ended
   * is measured up to now.
   *
   * One row per selected status, in the order asked — a status nobody entered
   * answers `null` over zero stays. With none selected: every status of the
   * workflow, in the workflow's order.
   */
  async timeInStatus(query: OpportunityTimeInStatusQuery): Promise<AnalyticsAnswer<OpportunityTimeInStatusRow[]>> {
    const timeZone = await this.deps.reportingTimeZone();
    const selection = this.#selection(query, timeZone);
    const em = this.deps.emFactory();
    // The graph also carries each status's threshold now (FR-053), so it is read either way.
    const graph = await this.deps.workflowRead.loadGraph(em);
    const selected =
      query.statusCode && query.statusCode.length > 0
        ? [...new Set(query.statusCode)]
        : [...graph.statuses]
            .sort((a, b) => a.weight - b.weight || a.code.localeCompare(b.code))
            .map((status) => status.code);
    if (selected.length === 0) return { timeZone, data: [] };

    const measured = new Map<string, { averageSeconds: number; sampleCount: number; overThreshold: number }>();
    if (selection) {
      // The window runs over the whole history of each Opportunity that has a
      // change in the range — a stay ends at the next change, whenever that
      // was — and the range then selects the stays by when they began.
      const duration = 'extract(epoch from (coalesce(s.left_at, now()) - s.entered_at))';
      const rows = await this.#rows<{
        status_code: string;
        sample_count: number;
        average_seconds: number;
        over_threshold: number;
      }>(
        `with stays as (
           select h."to_status_code" as status_code,
                  h."changed_at" as entered_at,
                  lead(h."changed_at") over (
                    partition by h."opportunity_id" order by h."changed_at", h."id"
                  ) as left_at
             from "crm_opportunity_status_history" h
             join "crm_opportunities" o on o."id" = h."opportunity_id"
            where h."opportunity_id" in (
                    select r."opportunity_id" from "crm_opportunity_status_history" r
                     where r."changed_at" >= ? and r."changed_at" < ?
                  )${selection.where.sql}
         )
         select s.status_code as status_code,
                count(*)::int as sample_count,
                avg(${duration})::float8 as average_seconds,
                count(*) filter (
                  where st."stall_threshold_days" is not null
                    and ${exceedsThresholdSql(duration, 'st."stall_threshold_days"')}
                )::int as over_threshold
           from stays s
           left join "crm_opportunity_statuses" st on st."code" = s.status_code
          where s.entered_at >= ? and s.entered_at < ?
            and s.status_code in (${selected.map(() => '?').join(', ')})
          group by s.status_code`,
        [selection.start, selection.end, ...selection.where.params, selection.start, selection.end, ...selected],
      );
      for (const row of rows) {
        measured.set(row.status_code, {
          averageSeconds: Number(row.average_seconds),
          sampleCount: Number(row.sample_count),
          overThreshold: Number(row.over_threshold),
        });
      }
    }
    return {
      timeZone,
      data: selected.map((statusCode) => {
        // Today's threshold (FR-053): the screen says the comparison is against it.
        const thresholdDays = graph.get(statusCode)?.stallThresholdDays ?? null;
        return {
          statusCode,
          averageSeconds: measured.get(statusCode)?.averageSeconds ?? null,
          sampleCount: measured.get(statusCode)?.sampleCount ?? 0,
          thresholdDays,
          overThresholdCount: thresholdDays === null ? null : (measured.get(statusCode)?.overThreshold ?? 0),
        };
      }),
    };
  }

  /**
   * Opportunities **closed as won in the range**, per calendar month and per
   * the person they are assigned to, with what they were worth per currency.
   * Month by month, most wins first. An Opportunity won while assigned to
   * nobody is in no row.
   */
  async repEffectiveness(query: OpportunityAnalyticsQuery): Promise<AnalyticsAnswer<OpportunityRepEffectivenessRow[]>> {
    const timeZone = await this.deps.reportingTimeZone();
    const selection = this.#selection(query, timeZone);
    if (!selection) return { timeZone, data: [] };
    const rows = await this.#rows<{
      month: string;
      admin_user_id: string;
      currency: string;
      won_count: number;
      total: string;
    }>(
      // The month in the reporting time zone, as the range is (issue #474).
      `select to_char(o."closed_at" at time zone ?, 'YYYY-MM') as month,
              o."assigned_admin_user_id" as admin_user_id,
              o."currency" as currency,
              count(*)::int as won_count,
              coalesce(sum(${EFFECTIVE_VALUE}), 0)::numeric(16,2)::text as total
         from "crm_opportunities" o
        where o."closed_kind" = 'won'
          and o."assigned_admin_user_id" is not null
          and o."closed_at" >= ? and o."closed_at" < ?${selection.where.sql}
        group by 1, 2, 3
        order by 1, 2, 3`,
      [timeZone, selection.start, selection.end, ...selection.where.params],
    );
    if (rows.length === 0) return { timeZone, data: [] };

    const admins = await this.deps.adminUsers.findByIds([...new Set(rows.map((row) => row.admin_user_id))]);
    const names = new Map(
      admins.map((admin) => [admin.id, `${admin.firstName} ${admin.lastName}`.trim() || admin.email]),
    );
    const byRep = new Map<string, OpportunityRepEffectivenessRow>();
    for (const row of rows) {
      const key = `${row.month} ${row.admin_user_id}`;
      const entry = byRep.get(key) ?? {
        month: row.month,
        adminUser: { id: row.admin_user_id, name: names.get(row.admin_user_id) ?? '' },
        wonCount: 0,
        wonValue: [] as OpportunityCurrencyTotal[],
      };
      entry.wonCount += Number(row.won_count);
      // A currency whose won Opportunities carry no value has nothing to total.
      if (Number(row.total) !== 0) entry.wonValue.push({ currency: row.currency, total: row.total });
      byRep.set(key, entry);
    }
    return {
      timeZone,
      data: [...byRep.values()].sort(
        (a, b) =>
          a.month.localeCompare(b.month) ||
          b.wonCount - a.wonCount ||
          a.adminUser.name.localeCompare(b.adminUser.name) ||
          a.adminUser.id.localeCompare(b.adminUser.id),
      ),
    };
  }

  /**
   * The Opportunities with the highest effective value among those created —
   * or closed, by `basis` — in the range. **Ranked within each currency**:
   * `limit` is how many per currency, and the answer is ordered by currency,
   * then highest first. An Opportunity nobody has valued is not ranked.
   */
  async topOpportunities(query: TopOpportunitiesQuery): Promise<AnalyticsAnswer<OpportunitySummary[]>> {
    const timeZone = await this.deps.reportingTimeZone();
    const selection = this.#selection(query, timeZone);
    if (!selection) return { timeZone, data: [] };
    const dated = query.basis === 'closed' ? 'o."closed_at"' : 'o."created_at"';
    const ranked = await this.#rows<{ id: string }>(
      `select ranked.id as id
         from (
           select o."id" as id,
                  o."currency" as currency,
                  row_number() over (
                    partition by o."currency" order by ${EFFECTIVE_VALUE} desc, o."number" asc
                  ) as position
             from "crm_opportunities" o
            where ${EFFECTIVE_VALUE} is not null
              and ${dated} >= ? and ${dated} < ?${selection.where.sql}
         ) ranked
        where ranked.position <= ?
        order by ranked.currency asc, ranked.position asc`,
      [selection.start, selection.end, ...selection.where.params, query.limit],
    );
    if (ranked.length === 0) return { timeZone, data: [] };
    const ids = ranked.map((row) => row.id);
    // Read again through the scoped EntityManager: the ranking chose the ids,
    // the entity filter decides what the caller is shown.
    const rows = await this.deps.emFactory().find(CrmOpportunity, { id: { $in: ids } });
    const summaries = new Map((await this.deps.summarize(rows)).map((summary) => [summary.id, summary]));
    return { timeZone, data: ids.flatMap((id) => summaries.get(id) ?? []) };
  }

  /**
   * The average effective value of the Opportunities **created in the range**,
   * per currency. An Opportunity nobody has valued is not averaged in.
   */
  async averageValue(query: OpportunityAnalyticsQuery): Promise<AnalyticsAnswer<OpportunityAverageValueRow[]>> {
    const timeZone = await this.deps.reportingTimeZone();
    const selection = this.#selection(query, timeZone);
    if (!selection) return { timeZone, data: [] };
    const rows = await this.#rows<{ currency: string; count: number; average: string }>(
      `select o."currency" as currency,
              count(*)::int as count,
              avg(${EFFECTIVE_VALUE})::numeric(16,2)::text as average
         from "crm_opportunities" o
        where ${EFFECTIVE_VALUE} is not null
          and o."created_at" >= ? and o."created_at" < ?${selection.where.sql}
        group by o."currency"
        order by o."currency"`,
      [selection.start, selection.end, ...selection.where.params],
    );
    return {
      timeZone,
      data: rows.map((row) => ({ currency: row.currency, average: row.average, count: Number(row.count) })),
    };
  }

  // -------------------------------------------------------------------------
  // Stalled opportunities (`specs/224-crm-stalled-opportunities/` FR-050 – FR-057)
  // -------------------------------------------------------------------------

  /**
   * The open Opportunities that are **stalled now**, **overdue now**, and both, per group —
   * from the module's one definition (`domain/opportunity-stall.ts`), so this figure, the list's
   * `stalled=true` filter, the board's column count and the mark agree (SC-002). No range: it
   * is now. Today's values, weighted by each status's win probability now.
   */
  async stalledNow(query: OpportunityStalledNowQuery): Promise<AnalyticsAnswer<OpportunityStalledNow>> {
    const moment = await this.deps.stallMoment();
    const timeZone = moment.timeZone;
    const groupBy = query.groupBy;
    const where = this.#stallFilters(query, 'o');
    if (where === null) {
      return { timeZone, data: { groupBy, rows: [], totals: emptyStalledNowFigures(), truncated: false } };
    }
    const stalled = stalledPredicateSql({ o: 'o', s: 's', cur: 'cur' }, moment);
    const overdue = overduePredicateSql({ o: 'o', s: 's' }, moment);
    const keys: Record<StallGroupBy, string> = {
      status: 'o."status_code"',
      assignee: 'o."assigned_admin_user_id"::text',
      source: 'o."source"::text',
      organization: 'o."organization_id"::text',
    };
    // A left join of the current stay: an overdue Opportunity in a status without a threshold
    // is counted all the same.
    const rows = await this.#rows<GroupedStallRow>(
      `select x.key_id as key_id, x.currency as currency, grouping(x.key_id) as is_total,
              ${stallBucketColumns('stalled', 'x.stalled')},
              ${stallBucketColumns('overdue', 'x.overdue')},
              count(*) filter (where x.stalled and x.overdue)::int as both_count
         from (
           select ${keys[groupBy]} as key_id,
                  o."currency" as currency,
                  ${EFFECTIVE_VALUE} as value,
                  s."win_probability" as probability,
                  coalesce(${stalled.sql}, false) as stalled,
                  coalesce(${overdue.sql}, false) as overdue
             from "crm_opportunities" o
             join "crm_opportunity_statuses" s on s."code" = o."status_code"
             left join ${currentStayLateralSql('o', 'cur')} on true
            where s."kind" = 'open'${where.sql}
         ) x
        where x.stalled or x.overdue
        group by grouping sets ((x.key_id, x.currency), (x.currency))
        order by x.currency`,
      [...stalled.params, ...overdue.params, ...where.params],
    );
    const grouped = groupStallRows(rows, ['stalled', 'overdue'] as const, ['both']);
    const ranked = rankGroups(grouped.groups, groupBy, (group) => group.buckets.stalled.count + group.buckets.overdue.count);
    const names = await this.#groupNames(groupBy, ranked.kept.map((group) => group.id));
    return {
      timeZone,
      data: {
        groupBy,
        rows: this.#ordered(groupBy, ranked.kept, names).map((group) => ({
          key: names.key(group.id),
          stalled: group.buckets.stalled,
          overdue: group.buckets.overdue,
          both: { count: group.counts['both'] ?? 0 },
        })),
        totals: {
          stalled: grouped.totals.buckets.stalled,
          overdue: grouped.totals.buckets.overdue,
          both: { count: grouped.totals.counts['both'] ?? 0 },
        },
        truncated: ranked.truncated,
      },
    };
  }

  /**
   * The stall facts **recorded in the range**, per day (a range of at most 62 days) or month of
   * the reporting time zone, those that crossed apart from those recorded silently (`baseline`
   * and `late`), at the values and probabilities recorded with them — so a threshold changed
   * afterwards changes no past period (SC-003). The assignee filter is the one recorded with the
   * fact. `firstRecordedAt` is the earliest fact the reader may see: nothing before it exists
   * (FR-057).
   */
  async stallTrend(query: OpportunityStallTrendQuery): Promise<AnalyticsAnswer<OpportunityStallTrend>> {
    const timeZone = await this.deps.reportingTimeZone();
    const { start, end } = analyticsRange(query, timeZone);
    const bucket = stallTrendBucket(query);
    const scope = analyticsScopePredicate(orgConstraintFor());
    const where = this.#stallFilters(query, 'f');
    if (scope === null || where === null) return { timeZone, data: { bucket, firstRecordedAt: null, rows: [] } };
    const rows = await this.#rows<GroupedStallRow & { first_recorded_at: Date | string | null; period: string | null }>(
      // The earliest fact in reach: walked in `recorded_at` order on its index, stopping at the
      // first row the scope lets through rather than reading every fact.
      `with first_fact as (
         select (
           select f."recorded_at"
             from "crm_opportunity_stalls" f
             join "crm_opportunities" o on o."id" = f."opportunity_id"
            where true${scope.sql}
            order by f."recorded_at"
            limit 1
         ) as first_recorded_at
       ), periods as (
         select to_char(date_trunc(?, f."recorded_at" at time zone ?), ?) as period,
                f."currency" as currency,
                ${stallBucketColumns('crossed', `f."origin" = 'crossed'`, 'f')},
                ${stallBucketColumns('silent', `f."origin" <> 'crossed'`, 'f')}
           from "crm_opportunity_stalls" f
           join "crm_opportunities" o on o."id" = f."opportunity_id"
          where f."recorded_at" >= ? and f."recorded_at" < ?${where.sql}
          group by 1, 2
       )
       select first_fact.first_recorded_at as first_recorded_at, periods.*
         from first_fact
         left join periods on true
        order by periods.period, periods.currency`,
      [
        ...scope.params,
        bucket,
        timeZone,
        bucket === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM',
        start,
        end,
        ...where.params,
      ],
    );
    const first = rows[0]?.first_recorded_at ?? null;
    const byPeriod = new Map<string, GroupedStallRow[]>();
    for (const row of rows) {
      if (row.period === null || row.period === undefined) continue;
      byPeriod.set(row.period, [...(byPeriod.get(row.period) ?? []), row]);
    }
    return {
      timeZone,
      data: {
        bucket,
        firstRecordedAt: first === null ? null : new Date(first).toISOString(),
        rows: [...byPeriod.entries()].map(([period, periodRows]) => {
          const figures = groupStallRows(
            periodRows.map((row) => ({ ...row, key_id: null, is_total: 1 })),
            ['crossed', 'silent'] as const,
          ).totals.buckets;
          return { period, crossed: figures.crossed, silent: figures.silent };
        }),
      },
    };
  }

  /**
   * What became of the Opportunities that **stalled in the range**: each one once, by its first
   * fact recorded in the range, with its outcome now — won, lost, closed, moved on (open, that
   * stay over) or still stalled (open, the same stay) — at the value recorded with that fact.
   * The status and the representative are the fact's (OQ-8); the source and the Organization are
   * the Opportunity's now, so a merged one counts under the survivor.
   */
  async stallOutcomes(query: OpportunityStallOutcomesQuery): Promise<AnalyticsAnswer<OpportunityStallOutcomes>> {
    const timeZone = await this.deps.reportingTimeZone();
    const { start, end } = analyticsRange(query, timeZone);
    const groupBy = query.groupBy;
    const where = this.#stallFilters(query, 'f');
    if (where === null) {
      return { timeZone, data: { groupBy, rows: [], totals: emptyOutcomeFigures(), truncated: false } };
    }
    const keys: Record<StallGroupBy, string> = {
      status: 'ff."status_code"',
      assignee: 'ff."assigned_admin_user_id"::text',
      source: 'o."source"::text',
      organization: 'o."organization_id"::text',
    };
    const rows = await this.#rows<GroupedStallRow>(
      `with first_fact as (
         select distinct on (f."opportunity_id")
                f."opportunity_id", f."status_history_id", f."status_code", f."assigned_admin_user_id",
                f."currency", f."value", f."win_probability"
           from "crm_opportunity_stalls" f
           join "crm_opportunities" o on o."id" = f."opportunity_id"
          where f."recorded_at" >= ? and f."recorded_at" < ?${where.sql}
          order by f."opportunity_id", f."recorded_at", f."id"
       ), judged as (
         select ${keys[groupBy]} as key_id,
                ff."currency" as currency,
                ff."value" as value,
                ff."win_probability" as probability,
                case when o."closed_kind" is not null then o."closed_kind"
                     when cur."id" = ff."status_history_id" then 'stillStalled'
                     else 'movedOn' end as outcome
           from first_fact ff
           join "crm_opportunities" o on o."id" = ff."opportunity_id"
           left join ${currentStayLateralSql('o', 'cur')} on true
       )
       select x.key_id as key_id, x.currency as currency, grouping(x.key_id) as is_total,
              ${STALL_OUTCOMES.map((outcome) => stallBucketColumns(outcome, `x.outcome = '${outcome}'`)).join(',\n              ')}
         from judged x
        group by grouping sets ((x.key_id, x.currency), (x.currency))
        order by x.currency`,
      [start, end, ...where.params],
    );
    const grouped = groupStallRows(rows, STALL_OUTCOMES);
    const ranked = rankGroups(grouped.groups, groupBy, (group) =>
      STALL_OUTCOMES.reduce((sum, outcome) => sum + group.buckets[outcome].count, 0),
    );
    const names = await this.#groupNames(groupBy, ranked.kept.map((group) => group.id));
    return {
      timeZone,
      data: {
        groupBy,
        rows: this.#ordered(groupBy, ranked.kept, names).map((group) => ({ key: names.key(group.id), ...group.buckets })),
        totals: grouped.totals.buckets,
        truncated: ranked.truncated,
      },
    };
  }

  /**
   * The tenant predicate over `o`, the Sales Channel over `o` and the assignee over `assignee`'s
   * table — `o` now, `f` for a figure of facts, whose assignee is the one recorded — or `null`
   * for a reader who reaches no Organization, for whom no statement runs.
   */
  #stallFilters(
    query: { salesChannelId?: string | undefined; assignedAdminUserId?: string | undefined },
    assignee: 'o' | 'f',
  ): SqlFragment | null {
    const scope = analyticsScopePredicate(orgConstraintFor());
    if (scope === null) return null;
    const where: SqlFragment = { sql: scope.sql, params: [...scope.params] };
    if (query.salesChannelId) {
      where.sql += ' and o."sales_channel_id" = ?';
      where.params.push(query.salesChannelId);
    }
    if (query.assignedAdminUserId) {
      where.sql += ` and ${assignee}."assigned_admin_user_id" = ?`;
      where.params.push(query.assignedAdminUserId);
    }
    return where;
  }

  /** Each answered group's key and name, read once per answer. */
  async #groupNames(
    groupBy: StallGroupBy,
    ids: ReadonlyArray<string | null>,
  ): Promise<{ key: (id: string | null) => OpportunityStallGroupKey; order: (id: string | null) => number }> {
    const named = ids.filter((id): id is string => id !== null);
    const names = new Map<string, string>();
    const order = new Map<string, number>();
    if (groupBy === 'status') {
      // Statuses in the viewer's language and the workflow's order; a deleted one by its code.
      const [graph, language] = await Promise.all([
        this.deps.workflowRead.loadGraph(this.deps.emFactory()),
        this.#viewerLanguage(),
      ]);
      const base = language.split('-')[0] ?? language;
      for (const [index, status] of [...graph.statuses]
        .sort((a, b) => a.weight - b.weight || a.code.localeCompare(b.code))
        .entries()) {
        names.set(status.code, status.name[language] ?? resolveOpportunityStatusName(status, base));
        order.set(status.code, index);
      }
      for (const id of named) if (!names.has(id)) names.set(id, id);
    } else if (groupBy === 'assignee' && named.length > 0) {
      for (const admin of await this.deps.adminUsers.findByIds(named)) {
        names.set(admin.id, `${admin.firstName} ${admin.lastName}`.trim() || admin.email);
      }
    } else if (groupBy === 'organization' && named.length > 0) {
      for (const organization of await this.deps.organizations.findByIds(named)) {
        names.set(organization.id, organization.name);
      }
    }
    // A source is worded by the Admin UI's bundle; an id nobody can name is ''.
    return {
      key: (id) => ({ kind: groupBy, id, name: id === null ? '' : (names.get(id) ?? '') }),
      order: (id) => (id === null ? Number.MAX_SAFE_INTEGER : (order.get(id) ?? Number.MAX_SAFE_INTEGER - 1)),
    };
  }

  /**
   * Statuses in the workflow's order; every other breakdown largest first, then by name — the
   * unassigned last among equals.
   */
  #ordered<G extends StallGroup<string>>(
    groupBy: StallGroupBy,
    groups: readonly G[],
    names: { key: (id: string | null) => OpportunityStallGroupKey; order: (id: string | null) => number },
  ): G[] {
    const size = (group: G): number => Object.values<OpportunityStallBucket>(group.buckets).reduce((sum, bucket) => sum + bucket.count, 0);
    return [...groups].sort((a, b) => {
      if (groupBy === 'status') return names.order(a.id) - names.order(b.id) || compareIds(a.id, b.id);
      return (
        size(b) - size(a) ||
        names.key(a.id).name.localeCompare(names.key(b.id).name) ||
        compareIds(a.id, b.id)
      );
    });
  }

  /**
   * The language a status is named in: the acting administrator's stored preference — what the
   * admin application renders from — or English.
   */
  async #viewerLanguage(): Promise<string> {
    const actor = getTenantContext()?.actor;
    if (actor?.kind !== 'admin' || !actor.id) return 'en';
    const admin = await this.deps.adminUsers.findById(actor.id);
    return admin?.preferredLanguage ?? 'en';
  }

  /** The range, the tenant predicate and the two filters — or `null` for a reader who reaches nothing. */
  #selection(query: OpportunityAnalyticsQuery, timeZone: string): Selection | null {
    const { start, end } = analyticsRange(query, timeZone);
    const scope = analyticsScopePredicate(orgConstraintFor());
    if (scope === null) return null;
    const where: SqlFragment = { sql: scope.sql, params: [...scope.params] };
    if (query.salesChannelId) {
      where.sql += ' and o."sales_channel_id" = ?';
      where.params.push(query.salesChannelId);
    }
    if (query.assignedAdminUserId) {
      where.sql += ' and o."assigned_admin_user_id" = ?';
      where.params.push(query.assignedAdminUserId);
    }
    return { where, start, end };
  }

  async #rows<T>(sql: string, params: unknown[]): Promise<T[]> {
    return (await this.deps.emFactory().getConnection().execute(sql, params)) as T[];
  }
}

// ---------------------------------------------------------------------------
// The stall figures' shared shapes
// ---------------------------------------------------------------------------

/** The outcomes of *After stalling*, in the order a screen lists them. */
const STALL_OUTCOMES = ['won', 'lost', 'closed', 'movedOn', 'stillStalled'] as const;

/** The organization breakdown answers this many of its largest groups (`contracts/admin-api.md` §4.2). */
export const STALL_GROUP_LIMIT = 50;

/** A range of more than this many days is counted in months (FR-051). */
const STALL_TREND_DAY_LIMIT = 62;

/** `day` for a range of at most 62 days, both ends included; `month` beyond. */
export function stallTrendBucket(query: { from: string; to: string }): 'day' | 'month' {
  const days = (Date.parse(`${query.to}T00:00:00.000Z`) - Date.parse(`${query.from}T00:00:00.000Z`)) / 86_400_000 + 1;
  return days <= STALL_TREND_DAY_LIMIT ? 'day' : 'month';
}

/**
 * The four columns of one bucket, over the rows `condition` selects: how many, the sum of
 * their values, the weighted sum over the rows carrying a probability — `null` when none does,
 * never a guessed 0 (FR-054) — and how many carry none. `<from>.value` and
 * `<from>.probability` (or the fact's `win_probability`) are the row's.
 */
function stallBucketColumns(prefix: string, condition: string, from: 'x' | 'f' = 'x'): string {
  // Quoted: an outcome is camel-cased (`movedOn`), and Postgres folds an unquoted alias to lower case.
  const value = from === 'f' ? 'f."value"' : 'x.value';
  const probability = from === 'f' ? 'f."win_probability"' : 'x.probability';
  const weighed = `(${condition}) and ${probability} is not null`;
  return `count(*) filter (where ${condition})::int as "${prefix}_count",
          coalesce(sum(${value}) filter (where ${condition}), 0)::numeric(16,2)::text as "${prefix}_total",
          case when count(*) filter (where ${weighed}) = 0 then null
               else coalesce(sum(${value} * ${probability} / 100.0) filter (where ${weighed}), 0)::numeric(16,2)::text
          end as "${prefix}_weighted",
          count(*) filter (where (${condition}) and ${probability} is null)::int as "${prefix}_unweighted"`;
}

/** One row of a grouped stall statement: a group (or the totals) in one currency. */
type GroupedStallRow = Record<string, unknown> & {
  key_id: string | null;
  currency: string;
  /** `grouping(key_id)` — 1 for the totals of the grouping set over currency alone. */
  is_total: number | string;
};

interface StallGroup<B extends string> {
  id: string | null;
  buckets: Record<B, OpportunityStallBucket>;
  counts: Record<string, number>;
}

const emptyBucket = (): OpportunityStallBucket => ({ count: 0, values: [] });

function emptyStalledNowFigures(): OpportunityStalledNow['totals'] {
  return { stalled: emptyBucket(), overdue: emptyBucket(), both: { count: 0 } };
}

function emptyOutcomeFigures(): OpportunityStallOutcomes['totals'] {
  return { won: emptyBucket(), lost: emptyBucket(), closed: emptyBucket(), movedOn: emptyBucket(), stillStalled: emptyBucket() };
}

/**
 * The rows of a grouped statement as groups of buckets — a currency's line in a bucket only
 * where the bucket counts something in it; money is never added here, only counts — and the
 * totals row the grouping set over currency alone answered.
 */
function groupStallRows<B extends string>(
  rows: readonly GroupedStallRow[],
  buckets: readonly B[],
  counts: readonly string[] = [],
): { groups: StallGroup<B>[]; totals: StallGroup<B> } {
  const blank = (id: string | null): StallGroup<B> => ({
    id,
    buckets: Object.fromEntries(buckets.map((bucket) => [bucket, emptyBucket()])) as Record<B, OpportunityStallBucket>,
    counts: Object.fromEntries(counts.map((name) => [name, 0])),
  });
  const groups = new Map<string | null, StallGroup<B>>();
  const totals = blank(null);
  for (const row of rows) {
    const group = Number(row.is_total) === 1 ? totals : (groups.get(row.key_id) ?? blank(row.key_id));
    if (group !== totals) groups.set(row.key_id, group);
    for (const bucket of buckets) {
      const count = Number(row[`${bucket}_count`] ?? 0);
      if (count === 0) continue;
      const weighted = row[`${bucket}_weighted`];
      group.buckets[bucket].count += count;
      group.buckets[bucket].values.push({
        currency: row.currency,
        total: String(row[`${bucket}_total`]),
        weighted: weighted === null || weighted === undefined ? null : String(weighted),
        unweightedCount: Number(row[`${bucket}_unweighted`] ?? 0),
      });
    }
    for (const name of counts) group.counts[name] = (group.counts[name] ?? 0) + Number(row[`${name}_count`] ?? 0);
  }
  return { groups: [...groups.values()], totals };
}

/** The organization breakdown's 50 largest groups by `size`; every other breakdown whole. */
function rankGroups<G extends StallGroup<string>>(
  groups: readonly G[],
  groupBy: StallGroupBy,
  size: (group: G) => number,
): { kept: G[]; truncated: boolean } {
  if (groupBy !== 'organization' || groups.length <= STALL_GROUP_LIMIT) return { kept: [...groups], truncated: false };
  const kept = [...groups].sort((a, b) => size(b) - size(a) || compareIds(a.id, b.id)).slice(0, STALL_GROUP_LIMIT);
  return { kept, truncated: true };
}

function compareIds(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}
