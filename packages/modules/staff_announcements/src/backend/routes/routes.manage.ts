import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isUuidShape } from '@endora-commerce/contracts';
import { announcementNotFound } from '../commands/shared.js';
import {
  staffAnnouncementCreateBodySchema,
  staffAnnouncementDeleteQuerySchema,
  staffAnnouncementListQuerySchema,
  staffAnnouncementPublishBodySchema,
  staffAnnouncementUpdateBodySchema,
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

const API = '/api/v1/admin/staff-announcements';

/**
 * The management routes (contracts/admin-api.md §1, `staff_announcements:manage`):
 * the list, form defaults, audience options, create, read, update, delete,
 * publish and withdraw. Static paths are declared before `/:id`.
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsManageRoutes(
  app: FastifyInstance,
  deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  const { requireAdmin, announcements } = deps;

  // US6 AS-3 — the list with each announcement's progress.
  app.get(
    API,
    { preHandler: requireAdmin('staff_announcements:manage'), schema: { querystring: staffAnnouncementListQuerySchema } },
    async (request) => announcements().list(staffAnnouncementListQuerySchema.parse(request.query ?? {})),
  );

  // US4 AS-1 — the editor pre-fills the switch from the setting (FR-012).
  app.get(
    `${API}/form-defaults`,
    { preHandler: requireAdmin('staff_announcements:manage') },
    async () => announcements().formDefaults(),
  );

  app.get(
    `${API}/audience-options`,
    { preHandler: requireAdmin('staff_announcements:manage') },
    async () => announcements().audienceOptions(),
  );

  app.post(
    API,
    { preHandler: requireAdmin('staff_announcements:manage'), schema: { body: staffAnnouncementCreateBodySchema } },
    async (request, reply) => {
      const detail = await announcements().create(staffAnnouncementCreateBodySchema.parse(request.body ?? {}));
      reply.code(201);
      return detail;
    },
  );

  app.get(
    `${API}/:id`,
    { preHandler: requireAdmin('staff_announcements:manage'), schema: { params: rawIdParamsSchema } },
    async (request) => announcements().get(requireAnnouncementId(request.params)),
  );

  app.patch(
    `${API}/:id`,
    {
      preHandler: requireAdmin('staff_announcements:manage'),
      schema: { params: body: staffAnnouncementUpdateBodySchema },
    },
    async (request) =>
      announcements().update(
        requireAnnouncementId(request.params),
        staffAnnouncementUpdateBodySchema.parse(request.body),
      ),
  );

  app.post(
    `${API}/:id/publish`,
    {
      preHandler: requireAdmin('staff_announcements:manage'),
      schema: { params: body: staffAnnouncementPublishBodySchema },
    },
    async (request) =>
      announcements().publish(
        requireAnnouncementId(request.params),
        staffAnnouncementPublishBodySchema.parse(request.body),
      ),
  );

  // FR-018 — a draft only.
  app.delete(
    `${API}/:id`,
    {
      preHandler: requireAdmin('staff_announcements:manage'),
      schema: { params: querystring: staffAnnouncementDeleteQuerySchema },
    },
    async (request, reply) => {
      const id = requireAnnouncementId(request.params);
      const { expectedVersion } = staffAnnouncementDeleteQuerySchema.parse(request.query ?? {});
      await announcements().delete(id, expectedVersion);
      reply.code(204);
      return reply.send();
    },
  );

  // US6, FR-017 — vanishes for the recipients; the report stays, frozen.
  app.post(
    `${API}/:id/withdraw`,
    {
      preHandler: requireAdmin('staff_announcements:manage'),
      schema: { params: body: staffAnnouncementWithdrawBodySchema },
    },
    async (request) => announcements().withdraw(requireAnnouncementId(request.params)),
  );
}
