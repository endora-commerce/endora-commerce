import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  adminApproveQuoteRequestSchema,
  adminCompleteQuoteLineVariantSchema,
  adminAssignQuoteRequestSchema,
  adminCancelQuoteRequestSchema,
  adminChangeQuoteRequestPartiesSchema,
  adminCreateQuoteRequestSchema,
  adminPatchQuoteRequestSchema,
  adminPrepareCustomerBasketResponseSchema,
  adminQuoteRequestBranchSearchQuerySchema,
  adminQuoteRequestBranchSearchResponseSchema,
  adminQuoteRequestPartyCandidatesQuerySchema,
  adminQuoteRequestPartyCandidatesResponseSchema,
  adminQuoteRequestCreateDefaultsSchema,
  adminQuoteRequestDerivationDraftSchema,
  adminQuoteRequestListQuerySchema,
  adminShareQuoteRequestSchema,
  adminSetBaseQuoteChoiceSchema,
  createQuoteRequestSavedViewRequestSchema,
  customFieldFiltersQueryParamSchema,
  ERROR_CODES,
  isCustomFieldFilterUnavailableFailure,
  quoteAccessorySuggestionsRequestSchema,
  quoteAccessorySuggestionsSchema,
  quoteLineCatalogRequestSchema,
  quoteLineCatalogSchema,
  reassignmentResultSchema,
  recordSelectionAssignRequestSchema,
  updateQuoteRequestSavedViewRequestSchema,
  type AdminQuoteRequestListPagination,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { savedViewActor } from './saved-view-actor.js';
import { QUOTE_REQUEST_ADMIN_BODY_LIMIT, quoteRequestBodyTooLarge } from './request-body-limits.js';
import { RfqAdminService, type AdminContext } from './services/rfq-admin-service.js';
import type { LineCatalog } from './services/line-catalog.js';
import type { AccessorySuggestions } from './services/accessory-suggestions.js';
import type { QuoteRequestListViewService } from './services/quote-request-list-view-service.js';
import type { QuoteBulkAssignService } from './services/quote-bulk-assign-service.js';
import {
  getResolvedChannel,
  type RequireAdminAnyFactory,
  type RequireAdminFactory,
} from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';

export interface AdminContextResolver {
  (request: FastifyRequest): Promise<AdminContext>;
}

export interface QuoteRequestsAdminDeps {
  adminService: RfqAdminService;
  requireAdmin: RequireAdminFactory;
  /** Issue #3238 — the reads' gate: `rfqs:read` or `rfqs:handle`. */
  requireAdminAny: RequireAdminAnyFactory;
  resolveAdminContext: AdminContextResolver;
  /** `specs/147-saved-views/` (US3) — the Quote Request list's saved views. */
  listViewService: QuoteRequestListViewService;
  /** A status's name in a language, in this module's wording (issue #455). */
  statusName: (status: string, language: TranslationLanguage) => Promise<string>;
  /** `specs/208-quote-line-editing/` (R-7) — the line catalogue both line-catalog routes answer from. */
  lineCatalog: LineCatalog;
  /** `specs/208-quote-line-editing/` (R-10) — the accessory suggestions route's read. */
  accessorySuggestions: AccessorySuggestions;
  /** `specs/228-bulk-owner-reassignment/` — the selection action on quotes. */
  bulkAssign: Pick<QuoteBulkAssignService, 'assign'>;
}

/** The list's one query member with a schema: the custom-field filters (feature 157). */
const customFieldFiltersQuerySchema = z.object({ customFieldFilters: customFieldFiltersQueryParamSchema });

function parseIfMatch(request: FastifyRequest): number | null {
  const header = request.headers['if-match'];
  if (!header || typeof header !== 'string') return null;
  const trimmed = header.replace(/^"|"$/g, '');
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}

function setEtag(reply: FastifyReply, version: number): void {
  reply.header('etag', `"${version}"`);
}

