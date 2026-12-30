import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import {
  SCOPED_VALUES_BODY_LIMIT,
  SCOPED_VALUES_COPY_BODY_LIMIT,
  copyScopedValueRequestSchema,
  productEditorPreferenceRequestSchema,
  saveScopedValuesRequestSchema,
  scopedValuesQuerySchema,
  PRICE_FIELDS_REFUSED_ON_PRODUCTS,
  PRICE_FIELDS_REFUSED_ON_VARIANTS,
  assignAttributesRequestSchema,
  batchByIdProductsRequestSchema,
  bulkUpdateProductsRequestSchema,
  type ScopeWarning,
  resolveProductIdsRequestSchema,
  adminProductListFiltersSchema,
  adminProductAttributeFiltersSchema,
  type AdminProductAttributeFilters,
  createAttributeRequestSchema,
  createAttributeSetRequestSchema,
  createCategoryRequestSchema,
  createAttachmentRequestSchema,
  createPackagingUnitRequestSchema,
  updatePackagingUnitRequestSchema,
  reorderPackagingUnitsRequestSchema,
  createAttachmentTypeRequestSchema,
  createGalleryItemRequestSchema,
  createProductRequestSchema,
  createVariantRequestSchema,
  reorderGalleryRequestSchema,
  setGalleryItemVariantsRequestSchema,
  bulkCreateLinksRequestSchema,
  reorderLinksRequestSchema,
  adminProductLinkKindSchema,
  createGroupedItemRequestSchema,
  updateGroupedItemRequestSchema,
  createBundleSlotRequestSchema,
  updateBundleSlotRequestSchema,
  createBundleSlotOptionRequestSchema,
  updateAttachmentRequestSchema,
  updateAttachmentTypeRequestSchema,
  updateAttributeRequestSchema,
  updateAttributeSetRequestSchema,
  putCategoryContentRequestSchema,
  putProductContentRequestSchema,
  PAGE_BUILDER_CONTENT_MAX_BYTES,
  updateCategoryRequestSchema,
  updateGalleryItemRequestSchema,
  updateProductRequestSchema,
  updateVariantRequestSchema,
  createProductSavedViewRequestSchema,
  updateProductSavedViewRequestSchema,
  ERROR_CODES,
  productArchivedModeSchema,
  productStatusSchema,
  ExtensionsQuerySchema,
  type AttributeOption,
  type AttributeOptionListResponse,
  type CategoryFormerSpellingUndoResponse,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { savedViewActor } from './saved-view-actor.js';
import type { CatalogAdminService } from './services/catalog-admin.service.js';
import type { CatalogBulkUpdateService } from './services/catalog-bulk-update.service.js';
import type { BulkOperationService } from './services/bulk-operation.service.js';
import type { BulkOperationStatus } from './entities/bulk-operation.entity.js';
import { dbToApiAttributeType } from './services/catalog-admin.service.js';
import type { CategoryAdminService } from './services/category-admin.service.js';
import type { ProductContentService } from './services/product-content.service.js';
import type { AttributeSetService } from './services/attribute-set.service.js';
import type { GalleryService } from './services/gallery.service.js';
import type { AttachmentService } from './services/attachment.service.js';
import type { PackagingUnitService } from './services/packaging-unit.service.js';
import type { ProductLinkService } from './services/product-link.service.js';
import type { GroupedService } from './services/grouped.service.js';
import type { BundleService } from './services/bundle.service.js';
import { preferenceOwner, type ProductEditorPreferencesService } from './services/product-editor-preferences.service.js';
import type { ScopedValuesService } from './services/scoped-values.service.js';
import type { ProductListViewService } from './services/product-list-view-service.js';
import type { ProductValueResolverService } from './services/product-value-resolver.service.js';
import type { ProductScopesService } from './services/product-scopes.service.js';
import type { ScopeOverviewService } from './services/scope-overview.service.js';
import type { AttributeScopePreviewService } from './services/attribute-scope-preview.js';
import type { UrlKeyService } from './services/url-key.service.js';
import { noteSentBody, refuseNotedFieldsWrittenElsewhere } from './services/product-request-fields.js';
import { registerCatalogUrlKeyAdminRoutes } from './routes.admin.url-keys.js';
import {
  patchProductScopesRequestSchema,
} from '@endora-commerce/contracts';

/**
 * Feature 160 (FR-043) — the old price fields an admin body names, read in
 * `preValidation`: the request schemas strip unknown keys, so by the handler a
 * `priceOverride` or a top-level `defaultPrice` would be gone and the write
 * would succeed without it. The hook only notes the names; the handler — after
 * `requireAdmin` — refuses them with `400 PRICE_SET_IN_PRICE_BOOKS`, so an
 * unauthenticated request still answers 401.
 */
const namedPriceFields = new WeakMap<FastifyRequest, string[]>();
const notePriceFields =
  (keys: readonly string[]) =>
  async (request: FastifyRequest): Promise<void> => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return;
    const named = keys.filter((key) => Object.prototype.hasOwnProperty.call(body, key));
    if (named.length > 0) namedPriceFields.set(request, named);
  };
function refuseNotedPriceFields(request: FastifyRequest, subject: 'product' | 'variant'): void {
  const named = namedPriceFields.get(request);
  if (!named) return;
  throw new HttpError(
    400,
    ERROR_CODES.PRICE_SET_IN_PRICE_BOOKS,
    `Prices are set in price books, not on the ${subject}.`,
    named.map((key) => ({ path: key, issue: 'prices are set in price books' })),
  );
}
import type { ProductVariant } from './entities/product-variant.entity.js';
import type { Product } from './entities/product.entity.js';
import type { CatalogAttributeView } from './services/catalog-attribute-read.service.js';
import type { AttributeOptionResult } from './commands/attribute-commands.js';
import type { Category } from './entities/category.entity.js';
import type { RequireAdminFactory, SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogRequestVisibility } from './hidden-product-guard.js';
import { isNarrowed, type HiddenProducts, type ProductVisibilityClause } from './services/admin-product-visibility.js';
import { adminProductListVisibility } from '@endora-commerce/contracts';
import type { CategoryChannelVisibilityService } from './services/category-channel-visibility.service.js';

/**
 * Spec 202 (FR-036, TM-14) — the admin product list answers are never stored by a browser or a
 * proxy: one administrator's answer is not another's. Sent whatever the visibility module's state.
 */
const ADMIN_PRODUCT_LIST_CACHE_CONTROL = 'private, no-store';

/** Set on the request, so an error answer — a missing or a hidden product alike — carries it too. */
const noStore = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  reply.header('cache-control', ADMIN_PRODUCT_LIST_CACHE_CONTROL);
};

/**
 * Admin write surface for the catalog. Every route is gated by an admin session
 * with the `catalog:write` permission — wiring for permission enforcement is
 * finalised in US4 (T188). Until then the plugin accepts any authenticated admin.
 */

/**
 * Selections larger than this are delegated to a background bulk
 * operation rather than applied inline (when the queue is wired). Kept
 * comfortably below the synchronous MAX_BATCH_SIZE so the inline path is
 * always fast.
 */
const BULK_ASYNC_THRESHOLD = 50;

const BULK_OPERATION_STATUSES: readonly BulkOperationStatus[] = [
  'pending',
  'running',
  'completed',
  'failed',
];

function isBulkOperationStatus(value: string): value is BulkOperationStatus {
  return (BULK_OPERATION_STATUSES as readonly string[]).includes(value);
}

export interface CatalogAdminDeps {
  adminService: CatalogAdminService;
  /** Optional — wired by the catalog plugin once instantiated. */
  categoryAdminService?: CategoryAdminService;
  /**
   * Issue #2680 — a category's standing on every sales channel, for the category editor. Optional:
   * a composition without the channel-membership port has no such route.
   */
  categoryChannelVisibilityService?: CategoryChannelVisibilityService;
  /**
   * Feature 172 — a product's Page Builder content attributes. Optional so a
   * composition without the Command Bus or the attribute read model keeps
   * booting; the three content routes are then not registered.
   */
  productContentService?: ProductContentService;
  /**
   * Feature 002 — AttributeSet admin CRUD. Optional so dev/test composition
   * roots can wire it up progressively without breaking foundation-era
   * setups. When omitted, the attribute-set endpoints are NOT registered.
   */
  attributeSetService?: AttributeSetService;
  /**
   * Feature 002 — Gallery admin CRUD (US3). Optional for the same
   * progressive-rollout reason as `attributeSetService`.
   */
  galleryService?: GalleryService;
  /** Feature 002 — Attachments admin CRUD (US3). */
  attachmentService?: AttachmentService;
  /** Feature 043 — Packaging units admin CRUD. */
  packagingUnitService?: PackagingUnitService;
  /** Feature 002 — Product Links admin CRUD (US4). */
  productLinkService?: ProductLinkService;
  /** Feature 002 — Grouped product children admin CRUD (US5). */
  groupedService?: GroupedService;
  /** Feature 002 — Bundle slots + options admin CRUD (US5). */
  bundleService?: BundleService;
  /**
   * Feature 023 — editor preference upsert backing the remembered
   * switcher state. Optional same reason as above.
   */
  productEditorPreferencesService?: ProductEditorPreferencesService;
  /**
   * `specs/147-saved-views/` (US2) — the product list's saved views. When
   * omitted, the four `products/list-views` routes are NOT registered.
   */
  productListViewService?: ProductListViewService;
  /**
   * Feature 023 — resolver wrapper used by the modified
   * `GET /admin/products/:id` to attach a `resolved` preview block
   * when `channelId` / `languageCode` are passed.
   */
  productValueResolverService?: ProductValueResolverService;
  /**
   * Feature 163 — a product's scoped values per sales channel and language
   * (`GET|PATCH /admin/catalog/products/:id/scopes`). When omitted, the two
   * routes are NOT registered.
   */
  productScopesService?: ProductScopesService;
  /**
   * Feature 174 — the editor's one read and one save of a scope
   * (`GET|PUT /admin/catalog/products/:id/scoped-values`). When omitted, the two
   * routes are NOT registered.
   */
  scopedValuesService?: ScopedValuesService;
  /**
   * Feature 163 — the product's scope overview
   * (`GET /admin/catalog/products/:id/scope-overview`, US4). When omitted, the
   * route is NOT registered.
   */
  scopeOverviewService?: ScopeOverviewService;
  /**
   * Feature 163 — the FR-090 preview of an attribute's scope-flag change
   * (`GET /admin/catalog/attributes/:idOrKey/scope-change-preview`). When
   * omitted, the route is NOT registered.
   */
  attributeScopePreviewService?: AttributeScopePreviewService;
  /**
   * Feature 163 — a product's URL keys and redirects
   * (`GET|PUT /admin/catalog/products/:id/url-keys`,
   * `DELETE /admin/catalog/products/:id/url-redirects/:redirectId`). When
   * omitted, the three routes are NOT registered.
   */
  urlKeyService?: UrlKeyService;
  /**
   * Feature 022 (products bulk edit) — POST /products/bulk-update. Optional
   * so tests / dev composition roots that don't yet wire the service stay
   * green; the route is only registered when this dep is present.
   */
  bulkUpdateService?: CatalogBulkUpdateService;
  /**
   * Queued bulk-edit. When present, selections above
   * {@link BULK_ASYNC_THRESHOLD} are enqueued as background operations
   * instead of being applied inline, and the bulk-operations
   * list/detail endpoints are registered. Optional so dev/test
   * composition roots can omit the queue infrastructure.
   */
  bulkOperationService?: BulkOperationService;
  /**
   * PreHandler gate — supplied by the composition root. Set to the real
   * `requireAdmin('catalog:write')` factory at server boot. Optional so tests
   * and dev-mode servers can wire this up progressively.
   */
  requireAdmin: RequireAdminFactory;
  /**
   * Spec 202 (R-7) — the caller's product visibility scope, once per request, and the
   * in-handler hidden check for the routes the guard abstains on (`hidden-product-guard.ts`).
   */
  requestVisibility: CatalogRequestVisibility;
  /**
   * Resolves an admin actor (admin user id, optional impersonated customer)
   * for audit-log entries — passed through to the catalog admin service.
   */
  resolveAdminAuditContext?: (req: FastifyRequest) => {
    actorAdminUserId: string;
    impersonatedCustomerAccountId?: string | null;
  };
  /**
   * `specs/193-admin-form-extensions/` D-300.1, FR-127 — the platform's admin-read
   * attachment, for `?extensions=` on the product detail and the `PATCH`'s answer: the
   * requested modules' `adminReads` side-table values. Absent, the detail is served as it
   * always was, with an empty `extensions` when one was asked for.
   */
  schemaExtensionReads?: Pick<SchemaExtensionReads, 'attach'>;
  /** The scoped EntityManager the attachment reads on. Required with `schemaExtensionReads`. */
  emFactory?: () => EntityManager;
}

