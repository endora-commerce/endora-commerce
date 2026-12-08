import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type BulkUpdateProductsRequest,
  type PatchProductScopesRequest,
  type ScopeCompletenessGateMode,
  type ScopeWarning,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { CatalogAdminService} from './catalog-admin.service.js';
import { type AdminAuditContext } from './catalog-admin.service.js';
import { Product } from '../entities/product.entity.js';
import { ProductChannelScope } from '../entities/product-channel-scope.entity.js';
import type { AdminProductReadScope } from './admin-product-visibility.js';
import type { ScopeWriteOptions } from './product-scopes.service.js';

/**
 * Feature 022 — Products Bulk Edit.
 *
 * Composes existing module-public services to apply a sparse field-patch
 * to a selection of products and report a per-product outcome. Honours:
 *
 *  - Per-product atomicity (each product writes inside its own transaction).
 *  - No batch abort: a single failure does NOT roll back other products.
 *  - One summary `audit_logs` row per bulk operation; each product's write
 *    is the `product.bulk_update.item` Command
 *    (`CatalogAdminService.updateProductForBulkEdit`: the single-product
 *    `product.update` write under an action no module hook can attach to,
 *    `specs/193-admin-form-extensions/` D-300.8; issue #241), the Archive Command or the
 *    bulk Restore Command (`product.bulk_update.restore`) for `fields.archived` (feature 163),
 *    or the bulk scope Command (`product.bulk_update.scoped_status`) for `fields.scopedStatus` —
 *    its own audit entry, none when it changed nothing. None of them is hookable (FR-113): the
 *    run is reversible, so no module hook may act on it.
 *  - Never switches on a product that is on a governed sales channel
 *    (`specs/202-product-visibility-rules/` FR-059, owner 2026-11-30): its write is not hookable,
 *    so the website rule could not take the product off the channel until it re-admits it — a
 *    global status to active, a Restore of an active product, or a channel status to active on
 *    that channel. Such a product fails as `governed_reactivation`; the operator changes it in the
 *    product editor, whose write the rule does see. Governed is the kernel's answer, "nothing" while the
 *    governing module is off (FR-073).
 */

export interface BulkUpdateOutcome {
  productId: string;
  status: 'succeeded' | 'skipped' | 'failed';
  reason?:
    | 'attribute_not_in_set'
    | 'validation_failed'
    | 'permission_denied'
    | 'concurrent_modification'
    | 'product_not_found'
    | 'scope_invalid'
    | 'completeness_gate'
    | 'governed_reactivation';
  details?: { code?: string; message?: string; attribute?: string };
  changedFields?: string[];
}

export interface BulkUpdateResult {
  bulkOperationId: string;
  summary: {
    succeeded: number;
    skipped: number;
    failed: number;
    total: number;
  };
  results: BulkUpdateOutcome[];
}

/** `fields.scopedStatus` of a bulk request (FR-050). */
type BulkScopedStatus = NonNullable<BulkUpdateProductsRequest['fields']['scopedStatus']>;

/**
 * Feature 163 (FR-050) — the one scope a bulk scoped-status edit writes, as the
 * scopes PATCH body: the channel row's `status` when `languageCode` is `null`, else
 * one language status; `inherit` removes the override (FR-012).
 */
export function scopedStatusPatch(field: BulkScopedStatus): PatchProductScopesRequest {
  // Feature 174 (FR-116) — the scopes PATCH takes the write encoding: `{ inherit: true }` removes.
  const status = field.value === 'inherit' ? { inherit: true as const } : field.value;
  return {
    channels: [
      field.languageCode === null
        ? { channelId: field.channelId, status }
        : { channelId: field.channelId, languageStatuses: [{ languageCode: field.languageCode, status }] },
    ],
  };
}

/**
 * Feature 163 (FR-050–FR-052) — the scope write a bulk scoped-status edit runs per
 * product: `ProductScopesService.writeStatusForBulkEdit`, the operator's audited scope Command
 * under `product.bulk_update.scoped_status`, which is not hookable (spec 193 FR-113) (row lock,
 * `409 VERSION_CONFLICT` on a residual race, `product.updated.v1` `['scopedStatus']` after
 * commit). `beforeWrite` is asked on the Command's em after the row lock, before any write.
 */
