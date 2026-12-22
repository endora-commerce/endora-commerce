import type { FastifyInstance } from 'fastify';
import {
  adminFilterLandingPageListQuerySchema,
  createFilterLandingPageRequestSchema,
  ERROR_CODES,
  filterableLandingAttributesQuerySchema,
  filterLandingPageValidateRequestSchema,
  isUuidShape,
  PAGE_BUILDER_CONTENT_MAX_BYTES,
  updateFilterLandingPageRequestSchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { LandingPageAdminService } from './services/landing-page-admin.service.js';

export interface FilterLandingPageAdminRoutesDeps {
  readonly service: LandingPageAdminService;
  readonly requireAdmin: RequireAdminFactory;
}

const BASE = '/api/v1/admin/filter-landing-pages';

/**
 * A save carries up to two Page Builder documents per language, each up to
 * `PAGE_BUILDER_CONTENT_MAX_BYTES`. The body limit admits both at their ceiling in four languages
 * plus room for the rest, so a document over its own ceiling is answered by the writer's refusal
 * naming the limit rather than by the HTTP layer's bare 413.
 */
const WRITE_BODY_LIMIT = 8 * PAGE_BUILDER_CONTENT_MAX_BYTES + 65_536;

/** A malformed id is a landing page that does not exist. */
function pageId(raw: string): string {
  if (!isUuidShape(raw)) throw new HttpError(404, ERROR_CODES.FILTER_LANDING_PAGE_NOT_FOUND, 'This landing page does not exist.', { id: raw });
  return raw;
}

/**
 * The admin routes of `specs/218-filter-landing-pages/contracts/admin-api.md` §2. Registered
 * through `ctx.routes`, so with the module off every one answers `503 MODULE_DISABLED`; each is
 * gated by a literal `requireAdmin` code as its `preHandler`, which runs before the body is read.
 * Every write is one Command. The static paths are declared before `/:id`.
 */
export async function registerFilterLandingPageAdminRoutes(app: FastifyInstance, deps: FilterLandingPageAdminRoutesDeps): Promise<void> {
  const { service, requireAdmin } = deps;

  app.get(`${BASE}`, { preHandler: requireAdmin('filter_landing_pages:read') }, async (request) => {
    return service.list(adminFilterLandingPageListQuerySchema.parse(request.query ?? {}));
  });

  app.get(`${BASE}/filterable-attributes`, { preHandler: requireAdmin('filter_landing_pages:read') }, async (request) => {
    const query = filterableLandingAttributesQuerySchema.parse(request.query ?? {});
    return { data: await service.filterableAttributes(query.language) };
  });

  // A read: the editor's live check writes nothing, so it needs only the read permission.
  app.post(`${BASE}/validate`, { preHandler: requireAdmin('filter_landing_pages:read'), bodyLimit: WRITE_BODY_LIMIT }, async (request) => {
    return { data: await service.validate(filterLandingPageValidateRequestSchema.parse(request.body ?? {})) };
  });

  app.get<{ Params: { id: string } }>(`${BASE}/:id`, { preHandler: requireAdmin('filter_landing_pages:read') }, async (request) => {
    return { data: await service.get(pageId(request.params.id)) };
  });

  app.post(`${BASE}`, { preHandler: requireAdmin('filter_landing_pages:write'), bodyLimit: WRITE_BODY_LIMIT }, async (request, reply) => {
    const data = await service.create(createFilterLandingPageRequestSchema.parse(request.body ?? {}));
    reply.status(201);
    return { data };
  });

  app.put<{ Params: { id: string } }>(`${BASE}/:id`, { preHandler: requireAdmin('filter_landing_pages:write'), bodyLimit: WRITE_BODY_LIMIT }, async (request) => {
    const id = pageId(request.params.id);
    return { data: await service.update(id, updateFilterLandingPageRequestSchema.parse(request.body ?? {})) };
  });

  app.delete<{ Params: { id: string } }>(`${BASE}/:id`, { preHandler: requireAdmin('filter_landing_pages:write') }, async (request, reply) => {
    await service.delete(pageId(request.params.id));
    reply.status(204);
    return reply.send();
  });
}