/** The host table side-table loaders serve a product's admin reads under. */
const PRODUCT_HOST_TABLE = 'products';

/** The module ids `?extensions=` names, in order, or none. */
function requestedExtensions(raw: string | undefined): string[] {
  return raw === undefined ? [] : raw.split(',');
}

export async function registerCatalogAdminRoutes(
  app: FastifyInstance,
  deps: CatalogAdminDeps,
): Promise<void> {
  const { adminService, requireAdmin, requestVisibility } = deps;
  /** Spec 202 (FR-031) — the caller's visibility over `"p"."id"`, for a statement counting products. */
  const productClauseOf = async (request: FastifyRequest): Promise<ProductVisibilityClause> =>
    adminService.productClause(await requestVisibility.scopeOf(request), '"p"."id"');
  /** Spec 202 (FR-080) — which named products are hidden from this request's caller. */
  const hiddenFor = (request: FastifyRequest): HiddenProducts => requestVisibility.hiddenFor(request);

  /**
   * D-300.1 — the requested modules' admin-read values on a product this route already
   * read. Without the parameter the detail is returned as it is, byte for byte; with it, it
   * carries `extensions`, holding only the modules that serve the product in admin reads and
   * are present (`null` for a served module holding nothing for it).
   */
  const withExtensions = async <T extends { id: string }>(detail: T, requested: readonly string[]): Promise<T | (T & { extensions: Record<string, unknown> })> => {
    if (requested.length === 0) return detail;
    const attributes =
      deps.schemaExtensionReads === undefined || deps.emFactory === undefined
        ? new Map<string, Record<string, Record<string, unknown> | null>>()
        : await deps.schemaExtensionReads.attach(deps.emFactory(), PRODUCT_HOST_TABLE, [detail], requested);
    return { ...detail, extensions: attributes.get(detail.id) ?? {} };
  };

  app.post(
    '/api/v1/admin/catalog/products',
    {
      preValidation: [notePriceFields(PRICE_FIELDS_REFUSED_ON_PRODUCTS), noteSentBody],
      preHandler: requireAdmin('catalog:write'),
      schema: { body: createProductRequestSchema },
    },
    async (request, reply) => {
      refuseNotedPriceFields(request, 'product');
      refuseNotedFieldsWrittenElsewhere(request);
      // `specs/193-admin-form-extensions/` FR-013, FR-127 — `extensions` is the slot fields'
      // values, handed to `product.create`'s hooks unchanged.
      const { extensions, ...body } = createProductRequestSchema.parse(request.body);
      const auditCtx = deps.resolveAdminAuditContext?.(request);
      const product = await adminService.createProduct(
        body,
        auditCtx
          ? {
              actorAdminUserId: auditCtx.actorAdminUserId,
              impersonatedCustomerAccountId: auditCtx.impersonatedCustomerAccountId ?? null,
              ipAddress: request.ip ?? null,
              userAgent:
                typeof request.headers['user-agent'] === 'string'
                  ? request.headers['user-agent']
                  : null,
              requestId: request.id,
            }
          : undefined,
        extensions === undefined ? undefined : { extensions },
      );
      reply.status(201);
      return { data: serializeAdminProduct(product) };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/catalog/products/:id',
    {
      preValidation: [notePriceFields(PRICE_FIELDS_REFUSED_ON_PRODUCTS), noteSentBody],
      preHandler: requireAdmin('catalog:write'),
      schema: { body: updateProductRequestSchema },
      config: { request: { query: ExtensionsQuerySchema } },
    },
    async (request) => {
      refuseNotedPriceFields(request, 'product');
      refuseNotedFieldsWrittenElsewhere(request);
      // `specs/193-admin-form-extensions/` FR-127 — parsed first: a malformed list is refused
      // before anything is written. The answer carries the named modules' values, as the
      // detail read does, so a slot save shows what it saved.
      const { extensions: requested } = ExtensionsQuerySchema.parse(request.query ?? {});
      // FR-013, FR-127 — `extensions` is the slot fields' values, handed to `product.update`'s
      // hooks unchanged; the product always runs that Command, so an `extensions`-only body
      // runs it too, under the body's `version` (D-300.65 for projects).
      const { extensions, ...body } = updateProductRequestSchema.parse(request.body);
      // Feature 054 — audited co-transactionally via the Command Bus; the actor
      // is derived from the ambient TenantContext (not from the request body).
      // Feature 163 (FR-060, US6 #3) — a change of the global switch runs the
      // completeness gate in the platform's mode; `warn` saves and answers the
      // warnings, `refuse` answers 422 SCOPE_INCOMPLETE with nothing saved.
      const warnings: ScopeWarning[] = [];
      let version: string | undefined;
      const completeness = body.status !== undefined ? await adminService.completenessMode() : undefined;
      const product = await adminService.updateProductAudited(
        request.params.id,
        body,
        { completeness, warnings, onVersion: (moved) => (version = moved) },
        extensions === undefined ? undefined : { extensions },
      );
      // The editor version the write moved to: the editor's one Save sends its scoped write
      // next under it (`specs/193-admin-form-extensions/` WP-P2).
      return {
        data: await withExtensions(serializeAdminProduct(product), requestedExtensions(requested)),
        warnings,
        ...(version === undefined ? {} : { version }),
      };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/catalog/products/:id',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      const auditCtx = deps.resolveAdminAuditContext?.(request);
      await adminService.deleteProduct(
        request.params.id,
        auditCtx
          ? {
              actorAdminUserId: auditCtx.actorAdminUserId,
              impersonatedCustomerAccountId: auditCtx.impersonatedCustomerAccountId ?? null,
              ipAddress: request.ip ?? null,
              userAgent:
                typeof request.headers['user-agent'] === 'string'
                  ? request.headers['user-agent']
                  : null,
              requestId: request.id,
            }
          : undefined,
      );
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/catalog/products/:id/duplicate',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      // The duplicate is one audited Command (`product.duplicate`, FR-119) whose entry already
      // names the source and the new SKU: no second, route-level audit entry.
      const dup = await adminService.duplicateProduct(request.params.id);
      reply.status(201);
      return { data: serializeAdminProduct(dup) };
    },
  );

  // Feature 163 (FR-019, FR-082, research R30.3) — Archive / Restore one product.
  // No body; `catalog:write` answers 401/403 before anything is read. Both are
  // idempotent: a repeat answers 200 with the product and writes no audit row
  // and no event. They touch `archivedAt` only — never a status at any scope.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/catalog/products/:id/archive',
    { preHandler: requireAdmin('catalog:write') },
    async (request) => {
      const { product } = await adminService.archiveProduct(request.params.id);
      return { data: serializeAdminProduct(product) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/catalog/products/:id/restore',
    { preHandler: requireAdmin('catalog:write') },
    async (request) => {
      const { product } = await adminService.restoreProduct(request.params.id);
      return { data: serializeAdminProduct(product) };
    },
  );

  // Feature 022 — Products Bulk Edit. Applies a sparse field-patch to a
  // selection of products in one call; returns a per-product outcome.
  //
  // Above BULK_ASYNC_THRESHOLD products the request is delegated to a
  // background bulk operation (when the queue service is wired): the
  // handler returns a 202 ack immediately and the work is finished
  // off-thread, with the requester notified by bell + email on
  // completion. The synchronous path keeps the inline per-product result.
  if (deps.bulkUpdateService) {
    const bulkUpdateService = deps.bulkUpdateService;
    const bulkOperationService = deps.bulkOperationService;
    app.post(
      '/api/v1/admin/catalog/products/bulk-update',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: bulkUpdateProductsRequestSchema },
      },
      async (request, reply) => {
        const parsed = bulkUpdateProductsRequestSchema.parse(request.body);
        // Spec 202 (FR-033, TM-1) — a restricted caller's selection is narrowed before it is
        // applied or queued: a hidden id goes the way a missing one does, and is never stored.
        const scope = await requestVisibility.scopeOf(request);
        const body = { ...parsed, productIds: await adminService.narrowProductIds(scope, parsed.productIds) };
        const auditCtx = deps.resolveAdminAuditContext?.(request);

        if (bulkOperationService && body.productIds.length > BULK_ASYNC_THRESHOLD) {
          // Spec 202 T067 — a governed sales channel is refused before anything is queued.
          await bulkUpdateService.assertNoGovernedChannel(body.fields);
          // Final security review S-L3 — the queued run acts for, and is re-checked
          // against, the admin recorded here; a request no admin is resolved for is not
          // queued at all (`requireAdmin` above makes this a composition defect).
          const requester = auditCtx?.actorAdminUserId;
          if (!requester) {
            throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'No administrator was resolved for this request.');
          }
          const op = await bulkOperationService.create({
            requestedByAdminUserId: requester,
            payload: { productIds: body.productIds, fields: body.fields },
          });
          reply.status(202);
          return { data: { queued: true as const, bulkOperationId: op.id, total: op.total } };
        }

        // Issue #2474 — every entry of the run, its summary included, is a Command's: the bus
        // names the administrator and records the request's network details.
        const result = await bulkUpdateService.bulkUpdate(scope, body);
        return { data: result };
      },
    );
  }

  // Bulk operations history — list + detail backing the "Bulk actions"
  // admin page (completed / running / pending operations + summaries).
  if (deps.bulkOperationService) {
    const bulkOperationService = deps.bulkOperationService;
    app.get(
      '/api/v1/admin/catalog/bulk-operations',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const q = request.query as {
          status?: string | string[];
          limit?: string;
          offset?: string;
        };
        const rawStatuses = q.status
          ? Array.isArray(q.status)
            ? q.status
            : [q.status]
          : [];
        const status = rawStatuses.filter(isBulkOperationStatus);
        const limit = q.limit ? Number.parseInt(q.limit, 10) : 25;
        const offset = q.offset ? Number.parseInt(q.offset, 10) : 0;
        const res = await bulkOperationService.list(await requestVisibility.scopeOf(request), {
          ...(status.length ? { status } : {}),
          limit: Number.isFinite(limit) ? limit : 25,
          offset: Number.isFinite(offset) ? offset : 0,
        });
        return {
          data: res.items,
          pagination: {
            total: res.total,
            limit: Number.isFinite(limit) ? limit : 25,
            offset: Number.isFinite(offset) ? offset : 0,
          },
        };
      },
    );

    app.get(
      '/api/v1/admin/catalog/bulk-operations/:id',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const { id } = request.params as { id: string };
        const op = await bulkOperationService.get(await requestVisibility.scopeOf(request), id);
        if (!op) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, `bulk operation ${id} not found`);
        }
        return { data: op };
      },
    );

    // Feature 054 (US2) — undo a reversible bulk edit. Restores every affected
    // product whose current state still matches the operation, reports the rest
    // as conflicts (never clobbered), and audits the undo. 404 when unknown,
    // 409 when still running, already reverted or not reversible — one code each
    // (issue #501; they all answered `VERSION_CONFLICT` before).
    app.post(
      '/api/v1/admin/catalog/bulk-operations/:id/undo',
      { preHandler: requireAdmin('catalog:write') },
      async (request) => {
        const { id } = request.params as { id: string };
        const outcome = await bulkOperationService.undo(await requestVisibility.scopeOf(request), id);
        if (!outcome.ok) {
          if (outcome.code === 'NOT_FOUND') {
            throw new HttpError(404, ERROR_CODES.NOT_FOUND, `bulk operation ${id} not found`);
          }
          if (outcome.code === 'RUNNING') {
            throw new HttpError(
              409,
              ERROR_CODES.BULK_OPERATION_RUNNING,
              'This bulk operation is still running. Undo it once it has finished.',
            );
          }
          if (outcome.code === 'ALREADY_REVERTED') {
            throw new HttpError(409, ERROR_CODES.BULK_OPERATION_ALREADY_REVERTED, 'This bulk operation has already been undone.');
          }
          throw new HttpError(409, ERROR_CODES.BULK_OPERATION_NOT_REVERSIBLE, 'This bulk operation cannot be undone.');
        }
        return {
          data: {
            undoStatus: outcome.undoStatus,
            reverted: outcome.reverted.length,
            conflicts: outcome.conflicts,
          },
        };
      },
    );
  }

  app.post(
    '/api/v1/admin/catalog/attributes',
    {
      preHandler: requireAdmin('catalog:write'),
      schema: { body: createAttributeRequestSchema },
    },
    async (request, reply) => {
      const body = createAttributeRequestSchema.parse(request.body);
      const attr = await adminService.createAttribute(body);
      reply.status(201);
      const optionValues = await adminService.getAttributeOptionValues(attr.id);
      return { data: serializeAdminAttribute(attr, optionValues) };
    },
  );

  app.patch<{ Params: { idOrKey: string } }>(
    '/api/v1/admin/catalog/attributes/:idOrKey',
    {
      preHandler: requireAdmin('catalog:write'),
      schema: { body: updateAttributeRequestSchema },
    },
    async (request) => {
      const body = updateAttributeRequestSchema.parse(request.body);
      const auditCtx = deps.resolveAdminAuditContext?.(request);
      // Accept either UUID (id) or snake_case key — admin UI consumes
      // the API by key, but contract tests round-trip through the id
      // returned on create.
      const attr = await adminService.updateAttributeByIdOrKey(
        request.params.idOrKey,
        body,
        auditCtx,
      );
      const optionValues = await adminService.getAttributeOptionValues(attr.id);
      return { data: serializeAdminAttribute(attr, optionValues) };
    },
  );

  // --- Read endpoints feeding the admin UI ---------------------------------

  app.get(
    '/api/v1/admin/catalog/products',
    // Spec 202 (FR-036, TM-14) — never cached, whatever the visibility module's state.
    { onRequest: noStore, preHandler: requireAdmin('catalog:read') },
    async (request) => {
      const q = (request.query ?? {}) as Record<string, string | undefined>;
      // Feature 163 (FR-112, FR-113, R30.4) — the status is `active` | `inactive`;
      // anything else, `draft` and the old `archived` filter included, is refused
      // rather than ignored or mapped. Archived products are their own axis:
      // `archived=exclude|include|only` (default `exclude`), with the legacy
      // `includeArchived=1|true` meaning `include`; `archived` wins.
      const statusRaw = q['status'];
      let status: 'active' | 'inactive' | undefined;
      if (statusRaw !== undefined && statusRaw !== '') {
        const parsed = productStatusSchema.safeParse(statusRaw);
        if (!parsed.success) {
          throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Unknown product status "${statusRaw}".`, {
            field: 'status',
          });
        }
        status = parsed.data;
      }
      const archivedRaw = q['archived'];
      let archived: 'exclude' | 'include' | 'only' =
        q['includeArchived'] === '1' || q['includeArchived'] === 'true' ? 'include' : 'exclude';
      if (archivedRaw !== undefined && archivedRaw !== '') {
        const parsed = productArchivedModeSchema.safeParse(archivedRaw);
        if (!parsed.success) {
          throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Unknown archived mode "${archivedRaw}".`, {
            field: 'archived',
          });
        }
        archived = parsed.data;
      }
      const typeRaw = q['type'];
      const type =
        typeRaw === 'simple' ||
        typeRaw === 'configurable' ||
        typeRaw === 'grouped' ||
        typeRaw === 'bundle' ||
        typeRaw === 'virtual'
          ? typeRaw
          : undefined;
      const search = q['q']?.trim();
      const categorySlug = q['categorySlug']?.trim();
      // Issue #1624 — category, channel and stock, the same filters `resolve-ids`
      // takes, so "select all matching" selects what this page lists. An empty
      // parameter is no filter; a malformed one is refused, never ignored.
      const narrowing: Record<string, string | string[]> = {};
      for (const key of ['categoryId', 'salesChannelId', 'stock'] as const) {
        const value = q[key]?.trim();
        if (value) narrowing[key] = value;
      }
      // Issue #3088 — `slugs=a,b`: the products a document names, by a key they have or had.
      const slugs = q['slugs']?.trim();
      if (slugs) narrowing['slugs'] = slugs.split(',').map((slug) => slug.trim());
      const filters = adminProductListFiltersSchema.safeParse(narrowing);
      if (!filters.success) {
        const field = String(filters.error.issues[0]?.path[0] ?? 'query');
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `Invalid product list filter "${field}".`, {
          field,
        });
      }
      const attributeFilters = parseAdminAttributeFilters(request.query);
      const scope = await requestVisibility.scopeOf(request);
      const listVisibility = adminProductListVisibility(scope);
      const result = await adminService.listProducts(scope, {
        ...(attributeFilters ? { attributeFilters } : {}),
        archived,
        ...(status ? { status } : {}),
        ...(type ? { type } : {}),
        ...(search ? { q: search } : {}),
        ...(categorySlug ? { categorySlug } : {}),
        ...(filters.data.categoryId ? { categoryId: filters.data.categoryId } : {}),
        ...(filters.data.salesChannelId ? { salesChannelId: filters.data.salesChannelId } : {}),
        ...(filters.data.stock ? { stock: filters.data.stock } : {}),
        ...(filters.data.slugs ? { slugs: filters.data.slugs } : {}),
        ...(q['page'] ? { page: Number.parseInt(q['page'], 10) } : {}),
        ...(q['pageSize'] ? { pageSize: Number.parseInt(q['pageSize'], 10) } : {}),
      });
      // Only with `slugs`: the caller matches each stored slug to a row (`productHasSlug`).
      const formerSlugs = filters.data.slugs ? await adminService.formerSlugs(result.items.map((item) => item.id)) : null;
      return {
        // Spec 202 T085a (FR-043) — `noFixedPrice: true` on a row only for a restricted caller (SC-003).
        data: await requestVisibility.withNoFixedPrice(
          request,
          result.items.map((item) => {
            const former = formerSlugs?.get(item.id);
            return { ...serializeAdminProduct(item), ...(former ? { formerSlugs: former } : {}) };
          }),
        ),
        pagination: {
          page: result.page,
          pageSize: result.pageSize,
          total: result.total,
          // Legacy fields kept for any back-compat consumer that read them.
          cursor: null,
          hasMore: (result.page + 1) * result.pageSize < result.total,
          limit: result.items.length,
        },
        counts: result.counts,
        // Issue #1624 — `false` while `inventory` is off: a `stock` filter would
        // then be refused, so the admin does not offer it.
        stockFilterAvailable: adminService.stockFilterAvailable(),
        // Spec 202 (FR-023) — only for a restricted caller; absent otherwise (SC-003).
        ...(listVisibility ? { visibility: listVisibility } : {}),
      };
    },
  );

  app.post(
    '/api/v1/admin/catalog/products/resolve-ids',
    {
      onRequest: noStore,
      preHandler: requireAdmin('catalog:read'),
      schema: { body: resolveProductIdsRequestSchema },
    },
    async (request) => {
      const body = resolveProductIdsRequestSchema.parse(request.body);
      // Feature 163 (R30.4) — the list's `archived` mode; without it the legacy
      // `includeArchived` decides, and the selection's default stays "include".
      const archived = body.archived ?? ((body.includeArchived ?? true) ? 'include' : 'exclude');
      const result = await adminService.resolveProductIds(await requestVisibility.scopeOf(request), {
        archived,
        ...(body.status ? { status: body.status } : {}),
        ...(body.type ? { type: body.type } : {}),
        ...(body.q ? { q: body.q } : {}),
        // Issue #1624 — the list's narrowing filters, applied by the same clause.
        ...(body.categoryId ? { categoryId: body.categoryId } : {}),
        ...(body.salesChannelId ? { salesChannelId: body.salesChannelId } : {}),
        ...(body.stock ? { stock: body.stock } : {}),
        // Spec 208 (R-8) — the list's attribute filter, applied by the same clause.
        ...(body.attributeFilters?.length ? { attributeFilters: body.attributeFilters } : {}),
      });
      return { data: result };
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: {
      channelId?: string;
      languageCode?: string;
      includeOverridesMap?: string | boolean;
      extensions?: string;
    };
  }>(
    '/api/v1/admin/catalog/products/:id',
    // Spec 202 (FR-043) — the detail carries a per-administrator `noFixedPrice`: never cached, as
    // the list. The hidden-product guard (an app-level `preHandler`) answers before this handler.
    { onRequest: noStore, preHandler: requireAdmin('catalog:read') },
    async (request) => {
      // `specs/193-admin-form-extensions/` D-300.1 — parsed first: a malformed list is refused
      // before anything is read.
      const { extensions: requested } = ExtensionsQuerySchema.parse({ extensions: request.query.extensions });
      const product = await adminService.getProductById(request.params.id);
      const categoryIds = await adminService.getProductCategoryIds(request.params.id);
      // Spec 202 T085a (FR-043) — `noFixedPrice: true` only for a restricted caller (SC-003).
      const detail = { ...serializeAdminProduct(product), categoryIds };
      const [marked = detail] = await requestVisibility.withNoFixedPrice(request, [detail]);
      const base = await withExtensions(marked, requestedExtensions(requested));
      const channelIdRaw = request.query.channelId;
      const languageCodeRaw = request.query.languageCode;
      const includeOverridesMap =
        request.query.includeOverridesMap === true ||
        request.query.includeOverridesMap === 'true';

      // Feature 022 — attach resolved + overrides blocks when the caller
      // asked for a specific (channel, language) context, or for the
      // full override map. Both pieces are gated on the resolver service
      // being wired (test/dev setups may omit it).
      if (
        deps.productValueResolverService &&
        (channelIdRaw !== undefined || languageCodeRaw !== undefined || includeOverridesMap)
      ) {
        const resolverSvc = deps.productValueResolverService;
        const channelId = channelIdRaw ?? null;
        const languageCode = languageCodeRaw ?? null;
        const ctx = await resolverSvc.makeContext(channelId, languageCode);
        const overrides = await resolverSvc.loadOverrides(product.id);
        const resolved = await resolverSvc.resolveForProduct(product, ctx);
        const decorated: Record<string, unknown> = { ...base };
        if (includeOverridesMap) {
          decorated['overrides'] = overrides.map((o) => ({
            attributeKey: o.attributeKey,
            channelId: o.channelId,
            languageCode: o.languageCode,
            value: o.value,
          }));
        }
        if (channelIdRaw !== undefined || languageCodeRaw !== undefined) {
          decorated['resolved'] = {
            context: { channelId, languageCode },
            name: resolved.values['name'] ?? null,
            description: resolved.values['description'] ?? null,
            attributeValues: Object.fromEntries(
              Object.entries(resolved.values).filter(
                ([k]) => k !== 'name' && k !== 'description',
              ),
            ),
            sources: resolved.sources,
          };
        }
        return { data: decorated };
      }

      return { data: base };
    },
  );

  // -------------------------------------------------------------------------
  // Feature 022 — Product Scope Editor: per Sales Channel + per Language.
  // -------------------------------------------------------------------------

  // Feature 174 (T043) — `GET …/scope-context` and `GET|PATCH …/value-overrides` are retired:
  // the editor reads one scope through `GET …/scoped-values` and saves it through `PUT …/scoped-values`.

  // -------------------------------------------------------------------------
  // Feature 172 — a product's Page Builder content attributes
  // (`specs/172-product-content-attributes/contracts/admin-api.md` §4–§5). Three
  // routes of their own rather than a key on the product PATCH: the content and
  // the product form never write each other, and a document may weigh
  // `PAGE_BUILDER_CONTENT_MAX_BYTES`. The PUT's body limit is the envelope's
  // ceiling plus room for the wrapper, so an oversized envelope is answered by
  // the schema's own message naming the limit rather than by the HTTP layer's
  // bare 413 (research R-8).
  if (deps.productContentService) {
    const contentService = deps.productContentService;

    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/content',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({ data: await contentService.list(request.params.id) }),
    );

    app.get<{ Params: { id: string; attributeKey: string } }>(
      '/api/v1/admin/catalog/products/:id/content/:attributeKey',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({
        data: await contentService.get(request.params.id, request.params.attributeKey),
      }),
    );

    app.put<{ Params: { id: string; attributeKey: string } }>(
      '/api/v1/admin/catalog/products/:id/content/:attributeKey',
      { preHandler: requireAdmin('catalog:write'), bodyLimit: PAGE_BUILDER_CONTENT_MAX_BYTES + 65_536, config: { request: { body: putProductContentRequestSchema } } },
      async (request) => {
        // Parsed here rather than by a route `schema`, so the one refinement
        // of the envelope — its size ceiling — answers with its own sentence,
        // which names the limit (FR-012), instead of the generic validation
        // message. Every other refusal is the schema's as usual.
        const parsed = putProductContentRequestSchema.safeParse(request.body);
        if (!parsed.success) {
          const ceiling = parsed.error.issues.find((issue) => issue.code === 'custom');
          if (ceiling) {
            throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, ceiling.message, [
              { path: ceiling.path.join('.'), issue: ceiling.message },
            ]);
          }
          throw parsed.error;
        }
        const body = parsed.data;
        // Spec 202 — checked at the lookup, after the body: a hidden product answers as a missing one.
        await requestVisibility.refuseHiddenProduct(request, request.params.id);
        return {
          data: await contentService.replace(request.params.id, request.params.attributeKey, body.content),
        };
      },
    );
  }

  // -------------------------------------------------------------------------
  // Feature 163 — scoped status, publication window, audience and order rules
  // per sales channel and channel × language (`contracts/admin-scopes-api.md`
  // §1–§2). The body is parsed inside the handler, after the gate, so an
  // unauthenticated or unauthorised caller is answered 401/403 whatever it sent.
  if (deps.productScopesService) {
    const scopesSvc = deps.productScopesService;
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/scopes',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({ data: await scopesSvc.read(request.params.id) }),
    );
    app.patch<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/scopes',
      { preHandler: requireAdmin('catalog:write'), config: { request: { body: patchProductScopesRequestSchema } } },
      async (request) => {
        const body = patchProductScopesRequestSchema.parse(request.body);
        await requestVisibility.refuseHiddenProduct(request, request.params.id);
        // Feature 163 (FR-060) — an operator's status write runs the completeness gate
        // in the platform's mode, read once for the request.
        const writesStatus = body.channels.some(
          (entry) => entry.status !== undefined || (entry.languageStatuses?.length ?? 0) > 0,
        );
        const completeness = writesStatus ? await scopesSvc.completenessMode() : undefined;
        return scopesSvc.apply(request.params.id, body, completeness ? { completeness } : {});
      },
    );
  }
  // Feature 174 (`contracts/scoped-values-api.md` §2–§3) — one read per scope switch and one
  // atomic save of a scope. The body is parsed after the gate; a reserved record key
  // (`constructor`, `prototype`; `__proto__` is already refused by the body parser) is
  // `422 SCOPED_VALUE_INVALID`, never silently dropped (R21).
  if (deps.scopedValuesService) {
    const scopedSvc = deps.scopedValuesService;
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/scoped-values',
      { preHandler: requireAdmin('catalog:read'), config: { request: { query: scopedValuesQuerySchema } } },
      async (request) => {
        const query = scopedValuesQuerySchema.parse(request.query ?? {});
        await requestVisibility.refuseHiddenProduct(request, request.params.id);
        return { data: await scopedSvc.read(request.params.id, query, await request.responseLanguage()) };
      },
    );
    app.put<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/scoped-values',
      { preHandler: requireAdmin('catalog:write'), bodyLimit: SCOPED_VALUES_BODY_LIMIT, config: { request: { body: saveScopedValuesRequestSchema } } },
      async (request) => {
        const parsed = saveScopedValuesRequestSchema.safeParse(request.body);
        if (!parsed.success) {
          const reserved = parsed.error.issues.filter((issue) => issue.message === 'reserved key');
          if (reserved.length > 0) {
            throw new HttpError(422, ERROR_CODES.SCOPED_VALUE_INVALID, 'A record key is reserved.', {
              fields: reserved.map((issue) => ({ field: issue.path.map(String).join('.'), scope: { level: 'global' }, reason: 'invalid' })),
            });
          }
          throw new ZodError(parsed.error.issues);
        }
        await requestVisibility.refuseHiddenProduct(request, request.params.id);
        return scopedSvc.save(request.params.id, parsed.data, hiddenFor(request), await request.responseLanguage());
      },
    );
    // Feature 174 (T115; §4, FR-086) — "Copy to other channels": one Command, one audit entry.
    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/scoped-values/copy',
      { preHandler: requireAdmin('catalog:write'), bodyLimit: SCOPED_VALUES_COPY_BODY_LIMIT, config: { request: { body: copyScopedValueRequestSchema } } },
      async (request) => {
        const body = copyScopedValueRequestSchema.parse(request.body);
        await requestVisibility.refuseHiddenProduct(request, request.params.id);
        return scopedSvc.copy(request.params.id, body);
      },
    );
  }

  // Feature 163 — the scope overview (§3) and the attribute scope-flag change
  // preview (§6). Both are reads behind `catalog:read`; the writes they lead to
  // stay on their owning routes and gates.
  if (deps.scopeOverviewService) {
    const overviewSvc = deps.scopeOverviewService;
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/scope-overview',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({ data: await overviewSvc.read(request.params.id) }),
    );
  }
  if (deps.attributeScopePreviewService) {
    const previewSvc = deps.attributeScopePreviewService;
    app.get<{ Params: { idOrKey: string } }>(
      '/api/v1/admin/catalog/attributes/:idOrKey/scope-change-preview',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({
        data: await previewSvc.preview(
          request.params.idOrKey,
          (request.query ?? {}) as Record<string, unknown>,
          await productClauseOf(request),
        ),
      }),
    );
  }
  if (deps.urlKeyService) {
    await registerCatalogUrlKeyAdminRoutes(app, { urlKeyService: deps.urlKeyService, requireAdmin, requestVisibility });
  }

  // -------------------------------------------------------------------------
  // `specs/147-saved-views/` (US2) — saved views on the product list. The
  // static `list-views` segment outranks `products/:id` in Fastify's router,
  // so these never reach the product routes (contract §2, route precedence).
  // -------------------------------------------------------------------------

  if (deps.productListViewService) {
    const viewSvc = deps.productListViewService;
    const VIEWS = '/api/v1/admin/catalog/products/list-views';

    app.get(VIEWS, { preHandler: requireAdmin('catalog:read') }, async () => {
      return { data: await viewSvc.listFor(savedViewActor()) };
    });

    app.post(
      VIEWS,
      { preHandler: requireAdmin('catalog:read'), schema: { body: createProductSavedViewRequestSchema } },
      async (request, reply) => {
        const actor = savedViewActor();
        const body = createProductSavedViewRequestSchema.parse(request.body);
        const view = await viewSvc.create(actor, body);
        reply.code(201);
        return { data: view };
      },
    );

    app.patch<{ Params: { id: string } }>(
      `${VIEWS}/:id`,
      { preHandler: requireAdmin('catalog:read'), schema: { body: updateProductSavedViewRequestSchema } },
      async (request) => {
        const actor = savedViewActor();
        const body = updateProductSavedViewRequestSchema.parse(request.body);
        return { data: await viewSvc.update(request.params.id, actor, body) };
      },
    );

    app.delete<{ Params: { id: string } }>(
      `${VIEWS}/:id`,
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        await viewSvc.remove(request.params.id, savedViewActor());
        return { data: { deleted: request.params.id } };
      },
    );
  }

  // Feature 174 (T044; `contracts/scoped-values-api.md` §5, R8) — the editor's last scope per
  // (admin, product). UI state, not a Command (Constitution XIII does not apply). A language
  // without a channel is 422 VALIDATION_FAILED; a non-member channel or an unoffered language is
  // 422 SCOPE_INVALID (the same resolution as the read).
  if (deps.productEditorPreferencesService && deps.scopedValuesService) {
    const prefSvc = deps.productEditorPreferencesService;
    const scopedSvc = deps.scopedValuesService;
    const adminOf = (request: FastifyRequest) => preferenceOwner(deps.resolveAdminAuditContext?.(request)?.actorAdminUserId);
    const view = (row: { productId: string; adminUserId: string; lastChannelId?: string | null; lastLanguageCode?: string | null; updatedAt: Date } | null) => ({
      data: row
        ? {
            productId: row.productId,
            adminUserId: row.adminUserId,
            lastChannelId: row.lastChannelId ?? null,
            lastLanguageCode: row.lastLanguageCode ?? null,
            updatedAt: row.updatedAt.toISOString(),
          }
        : null,
    });
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/editor-preference',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        await scopedSvc.resolveScope(request.params.id, {});
        return view(await prefSvc.find(adminOf(request), request.params.id));
      },
    );
    app.put<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/editor-preference',
      { preHandler: requireAdmin('catalog:read'), config: { request: { body: productEditorPreferenceRequestSchema } } },
      async (request) => {
        const body = productEditorPreferenceRequestSchema.parse(request.body);
        await requestVisibility.refuseHiddenProduct(request, request.params.id);
        const scope = await scopedSvc.resolveScope(request.params.id, {
          channelId: body.lastChannelId ?? undefined,
          languageCode: body.lastLanguageCode ?? undefined,
        });
        const row = await prefSvc.upsert(adminOf(request), request.params.id, {
          lastChannelId: scope.level === 'global' ? null : scope.channelId,
          lastLanguageCode: scope.level === 'channel_language' ? scope.languageCode : null,
        });
        return view(row);
      },
    );
  }

  app.post(
    '/api/v1/admin/catalog/products/batch-by-id',
    {
      onRequest: noStore,
      preHandler: requireAdmin('catalog:read'),
      schema: { body: batchByIdProductsRequestSchema },
    },
    async (request) => {
      const body = batchByIdProductsRequestSchema.parse(request.body);
      const result = await adminService.listProductsByIds(await requestVisibility.scopeOf(request), {
        ids: body.ids,
        ...(body.page !== undefined ? { page: body.page } : {}),
        ...(body.pageSize !== undefined ? { pageSize: body.pageSize } : {}),
      });
      return {
        data: result.items.map(serializeAdminProduct),
        pagination: {
          page: result.page,
          pageSize: result.pageSize,
          total: result.total,
          hasMore: (result.page + 1) * result.pageSize < result.total,
        },
      };
    },
  );

  app.get(
    '/api/v1/admin/catalog/attributes',
    { preHandler: requireAdmin('catalog:read') },
    async () => {
      const rows = await adminService.listAttributes();
      const optionsByAttr = await adminService.getAttributeOptionValuesByIds(
        rows.map((r) => r.id),
      );
      return {
        data: rows.map((r) => serializeAdminAttribute(r, optionsByAttr.get(r.id) ?? null)),
      };
    },
  );

  // Feature 012 — read by flag for picker consumers (Promotion Rule editor,
  // Compare-page column picker, etc.). Single boolean filter.
  app.get<{ Querystring: { flag?: string } }>(
    '/api/v1/admin/catalog/attributes/by-flag',
    { preHandler: requireAdmin('catalog:read') },
    async (request, reply) => {
      const flag = request.query.flag;
      const allowed = [
        'isSearchable',
        'isFilterable',
        'isComparable',
        'isVariantAxis',
        'isPromoRule',
        'isPriceRule',
        'isVisibleOnProductPage',
        'isRequired',
        'isMassEditable',
      ] as const;
      if (!flag || !(allowed as readonly string[]).includes(flag)) {
        reply.status(400);
        return {
          error: {
            code: 'VALIDATION_FAILED',
            message: `flag must be one of ${allowed.join(', ')}`,
          },
        };
      }
      const rows = await adminService.listAttributesByFlag(
        flag as (typeof allowed)[number],
      );
      return {
        data: {
          items: rows.map((r) => ({
            id: r.id,
            key: r.key,
            label: r.label,
            labelDefault: r.labelDefault,
            valueType: r.valueType,
            // Spec 208 (`contracts/catalog.md` §3) — additive: the admin list attribute filter groups on
            // the variant axis and offers a choice attribute's options.
            isVariantAxis: r.isVariantAxis,
            // Issue #1336 (feature 175 FR-036) — additive: the bulk edit dialog offers only `edit`.
            adminAccess: r.adminAccess ?? 'edit',
            ...(r.valueType === 'select' || r.valueType === 'multiselect' || r.valueType === 'enum'
              ? {
                  options: [...r.options]
                    .sort((a, b) => a.sortOrder - b.sortOrder)
                    .map((o) => ({ value: o.value, label: o.label, labelDefault: o.labelDefault })),
                }
              : {}),
          })),
        },
      };
    },
  );

  // Feature 012 — single attribute read by id or key.
  app.get<{ Params: { idOrKey: string } }>(
    '/api/v1/admin/catalog/attributes/:idOrKey',
    { preHandler: requireAdmin('catalog:read') },
    async (request) => {
      const attr = await adminService.getAttributeByIdOrKey(request.params.idOrKey);
      const optionValues = await adminService.getAttributeOptionValues(attr.id);
      return { data: serializeAdminAttribute(attr, optionValues) };
    },
  );

  // Feature 172 (FR-007 – FR-009, research R-21) — what deleting the attribute
  // would meet, for every attribute type: set memberships and product values
  // (each refuses) and Page Builder content (deleted with it). The delete
  // Command's guard runs the same query.
  app.get<{ Params: { idOrKey: string } }>(
    '/api/v1/admin/catalog/attributes/:idOrKey/usage',
    { preHandler: requireAdmin('catalog:read') },
    async (request) => ({
      data: await adminService.getAttributeUsage(await requestVisibility.scopeOf(request), request.params.idOrKey),
    }),
  );

  // Feature 012 — delete an attribute. Refused while any Attribute Set or
  // product still references it (FR-006); feature 172 (R-21) counts channel
  // overrides and variant values too, and no longer counts soft-deleted products.
  app.delete<{ Params: { idOrKey: string } }>(
    '/api/v1/admin/catalog/attributes/:idOrKey',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      await adminService.deleteAttribute(await requestVisibility.scopeOf(request), request.params.idOrKey);
      return reply.status(204).send();
    },
  );

  // Feature 012 / US2 — preview a Set swap on a Product. Pure read.
  app.post<{
    Params: { id: string };
    Body: { targetSetId: string | null };
  }>(
    '/api/v1/admin/catalog/products/:id/attribute-set-preview',
    { preHandler: requireAdmin('catalog:write') },
    async (request) => {
      const body = (request.body ?? { targetSetId: null }) as { targetSetId: string | null };
      const preview = await adminService.previewAttributeSetSwap(
        request.params.id,
        body.targetSetId ?? null,
      );
      return { data: preview };
    },
  );

  // Feature 012 / US4 — option-list CRUD per contracts/attribute-options.contract.md.
  // Backed by `custom_field_options` since feature 061; `attributeId` stays the
  // attribute (extension) id the admin API has always exposed.
  /** The published `attributeOptionSchema` (issue #599). */
  function serializeOption(o: AttributeOptionResult): AttributeOption {
    return {
      id: o.id,
      attributeId: o.attributeId,
      value: o.value,
      label: o.label,
      labelDefault: o.labelDefault,
      isDefault: o.isDefault,
      sortOrder: o.sortOrder,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
    };
  }

  app.get<{ Params: { attributeId: string } }>(
    '/api/v1/admin/catalog/attributes/:attributeId/options',
    { preHandler: requireAdmin('catalog:read') },
    async (request): Promise<AttributeOptionListResponse> => {
      const attr = await adminService.getAttributeByIdOrKey(request.params.attributeId);
      const options = await adminService.listAttributeOptions(attr.id);
      return { data: { items: options.map(serializeOption) } };
    },
  );

  app.post<{
    Params: { attributeId: string };
    Body: {
      value: string;
      label?: Record<string, string>;
      labelDefault: string;
      isDefault?: boolean;
      sortOrder?: number;
    };
  }>(
    '/api/v1/admin/catalog/attributes/:attributeId/options',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply): Promise<{ data: AttributeOption }> => {
      const row = await adminService.addAttributeOption(
        request.params.attributeId,
        request.body,
      );
      reply.status(201);
      return { data: serializeOption(row) };
    },
  );

  app.patch<{
    Params: { attributeId: string; optionId: string };
    Body: {
      label?: Record<string, string>;
      labelDefault?: string;
      isDefault?: boolean;
      sortOrder?: number;
    };
  }>(
    '/api/v1/admin/catalog/attributes/:attributeId/options/:optionId',
    { preHandler: requireAdmin('catalog:write') },
    async (request): Promise<{ data: AttributeOption }> => {
      const row = await adminService.patchAttributeOption(
        request.params.optionId,
        request.body,
      );
      return { data: serializeOption(row) };
    },
  );

  app.delete<{ Params: { attributeId: string; optionId: string } }>(
    '/api/v1/admin/catalog/attributes/:attributeId/options/:optionId',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      await adminService.removeAttributeOption(await requestVisibility.scopeOf(request), request.params.optionId);
      return reply.status(204).send();
    },
  );

  // --- Categories CRUD -----------------------------------------------------

  if (deps.categoryAdminService) {
    const categoryService = deps.categoryAdminService;

    app.get(
      '/api/v1/admin/catalog/categories',
      { preHandler: requireAdmin('catalog:read') },
      async () => {
        const rows = await categoryService.listAll();
        // Issue #3087 — the page and e-mail builders match a stored slug against these too.
        const formerSlugs = await categoryService.formerSlugs();
        return {
          data: rows.map((row) => ({
            ...serializeAdminCategory(row),
            ...(formerSlugs.has(row.id) ? { formerSlugs: formerSlugs.get(row.id) } : {}),
          })),
        };
      },
    );

    app.post(
      '/api/v1/admin/catalog/categories',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createCategoryRequestSchema },
      },
      async (request, reply) => {
        const body = createCategoryRequestSchema.parse(request.body);
        // Feature 214 — a refusal of a taken key names the holder in the response language.
        // Ruling OQ-4a — a key at a URL redirects rule's source is asked about first (409), and
        // saved once the request confirms it in `confirmRedirectShadows`.
        const cat = await categoryService.create(body, {}, {
          language: await request.responseLanguage(),
          redirectShadows: { confirmed: body.confirmRedirectShadows ?? [] },
        });
        reply.status(201);
        return { data: serializeAdminCategory(cat) };
      },
    );

    app.patch<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/categories/:id',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateCategoryRequestSchema },
      },
      async (request) => {
        const body = updateCategoryRequestSchema.parse(request.body);
        const cat = await categoryService.update(request.params.id, {
          ...(body.parentCategoryId !== undefined
            ? { parentCategoryId: body.parentCategoryId }
            : {}),
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.slug !== undefined ? { slug: body.slug } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          ...(body.mainImageAssetId !== undefined
            ? { mainImageAssetId: body.mainImageAssetId }
            : {}),
          ...(body.customFieldValues !== undefined
            ? { customFieldValues: body.customFieldValues }
            : {}),
          // Feature 214 — the Channel and Channel × language keys, through the one key writer.
          ...(body.channelUrlKeys !== undefined ? { channelUrlKeys: body.channelUrlKeys } : {}),
          ...(body.confirmRedirectShadows !== undefined ? { confirmRedirectShadows: body.confirmRedirectShadows } : {}),
        }, {}, {
          language: await request.responseLanguage(),
          // Ruling OQ-4a — the interactive redirect-shadow check, with the keys the request confirms.
          redirectShadows: { confirmed: body.confirmRedirectShadows ?? [] },
        });
        return { data: serializeAdminCategory(cat) };
      },
    );

    // Feature 214 (`contracts/admin-api.md` §2) — the category's URL keys: the Global key, its own
    // Channel and Channel × language keys, the effective key at every sales channel × language
    // with its source and storefront path, and what the upgrade renamed.
    // Issue #2680 — per channel: whether the category is assigned, whether the channel has any
    // category assignment, how many categories are assigned to it, and the ancestors of an
    // assigned category that the channel lacks.
    const visibilityService = deps.categoryChannelVisibilityService;
    if (visibilityService) {
      app.get<{ Params: { id: string } }>(
        '/api/v1/admin/catalog/categories/:id/channel-visibility',
        { preHandler: requireAdmin('catalog:read') },
        async (request) => ({ data: await visibilityService.read(request.params.id) }),
      );
    }

    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/categories/:id/url-keys',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({ data: await categoryService.readUrlKeys(request.params.id) }),
    );

    // Feature 214 (ruling OQ-5, `contracts/admin-api.md` §3a) — switch off the 308 an upgrade-renamed
    // category's old spelling answers. The record row is kept; no route creates or edits one.
    app.post<{ Params: { id: string; renameId: string } }>(
      '/api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await categoryService.disableFormerSpelling(request.params.id, request.params.renameId);
        return reply.status(204).send();
      },
    );

    // FR-030 — the operator's undo of that switch-off: `category.former_spelling.disable.undo`, from
    // the revert record the row keeps. 404 `NOT_FOUND` when there is nothing to undo (never
    // disabled, already undone, not this category's row); 409 `VERSION_CONFLICT` when the row
    // changed since the disable, which leaves it alone.
    app.post<{ Params: { id: string; renameId: string } }>(
      '/api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo',
      { preHandler: requireAdmin('catalog:write') },
      async (request): Promise<CategoryFormerSpellingUndoResponse> => {
        const outcome = await categoryService.undoDisableFormerSpelling(request.params.id, request.params.renameId);
        if (outcome.undoStatus !== 'reverted') {
          throw new HttpError(
            409,
            ERROR_CODES.VERSION_CONFLICT,
            'This former spelling of the category changed after it was disabled, so the disable cannot be undone.',
          );
        }
        return { data: { undoStatus: outcome.undoStatus, reverted: outcome.reverted.length, conflicts: outcome.conflicts } };
      },
    );

    // Category page content — the Page Builder document rendered on the
    // storefront category page. A pair of its own rather than a key on the
    // PATCH above and a field on the list: the list is every category at once,
    // and the document may weigh `CATEGORY_CONTENT_MAX_BYTES`.
    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/categories/:id/content',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const content = await categoryService.getContent(request.params.id);
        return { data: { categoryId: request.params.id, content } };
      },
    );

    app.put<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/categories/:id/content',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: putCategoryContentRequestSchema },
      },
      async (request) => {
        const body = putCategoryContentRequestSchema.parse(request.body);
        const content = await categoryService.setContent(request.params.id, body.content);
        return { data: { categoryId: request.params.id, content } };
      },
    );

    app.delete<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/categories/:id',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await categoryService.softDelete(request.params.id);
        return reply.status(204).send();
      },
    );
  }

  // ===== Feature 002 — Attribute Sets =========================================
  // contracts/catalog-002.contract.md → 7 endpoints. Wired only when the
  // composition root supplies `attributeSetService` (test-server.ts +
  // production composition root both do; dev shims may opt out).
  if (deps.attributeSetService) {
    const attrSetService = deps.attributeSetService;

    app.get(
      '/api/v1/admin/catalog/attribute-sets',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const sets = await attrSetService.listSets(await productClauseOf(request));
        return { data: sets };
      },
    );

    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/attribute-sets/:id',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const detail = await attrSetService.getSetDetail(request.params.id, await productClauseOf(request));
        return { data: detail };
      },
    );

    app.post(
      '/api/v1/admin/catalog/attribute-sets',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createAttributeSetRequestSchema },
      },
      async (request, reply) => {
        const body = createAttributeSetRequestSchema.parse(request.body);
        // Feature 054/061 — audited co-transactionally inside the service's
        // `attribute_set.create` Command (no hand audit here, Principle XIII).
        const detail = await attrSetService.createSet(body);
        reply.status(201);
        return { data: detail };
      },
    );

    app.patch<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/attribute-sets/:id',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateAttributeSetRequestSchema },
      },
      async (request) => {
        const body = updateAttributeSetRequestSchema.parse(request.body);
        // Audited co-transactionally via the `attribute_set.update` Command.
        const set = await attrSetService.updateSet(request.params.id, body, await productClauseOf(request));
        return { data: set };
      },
    );

    app.delete<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/attribute-sets/:id',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        // Audited co-transactionally via the `attribute_set.delete` Command.
        await attrSetService.deleteSet(request.params.id, await productClauseOf(request));
        return reply.status(204).send();
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/attribute-sets/:id/attributes',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: assignAttributesRequestSchema },
      },
      async (request) => {
        const body = assignAttributesRequestSchema.parse(request.body);
        // Audited co-transactionally via the `attribute_set.assign_attributes`
        // Command (feature 061 — the bridge write and audit share one tx).
        const detail = await attrSetService.assignAttributes(request.params.id, body, await productClauseOf(request));
        return { data: detail };
      },
    );

    app.delete<{ Params: { id: string; attributeId: string } }>(
      '/api/v1/admin/catalog/attribute-sets/:id/attributes/:attributeId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        // Audited co-transactionally via the `attribute_set.unassign_attribute`
        // Command (no-op deletes stay 204 and are not double-audited).
        await attrSetService.unassignAttribute(
          request.params.id,
          request.params.attributeId,
        );
        return reply.status(204).send();
      },
    );
  }

  // ===== Feature 002 — Gallery admin CRUD (US3) ==============================
  if (deps.galleryService) {
    const gallery = deps.galleryService;

    app.get<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/gallery',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const items = await gallery.list(request.params.productId);
        return { data: items };
      },
    );

    app.post<{ Params: { productId: string }; Querystring: { replace?: string } }>(
      '/api/v1/admin/catalog/products/:productId/gallery',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createGalleryItemRequestSchema },
      },
      async (request, reply) => {
        const body = createGalleryItemRequestSchema.parse(request.body);
        const item = await gallery.create(request.params.productId, body, {
          replaceConflictingLabels: request.query.replace === 'true',
        });
        reply.status(201);
        return { data: item };
      },
    );

    app.patch<{ Params: { productId: string; itemId: string } }>(
      '/api/v1/admin/catalog/products/:productId/gallery/:itemId',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateGalleryItemRequestSchema },
      },
      async (request) => {
        const body = updateGalleryItemRequestSchema.parse(request.body);
        // One audit entry per request (FR-080): the service's `gallery_item.update` Command
        // writes it. Feature 174 (§6) — the position only; roles, alt text and the hidden
        // flag are scoped fields of `PUT …/scoped-values`.
        const item = await gallery.update(request.params.productId, request.params.itemId, body);
        return { data: item };
      },
    );

    // Feature 174 (`contracts/scoped-values-api.md` §6) — 163's `GET` / `PUT …/gallery/channel-roles`
    // are retired; gallery roles at C and C×L are scoped fields of `PUT …/scoped-values`.

    app.delete<{ Params: { productId: string; itemId: string } }>(
      '/api/v1/admin/catalog/products/:productId/gallery/:itemId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        // One audit entry (163 checkpoint F, S-4): the service's `gallery_item.delete`
        // Command writes it, so the route writes none of its own.
        await gallery.delete(request.params.productId, request.params.itemId);
        return reply.status(204).send();
      },
    );

    // Issue #377 — the variants an image shows, all of them in one request and one audit entry.
    app.put<{ Params: { productId: string; itemId: string } }>(
      '/api/v1/admin/catalog/products/:productId/gallery/:itemId/variants',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: setGalleryItemVariantsRequestSchema },
      },
      async (request, reply) => {
        const { variantIds } = setGalleryItemVariantsRequestSchema.parse(request.body);
        const { productId, itemId } = request.params;
        const seen = await adminService.listVariants(await requestVisibility.scopeOf(request), productId);
        await gallery.setVariants(productId, itemId, variantIds, new Set(seen.map(({ id }) => id)));
        return reply.status(204).send();
      },
    );

    app.put<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/gallery/order',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: reorderGalleryRequestSchema },
      },
      async (request, reply) => {
        const body = reorderGalleryRequestSchema.parse(request.body);
        // One audit entry (163 checkpoint F, S-4): the service's `product.media.update`
        // Command writes it, with the order before and after.
        await gallery.reorder(request.params.productId, body.orderedGalleryItemIds);
        return reply.status(204).send();
      },
    );
  }

  // ===== Feature 002 — Attachments admin CRUD (US3) ==========================
  if (deps.attachmentService) {
    const att = deps.attachmentService;
    /** Spec 202 (FR-031) — a type's `usageCount` counts the caller's visible products' attachments only. */
    const attachmentClauseOf = async (request: FastifyRequest): Promise<ProductVisibilityClause> =>
      adminService.productClause(await requestVisibility.scopeOf(request), '"pa"."product_id"');

    app.get(
      '/api/v1/admin/catalog/attachment-types',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({ data: await att.listTypesCounting(await attachmentClauseOf(request)) }),
    );

    app.post(
      '/api/v1/admin/catalog/attachment-types',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createAttachmentTypeRequestSchema },
      },
      async (request, reply) => {
        const body = createAttachmentTypeRequestSchema.parse(request.body);
        const type = await att.createType(body);
        reply.status(201);
        return { data: type };
      },
    );

    app.patch<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/attachment-types/:id',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateAttachmentTypeRequestSchema },
      },
      async (request) => {
        const body = updateAttachmentTypeRequestSchema.parse(request.body);
        const type = await att.updateType(request.params.id, body, await attachmentClauseOf(request));
        return { data: type };
      },
    );

    app.delete<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/attachment-types/:id',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await att.deleteType(request.params.id, !isNarrowed(await requestVisibility.scopeOf(request)));
        return reply.status(204).send();
      },
    );

    app.get<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/attachments',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => ({
        data: await att.listAttachments(request.params.productId),
      }),
    );

    app.post<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/attachments',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createAttachmentRequestSchema },
      },
      async (request, reply) => {
        const body = createAttachmentRequestSchema.parse(request.body);
        // Feature 163 (FR-080) — one audit entry per request: the service's Command
        // writes it, so the route writes none of its own.
        const a = await att.createAttachment(request.params.productId, body);
        reply.status(201);
        return { data: a };
      },
    );

    app.patch<{ Params: { productId: string; attachmentId: string } }>(
      '/api/v1/admin/catalog/products/:productId/attachments/:attachmentId',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateAttachmentRequestSchema },
      },
      async (request) => {
        const body = updateAttachmentRequestSchema.parse(request.body);
        // Feature 163 (FR-080) — one audit entry per request: the service's Command
        // writes it, so the route writes none of its own.
        const a = await att.updateAttachment(
          request.params.productId,
          request.params.attachmentId,
          body,
        );
        return { data: a };
      },
    );

    app.delete<{ Params: { productId: string; attachmentId: string } }>(
      '/api/v1/admin/catalog/products/:productId/attachments/:attachmentId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        // One audit entry (163 checkpoint F, S-4): the service's
        // `product_attachment.delete` Command writes it, so the route writes none.
        await att.deleteAttachment(
          request.params.productId,
          request.params.attachmentId,
        );
        return reply.status(204).send();
      },
    );
  }

  // ===== Feature 043 — Packaging units admin CRUD ===========================
  if (deps.packagingUnitService) {
    const pkg = deps.packagingUnitService;

    app.get<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/packaging-units',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const data = await pkg.list(request.params.productId);
        return { data };
      },
    );

    app.post<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/packaging-units',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createPackagingUnitRequestSchema },
      },
      async (request, reply) => {
        const body = createPackagingUnitRequestSchema.parse(request.body);
        // Feature 163 (FR-080) — one audit entry per request: the service's Command
        // writes it, so the route writes none of its own.
        const unit = await pkg.create(request.params.productId, body);
        reply.status(201);
        return { data: unit };
      },
    );

    app.patch<{ Params: { productId: string; unitId: string } }>(
      '/api/v1/admin/catalog/products/:productId/packaging-units/:unitId',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updatePackagingUnitRequestSchema },
      },
      async (request) => {
        const body = updatePackagingUnitRequestSchema.parse(request.body);
        // Feature 163 (FR-080) — one audit entry per request: the service's Command
        // writes it, so the route writes none of its own.
        const unit = await pkg.update(
          request.params.productId,
          request.params.unitId,
          body,
        );
        return { data: unit };
      },
    );

    app.delete<{ Params: { productId: string; unitId: string } }>(
      '/api/v1/admin/catalog/products/:productId/packaging-units/:unitId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await pkg.delete(request.params.productId, request.params.unitId);
        return reply.status(204).send();
      },
    );

    app.patch<{ Params: { productId: string } }>(
      '/api/v1/admin/catalog/products/:productId/packaging-units/reorder',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: reorderPackagingUnitsRequestSchema },
      },
      async (request) => {
        const body = reorderPackagingUnitsRequestSchema.parse(request.body);
        const data = await pkg.reorder(request.params.productId, body);
        return { data };
      },
    );
  }

  // ===== Feature 002 — Variants admin CRUD ===================================
  // contracts/catalog-002.contract.md / spec.md US2: configurable Products
  // need an admin write surface for Variants. Foundation 001 shipped the
  // ProductVariant entity but no routes.

  // Feature 161 — every variant of a product, as an admin sees it: the
  // storefront's product read (which `ProductEditor` used for its variants)
  // answers an inactive product 410 and an out-of-channel one 404.
  app.get<{ Params: { productId: string } }>(
    '/api/v1/admin/catalog/products/:productId/variants',
    { onRequest: noStore, preHandler: requireAdmin('catalog:read') },
    async (request) => {
      const variants = await adminService.listVariantsWithProblems(await requestVisibility.scopeOf(request), request.params.productId);
      return {
        data: variants.map(({ variant, problems, galleryItemIds }) => ({ ...serializeAdminVariant(variant), problems, galleryItemIds })),
      };
    },
  );

  app.post<{ Params: { productId: string } }>(
    '/api/v1/admin/catalog/products/:productId/variants',
    {
      preValidation: notePriceFields(PRICE_FIELDS_REFUSED_ON_VARIANTS),
      preHandler: requireAdmin('catalog:write'),
      schema: { body: createVariantRequestSchema },
    },
    async (request, reply) => {
      refuseNotedPriceFields(request, 'variant');
      const body = createVariantRequestSchema.parse(request.body);
      const variant = await adminService.createVariant(request.params.productId, body);
      reply.status(201);
      return { data: serializeAdminVariant(variant) };
    },
  );

  app.patch<{ Params: { productId: string; variantId: string } }>(
    '/api/v1/admin/catalog/products/:productId/variants/:variantId',
    {
      preValidation: notePriceFields(PRICE_FIELDS_REFUSED_ON_VARIANTS),
      preHandler: requireAdmin('catalog:write'),
      schema: { body: updateVariantRequestSchema },
    },
    async (request) => {
      refuseNotedPriceFields(request, 'variant');
      const body = updateVariantRequestSchema.parse(request.body);
      const variant = await adminService.updateVariant(
        request.params.productId,
        request.params.variantId,
        body,
      );
      return { data: serializeAdminVariant(variant) };
    },
  );

  app.delete<{ Params: { productId: string; variantId: string } }>(
    '/api/v1/admin/catalog/products/:productId/variants/:variantId',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      await adminService.deleteVariant(
        request.params.productId,
        request.params.variantId,
      );
      return reply.status(204).send();
    },
  );

  // --- Product Links (Feature 002 US4) ----------------------------------

  if (deps.productLinkService) {
    const links = deps.productLinkService;

    app.get<{ Params: { id: string }; Querystring: { kind?: string } }>(
      '/api/v1/admin/catalog/products/:id/links',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        // Spec 208 (R-5) — the admin surface reads every stored kind, `accessory` included.
        const kind = request.query.kind
          ? adminProductLinkKindSchema.parse(request.query.kind)
          : undefined;
        // Spec 202 — a missing product lists no links; a hidden one answers the same.
        if (await requestVisibility.isProductHidden(request, request.params.id)) return { data: [] };
        const rows = await links.listForAdminEditor(request.params.id, kind, hiddenFor(request));
        return { data: rows };
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/links',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: bulkCreateLinksRequestSchema },
      },
      async (request, reply) => {
        const body = bulkCreateLinksRequestSchema.parse(request.body);
        const rows = await links.bulkCreate(request.params.id, body.links, hiddenFor(request));
        reply.status(201);
        return { data: rows };
      },
    );

    app.delete<{ Params: { id: string; linkId: string } }>(
      '/api/v1/admin/catalog/products/:id/links/:linkId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await links.removeLink(request.params.id, request.params.linkId, hiddenFor(request));
        return reply.status(204).send();
      },
    );

    app.put<{ Params: { id: string; kind: string } }>(
      '/api/v1/admin/catalog/products/:id/links/:kind/order',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: reorderLinksRequestSchema },
      },
      async (request) => {
        const kind = adminProductLinkKindSchema.parse(request.params.kind);
        const body = reorderLinksRequestSchema.parse(request.body);
        // Spec 202 — a missing product holds no link, so its first id is refused; a hidden one alike.
        if (await requestVisibility.isProductHidden(request, request.params.id)) {
          throw new HttpError(
            400,
            ERROR_CODES.VALIDATION_FAILED,
            `Link "${body.linkIds[0]}" is not part of (${request.params.id}, ${kind}).`,
          );
        }
        await links.reorderForKind(request.params.id, kind, body.linkIds, hiddenFor(request));
        return { data: { ok: true } };
      },
    );
  }

  // --- Grouped items (Feature 002 US5) ----------------------------------

  if (deps.groupedService) {
    const grouped = deps.groupedService;

    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/grouped-items',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const rows = await grouped.list(request.params.id, hiddenFor(request));
        return { data: rows };
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/grouped-items',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createGroupedItemRequestSchema },
      },
      async (request, reply) => {
        const body = createGroupedItemRequestSchema.parse(request.body);
        const row = await grouped.addItem(
          request.params.id,
          {
            childProductId: body.childProductId,
            quantity: body.quantity,
            ...(body.position !== undefined ? { position: body.position } : {}),
          },
          hiddenFor(request),
        );
        reply.status(201);
        return { data: row };
      },
    );

    app.patch<{ Params: { id: string; itemId: string } }>(
      '/api/v1/admin/catalog/products/:id/grouped-items/:itemId',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateGroupedItemRequestSchema },
      },
      async (request) => {
        const body = updateGroupedItemRequestSchema.parse(request.body);
        const row = await grouped.updateItem(
          request.params.id,
          request.params.itemId,
          {
            ...(body.quantity !== undefined ? { quantity: body.quantity } : {}),
            ...(body.position !== undefined ? { position: body.position } : {}),
          },
          hiddenFor(request),
        );
        return { data: row };
      },
    );

    app.delete<{ Params: { id: string; itemId: string } }>(
      '/api/v1/admin/catalog/products/:id/grouped-items/:itemId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await grouped.removeItem(request.params.id, request.params.itemId, hiddenFor(request));
        return reply.status(204).send();
      },
    );
  }

  // --- Bundle slots + options (Feature 002 US5) -------------------------

  if (deps.bundleService) {
    const bundle = deps.bundleService;

    app.get<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/bundle-slots',
      { preHandler: requireAdmin('catalog:read') },
      async (request) => {
        const rows = await bundle.listSlots(request.params.id, hiddenFor(request));
        return { data: rows };
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/admin/catalog/products/:id/bundle-slots',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createBundleSlotRequestSchema },
      },
      async (request, reply) => {
        const body = createBundleSlotRequestSchema.parse(request.body);
        const row = await bundle.createSlot(request.params.id, {
          name: body.name,
          ...(body.minQuantity !== undefined ? { minQuantity: body.minQuantity } : {}),
          maxQuantity: body.maxQuantity,
          ...(body.position !== undefined ? { position: body.position } : {}),
        });
        reply.status(201);
        return { data: row };
      },
    );

    app.patch<{ Params: { id: string; slotId: string } }>(
      '/api/v1/admin/catalog/products/:id/bundle-slots/:slotId',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: updateBundleSlotRequestSchema },
      },
      async (request) => {
        const body = updateBundleSlotRequestSchema.parse(request.body);
        const row = await bundle.updateSlot(
          request.params.id,
          request.params.slotId,
          {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.minQuantity !== undefined ? { minQuantity: body.minQuantity } : {}),
            ...(body.maxQuantity !== undefined ? { maxQuantity: body.maxQuantity } : {}),
            ...(body.position !== undefined ? { position: body.position } : {}),
          },
        );
        return { data: row };
      },
    );

    app.delete<{ Params: { id: string; slotId: string } }>(
      '/api/v1/admin/catalog/products/:id/bundle-slots/:slotId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await bundle.deleteSlot(request.params.id, request.params.slotId);
        return reply.status(204).send();
      },
    );

    app.post<{ Params: { id: string; slotId: string } }>(
      '/api/v1/admin/catalog/products/:id/bundle-slots/:slotId/options',
      {
        preHandler: requireAdmin('catalog:write'),
        schema: { body: createBundleSlotOptionRequestSchema },
      },
      async (request, reply) => {
        const body = createBundleSlotOptionRequestSchema.parse(request.body);
        const row = await bundle.addOption(
          request.params.id,
          request.params.slotId,
          {
            optionProductId: body.optionProductId,
            ...(body.defaultQuantity !== undefined
              ? { defaultQuantity: body.defaultQuantity }
              : {}),
            ...(body.position !== undefined ? { position: body.position } : {}),
          },
          hiddenFor(request),
        );
        reply.status(201);
        return { data: row };
      },
    );

    app.delete<{ Params: { id: string; slotId: string; optionId: string } }>(
      '/api/v1/admin/catalog/products/:id/bundle-slots/:slotId/options/:optionId',
      { preHandler: requireAdmin('catalog:write') },
      async (request, reply) => {
        await bundle.removeOption(request.params.id, request.params.slotId, request.params.optionId, hiddenFor(request));
        return reply.status(204).send();
      },
    );
  }
}