export interface BulkScopedStatusWriter {
  writeStatusForBulkEdit(
    productId: string,
    request: PatchProductScopesRequest,
    options?: ScopeWriteOptions & { beforeWrite?: ((em: EntityManager) => Promise<void>) | undefined },
  ): Promise<{ changedFields: string[]; warnings: ScopeWarning[] }>;
}

/** The developer message of `PRODUCT_REACTIVATION_GOVERNED`; the admin shows its own translated reason. */
function governedReactivationMessage(rule: string): string {
  return (
    `This product is on a sales channel whose products follow the rule "${rule}", so a bulk edit cannot switch it on. ` +
    'Make this change in the product editor.'
  );
}

const MAX_BATCH_SIZE = 200;
const RECOMMENDED_SPLIT_INTO = 100;
/** How often the async worker path is told how far the run has progressed. */
const PROGRESS_REPORT_EVERY = 25;

export interface BulkUpdateProgress {
  processed: number;
  total: number;
  succeeded: number;
  skipped: number;
  failed: number;
}

export interface BulkUpdateOptions {
  /**
   * Skip the synchronous MAX_BATCH_SIZE guard. Set by the queued worker
   * path, which is allowed to process arbitrarily large selections off
   * the request thread.
   */
  skipBatchLimit?: boolean;
  /**
   * Invoked periodically (every {@link PROGRESS_REPORT_EVERY} products and
   * once at the end) so the worker can persist live progress counters.
   */
  onProgress?: (progress: BulkUpdateProgress) => Promise<void> | void;
}

