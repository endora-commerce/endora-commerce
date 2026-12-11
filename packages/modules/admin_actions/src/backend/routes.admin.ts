import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  GetAdminActionsQuerySchema,
  GetAdminActionsResponseSchema,
  type GetAdminActionsResponse,
} from '@endora-commerce/contracts';
import type { AdminActionsService } from './services/admin-actions-service.js';
import { isEnabledTranslationLanguage, type RequireAdminFactory } from '@endora-commerce/platform/kernel';

export interface AdminActionsRouteDeps {
  adminActionsService: AdminActionsService;
  requireAdmin: RequireAdminFactory;
  resolveAdminContext: (req: FastifyRequest) => { adminUserId: string };
}

/**
 * GET /api/v1/admin/admin-actions?language=…
 *
 * Returns the operator-visible action list for the requested language
 * — already filtered by enabled-module + permission, already resolved
 * to localized labels, already sorted by `(weight, label)`.
 *
 * The language is any **enabled** translation language (spec 206), by the
 * bundle route's rule: one that is not enabled is the standard 400
 * `VALIDATION_FAILED`, as an unsupported one always was. The set is read per
 * request: it moves when an operator activates a language.
 */
const QuerySchema = GetAdminActionsQuerySchema.extend({
  language: GetAdminActionsQuerySchema.shape.language.refine(isEnabledTranslationLanguage, {
    message: 'language is not an enabled translation language',
  }),
});

export async function registerAdminActionsRoutes(
  app: FastifyInstance,
  deps: AdminActionsRouteDeps,
): Promise<void> {
  app.get(
    '/api/v1/admin/admin-actions',
    {
      preHandler: deps.requireAdmin(),
      schema: { querystring: QuerySchema },
    },
    async (request, reply): Promise<{ data: GetAdminActionsResponse }> => {
      const { language } = QuerySchema.parse(request.query);
      const ctx = deps.resolveAdminContext(request);
      const result = await deps.adminActionsService.listVisibleForOperator({
        language,
        adminUserId: ctx.adminUserId,
      });
      const payload: GetAdminActionsResponse = {
        data: result.actions,
        meta: {
          language,
          total: result.actions.length,
          registryVersion: result.registryVersion,
        },
      };
      reply.header('Cache-Control', 'private, max-age=0, must-revalidate');
      return { data: GetAdminActionsResponseSchema.parse(payload) };
    },
  );
}
