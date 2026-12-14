import type { FastifyInstance } from 'fastify';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

/**
 * The read report route (contracts/admin-api.md §2, the separable `requireAdminAny` gate of research R-13). Filled by Phase 7.
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsReportRoutes(
  _app: FastifyInstance,
  _deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  // No route yet.
}
