import type { FastifyInstance } from 'fastify';
import {
  OpportunityAnalyticsQuerySchema,
  OpportunityStalledNowQuerySchema,
  OpportunityStallOutcomesQuerySchema,
  OpportunityStallTrendQuerySchema,
  OpportunityTimeInStatusQuerySchema,
  TopOpportunitiesQuerySchema,
} from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { AnalyticsService } from '../services/analytics-service.js';

export interface AnalyticsRoutesDeps {
  analyticsService: AnalyticsService;
  requireAdmin: RequireAdminFactory;
}

/**
 * Analytics (`specs/143-crm-sales-opportunities/contracts/admin-api.md` §12).
 *
 * Five reads, each gated `crm:analytics` — a code of its own, because how the
 * whole team is doing is not what everybody who works an Opportunity is shown.
 * Each takes a range of days and may be narrowed to a Sales Channel and to an
 * assignee; tenant scope is ambient, so a confined manager's figures are over
 * their Organizations. Each answers `{ data, timeZone }`: the figure and the
 * reporting time zone its days were counted in (issues #474, #475).
 *
 * `specs/224-crm-stalled-opportunities/` adds three stall figures under the same gate
 * (`contracts/admin-api.md` §4): *stalled now*, which takes no range, and the trend and the
 * outcomes of the stalls recorded in a range.
 */
export async function registerCrmAnalyticsRoutes(
  app: FastifyInstance,
  deps: AnalyticsRoutesDeps,
): Promise<void> {
  const { requireAdmin, analyticsService: analytics } = deps;

  app.get(
    '/api/v1/admin/crm/analytics/handling-time',
    { preHandler: requireAdmin('crm:analytics') },
    async (request) => await analytics.handlingTime(OpportunityAnalyticsQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/time-in-status',
    { preHandler: requireAdmin('crm:analytics') },
    async (request) => await analytics.timeInStatus(OpportunityTimeInStatusQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/rep-effectiveness',
    { preHandler: requireAdmin('crm:analytics') },
    async (request) => await analytics.repEffectiveness(OpportunityAnalyticsQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/top-opportunities',
    { preHandler: requireAdmin('crm:analytics') },
    async (request) => await analytics.topOpportunities(TopOpportunitiesQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/average-value',
    { preHandler: requireAdmin('crm:analytics') },
    async (request) => await analytics.averageValue(OpportunityAnalyticsQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/stalled-now',
    { preHandler: requireAdmin('crm:analytics'), config: { request: { query: OpportunityStalledNowQuerySchema } } },
    async (request) => await analytics.stalledNow(OpportunityStalledNowQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/stall-trend',
    { preHandler: requireAdmin('crm:analytics'), config: { request: { query: OpportunityStallTrendQuerySchema } } },
    async (request) => await analytics.stallTrend(OpportunityStallTrendQuerySchema.parse(request.query ?? {})),
  );

  app.get(
    '/api/v1/admin/crm/analytics/stall-outcomes',
    { preHandler: requireAdmin('crm:analytics'), config: { request: { query: OpportunityStallOutcomesQuerySchema } } },
    async (request) => await analytics.stallOutcomes(OpportunityStallOutcomesQuerySchema.parse(request.query ?? {})),
  );
}