export class CatalogBulkUpdateService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly catalogAdmin: CatalogAdminService,
    private readonly salesChannelMembership?: SalesChannelMembershipPort,
    private readonly auditLog?: AuditPort,
    /** Feature 163 (FR-050) — absent, a `scopedStatus` edit fails per product. */
    private readonly scopes?: BulkScopedStatusWriter,
  ) {}

  /**
   * Apply `req.fields` to every product in `req.productIds`.
   *
   * Pre-flight (rejects whole request):
   *   - productIds.length > 200            → BULK_TOO_LARGE
   *   - attributeValues key not flagged    → ATTRIBUTE_NOT_MASS_EDITABLE
   *     mass_editable=true
   *
   * Per-product outcomes:
   *   - succeeded                          → all touched fields applied
   *   - skipped, product_not_found         → product id missing in DB
   *   - skipped, attribute_not_in_set      → one of the requested
   *                                          attribute keys is not in
   *                                          the product's attribute set
   *                                          AND no other field changed
   *   - failed,  validation_failed         → any other write rejection
   */
  async bulkUpdate(
    scope: AdminProductReadScope,
    req: BulkUpdateProductsRequest,
    auditCtx?: AdminAuditContext,
    opts?: BulkUpdateOptions,
  ): Promise<BulkUpdateResult> {
    // Issue #241 — fail closed: without the Command Bus every product write below
    // would be the unaudited fallback, so the run is refused before anything is read.
    if (!this.catalogAdmin.hasCommandBus()) {
      throw new Error(
        'CatalogBulkUpdateService: no Command Bus is composed, so a bulk edit cannot audit its product writes; refusing to run.',
      );
    }
    // The synchronous request path caps the selection at MAX_BATCH_SIZE so a
    // single HTTP call never blocks on thousands of writes. The asynchronous
    // worker path (queued bulk operations) passes `skipBatchLimit` because it
    // already chunks progress reporting and runs off the request thread.
    if (!opts?.skipBatchLimit && req.productIds.length > MAX_BATCH_SIZE) {
      throw new HttpError(
        400,
        ERROR_CODES.BULK_TOO_LARGE,
        `productIds.length=${req.productIds.length} exceeds maxBatchSize=${MAX_BATCH_SIZE}`,
        { maxBatchSize: MAX_BATCH_SIZE, recommendedSplitInto: RECOMMENDED_SPLIT_INTO },
      );
    }

    // Spec 202 T067 — a channel a website rule governs is refused before any write. The queued
    // worker skips it: a channel governed since the enqueue fails per product (`onGoverned`).
    if (!opts?.skipBatchLimit) await this.assertNoGovernedChannel(req.fields);

    // Pre-flight: every attributeValues key MUST be flagged mass_editable=true.
    // This is a client-side bug (the dialog should never offer a non-flagged
    // attribute), so the whole batch is rejected before any per-product write.
    if (req.fields.attributeValues && Object.keys(req.fields.attributeValues).length > 0) {
      await this.assertAllAttributesAreMassEditable(
        Object.keys(req.fields.attributeValues),
      );
    }

    const bulkOperationId = randomUUID();
    const results: BulkUpdateOutcome[] = [];
    // Feature 163 (FR-061) — a status edit, global or scoped, runs the completeness
    // gate in the platform's mode, read once for the whole run.
    const completeness =
      req.fields.status !== undefined || req.fields.scopedStatus !== undefined
        ? await this.catalogAdmin.completenessMode()
        : undefined;

    const total = req.productIds.length;
    let processed = 0;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    for (const productId of req.productIds) {
      const outcome = await this.applyToOneProduct(scope, productId, req, completeness);
      results.push(outcome);
      processed += 1;
      if (outcome.status === 'succeeded') succeeded += 1;
      else if (outcome.status === 'skipped') skipped += 1;
      else failed += 1;
      if (
        opts?.onProgress &&
        (processed % PROGRESS_REPORT_EVERY === 0 || processed === total)
      ) {
        await opts.onProgress({ processed, total, succeeded, skipped, failed });
      }
    }

    const summary = {
      succeeded: results.filter((r) => r.status === 'succeeded').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed').length,
      total: results.length,
    };

    await this.recordSummaryAudit(bulkOperationId, req, results, summary, auditCtx);

    return { bulkOperationId, summary, results };
  }

  // --------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------

  private async assertAllAttributesAreMassEditable(keys: string[]): Promise<void> {
    // Feature 061 — the flag lives on the extension; the key on the definition.
    // Read through the composed view (catalog's sanctioned attribute read).
    const views = await this.catalogAdmin.listAttributes();
    const byKey = new Map(views.map((v) => [v.key, v]));
    for (const key of keys) {
      const view = byKey.get(key);
      if (!view || !view.massEditable) {
        throw new HttpError(
          400,
          ERROR_CODES.ATTRIBUTE_NOT_MASS_EDITABLE,
          `attribute_not_mass_editable`,
          { attribute: key },
        );
      }
    }
  }

  private async applyToOneProduct(
    scope: AdminProductReadScope,
    productId: string,
    req: BulkUpdateProductsRequest,
    completeness: ScopeCompletenessGateMode | undefined,
  ): Promise<BulkUpdateOutcome> {
    const em = this.emFactory();
    if (!isUuidShape(productId)) {
      return { productId, status: 'skipped', reason: 'product_not_found' };
    }
    const product = await em.findOne(Product, { id: productId });
    if (!product) {
      return { productId, status: 'skipped', reason: 'product_not_found' };
    }
    // Spec 202 (FR-033, TM-3 (2)) — re-checked per product at its write, for the caller (or, in
    // the worker, the requester) as of now: a product hidden from them is a product not found.
    if (await this.catalogAdmin.isProductHidden(scope, productId)) {
      return { productId, status: 'skipped', reason: 'product_not_found' };
    }

    // Feature 163 (FR-053, research R30.3) — bulk Archive / Restore. `archived` is
    // alone in its request (the schema refuses it beside any other field), and each
    // product runs its own Command — never `updateProduct` — so it gets its own
    // `product.archive` / `product.bulk_update.restore` entry and its own events. A
    // product already in the requested state is `succeeded` with no change, no
    // entry and no event (O-6). Spec 202 (FR-059) and `specs/193-admin-form-extensions/`
    // (FR-113) — the restore is not hookable, so it refuses, inside its Command, a restore that
    // would switch on a product on a governed channel.
    if (req.fields.archived !== undefined) {
      try {
        const { changed } = req.fields.archived
          ? await this.catalogAdmin.archiveProduct(productId)
          : await this.catalogAdmin.restoreProductForBulkEdit(productId, {
              beforeReactivation: (txEm) => this.refuseGovernedReactivation(txEm, productId),
            });
        return { productId, status: 'succeeded', changedFields: changed ? ['archivedAt'] : [] };
      } catch (err) {
        return this.classifyPerProductError(productId, err);
      }
    }

    // Spec 202 (FR-059, OQ-F) — a channel status to active on a governed channel the product is on,
    // refused before anything of this product is written (the item Command below included). The
    // scope Command asks again on its own transaction, after its row lock (`applyScopedStatus`).
    const fields = req.fields;
    if (fields.scopedStatus) {
      // Per product, like every other step: a governor that cannot answer fails this product
      // (closed — nothing of it is written), never the whole inline request or queued run.
      try {
        const governed = await this.governedScopedReactivation(em, product, fields.scopedStatus);
        if (governed) return this.governedReactivationOutcome(productId, governed);
      } catch (err) {
        return this.classifyPerProductError(productId, err);
      }
    }

    // Partition attributeValues into those allowed for the product's set
    // and those that must be skipped. Build the partial UpdateProductRequest.
    const partial: Record<string, unknown> = {};
    let touchedAny = false;
    let attributeSkipReason: { attribute: string } | null = null;

    if (fields.status !== undefined) {
      partial.status = fields.status;
      touchedAny = true;
    }
    if (fields.visibility !== undefined) {
      partial.visibility = fields.visibility;
      touchedAny = true;
    }
    // Feature 155 (FR-003) — "Set returnable". Audited per product by the
    // `product.bulk_update.item` Command below, whose before/after carry the flag.
    if (fields.returnable !== undefined) {
      partial.returnable = fields.returnable;
      touchedAny = true;
    }

    // Attribute Set — assign (or clear, with null) on every selected product.
    if (fields.attributeSetId !== undefined) {
      partial.attributeSetId = fields.attributeSetId;
      touchedAny = true;
    }

    // Categories — translate {mode, categoryIds} into the partial's
    // categoryIds field (which the single-product PATCH treats as the
    // canonical set when present). For `add` mode, union the target with
    // current memberships before passing through.
    if (fields.categories) {
      if (fields.categories.mode === 'replace') {
        partial.categoryIds = fields.categories.categoryIds;
      } else if (fields.categories.mode === 'remove') {
        const current = await this.readCurrentCategoryIds(em, productId);
        const toRemove = new Set(fields.categories.categoryIds);
        partial.categoryIds = current.filter((id) => !toRemove.has(id));
      } else {
        const current = await this.readCurrentCategoryIds(em, productId);
        const union = Array.from(new Set([...current, ...fields.categories.categoryIds]));
        partial.categoryIds = union;
      }
      touchedAny = true;
    }

    // Attribute values — drop keys that are not in this product's set;
    // surface a skip reason if NO other field is being touched and EVERY
    // attribute write would be dropped.
    if (fields.attributeValues && Object.keys(fields.attributeValues).length > 0) {
      const allowedKeys = await this.readAllowedAttributeKeys(em, product.attributeSetId);
      const allowed: Record<string, unknown> = {};
      const dropped: string[] = [];
      for (const [k, v] of Object.entries(fields.attributeValues)) {
        if (allowedKeys.has(k)) {
          allowed[k] = v;
        } else {
          dropped.push(k);
        }
      }
      if (Object.keys(allowed).length > 0) {
        partial.attributeValues = allowed;
        touchedAny = true;
      }
      if (
        dropped.length > 0 &&
        Object.keys(allowed).length === 0 &&
        fields.status === undefined &&
        fields.visibility === undefined &&
        fields.returnable === undefined &&
        fields.categories === undefined &&
        fields.salesChannels === undefined &&
        fields.attributeSetId === undefined &&
        fields.scopedStatus === undefined
      ) {
        // Nothing else to do for this product and at least one attribute
        // was skipped — report skip with the first dropped key for
        // visibility in the response.
        attributeSkipReason = { attribute: dropped[0]! };
      }
    }

    // The `product.bulk_update.item` Command (status / visibility / returnable / categories /
    // attributeValues): one transaction and one audit entry per product, as a
    // single edit — never the unaudited `updateProduct` (issue #241, Principle XIII) — and
    // never `product.update`, whose module hooks must not see a reversible bulk edit (D-300.8).
    // Its actor is the ambient one: the admin on the inline path, the requester the
    // worker acts for on the queued one (S-W2).
    let changedFields: string[] = [];
    const warnings: ScopeWarning[] = [];
    if (touchedAny) {
      try {
        await this.catalogAdmin.updateProductForBulkEdit(
          productId,
          partial as unknown as Parameters<CatalogAdminService['updateProductForBulkEdit']>[1],
          {
            completeness,
            warnings,
            // Spec 202 (FR-059) — asked inside the item Command when it switches the product on.
            beforeReactivation: (txEm) => this.refuseGovernedReactivation(txEm, productId),
          },
        );
        // The service tracks changedFields internally; from the caller's
        // perspective we report the set of fields we *attempted* to write
        // (the audit row has the canonical changedFields).
        changedFields = Object.keys(partial);
      } catch (err) {
        return this.classifyPerProductError(productId, err);
      }
    }

    // Sales channels run AFTER the product update because they live on a
    // different bridge table and use a dedicated service.
    if (fields.salesChannels && this.salesChannelMembership) {
      try {
        const changed = await this.applySalesChannels(
          productId,
          fields.salesChannels.mode,
          fields.salesChannels.channelIds,
        );
        if (changed) {
          changedFields = Array.from(new Set([...changedFields, 'salesChannels']));
        }
      } catch (err) {
        return this.classifyPerProductError(productId, err);
      }
    }

    // Feature 163 (FR-050, FR-051) — the status at one scope, after the channel
    // memberships so a run that also adds the channel writes into it. A scope the
    // product cannot hold skips the product (never adds it to the channel).
    if (fields.scopedStatus) {
      const scoped = await this.applyScopedStatus(productId, fields.scopedStatus, completeness, warnings);
      if (scoped.status !== 'succeeded') return scoped;
      changedFields = Array.from(new Set([...changedFields, ...(scoped.changedFields ?? [])]));
    }

    if (changedFields.length === 0 && attributeSkipReason) {
      return {
        productId,
        status: 'skipped',
        reason: 'attribute_not_in_set',
        details: attributeSkipReason,
      };
    }

    // Surface the skipped attribute when other fields *did* succeed — not strictly
    // required by the contract but useful to the admin — and, feature 163 (FR-060,
    // `warn`), the gate's warning (`admin-scopes-api.md` §4); merged, so neither hides
    // the other (checkpoint C code review, N4).
    const details = {
      ...(attributeSkipReason ? { ...attributeSkipReason, message: 'attribute_not_in_set' } : {}),
      ...(warnings.length > 0 ? { code: ERROR_CODES.SCOPE_INCOMPLETE } : {}),
    };
    return {
      productId,
      status: 'succeeded',
      changedFields,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    };
  }

  private async applyScopedStatus(
    productId: string,
    field: BulkScopedStatus,
    completeness: ScopeCompletenessGateMode | undefined,
    warnings: ScopeWarning[],
  ): Promise<BulkUpdateOutcome> {
    if (!this.scopes) {
      return {
        productId,
        status: 'failed',
        reason: 'validation_failed',
        details: { message: 'Scoped status is not available in this composition.' },
      };
    }
    try {
      const written = await this.scopes.writeStatusForBulkEdit(productId, scopedStatusPatch(field), {
        ...(completeness ? { completeness } : {}),
        // Spec 202 (FR-059) — the scope write is not hookable (FR-113): the refusal runs inside it.
        beforeWrite: async (txEm) => {
          const product = await txEm.findOne(Product, { id: productId });
          const governed = product ? await this.governedScopedReactivation(txEm, product, field, { inTransaction: true }) : null;
          if (governed) {
            throw new HttpError(409, ERROR_CODES.PRODUCT_REACTIVATION_GOVERNED, governedReactivationMessage(governed.rule), governed);
          }
        },
      });
      warnings.push(...written.warnings);
      return { productId, status: 'succeeded', changedFields: written.changedFields };
    } catch (err) {
      rethrowIfModuleDisabled(err);
      if (err instanceof HttpError && err.code === ERROR_CODES.SCOPE_INVALID) {
        return { productId, status: 'skipped', reason: 'scope_invalid', details: { code: err.code, message: err.message } };
      }
      if (err instanceof HttpError && err.code === ERROR_CODES.VERSION_CONFLICT) {
        return {
          productId,
          status: 'failed',
          reason: 'concurrent_modification',
          details: { code: err.code, message: err.message },
        };
      }
      return this.classifyPerProductError(productId, err);
    }
  }

  private classifyPerProductError(productId: string, err: unknown): BulkUpdateOutcome {
    // The per-product tolerance is right — one product that fails validation
    // must not abandon the other 4 999 — but a presence answer is not per
    // product. `ModuleDisabledError` is an `HttpError`, so without this line it
    // classified as `validation_failed` on every row, and the report read as a
    // data problem in the catalogue rather than a module that is off. Placed
    // here rather than at the two call sites so a third one inherits it.
    rethrowIfModuleDisabled(err);
    if (err instanceof HttpError) {
      if (err.code === ERROR_CODES.PRODUCT_REACTIVATION_GOVERNED) {
        return { productId, status: 'failed', reason: 'governed_reactivation', details: { code: err.code, message: err.message } };
      }
      if (err.code === ERROR_CODES.PRODUCT_NOT_FOUND) {
        return { productId, status: 'skipped', reason: 'product_not_found' };
      }
      // Feature 163 (FR-061, US6 #4) — `refuse` mode: the product is skipped and
      // reported, the others still change.
      if (err.code === ERROR_CODES.SCOPE_INCOMPLETE) {
        return {
          productId,
          status: 'skipped',
          reason: 'completeness_gate',
          details: { code: err.code, message: err.message },
        };
      }
      return {
        productId,
        status: 'failed',
        reason: 'validation_failed',
        details: { code: err.code, message: err.message },
      };
    }
    return {
      productId,
      status: 'failed',
      reason: 'validation_failed',
      details: { message: err instanceof Error ? err.message : String(err) },
    };
  }

  private async readCurrentCategoryIds(
    em: EntityManager,
    productId: string,
  ): Promise<string[]> {
    const rows = await em
      .getConnection()
      .execute<Array<{ category_id: string }>>(
        `select category_id from product_categories where product_id = ?`,
        [productId],
        'all',
        em.getTransactionContext(),
      );
    return rows.map((r) => r.category_id);
  }

  private async readAllowedAttributeKeys(
    em: EntityManager,
    attributeSetId: string,
  ): Promise<Set<string>> {
    // Feature 061 — set membership is definition-keyed; keys come from the
    // composed view.
    const rows = await em
      .getConnection()
      .execute<Array<{ custom_field_definition_id: string }>>(
        `select custom_field_definition_id from attribute_set_attributes ` +
          `where attribute_set_id = ?`,
        [attributeSetId],
        'all',
        em.getTransactionContext(),
      );
    const views = await this.catalogAdmin.listAttributes();
    const keyByDefinitionId = new Map(views.map((v) => [v.customFieldDefinitionId, v.key]));
    return new Set(
      rows
        .map((r) => keyByDefinitionId.get(r.custom_field_definition_id))
        .filter((k): k is string => k !== undefined),
    );
  }

  /**
   * Spec 202 T067 (FR-055, R-10) — the enqueue-time refusal: a request whose sales-channel edit
   * names a channel a membership governor governs is `409 CHANNEL_MEMBERSHIP_GOVERNED` before
   * anything is applied or queued. Details carry the channel and the rule's label, never a product
   * (FR-082). The kernel answers "not governed" while the governing module is off (FR-073).
   */
  async assertNoGovernedChannel(fields: BulkUpdateProductsRequest['fields']): Promise<void> {
    if (!fields.salesChannels || !this.salesChannelMembership) return;
    for (const channelId of new Set(fields.salesChannels.channelIds)) {
      const governed = await this.salesChannelMembership.isGoverned('product', channelId);
      if (governed === null) continue;
      throw new HttpError(
        409,
        ERROR_CODES.CHANNEL_MEMBERSHIP_GOVERNED,
        `This sales channel's product membership follows the rule "${governed.ruleLabel}"; it cannot be changed by hand.`,
        { channelId, rule: governed.ruleLabel },
      );
    }
  }

  /**
   * Spec 202 (FR-059, owner 2026-11-30) — the governed sales channel `productId` is on, if any:
   * a channel the product belongs to whose membership a governor (the website rule) decides. `null`
   * without a membership port, and on every channel while the governing module is off (FR-073).
   */
  private async governedMemberChannel(
    productId: string,
    options: { em?: EntityManager; channelId?: string } = {},
  ): Promise<{ channelId: string; rule: string } | null> {
    if (!this.salesChannelMembership) return null;
    const channels = await this.salesChannelMembership.listChannelsForEntity('product', productId);
    for (const channel of channels) {
      if (options.channelId !== undefined && channel.id !== options.channelId) continue;
      const governed = await this.salesChannelMembership.isGoverned(
        'product',
        channel.id,
        options.em ? { em: options.em } : {},
      );
      if (governed) return { channelId: channel.id, rule: governed.ruleLabel };
    }
    return null;
  }

  /** The item Command's `beforeReactivation`: refuses the write while the product is on a governed channel. */
  private async refuseGovernedReactivation(em: EntityManager, productId: string): Promise<void> {
    const governed = await this.governedMemberChannel(productId, { em });
    if (!governed) return;
    throw new HttpError(409, ERROR_CODES.PRODUCT_REACTIVATION_GOVERNED, governedReactivationMessage(governed.rule), governed);
  }

  /**
   * A bulk channel status that switches the product on at a governed channel it is on (OQ-F): the
   * channel row only (a language status never counts, H2 A), moving from not active to active —
   * `inherit` resolves to the global status. A product not on the channel is not refused: its
   * value is stored pending admission (FR-093).
   */
  private async governedScopedReactivation(
    em: EntityManager,
    product: Product,
    field: BulkScopedStatus,
    /** `true` inside the scope Command: the governance read runs on its transaction too. */
    options: { inTransaction?: boolean } = {},
  ): Promise<{ channelId: string; rule: string } | null> {
    if (field.languageCode !== null || field.value === 'inactive') return null;
    const after = field.value === 'inherit' ? product.status : field.value;
    if (after !== 'active') return null;
    const cell = await em.findOne(ProductChannelScope, { productId: product.id, salesChannelId: field.channelId });
    if ((cell?.status ?? product.status) === 'active') return null;
    return this.governedMemberChannel(product.id, {
      channelId: field.channelId,
      ...(options.inTransaction ? { em } : {}),
    });
  }

  private governedReactivationOutcome(productId: string, governed: { rule: string }): BulkUpdateOutcome {
    return {
      productId,
      status: 'failed',
      reason: 'governed_reactivation',
      details: { code: ERROR_CODES.PRODUCT_REACTIVATION_GOVERNED, message: governedReactivationMessage(governed.rule) },
    };
  }

  private async applySalesChannels(
    productId: string,
    mode: 'add' | 'replace',
    targetChannelIds: string[],
  ): Promise<boolean> {
    const svc = this.salesChannelMembership!;
    const current = await svc.listChannelsForEntity('product', productId);
    const currentIds = new Set(current.map((c) => c.id));
    const targetSet = new Set(targetChannelIds);
    let changed = false;
    if (mode === 'add') {
      for (const id of targetChannelIds) {
        if (!currentIds.has(id)) {
          const r = await svc.addToChannel(id, 'product', productId, { onGoverned: 'refuse' });
          if (r.changed) changed = true;
        }
      }
    } else {
      // replace
      for (const id of targetChannelIds) {
        if (!currentIds.has(id)) {
          const r = await svc.addToChannel(id, 'product', productId, { onGoverned: 'refuse' });
          if (r.changed) changed = true;
        }
      }
      for (const id of currentIds) {
        if (!targetSet.has(id)) {
          const r = await svc.removeFromChannel(id, 'product', productId, {
            fallbackToDefault: true,
            onGoverned: 'refuse',
          });
          if (r.changed) changed = true;
        }
      }
    }
    return changed;
  }

  private async recordSummaryAudit(
    bulkOperationId: string,
    req: BulkUpdateProductsRequest,
    results: BulkUpdateOutcome[],
    summary: BulkUpdateResult['summary'],
    auditCtx?: AdminAuditContext,
  ): Promise<void> {
    if (!this.auditLog || !auditCtx) return;
    await this.auditLog.record({
      actorAdminUserId: auditCtx.actorAdminUserId,
      ...(auditCtx.impersonatedCustomerAccountId !== undefined
        ? { impersonatedCustomerAccountId: auditCtx.impersonatedCustomerAccountId }
        : {}),
      action: 'product.bulk_update',
      objectType: 'bulk_operation',
      objectId: bulkOperationId,
      stateAfter: {
        selectionIds: req.productIds,
        touchedFields: Object.entries(req.fields)
          .filter(([, v]) => v !== undefined)
          .map(([k]) => k),
        categoryMode: req.fields.categories?.mode ?? null,
        salesChannelMode: req.fields.salesChannels?.mode ?? null,
        resultsSummary: summary,
        perProductOutcomes: results,
      },
      ...(auditCtx.ipAddress !== undefined ? { ipAddress: auditCtx.ipAddress } : {}),
      ...(auditCtx.userAgent !== undefined ? { userAgent: auditCtx.userAgent } : {}),
      ...(auditCtx.requestId !== undefined ? { requestId: auditCtx.requestId } : {}),
    });
  }
}