function serializeAdminProduct(p: Product) {
  return {
    id: p.id,
    sku: p.sku,
    slug: p.slug,
    type: p.type,
    status: p.status,
    name: p.name,
    description: p.description,
    visibility: p.visibility,
    stockMode: p.stockMode ?? null,
    attributeValues: p.attributeValues,
    allowedOrganizationIds: p.allowedOrganizationIds ?? [],
    // Feature 002 (T034) — surface the wired Attribute Set so the
    // admin Product editor can render the selector with the right
    // initial value.
    attributeSetId: p.attributeSetId,
    // Feature 002 — virtual product download fields.
    downloadAssetId: p.downloadAssetId ?? null,
    downloadUrl: p.downloadUrl ?? null,
    // Feature 010 — inventory module per-product stock flags.
    manageStock: p.manageStock,
    backorderEnabled: p.backorderEnabled,
    lowStockThreshold: p.lowStockThreshold ?? null,
    lowStockThresholdMode: p.lowStockThresholdMode,
    fulfilmentStrategy: p.fulfilmentStrategy ?? null,
    fulfilmentStrategyWarehouseOrder: p.fulfilmentStrategyWarehouseOrder ?? null,
    // Feature 155 (FR-001, FR-003) — the order rules, as stored (any type).
    minOrderQuantity: p.minOrderQuantity ?? null,
    returnable: p.returnable,
    // Feature 022 — surface so the Bulk Edit summary and the single-
    // product editor can render the archived state.
    archivedAt: p.archivedAt ? p.archivedAt.toISOString() : null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function serializeAdminAttribute(
  a: CatalogAttributeView,
  optionValues: string[] | null = null,
) {
  const api = dbToApiAttributeType(a.valueType, a.displayAsSlider);
  return {
    id: a.id,
    key: a.key,
    label: a.label,
    labelDefault: a.labelDefault,
    // API-form (feature 002 T013/T021/T022): admin UI can read either
    // `type` or the legacy `valueType` — both are emitted.
    type: api.type,
    numericKind: api.numericKind,
    valueType: a.valueType,
    // Feature 012 — legacy projection of the option rows (callers that
    // need the rich shape use the dedicated /attributes/:id/options
    // endpoints). Null when the attribute has no options or the caller
    // didn't fetch them.
    enumValues: optionValues,
    isSearchable: a.isSearchable,
    isFilterable: a.isFilterable,
    isVariantAxis: a.isVariantAxis,
    displayAsSlider: a.displayAsSlider,
    isComparable: a.isComparable,
    isRequired: a.isRequired,
    isPromoRule: a.isPromoRule,
    isPriceRule: a.isPriceRule,
    filterPosition: a.filterPosition,
    isVisibleOnProductPage: a.isVisibleOnProductPage,
    // Feature 022 — gates appearance in the Products Bulk Edit dialog.
    massEditable: a.massEditable,
    // Feature 039 — gates participation in Quick Order search.
    quickSearchable: a.quickSearchable,
    // Feature 061 (additive) — id of the backing product-host Custom Field
    // definition (adminAttributeResponseSchema.customFieldDefinitionId).
    customFieldDefinitionId: a.customFieldDefinitionId,
    // Feature 174 (R15) — the scope flag the attribute editor edits and the levels it derives.
    scopable: a.scopable,
    scopeLevels: [...a.scopeLevels],
    // Feature 175 (FR-036) — the backing definition's admin access.
    adminAccess: a.adminAccess ?? 'edit',
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

function serializeAdminVariant(v: ProductVariant) {
  return {
    id: v.id,
    parentProductId: v.parentProductId,
    sku: v.sku,
    variantAttributeValues: v.variantAttributeValues,
    stockLevel: v.stockLevel ?? null,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

function serializeAdminCategory(c: Category) {
  return {
    id: c.id,
    parentCategoryId: c.parentCategoryId ?? null,
    name: c.name,
    slug: c.slug,
    sortOrder: c.sortOrder,
    // Feature 068 — the admin tree lists inactive categories too, so the
    // operator can see (and undo) what is hidden from customers.
    isActive: c.isActive,
    mainImageAssetId: c.mainImageAssetId ?? null,
    customFieldValues: c.customFieldValues ?? {},
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/**
 * `specs/208-quote-line-editing/` R-8 — the admin list's repeatable `filter[attr.<key>]=<value>` query
 * parameters, as {@link adminProductAttributeFiltersSchema} entries in the order the keys arrive. The
 * keys are read off the parameter names (`filter[attr.__proto__]` is a plain string key here), and the
 * caps (keys, values per key, terms in total) are refused with `400 VALIDATION_FAILED`. Whether a key is
 * filterable, and whether each value fits its type, is the service's to check.
 */
function parseAdminAttributeFilters(query: unknown): AdminProductAttributeFilters | undefined {
  const entries: Array<{ key: string; values: string[] }> = [];
  for (const [name, raw] of Object.entries((query ?? {}) as Record<string, unknown>)) {
    const match = /^filter\[attr\.(.+)\]$/.exec(name);
    if (!match || match[1] === undefined) continue;
    const values = (Array.isArray(raw) ? raw : [raw]).map((v) => String(v));
    entries.push({ key: match[1], values });
  }
  if (entries.length === 0) return undefined;
  const parsed = adminProductAttributeFiltersSchema.safeParse(entries);
  if (!parsed.success) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      `Invalid attribute filter: ${parsed.error.issues[0]?.message ?? 'malformed'}.`,
      { field: 'filter[attr]' },
    );
  }
  return parsed.data;
}
