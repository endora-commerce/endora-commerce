import type { FastifyInstance } from 'fastify';
import {
  staffAnnouncementCreateBodySchema,
  staffAnnouncementIdParamsSchema,
  staffAnnouncementPublishBodySchema,
  staffAnnouncementUpdateBodySchema,
} from '@endora-commerce/contracts';
import type { StaffAnnouncementsRouteDeps } from './deps.js';

const API = '/api/v1/admin/staff-announcements';

/**
 * The management routes (contracts/admin-api.md §1, `staff_announcements:manage`):
 * form defaults, audience options, create, read, update and publish. Static
 * paths are declared before `/:id`. Filled further by Phase 10
 * (list, delete, withdraw).
 *
 * Registered through `ctx.routes`, so every route answers 503
 * `MODULE_DISABLED` while the module is off (Principle XVII).
 */
export async function registerStaffAnnouncementsManageRoutes(
  app: FastifyInstance,
  deps: StaffAnnouncementsRouteDeps,
): Promise<void> {
  const { requireAdmin, announcements } = deps;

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
    { preHandler: requireAdmin('staff_announcements:manage'), schema: { params: staffAnnouncementIdParamsSchema } },
    async (request) => announcements().get(staffAnnouncementIdParamsSchema.parse(request.params).id),
  );

  app.patch(
    `${API}/:id`,
    {
      preHandler: requireAdmin('staff_announcements:manage'),
      schema: { params: staffAnnouncementIdParamsSchema, body: staffAnnouncementUpdateBodySchema },
    },
    async (request) =>
      announcements().update(
        staffAnnouncementIdParamsSchema.parse(request.params).id,
        staffAnnouncementUpdateBodySchema.parse(request.body),
      ),
  );

  app.post(
    `${API}/:id/publish`,
    {
      preHandler: requireAdmin('staff_announcements:manage'),
      schema: { params: staffAnnouncementIdParamsSchema, body: staffAnnouncementPublishBodySchema },
    },
    async (request) =>
      announcements().publish(
        staffAnnouncementIdParamsSchema.parse(request.params).id,
        staffAnnouncementPublishBodySchema.parse(request.body),
      ),
  );
}
