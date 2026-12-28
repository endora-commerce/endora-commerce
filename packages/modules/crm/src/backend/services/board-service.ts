import { raw, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager, QBFilterQuery } from '@mikro-orm/postgresql';
import {
  type AdminUserReadPort,
  type OpportunityBoard,
  type OpportunityBoardCardField,
  type OpportunityBoardColumn,
  type OpportunityBoardQuery,
  type OpportunityCurrencyTotal,
  type OpportunityListQuery,
  type OpportunitySummary,
  type OrganizationDetailsPort,
  type Pagination,
} from '@endora-commerce/contracts';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { boardFieldFilterConditions } from '../domain/board-card-fields.js';
import { effectiveOpportunityValueSql } from '../domain/effective-value.js';
import { resolveOpportunityStatusName } from '../domain/opportunity-status-graph.js';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { actingAdminUserId } from './opportunity-assignment-service.js';
import type { WorkflowReadService } from './workflow-read-service.js';
import type { OpportunityStallMarks, StallMoment } from './opportunity-stall-marks.js';
import { calendarBounds } from '../domain/analytics-range.js';

export interface BoardServiceDeps {
  emFactory: () => EntityManager;
  workflowRead: WorkflowReadService;
  /**
   * The list, asked once per column for that status's first cards. The board
   * does not render an Opportunity itself: a card is the list's own summary, in
   * the list's own order, which is what lets the Admin UI continue a column
   * from the list endpoint.
   */
  listOpportunities: (
    query: OpportunityListQuery,
    card: readonly OpportunityBoardCardField[],
  ) => Promise<{ data: OpportunitySummary[]; pagination: Pagination }>;
  /**
   * The fields a card shows (User Story 19), read once per board: every column
   * is handed the same list, and the figures are filtered by it.
   */
  cardFields: () => Promise<OpportunityBoardCardField[]>;
  /**
   * "Carries every one of the tags named", as conditions — the tag service's
   * own answer, the one the list narrows by. They only ever narrow the scoped
   * statement below.
   */
  carryingEveryTag: (tagIds: readonly string[]) => FilterQuery<CrmOpportunity>[];
  /** Ports of other modules — lazy, resolved per call, never captured. */
  organizations: OrganizationDetailsPort;
  adminUsers: AdminUserReadPort;
  /**
   * `specs/224-crm-stalled-opportunities/` — the `stalled` / `overdue` filters, the stalled
   * condition each column counts by, and the reporting time zone the date filters count days in.
   * The same instance the list uses, evaluated at one moment for both statements.
   */
  stallMarks: Pick<OpportunityStallMarks, 'conditions' | 'moment' | 'stalledJoinSql'>;
}

const FALLBACK_LANGUAGE = 'en';


interface ColumnFigure {
  count: number;
  valueTotals: OpportunityCurrencyTotal[];
  stalledCount: number;
}

interface ColumnAggregateRow {
  status_code: string;
  currency: string;
  count: number | string;
  total: string;
  stalled: number | string;
}

/**
 * The board (`specs/143-crm-sales-opportunities/contracts/admin-api.md` §10):
 * one column per status of the workflow, in the workflow's order, with the
 * number of Opportunities in it, their value per currency and its first cards.
 *
 * **Two reads per answer, on purpose.** The cards of a column come from the
 * list (one call per status, `perColumn` cards each); the count and the totals
 * of *every* column come from one grouped statement, because a column's figures
 * are about all of its Opportunities and not about the cards on screen.
 *
 * **Tenant scope is the entity filter's, in both.** The list reads through the
 * scoped EntityManager. The grouped statement is a QueryBuilder over
 * `CrmOpportunity`, which the filter does not reach by itself — so
 * `applyFilters()` is called on it, and the predicate is the platform's, never
 * one written here. An Opportunity the caller cannot reach is in no column and
 * in no count.
 *
 * **The filters are stated twice** — in the list for the cards and here for the
 * figures — and the contract test holds the two to the same answers, the
 * assignee filter (`me` | `unassigned` | an administrator's id) and the tag
 * filter (repeated = every tag named) included. The field filters (§12c) are
 * the exception: one function states them for both.
 */
export class BoardService {
  constructor(private readonly deps: BoardServiceDeps) {}

  async get(query: OpportunityBoardQuery): Promise<OpportunityBoard> {
    const em = this.deps.emFactory();
    const { perColumn, ...filters } = query;
    const moment = await this.deps.stallMarks.moment();
    const [graph, shared, language, cardFields] = await Promise.all([
      this.deps.workflowRead.loadGraph(em),
      this.conditions(query, moment),
      this.viewerLanguage(),
      this.deps.cardFields(),
    ]);
    const conditions =
      shared === null
        ? null
        : [...shared, ...boardFieldFilterConditions(cardFields, query.fieldFilters, moment.timeZone)];
    // `null`: a filter no Opportunity can satisfy. The columns are still
    // answered — the list says "none" for each on its own.
    const figures =
      conditions === null ? new Map<string, ColumnFigure>() : await this.figures(em, conditions, moment, query.stalled);

    const columns: OpportunityBoardColumn[] = [];
    // One status after another: a board is a handful of columns, and asking for
    // all of them at once would take that many connections from the pool for
    // one request.
    for (const status of [...graph.statuses].sort(
      (a, b) => a.weight - b.weight || a.code.localeCompare(b.code),
    )) {
      const page = await this.deps.listOpportunities(
        { ...filters, statusCode: [status.code], limit: perColumn, cardValues: true },
        cardFields,
      );
      const figure = figures.get(status.code);
      columns.push({
        status: {
          code: status.code,
          name:
            status.name[language] ??
            resolveOpportunityStatusName(status, language.split('-')[0] ?? language),
          color: status.color,
          kind: status.kind,
        },
        count: figure?.count ?? 0,
        valueTotals: figure?.valueTotals ?? [],
        items: page.data,
        hasMore: page.pagination.hasMore,
        // FR-033 — for a column whose status can stall: how many of the matching ones have.
        ...(status.kind === 'open' && status.stallThresholdDays ? { stalledCount: figure?.stalledCount ?? 0 } : {}),
      });
    }
    return { columns, cardFields };
  }

