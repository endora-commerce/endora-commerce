import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  OpportunityAverageValueRow,
  OpportunityHandlingTime,
  OpportunityRepEffectivenessRow,
  OpportunityStalledNow,
  OpportunityStallOutcomes,
  OpportunityStallTrend,
  OpportunitySummary,
  OpportunityTimeInStatusRow,
  StallGroupBy,
} from '@endora-commerce/contracts';

/**
 * The reads of the analytics screen
 * (`specs/143-crm-sales-opportunities/contracts/admin-api.md` §12, and the three
 * stall figures of `specs/224-crm-stalled-opportunities/`), each gated
 * `crm:analytics`.
 *
 * A file of its own beside `api.ts`: the screen is the only caller, and it is
 * the only CRM screen that opens on this permission.
 */

const BASE = '/api/v1/admin/crm/analytics';

/** What every figure is computed over. Dates are `YYYY-MM-DD`, both included. */
export interface AnalyticsFilters {
  from: string;
  to: string;
  salesChannelId: string | null;
  assignedAdminUserId: string | null;
}

export type TopOpportunitiesBasis = 'created' | 'closed';

/** What *Stalled now* is narrowed by: it is now, so no range (`specs/224-crm-stalled-opportunities/`). */
export type StalledNowFilters = Pick<AnalyticsFilters, 'salesChannelId' | 'assignedAdminUserId'>;

function query(filters: AnalyticsFilters, extra: ReadonlyArray<readonly [string, string]> = []): string {
  const params = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.salesChannelId) params.set('salesChannelId', filters.salesChannelId);
  if (filters.assignedAdminUserId) params.set('assignedAdminUserId', filters.assignedAdminUserId);
  for (const [key, value] of extra) params.append(key, value);
  return params.toString();
}

/**
 * A figure, and the time zone the server counted its days and months in
 * (issues #474, #475) — `null` from a server older than the field.
 */
export interface AnalyticsAnswer<T> {
  data: T;
  timeZone: string | null;
}

async function read<T>(path: string): Promise<AnalyticsAnswer<T>> {
  const answer = await apiClient.get<{ data: T; timeZone?: string }>(path);
  return { data: answer.data, timeZone: answer.timeZone ?? null };
}

export const crmAnalyticsApi = {
  /** Creation to closing, over the Opportunities closed in the range. */
  handlingTime(filters: AnalyticsFilters): Promise<AnalyticsAnswer<OpportunityHandlingTime>> {
    return read(`${BASE}/handling-time?${query(filters)}`);
  },

  /** One row per status asked for — or per status of the workflow when none is. */
  timeInStatus(
    filters: AnalyticsFilters,
    statusCodes: readonly string[],
  ): Promise<AnalyticsAnswer<OpportunityTimeInStatusRow[]>> {
    return read(
      `${BASE}/time-in-status?${query(
        filters,
        statusCodes.map((code) => ['statusCode', code] as const),
      )}`,
    );
  },

  /** Won Opportunities per calendar month and assignee. */
  repEffectiveness(filters: AnalyticsFilters): Promise<AnalyticsAnswer<OpportunityRepEffectivenessRow[]>> {
    return read(`${BASE}/rep-effectiveness?${query(filters)}`);
  },

  /** The highest effective values, `limit` per currency, ordered by currency. */
  topOpportunities(
    filters: AnalyticsFilters,
    basis: TopOpportunitiesBasis,
    limit: number,
  ): Promise<AnalyticsAnswer<OpportunitySummary[]>> {
    return read(
      `${BASE}/top-opportunities?${query(filters, [
        ['basis', basis],
        ['limit', String(limit)],
      ])}`,
    );
  },

  /** Per currency, over the Opportunities created in the range. */
  averageValue(filters: AnalyticsFilters): Promise<AnalyticsAnswer<OpportunityAverageValueRow[]>> {
    return read(`${BASE}/average-value?${query(filters)}`);
  },

  /** `specs/224-crm-stalled-opportunities/` — the stalled and overdue Opportunities now, per group. */
  stalledNow(filters: StalledNowFilters, groupBy: StallGroupBy): Promise<AnalyticsAnswer<OpportunityStalledNow>> {
    const params = new URLSearchParams({ groupBy });
    if (filters.salesChannelId) params.set('salesChannelId', filters.salesChannelId);
    if (filters.assignedAdminUserId) params.set('assignedAdminUserId', filters.assignedAdminUserId);
    return read(`${BASE}/stalled-now?${params.toString()}`);
  },

  /** The stalls recorded in the range, per day or month. */
  stallTrend(filters: AnalyticsFilters): Promise<AnalyticsAnswer<OpportunityStallTrend>> {
    return read(`${BASE}/stall-trend?${query(filters)}`);
  },

  /** What became of the Opportunities that stalled in the range, per group. */
  stallOutcomes(filters: AnalyticsFilters, groupBy: StallGroupBy): Promise<AnalyticsAnswer<OpportunityStallOutcomes>> {
    return read(`${BASE}/stall-outcomes?${query(filters, [['groupBy', groupBy]])}`);
  },
};
