import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError, type z } from 'zod';
import {
  ERROR_CODES,
  isUuidShape,
  urlRedirectBulkBodySchema,
  urlRedirectBulkValidateBodySchema,
  urlRedirectCheckUrlBodySchema,
  urlRedirectCreateBodySchema,
  urlRedirectListQuerySchema,
  urlRedirectNotFoundQuerySchema,
  urlRedirectOperationListQuerySchema,
  urlRedirectUpdateBodySchema,
  urlRedirectValidateBodySchema,
  type AdminViewerContext,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { BulkDeletionService } from './services/bulk-deletion.service.js';
import { refusalError } from './services/issues.js';
import type { RuleService } from './services/rule.service.js';
import type { RuleImportService } from './services/rule-import.js';
import type { NotFoundLogService } from './services/not-found-log.js';

export interface UrlRedirectAdminRoutesDeps {
  readonly rules: RuleService;
  readonly imports: Pick<RuleImportService, 'listImports' | 'revert'>;
  readonly deletions: Pick<BulkDeletionService, 'list' | 'undo'>;
  readonly notFound: NotFoundLogService;
  readonly requireAdmin: RequireAdminFactory;
  readonly resolveAdminContext: (request: FastifyRequest) => { adminUserId: string };
}

const BASE = '/api/v1/admin/url-redirects';

/**
 * Parses a body. A shape refusal that names one of this module's codes (a 410 with a target, a
 * kept remainder on a non-prefix rule, a query condition on a non-exact rule) answers that code
 * with `422`, as `contracts/admin-api.md` §5 lists it; any other shape error is the platform's
 * `400 VALIDATION_FAILED`.
 */
function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  try {
    return schema.parse(body ?? {});
  } catch (error) {
    if (error instanceof ZodError) {
      const coded = error.issues.find(
        (issue) => issue.code === 'custom' && typeof (issue as { params?: { code?: unknown } }).params?.code === 'string',
      ) as { params: { code: string }; path: PropertyKey[] } | undefined;
      if (coded !== undefined && error.issues.every((issue) => issue.code === 'custom')) {
        throw refusalError({ code: coded.params.code, details: { path: coded.path.map(String).join('.') } });
      }
    }
    throw error;
  }
}

function importId(raw: string): string {
  if (!isUuidShape(raw)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This import does not exist.', { importId: raw });
  return raw;
}

function notFoundEntryId(raw: string): string {
  if (!isUuidShape(raw)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This not-found entry does not exist.', { notFoundEntryId: raw });
  return raw;
}

function operationId(raw: string): string {
  if (!isUuidShape(raw)) throw refusalError({ code: 'URL_REDIRECT_OPERATION_NOT_FOUND', details: { operationId: raw } });
  return raw;
}

function ruleId(raw: string): string {
  if (!isUuidShape(raw)) throw refusalError({ code: 'URL_REDIRECT_RULE_NOT_FOUND', details: { ruleId: raw } });
  return raw;
}

/**
 * The rule routes of `specs/213-url-redirects/contracts/admin-api.md` §1. Registered through
 * `ctx.routes`, so with the module absent every one answers `503 MODULE_DISABLED`; each is gated
 * by a literal `requireAdmin` code as its `preHandler`, which runs before the body is read — a
 * caller without the permission learns nothing about what it sent. Every write is one Command.
 */
export async function registerUrlRedirectAdminRoutes(app: FastifyInstance, deps: UrlRedirectAdminRoutesDeps): Promise<void> {
  const { rules, imports, deletions, notFound, requireAdmin, resolveAdminContext } = deps;
  const viewer = (request: FastifyRequest): AdminViewerContext => ({ adminUserId: resolveAdminContext(request).adminUserId });

  app.get(`${BASE}/rules`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    const query = urlRedirectListQuerySchema.parse(request.query ?? {});
    return rules.list(query, viewer(request));
  });

  app.get<{ Params: { id: string } }>(`${BASE}/rules/:id`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    return { data: await rules.get(ruleId(request.params.id), viewer(request)) };
  });

  app.post(`${BASE}/rules`, { preHandler: requireAdmin('url_redirects:write') }, async (request, reply) => {
    const body = parseBody(urlRedirectCreateBodySchema, request.body);
    const data = await rules.create(body, viewer(request));
    reply.status(201);
    return { data };
  });

  app.patch<{ Params: { id: string } }>(`${BASE}/rules/:id`, { preHandler: requireAdmin('url_redirects:write') }, async (request) => {
    const id = ruleId(request.params.id);
    const body = parseBody(urlRedirectUpdateBodySchema, request.body);
    return { data: await rules.update(id, body, viewer(request)) };
  });

  app.delete<{ Params: { id: string } }>(`${BASE}/rules/:id`, { preHandler: requireAdmin('url_redirects:write') }, async (request, reply) => {
    await rules.delete(ruleId(request.params.id));
    reply.status(204);
    return reply.send();
  });

  app.post(`${BASE}/rules/bulk`, { preHandler: requireAdmin('url_redirects:write') }, async (request) => {
    const body = parseBody(urlRedirectBulkBodySchema, request.body);
    return { data: await rules.bulk(body) };
  });

  // A read for the confirmation of a disable or a delete: what would be left behind (T140).
  app.post(`${BASE}/rules/bulk/validate`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    const body = parseBody(urlRedirectBulkValidateBodySchema, request.body);
    return { data: await rules.validateBulk(body) };
  });

  // A read: the form's live check writes nothing, so it needs only the read permission.
  app.post(`${BASE}/rules/validate`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    const body = parseBody(urlRedirectValidateBodySchema, request.body);
    return { data: await rules.validate(body) };
  });

  // The entity types a rule's target may name, so the form lists what is registered now (T157).
  app.get(`${BASE}/target-entity-types`, { preHandler: requireAdmin('url_redirects:read') }, async () => {
    return { data: rules.targetEntityTypes() };
  });

  app.post(`${BASE}/rules/check-url`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    const body = parseBody(urlRedirectCheckUrlBodySchema, request.body);
    return { data: await rules.checkUrl(body, viewer(request)) };
  });

  // Imports (`contracts/admin-api.md` §2): the applied imports, newest first, and their undo.
  app.get(`${BASE}/imports`, { preHandler: requireAdmin('url_redirects:read') }, async () => {
    return { data: await imports.listImports() };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/imports/:id/revert`, { preHandler: requireAdmin('url_redirects:write') }, async (request) => {
    return { data: await imports.revert(importId(request.params.id)) };
  });

  // Bulk deletions (`contracts/admin-api.md` §2a, owner ruling OD-1): those still undoable, newest
  // first, and their undo. A malformed id is an operation that does not exist.
  app.get(`${BASE}/operations`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    return deletions.list(urlRedirectOperationListQuerySchema.parse(request.query ?? {}));
  });

  app.post<{ Params: { id: string } }>(`${BASE}/operations/:id/undo`, { preHandler: requireAdmin('url_redirects:write') }, async (request) => {
    return { data: await deletions.undo(operationId(request.params.id)) };
  });

  // The not-found log (`contracts/admin-api.md` §3): a channel's paths, and the dismissal. A rule is
  // made from an entry through `POST /rules` with `notFoundEntryId`.
  app.get(`${BASE}/not-found`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    return notFound.list(urlRedirectNotFoundQuerySchema.parse(request.query ?? {}));
  });

  app.post<{ Params: { id: string } }>(`${BASE}/not-found/:id/dismiss`, { preHandler: requireAdmin('url_redirects:write') }, async (request) => {
    return { data: await notFound.dismiss(notFoundEntryId(request.params.id)) };
  });
}
