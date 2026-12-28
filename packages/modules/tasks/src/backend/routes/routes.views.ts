import type { FastifyInstance } from 'fastify';
import { createTaskSavedViewRequestSchema, updateTaskSavedViewRequestSchema } from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { savedViewActor } from '../saved-view-actor.js';
import type { TaskListViewService } from '../services/saved-view-service.js';

export interface TaskViewRoutesDeps {
  /** The Tasks screen's views. */
  listViewService: TaskListViewService;
  /** *My Tasks*' own (issue #502). */
  mineViewService: TaskListViewService;
  requireAdmin: RequireAdminFactory;
}

const VIEWS = '/api/v1/admin/tasks/list-views';
const MINE_VIEWS = '/api/v1/admin/tasks/mine/list-views';

/**
 * The saved views of the Tasks list and board, and those of *My Tasks*
 * (`specs/165-task-management/contracts/admin-api.md` §5, research R-13):
 * feature 147's four routes, every one `tasks:read` — a view is the caller's
 * own preset, so reading Tasks is all it takes to keep one. The static
 * `list-views` segment outranks `tasks/:id` in Fastify's router. The actor
 * comes from the tenant context (`saved-view-actor.ts`).
 *
 * Two addresses rather than a parameter: each is answered by its screen's
 * service, so a view of the other screen is 404 on it whatever the client says.
 */
export async function registerTaskViewRoutes(app: FastifyInstance, deps: TaskViewRoutesDeps): Promise<void> {
  registerScreen(app, VIEWS, deps.listViewService, deps.requireAdmin);
  registerScreen(app, MINE_VIEWS, deps.mineViewService, deps.requireAdmin);
}

function registerScreen(
  app: FastifyInstance,
  url: string,
  views: TaskListViewService,
  requireAdmin: RequireAdminFactory,
): void {
  const guard = requireAdmin('tasks:read');

  app.get(url, { preHandler: guard }, async () => ({ data: await views.listFor(savedViewActor()) }));

  app.post(
    url,
    { preHandler: guard, schema: { body: createTaskSavedViewRequestSchema } },
    async (request, reply) => {
      const view = await views.create(
        savedViewActor(),
        createTaskSavedViewRequestSchema.parse(request.body),
      );
      reply.code(201);
      return { data: view };
    },
  );

  app.patch<{ Params: { id: string } }>(
    `${url}/:id`,
    { preHandler: guard, schema: { body: updateTaskSavedViewRequestSchema } },
    async (request) => ({
      data: await views.update(
        request.params.id,
        savedViewActor(),
        updateTaskSavedViewRequestSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { id: string } }>(`${url}/:id`, { preHandler: guard }, async (request) => {
    await views.remove(request.params.id, savedViewActor());
    return { data: { deleted: request.params.id } };
  });
}
