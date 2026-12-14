import type { FastifyInstance } from 'fastify';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

/**
 * The management routes (contracts/admin-api.md §1, `staff_announcements:manage`): list, form defaults, audience options, create, read, update, delete, publish and withdraw. Filled by Phases 5, 8 and 10.
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsManageRoutes(
  _app: FastifyInstance,
  _deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  // No route yet.
}
