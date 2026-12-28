import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createProductRequestSchema, upsertProductRequestSchema } from '@endora-commerce/contracts';
import type { CatalogQueryService } from './services/catalog-query.service.js';
import type { CatalogAdminService } from './services/catalog-admin.service.js';
import type { AttributeSetService } from './services/attribute-set.service.js';
import { noteSentBody, refuseNotedFieldsWrittenElsewhere } from './services/product-request-fields.js';
import { Product } from './entities/product.entity.js';
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * API-key catalog routes (T071) — external integrations (PIM sync, ERP).
 *
 * - PUT /catalog/products/by-sku/:sku — upsert by SKU. Convenience for PIM
 *   integrations that don't track our internal UUIDs.
 * - GET /catalog/products?changedSince=… is already handled by the public
 *   listProducts surface (it accepts the changedSince query param). API-key
 *   auth gates that surface in production via the api_keys module (US7).
 *
 * Today the gate is a no-op preHandler because the api_keys module ships in
 * US7. The route is wired now so PIM integrations can hit it once the gate
 * tightens.
 */

export interface CatalogApiKeyDeps {
  queryService: CatalogQueryService;
  adminService: CatalogAdminService;
  /**
   * Feature 002 — read-only AttributeSet surface for api-key clients
   * (PIM / ERP integrations sync per-product attribute schemas). Optional
   * so dev/test composition roots can wire it progressively.
   */
  attributeSetService?: AttributeSetService;
  emFactory: () => EntityManager;
  /** Pre-handler that asserts api-key + scope; defaults to allow-all. */
  requireApiKey?: (
    scope: string,
  ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

const PASS_THROUGH = (): ((req: FastifyRequest, reply: FastifyReply) => Promise<void>) =>
  async () => {
    // no-op gate — replaced by the api_keys module in US7
  };

export async function registerCatalogApiKeyRoutes(
  app: FastifyInstance,
  deps: CatalogApiKeyDeps,
): Promise<void> {
  const requireApiKey = deps.requireApiKey ?? (() => PASS_THROUGH());

  app.put<{ Params: { sku: string } }>(
    '/api/v1/catalog/products/by-sku/:sku',
    {
      preValidation: noteSentBody,
      preHandler: requireApiKey('catalog:write'),
      schema: { body: upsertProductRequestSchema },
    },
    async (request, reply) => {
      refuseNotedFieldsWrittenElsewhere(request);
      const sku = request.params.sku;
      // `extensions` (`specs/193-admin-form-extensions/` FR-127) is the admin form's slot
      // values; this integration upsert is no admin form, so it hands no module a slice — the
      // member is dropped, as it was stripped before the body schema had it.
      const { extensions: _formSlots, ...body } = upsertProductRequestSchema.parse(request.body);
      // The path SKU wins over body SKU (path is the resource identifier).
      const payload = { ...body, sku };

      const em = deps.emFactory();
      // Issue #693 — a deleted product does not hold its SKU: the call creates a new one.
      const existing = await em.findOne(Product, { sku, deletedAt: null });
      if (existing) {
        // Feature 163 (S-W3, Constitution XIII) — the audited Command, naming the key
        // in its entry. No completeness mode is passed: an integration is never gated (A-6).
        // Issue #3600 — a virtual product's body names exactly one of file and address, or neither:
        // with one, the other is none, so a switch is one call; with neither, what is stored stays.
        const namesDownload = payload.downloadAssetId !== undefined || payload.downloadUrl !== undefined;
        const update =
          payload.type === 'virtual' && namesDownload
            ? { ...payload, downloadAssetId: payload.downloadAssetId ?? null, downloadUrl: payload.downloadUrl ?? null }
            : payload;
        const updated = await deps.adminService.updateProductAudited(existing.id, update, {
          apiKeyId: apiKeyIdOf(request),
        });
        reply.status(200);
        return { data: updated };
      }
      const created = await deps.adminService.createProduct(
        createProductRequestSchema.parse({ ...payload, description: payload.description || null }),
      );
      reply.status(201);
      return { data: created };
    },
  );

  // ===== Feature 002 — Attribute Sets read surface ===========================
  // contracts/catalog-002.contract.md: integrations may need to know which
  // attributes apply to which Sets when syncing PIM data. Read-only, scoped
  // to `catalog:read`.
  if (deps.attributeSetService) {
    const attrSetService = deps.attributeSetService;

    app.get(
      '/api/v1/catalog/attribute-sets',
      { preHandler: requireApiKey('catalog:read') },
      async () => {
        // Spec 202 — a connector holds no admin scope: every product counts.
        const sets = await attrSetService.listSets(null);
        return { data: sets };
      },
    );

    app.get<{ Params: { id: string } }>(
      '/api/v1/catalog/attribute-sets/:id',
      { preHandler: requireApiKey('catalog:read') },
      async (request) => {
        // Feature 172 (FR-042) — content attributes are not offered for mapping.
        const detail = await attrSetService.getSetDetail(request.params.id, null, { includeContent: false });
        return { data: detail };
      },
    );
  }
}

/**
 * The API key the request authenticated with, or `null`. `request.actor` is a
 * `declare module 'fastify'` augmentation owned by `auth` / `api_keys`; it is
 * narrowed locally for the same reason `routes.external.ts` does.
 */
function apiKeyIdOf(request: FastifyRequest): string | null {
  const actor = (request as FastifyRequest & { actor?: unknown }).actor as
    | { kind: string; apiKeyId?: string | null }
    | undefined;
  return actor?.kind === 'api_key' ? (actor.apiKeyId ?? null) : null;
}