export async function registerQuoteRequestsAdminRoutes(
  app: FastifyInstance,
  deps: QuoteRequestsAdminDeps,
): Promise<void> {
  const { adminService, requireAdmin, requireAdminAny, resolveAdminContext, listViewService, statusName, lineCatalog, accessorySuggestions, bulkAssign } = deps;
  /** Every write, and the three `GET`s that serve only the create screen. */
  const guard = requireAdmin('rfqs:handle');
  /**
   * Issue #3238 — every other `GET` here writes nothing and hands out nothing usable without a
   * session, so a read-only role holding `rfqs:read` is answered as a handler is. The writes
   * below stay on {@link guard}.
   */
  const read = requireAdminAny(['rfqs:read', 'rfqs:handle']);

  // `specs/157-custom-fields-list-filters/` — the custom fields the list offers as filters.
  app.get('/api/v1/admin/quote-requests/custom-field-filters', { preHandler: read }, async () => ({
    data: await adminService.customFieldFilterFields(),
  }));

  app.get('/api/v1/admin/quote-requests', { preHandler: read }, async (request) => {
    const ctx = await resolveAdminContext(request);
    const rawQuery = (request.query ?? {}) as Record<string, unknown>;
    // The list has no route-level query schema, so the custom-field filters are
    // read here: a repeated parameter arrives as an array and is refused rather
    // than one of its copies silently applied.
    const rawFilters = rawQuery['customFieldFilters'];
    if (rawFilters !== undefined && typeof rawFilters !== 'string') {
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'customFieldFilters must be given once.');
    }
    // Parsed under its own name, so a refusal is located at
    // `customFieldFilters.<key>.<operator>` as on the Orders list.
    const { customFieldFilters } = customFieldFiltersQuerySchema.parse({ customFieldFilters: rawFilters });
    // Issue #317 — the page, the sort and every other filter, applied by the server.
    const query = adminQuoteRequestListQuerySchema.parse(rawQuery);

    const { rows, total } = await adminService.listAll(ctx, {
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.assignmentScope ? { scope: query.assignmentScope } : {}),
      ...(customFieldFilters ? { customFieldFilters } : {}),
      ...(query.q ? { q: query.q } : {}),
      ...(query.sharing ? { sharing: query.sharing } : {}),
      ...(query.payerOrganizationId ? { payerOrganizationId: query.payerOrganizationId } : {}),
      ...(query.customerAccountId ? { customerAccountId: query.customerAccountId } : {}),
      ...(query.currency ? { currency: query.currency } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.convertedOrderId ? { convertedOrderId: query.convertedOrderId } : {}),
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
    }).catch((error: unknown) => {
      if (isCustomFieldFilterUnavailableFailure(error)) {
        throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_FILTER_UNAVAILABLE, error.message, {
          key: error.keys[0] ?? '',
          keys: [...error.keys],
        });
      }
      throw error;
    });
    // Each row's status by its name in the response language, beside the code
    // (issue #455) — what another module's link picker shows. Six statuses at
    // most, so each is named once.
    const language = await request.responseLanguage();
    const names = new Map<string, Promise<string>>();
    const nameOf = (status: string): Promise<string> => {
      let name = names.get(status);
      if (!name) names.set(status, (name = statusName(status, language)));
      return name;
    };
    return {
      data: await Promise.all(rows.map(async (row) => ({ ...row, statusName: await nameOf(row.status) }))),
      // True for this response (issue #317): the page read, its size and the
      // matches. `limit` and `hasMore` keep the envelope's earlier members; the
      // list has no cursor, so the next page is asked for by `page`.
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        limit: query.pageSize,
        hasMore: query.page * query.pageSize < total,
        nextCursor: null,
      } satisfies AdminQuoteRequestListPagination,
    };
  });

  // `specs/192-quote-request-draft-share/` (contracts/admin-api.md §2) — what
  // the create screen pre-fills. Declared before `/:id`, so the segment is
  // never read as an id; `rfqs:handle`, not `settings:read` (research R-12). It serves the create
  // screen alone, whose only purpose is a write, so a read-only role is not answered (issue #3238).
  app.get('/api/v1/admin/quote-requests/create-defaults', { preHandler: guard }, async () => ({
    data: adminQuoteRequestCreateDefaultsSchema.parse(await adminService.createDefaults()),
  }));

  // `specs/199-quote-request-parties/` T021 (contracts/admin-api.md §2, §2a) — the payer
  // candidates and contacts of a branch, and the branch search of the create screen. Declared
  // before `/:id`, so neither segment is read as an id. Both serve the create screen and stay on
  // `rfqs:handle` (issue #3238).
  app.get('/api/v1/admin/quote-requests/party-candidates', { preHandler: guard }, async (request) => {
    const ctx = await resolveAdminContext(request);
    const query = adminQuoteRequestPartyCandidatesQuerySchema.parse(request.query ?? {});
    return { data: adminQuoteRequestPartyCandidatesResponseSchema.parse(await adminService.partyCandidates(ctx, query)) };
  });

  app.get('/api/v1/admin/quote-requests/branch-search', { preHandler: guard }, async (request) => {
    const ctx = await resolveAdminContext(request);
    const query = adminQuoteRequestBranchSearchQuerySchema.parse(request.query ?? {});
    return { data: adminQuoteRequestBranchSearchResponseSchema.parse(await adminService.branchSearch(ctx, query)) };
  });

  // `specs/208-quote-line-editing/` T042 (R-7; contracts/quote-line-api.md §3; S2, S10) — the
  // identification data of lines not saved yet (the create screen, *Modify*). Ids straight from a
  // body would be an enumeration oracle, so `catalog:read` is required beside `rfqs:handle`. The
  // guards are a `preHandler` array and the body is parsed in the handler, so an invalid body
  // without the permission answers 403, never 400. The operator is the requesting administrator
  // (the resolver answers 401 without one); there is no system path. Lines the administrator may
  // not see answer the neutral entry. Declared before `/:id`, so the segment is never read as an id.
  app.post(
    '/api/v1/admin/quote-requests/line-catalog',
    { preHandler: [guard, requireAdmin('catalog:read')] },
    async (request) => {
      const operator = RfqAdminService.operatorOf(await resolveAdminContext(request));
      const body = quoteLineCatalogRequestSchema.parse(request.body);
      const catalog = await lineCatalog.read(operator, {
        lines: body.lines,
        channelId: body.salesChannelId ?? getResolvedChannel(request).id,
        language: await request.responseLanguage(),
      });
      return { data: quoteLineCatalogSchema.parse(catalog) };
    },
  );

  // `specs/208-quote-line-editing/` T044/T045 (R-10; contracts/quote-line-api.md §4; FR-017–019; S2,
  // S10) — the accessories of a batch of products. Product ids from a body need `catalog:read` beside
  // `rfqs:handle`; the guards are a `preHandler` array and the body is parsed in the handler, so an
  // invalid body without the permission answers 403. The operator is the requesting administrator.
  // Nothing is written.
  app.post(
    '/api/v1/admin/quote-requests/accessory-suggestions',
    { preHandler: [guard, requireAdmin('catalog:read')] },
    async (request) => {
      const operator = RfqAdminService.operatorOf(await resolveAdminContext(request));
      const body = quoteAccessorySuggestionsRequestSchema.parse(request.body);
      return { data: quoteAccessorySuggestionsSchema.parse(await accessorySuggestions.suggest(operator, body.productIds)) };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id',
    { preHandler: read },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const rfq = await adminService.getById(ctx, request.params.id);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // `specs/219-quote-base-document/` T016 (contracts/admin-api.md §1) — the prefill of a quote
  // based on `:id`. Reads only; an unknown or out-of-reach id is the detail's `404`.
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/derivation-draft',
    { preHandler: read },
    async (request) => {
      const ctx = await resolveAdminContext(request);
      return { data: adminQuoteRequestDerivationDraftSchema.parse(await adminService.derivationDraft(ctx, request.params.id)) };
    },
  );

  // `specs/208-quote-line-editing/` T042 (R-7; contracts/quote-line-api.md §3; S2, S10) — the
  // identification data of a saved quote's lines. Only quote reach is needed (`rfqs:read` or
  // `rfqs:handle`): the quote is loaded through the same scoped read as `GET :id` before any
  // catalogue read, so a quote outside the administrator's reach answers 404 as an unknown id. Lines the administrator may not
  // see answer the neutral entry. The channel is the quote's, else the platform default.
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/line-catalog',
    { preHandler: read },
    async (request) => {
      const ctx = await resolveAdminContext(request);
      const operator = RfqAdminService.operatorOf(ctx);
      const quote = await adminService.linesForCatalog(ctx, request.params.id);
      const catalog = await lineCatalog.read(operator, {
        lines: quote.lines,
        channelId: quote.salesChannelId ?? getResolvedChannel(request).id,
        language: await request.responseLanguage(),
      });
      return { data: quoteLineCatalogSchema.parse(catalog) };
    },
  );

  // Feature 146 (FR-010 – FR-019) — the readable History, loaded when the tab
  // opens. Same gate and visibility rule as the detail; a request outside the
  // caller's organizations answers as an unknown id (threat model C1).
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/history',
    { preHandler: read },
    async (request) => {
      const ctx = await resolveAdminContext(request);
      return { data: await adminService.history(ctx, request.params.id) };
    },
  );

  app.post(
    '/api/v1/admin/quote-requests',
    // Issue #943 — up to 1,000 lines: 8 MiB, past it `413 QUOTE_REQUEST_TOO_LARGE` (`request-body-limits.ts`).
    {
      preHandler: guard,
      schema: { body: adminCreateQuoteRequestSchema },
      bodyLimit: QUOTE_REQUEST_ADMIN_BODY_LIMIT,
      errorHandler: quoteRequestBodyTooLarge,
    },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminCreateQuoteRequestSchema.parse(request.body);
      // Feature 163 (FR-018) — accepted, and each line not available to the
      // Organization here is named for the operator. Both are built inside the
      // create, so it answers an error only when nothing was written (#2390).
      const { quote, warnings } = await adminService.createOnBehalf(ctx, body);
      setEtag(reply, quote.version);
      reply.code(201);
      return { data: quote, ...(warnings.length > 0 ? { warnings } : {}) };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id',
    {
      preHandler: guard,
      schema: { body: adminPatchQuoteRequestSchema },
      bodyLimit: QUOTE_REQUEST_ADMIN_BODY_LIMIT,
      errorHandler: quoteRequestBodyTooLarge,
    },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminPatchQuoteRequestSchema.parse(request.body);
      const expectedVersion = parseIfMatch(request);
      const rfq = await adminService.modify(ctx, request.params.id, expectedVersion, body);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // `specs/192-quote-request-draft-share/` (contracts/admin-api.md §1) — share
  // an unshared operator quote with its customer. No body; `If-Match` as on
  // `PATCH /:id`.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/share',
    { preHandler: guard },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      // No body, or an empty object; parsed here because an absent body
      // reaches the handler as `null`.
      const body = adminShareQuoteRequestSchema.parse(request.body ?? {});
      const rfq = await adminService.share(ctx, request.params.id, parseIfMatch(request), body);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // `specs/199-quote-request-parties/` T029 (contracts/admin-api.md §3) — change the contact,
  // the branch or the payer. `If-Match` as on `PATCH /:id`; creates no revision.
  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/parties',
    { preHandler: guard, schema: { body: adminChangeQuoteRequestPartiesSchema } },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminChangeQuoteRequestPartiesSchema.parse(request.body);
      const rfq = await adminService.changeParties(ctx, request.params.id, parseIfMatch(request), body);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // `specs/219-quote-base-document/` T030 (contracts/admin-api.md §3) — what sharing this derived
  // draft does to its base quote. `If-Match` as on `PATCH /:id`; creates no revision.
  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/base-quote-choice',
    { preHandler: guard, schema: { body: adminSetBaseQuoteChoiceSchema } },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminSetBaseQuoteChoiceSchema.parse(request.body);
      const rfq = await adminService.setBaseQuoteChoice(ctx, request.params.id, parseIfMatch(request), body.onShare);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // Issue #3558 — what a line stored without a variant can be completed with.
  app.get<{ Params: { id: string; itemId: string } }>(
    '/api/v1/admin/quote-requests/:id/items/:itemId/variants',
    { preHandler: guard },
    async (request) => {
      const ctx = await resolveAdminContext(request);
      return { data: await adminService.lineVariantOptions(ctx, request.params.id, request.params.itemId) };
    },
  );

  // Issue #3558 — the variant of a line stored without one, at the price already agreed.
  app.put<{ Params: { id: string; itemId: string } }>(
    '/api/v1/admin/quote-requests/:id/items/:itemId/variant',
    { preHandler: guard, schema: { body: adminCompleteQuoteLineVariantSchema } },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const { variantId, expiresInDays } = adminCompleteQuoteLineVariantSchema.parse(request.body);
      const rfq = await adminService.completeLineVariant(ctx, request.params.id, parseIfMatch(request), {
        itemId: request.params.itemId,
        variantId,
        ...(expiresInDays !== undefined ? { expiresInDays } : {}),
      });
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/approve',
    { preHandler: guard, schema: { body: adminApproveQuoteRequestSchema.optional() } },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminApproveQuoteRequestSchema.parse(request.body ?? {});
      const expectedVersion = parseIfMatch(request);
      const rfq = await adminService.approve(ctx, request.params.id, expectedVersion, body.note);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // Issue #170 — the operator's conversion: the approved request's lines into
  // the basket of the customer who owns it. The admin screen used to post to the
  // storefront's `convert-to-order`, which refuses an administrator with 401.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/prepare-customer-basket',
    { preHandler: guard },
    async (request) => {
      const ctx = await resolveAdminContext(request);
      // The quote's own channel decides the basket; the resolved one (the
      // system default on an admin route) only stands in where the request
      // records none.
      const result = await adminService.prepareCustomerBasket(
        ctx,
        request.params.id,
        getResolvedChannel(request).id,
      );
      return { data: adminPrepareCustomerBasketResponseSchema.parse(result) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/cancel',
    { preHandler: guard, schema: { body: adminCancelQuoteRequestSchema.optional() } },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminCancelQuoteRequestSchema.parse(request.body ?? {});
      const expectedVersion = parseIfMatch(request);
      const rfq = await adminService.cancel(ctx, request.params.id, expectedVersion, body.reason);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // `specs/228-bulk-owner-reassignment/` (`contracts/admin-api.md` §1) — the ticked quotes of one page
  // to one person, per record and answered at once (`quote-bulk-assign-service.ts`). Under the
  // single assignment's own gate (FR-028). The static `bulk` segment outranks `:id`.
  app.post(
    '/api/v1/admin/quote-requests/bulk/assign',
    { preHandler: guard, schema: { body: recordSelectionAssignRequestSchema } },
    async (request) => {
      const ctx = await resolveAdminContext(request);
      const body = recordSelectionAssignRequestSchema.parse(request.body);
      return { data: reassignmentResultSchema.parse(await bulkAssign.assign(ctx, body)) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/quote-requests/:id/assign',
    { preHandler: guard, schema: { body: adminAssignQuoteRequestSchema } },
    async (request, reply) => {
      const ctx = await resolveAdminContext(request);
      const body = adminAssignQuoteRequestSchema.parse(request.body);
      const rfq = await adminService.assign(ctx, request.params.id, body.adminUserId);
      setEtag(reply, rfq.version);
      return { data: rfq };
    },
  );

  // -------------------------------------------------------------------------
  // `specs/147-saved-views/` (US3) — saved views on the Quote Request list.
  // Registered here, the read behind the list's gate and the writes behind
  // `guard`, so they share the module's presence gate (FR-015, FR-018). The static `list-views`
  // segment outranks `quote-requests/:id` in Fastify's router (contract §2,
  // route precedence). The actor comes from the tenant context and not from
  // `resolveAdminContext`, whose `isPlatformAdmin` is a different predicate
  // (research R-7).
  // -------------------------------------------------------------------------

  const VIEWS = '/api/v1/admin/quote-requests/list-views';

  app.get(VIEWS, { preHandler: read }, async () => {
    return { data: await listViewService.listFor(savedViewActor()) };
  });

  app.post(
    VIEWS,
    { preHandler: guard, schema: { body: createQuoteRequestSavedViewRequestSchema } },
    async (request, reply) => {
      const actor = savedViewActor();
      const body = createQuoteRequestSavedViewRequestSchema.parse(request.body);
      const view = await listViewService.create(actor, body);
      reply.code(201);
      return { data: view };
    },
  );

  app.patch<{ Params: { id: string } }>(
    `${VIEWS}/:id`,
    { preHandler: guard, schema: { body: updateQuoteRequestSavedViewRequestSchema } },
    async (request) => {
      const actor = savedViewActor();
      const body = updateQuoteRequestSavedViewRequestSchema.parse(request.body);
      return { data: await listViewService.update(request.params.id, actor, body) };
    },
  );

  app.delete<{ Params: { id: string } }>(`${VIEWS}/:id`, { preHandler: guard }, async (request) => {
    await listViewService.remove(request.params.id, savedViewActor());
    return { data: { deleted: request.params.id } };
  });
}
