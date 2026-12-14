import type { FastifyInstance } from 'fastify';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

/**
 * The recipient routes (contracts/admin-api.md §3, any signed-in administrator, FR-005): My announcements, open and acknowledge. Filled by Phases 6 and 9.
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsInboxRoutes(
  _app: FastifyInstance,
  _deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  // No route yet.
}
