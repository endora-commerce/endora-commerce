import type { FastifyInstance } from 'fastify';
import { staffAnnouncementIdParamsSchema, staffAnnouncementWithdrawBodySchema } from '@endora-commerce/contracts';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

const API = '/api/v1/admin/my-announcements';

/**
 * The recipient routes (contracts/admin-api.md §3): any signed-in
 * administrator, whatever their role holds (FR-005) — each answers only for
 * the caller's own recipient row. Open and acknowledge; My announcements is
 * filled by Phase 9.
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsInboxRoutes(
  app: FastifyInstance,
  deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  const { requireAdmin, inbox } = deps;
  // Both actions take an empty body, the shape the withdraw action shares.
  const emptyBody = staffAnnouncementWithdrawBodySchema;

  app.post(
    `${API}/:id/open`,
    { preHandler: requireAdmin(), schema: { params: staffAnnouncementIdParamsSchema, body: emptyBody } },
    async (request) => inbox().open(staffAnnouncementIdParamsSchema.parse(request.params).id),
  );

  app.post(
    `${API}/:id/acknowledge`,
    { preHandler: requireAdmin(), schema: { params: staffAnnouncementIdParamsSchema, body: emptyBody } },
    async (request) => inbox().acknowledge(staffAnnouncementIdParamsSchema.parse(request.params).id),
  );
}