  /**
   * The board's filters as conditions on `CrmOpportunity` — the ones the list
   * applies, in the same terms. `null` when a filter can match nothing:
   * "mine" with no administrator asking.
   */
  private async conditions(
    query: OpportunityBoardQuery,
    moment: StallMoment,
  ): Promise<FilterQuery<CrmOpportunity>[] | null> {
    const conditions: FilterQuery<CrmOpportunity>[] = [];
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
      const organizationIds = await this.deps.organizations.searchIdsByName(query.q);
      conditions.push({
        $or: [
          { title: { $ilike: like } },
          { number: { $ilike: like } },
          ...(organizationIds.length > 0 ? [{ organizationId: { $in: organizationIds } }] : []),
        ],
      });
    }
    if (query.tagId && query.tagId.length > 0) {
      conditions.push(...this.deps.carryingEveryTag(query.tagId));
    }
    if (query.organizationId) conditions.push({ organizationId: query.organizationId });
    if (query.assignedAdminUserId === 'unassigned') {
      conditions.push({ assignedAdminUserId: null });
    } else if (query.assignedAdminUserId === 'me') {
      const me = actingAdminUserId();
      if (me === null) return null;
      conditions.push({ assignedAdminUserId: me });
    } else if (query.assignedAdminUserId !== undefined) {
      conditions.push({ assignedAdminUserId: query.assignedAdminUserId });
    }
    if (query.salesChannelId) conditions.push({ salesChannelId: query.salesChannelId });
    // Days of the reporting time zone, as the list counts them (FR-035).
    const created = calendarBounds({ from: query.createdFrom, to: query.createdTo }, moment.timeZone);
    if (created.start) conditions.push({ createdAt: { $gte: created.start } });
    if (created.end) conditions.push({ createdAt: { $lt: created.end } });
    conditions.push(
      ...(await this.deps.stallMarks.conditions({ stalled: query.stalled, overdue: query.overdue }, moment)),
    );
    return conditions;
  }

  /**
   * Per status: how many Opportunities match, what they are worth per currency, and how many of
   * them are stalled (FR-033) — the last from the definition's own condition on each counted row,
   * at the moment the filters were evaluated, so it costs what the reader reaches. Under the
   * `stalled` filter the answer is already known — every counted row, or none — and the
   * condition is not evaluated a second time.
   */
  private async figures(
    em: EntityManager,
    conditions: FilterQuery<CrmOpportunity>[],
    moment: StallMoment,
    stalledFilter: boolean | undefined,
  ): Promise<Map<string, ColumnFigure>> {
    const qb = em
      .createQueryBuilder(CrmOpportunity, 'o')
      .select([
        'o.statusCode',
        'o.currency',
        raw('count(*)::int as "count"'),
        raw(`coalesce(sum(${effectiveOpportunityValueSql('o')}), 0)::numeric(16,2)::text as "total"`),
        raw(
          stalledFilter === undefined
            ? 'count(*) filter (where "stall"."stalled")::int as "stalled"'
            : stalledFilter
              ? 'count(*)::int as "stalled"'
              : '0 as "stalled"',
        ),
      ])
      // MikroORM 7's QueryBuilder overloads do not infer a conditional `$and`; the
      // condition is the entity's own filter query either way.
      .where((conditions.length > 0 ? { $and: conditions } : {}) as QBFilterQuery<CrmOpportunity, 'o'>)
      .groupBy(['o.statusCode', 'o.currency'])
      .orderBy({ statusCode: 'asc', currency: 'asc' });
    if (stalledFilter === undefined) {
      const stalled = this.deps.stallMarks.stalledJoinSql('o', moment);
      qb.leftJoinLateral(raw(stalled.sql, stalled.params), 'stall', { [raw('true')]: [] });
    }
    // The tenant predicate. A QueryBuilder does not take the entity filters on
    // its own; without this line the figures would be platform-wide.
    await qb.applyFilters();
    const rows = (await qb.execute('all', false)) as ColumnAggregateRow[];

    const figures = new Map<string, ColumnFigure>();
    for (const row of rows) {
      const figure = figures.get(row.status_code) ?? { count: 0, valueTotals: [], stalledCount: 0 };
      const count = Number(row.count);
      figure.count += count;
      figure.stalledCount += Number(row.stalled);
      // A currency whose Opportunities carry no value yet has nothing to total.
      if (Number(row.total) !== 0)
        figure.valueTotals.push({ currency: row.currency, total: row.total });
      figures.set(row.status_code, figure);
    }
    return figures;
  }

  /**
   * The language a column's name is resolved in — the acting administrator's
   * stored preference, as the list resolves a card's status name.
   */
  private async viewerLanguage(): Promise<string> {
    const actor = getTenantContext()?.actor;
    if (actor?.kind !== 'admin' || !actor.id) return FALLBACK_LANGUAGE;
    const admin = await this.deps.adminUsers.findById(actor.id);
    return admin?.preferredLanguage ?? FALLBACK_LANGUAGE;
  }
}
