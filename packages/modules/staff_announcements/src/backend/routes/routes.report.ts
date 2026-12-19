import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isUuidShape } from '@endora-commerce/contracts';
import { announcementNotFound } from '../commands/shared.js';
import { staffAnnouncementReportQuerySchema } from '@endora-commerce/contracts';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

const rawIdParamsSchema = z.object({ id: z.string() }).strict();

function requireAnnouncementId(params: unknown): string {
  const { id } = rawIdParamsSchema.parse(params);
  if (!isUuidShape(id)) {
    throw announcementNotFound();
  }
  return id;
}

/**
 * Who may read an announcement's read report — checked when it is viewed
 * (FR-015, A-10). Exported for the tests and mirrored by the admin layer; the
 * route's `preHandler` spells the same codes literally, because the estate's
 * checks read guards as source.
 */
export const REPORT_ACCESS_PERMISSIONS = ['staff_announcements:manage'] as const;

/**
 * The read report route (contracts/admin-api.md §2): its own `requireAdminAny`
 * gate, separable from management (research R-13), so a report-only code can
 * join the list without touching the management routes.
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsReportRoutes(
  app: FastifyInstance,
  deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  const { requireAdminAny, reports } = deps;

  app.get(
    '/api/v1/admin/staff-announcements/:id/report',
    {
      preHandler: requireAdminAny(['staff_announcements:manage']),
      schema: { params: querystring: staffAnnouncementReportQuerySchema },
    },
    async (request) => {
      const id = requireAnnouncementId(request.params);
      const { filter } = staffAnnouncementReportQuerySchema.parse(request.query ?? {});
      return reports().report(id, filter);
    },
  );
}
