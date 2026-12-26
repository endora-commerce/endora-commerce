import type { FastifyInstance } from 'fastify';
import { createPriceBookSavedViewRequestSchema, updatePriceBookSavedViewRequestSchema } from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { PRICE_LIST_PERMISSIONS } from '../manifest.js';
import { savedViewActor } from './saved-view-actor.js';
import type { PriceBookListViewService } from './services/price-book-list-view-service.js';

export interface PriceBookViewRoutesDeps {
  listViewService: PriceBookListViewService;
  requireAdmin: RequireAdminFactory;
}

const VIEWS = '/api/v1/admin/price-books/list-views';

/**
 * The saved views of the price-book list (issue #408): feature 147's four
 * routes, every one `price_lists:read` — a view is the caller's own preset, so
 * reading price books is all it takes to keep one. The static `list-views`
 * segment outranks `price-books/:id` in Fastify's router. The actor comes from
 * the tenant context (`saved-view-actor.ts`).
 */
export async function registerPriceBookListViewRoutes(app: FastifyInstance, deps: PriceBookViewRoutesDeps): Promise<void> {
  const { listViewService, requireAdmin } = deps;
  const guard = requireAdmin(PRICE_LIST_PERMISSIONS.READ);

  app.get(VIEWS, { preHandler: guard }, async () => ({ data: await listViewService.listFor(savedViewActor()) }));

  app.post(VIEWS, { preHandler: guard, schema: { body: createPriceBookSavedViewRequestSchema } }, async (request, reply) => {
    const view = await listViewService.create(savedViewActor(), createPriceBookSavedViewRequestSchema.parse(request.body));
    reply.code(201);
    return { data: view };
  });

  app.patch<{ Params: { id: string } }>(
    `${VIEWS}/:id`,
    { preHandler: guard, schema: { body: updatePriceBookSavedViewRequestSchema } },
    async (request) => ({
      data: await listViewService.update(
        request.params.id,
        savedViewActor(),
        updatePriceBookSavedViewRequestSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { id: string } }>(`${VIEWS}/:id`, { preHandler: guard }, async (request) => {
    await listViewService.remove(request.params.id, savedViewActor());
    return { data: { deleted: request.params.id } };
  });
}
