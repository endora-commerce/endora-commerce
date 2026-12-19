import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isUuidShape } from '@endora-commerce/contracts';
import { announcementNotFound } from '../commands/shared.js';
import {
  myStaffAnnouncementsListQuerySchema,
  staffAnnouncementWithdrawBodySchema,
} from '@endora-commerce/contracts';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

const rawIdParamsSchema = z.object({ id: z.string() }).strict();

function requireAnnouncementId(params: unknown): string {
  const { id } = rawIdParamsSchema.parse(params);
  if (!isUuidShape(id)) {
    throw announcementNotFound();
  }
  return id;
}

const API = '/api/v1/admin/my-announcements';

/**
 * The recipient routes (contracts/admin-api.md §3): any signed-in
 * administrator, whatever their role holds (FR-005) — each answers only for
 * the caller's own recipient row: My announcements, open and acknowledge.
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

  // US5 — My announcements, independent of the bell (FR-011).
  app.get(
    API,
    { preHandler: requireAdmin(), schema: { querystring: myStaffAnnouncementsListQuerySchema } },
    async (request) => inbox().listMine(myStaffAnnouncementsListQuerySchema.parse(request.query ?? {})),
  );

  app.post(
    `${API}/:id/open`,
    { preHandler: requireAdmin(), schema: { params: body: emptyBody } },
    async (request) => inbox().open(requireAnnouncementId(request.params)),
  );

  app.post(
    `${API}/:id/acknowledge`,
    { preHandler: requireAdmin(), schema: { params: body: emptyBody } },
    async (request) => inbox().acknowledge(requireAnnouncementId(request.params)),
  );
}
