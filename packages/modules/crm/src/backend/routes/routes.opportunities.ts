import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  AdminCreateOpportunityBodySchema,
  AdminUpdateOpportunityBodySchema,
  ERROR_CODES,
  ExtensionsQuerySchema,
  isCustomFieldFilterUnavailableFailure,
  OpportunityListQuerySchema,
  type OpportunityDetail,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory, SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import type { OpportunityService } from '../services/opportunity-service.js';

/** The host table side-table loaders serve an Opportunity's admin reads under. */
const OPPORTUNITY_HOST_TABLE = 'crm_opportunities';

export interface OpportunityRoutesDeps {
  opportunityService: OpportunityService;
  requireAdmin: RequireAdminFactory;
  /**
   * `specs/193-admin-form-extensions/` D-300.1 — the platform's admin-read
   * attachment, for `?extensions=` on the detail: the requested modules'
   * `adminReads` side-table values. Absent, the detail is served as it always
   * was, with an empty `extensions` when one was asked for.
   */
  schemaExtensionReads?: Pick<SchemaExtensionReads, 'attach'>;
  /** The scoped EntityManager the attachment reads on. Required with `schemaExtensionReads`. */
  emFactory?: () => EntityManager;
}

/** The module ids `?extensions=` names, in order, or none. */
function requestedExtensions(raw: string | undefined): string[] {
  return raw === undefined ? [] : raw.split(',');
}

/**
 * The version a client last read, from `If-Match: "<version>"`; `null` when it
 * sent none, or `*`. A header that is there and cannot be read is 400: taking
 * it for "no precondition" would turn a guarded write into an unguarded one.
 */
function parseIfMatch(request: FastifyRequest): number | null {
  const header = request.headers['if-match'];
  if (header === undefined) return null;
  const value = typeof header === 'string' ? header.trim() : '';
  if (value === '*') return null;
  const match = /^(?:"(\d{1,9})"|(\d{1,9}))$/.exec(value);
  if (!match) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      'If-Match must carry the version last read, as in the ETag: "3".',
    );
  }
  return Number(match[1] ?? match[2]);
}

function setEtag(reply: FastifyReply, version: number): void {
  reply.header('etag', `"${version}"`);
}

/**
 * Opportunities (`specs/143-crm-sales-opportunities/contracts/admin-api.md` §1).
 *
 * Reading is `crm:read`, creating and editing `crm:write`, and deleting
 * `crm:configure` — removing a record with its history is not a step of daily
 * work. Tenant scope is ambient: an Opportunity of an Organization the caller
 * may not see answers 404 `CRM_OPPORTUNITY_NOT_FOUND`, the same as a missing
 * one.
 */
export async function registerCrmOpportunityRoutes(
  app: FastifyInstance,
  deps: OpportunityRoutesDeps,
): Promise<void> {
  const { requireAdmin, opportunityService: opportunities } = deps;

  /**
   * D-300.1 — the requested modules' admin-read values on a detail this route
   * already authorised (the scoped read answered it). Without the parameter
   * the detail is returned as it is, byte for byte; with it, it carries
   * `extensions`, holding only the modules that serve the Opportunity in admin
   * reads and are present.
   */
  const withExtensions = async (detail: OpportunityDetail, requested: readonly string[]): Promise<OpportunityDetail> => {
    if (requested.length === 0) return detail;
    const attributes =
      deps.schemaExtensionReads === undefined || deps.emFactory === undefined
        ? new Map<string, Record<string, Record<string, unknown> | null>>()
        : await deps.schemaExtensionReads.attach(deps.emFactory(), OPPORTUNITY_HOST_TABLE, [detail], requested);
    return { ...detail, extensions: (attributes.get(detail.id) ?? {}) as NonNullable<OpportunityDetail['extensions']> };
  };

  app.get('/api/v1/admin/crm/opportunities', { preHandler: requireAdmin('crm:read') }, async (request) =>
    opportunities.list(OpportunityListQuerySchema.parse(request.query ?? {})).catch((error: unknown) => {
      // A custom field the list does not offer is the caller's mistake: 400,
      // naming it. Everything else is rethrown untouched.
      if (isCustomFieldFilterUnavailableFailure(error)) {
        throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_FILTER_UNAVAILABLE, error.message, {
          key: error.keys[0] ?? '',
          keys: [...error.keys],
        });
      }
      throw error;
    }),
  );

  // `specs/157-custom-fields-list-filters/` — the custom fields the list offers as filters.
  app.get('/api/v1/admin/crm/opportunities/custom-field-filters', { preHandler: requireAdmin('crm:read') }, async () => ({
    data: await opportunities.customFieldFilterFields(),
  }));

  app.post(
    '/api/v1/admin/crm/opportunities',
    { preHandler: requireAdmin('crm:write'), schema: { body: AdminCreateOpportunityBodySchema } },
    async (request, reply) => {
      // The Command `opportunityCommandPort.create` runs too (186 US9); the
      // response is read after its commit. `specs/193-admin-form-extensions/`
      // FR-013 — `extensions` is the slot fields' values, handed to the
      // Command's hooks unchanged.
      const { extensions, ...body } = AdminCreateOpportunityBodySchema.parse(request.body);
      const id = await opportunities.create(body, extensions === undefined ? {} : { extensions });
      const created = await opportunities.get(id);
      setEtag(reply, created.version);
      reply.code(201);
      return { data: created };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/crm/opportunities/:id',
    { preHandler: requireAdmin('crm:read') },
    async (request, reply) => {
      const { extensions } = ExtensionsQuerySchema.parse(request.query ?? {});
      const opportunity = await opportunities.get(request.params.id);
      setEtag(reply, opportunity.version);
      return { data: await withExtensions(opportunity, requestedExtensions(extensions)) };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/crm/opportunities/:id',
    { preHandler: requireAdmin('crm:write'), schema: { body: AdminUpdateOpportunityBodySchema } },
    async (request, reply) => {
      // `specs/193-admin-form-extensions/` `field-slots.md` §4 — the answer
      // carries the named modules' values, as the detail read does, so an
      // inline slot save shows what it saved. Parsed first: a malformed list
      // is refused before anything is written.
      const { extensions: requested } = ExtensionsQuerySchema.parse(request.query ?? {});
      // FR-013 — as the create: `extensions` goes to `crm.opportunity.update`'s hooks.
      const { extensions, ...patch } = AdminUpdateOpportunityBodySchema.parse(request.body);
      await opportunities.update(
        request.params.id,
        patch,
        parseIfMatch(request),
        extensions === undefined ? {} : { extensions },
      );
      const updated = await opportunities.get(request.params.id);
      setEtag(reply, updated.version);
      return { data: await withExtensions(updated, requestedExtensions(requested)) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/crm/opportunities/:id',
    { preHandler: requireAdmin('crm:configure') },
    async (request, reply) => {
      await opportunities.delete(request.params.id);
      return reply.code(204).send();
    },
  );
}
