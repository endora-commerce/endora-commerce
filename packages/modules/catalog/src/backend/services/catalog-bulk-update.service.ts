import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type BulkUpdateProductsRequest,
  type PatchProductScopesRequest,
  type ScopeCompletenessGateMode,
  type ScopeWarning,
  isUuidShape,
  urlKeyTakenDetailsSchema,
  type BulkUpdateProductResult,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { actorFromContext, type Command } from '@endora-commerce/platform/commands';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import type { MembershipAdmissionRefusal, SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { CatalogAdminService} from './catalog-admin.service.js';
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
 *  - One summary audit entry per bulk operation, the `product.bulk_update` Command run
 *    after every product's write (issue #2474); each product's write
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
    | 'governed_reactivation'
    | 'url_key_taken';
  details?: {
    code?: string;
    message?: string;
    attribute?: string;
    urlKeyConflicts?: NonNullable<NonNullable<BulkUpdateProductResult['details']>['urlKeyConflicts']>;
  };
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
/**
 * Spec 202 — how many products share one visibility read and one governed-channel read, ahead of
 * their writes. The chunk read is the fast path: a product already hidden is skipped without
 * opening a transaction. It is not FR-033's check — that is the per-product one each write makes
 * on its own transaction (`#refuseHidden`, passed as `beforeWrite`), which catches a product hidden
 * after its chunk was read.
 */
const PRE_CHECK_CHUNK = 25;

/**
 * Spec 202 — what a chunk's products were found to be before any of them is written: which are
 * hidden from the caller, and, for a bulk channel status, which would be switched on at a governed
 * channel they are on (or could not be judged: that product fails, closed).
 */
interface ChunkPreChecks {
  readonly hidden: ReadonlySet<string>;
  /** Keyed by the lower-case product id. */
  readonly governedScoped: ReadonlyMap<string, { readonly governed: { channelId: string; rule: string } } | { readonly error: unknown }>;
}

/** A product whose own fields are written, with the rest of the edit still to come. */
interface ProductInProgress {
  readonly inProgress: true;
  readonly productId: string;
  readonly changedFields: string[];
  readonly warnings: ScopeWarning[];
  readonly attributeSkipReason: { attribute: string } | null;
}

/** What adding a chunk to the edit's sales channels did with one product. */
interface ChunkJoin {
  changed: boolean;
  readonly refusals: MembershipAdmissionRefusal[];
  /** Why the product's joins stopped. */
  error?: unknown;
}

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
    /**
     * Unused since issue #2474: the run's summary is a Command on the bus, which records its
     * entry. Kept so the composition roots' signature does not move.
     */
    _auditLog?: AuditPort,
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
   *   - skipped, product_not_found         → product id missing in DB, or
   *                                          hidden from `scope` (spec 202
   *                                          FR-033) — at its chunk's read
   *                                          or inside one of its writes. A
   *                                          product refused at a later write
   *                                          keeps its earlier writes, and its
   *                                          `changedFields` names them (R9-N1)
   *   - skipped, attribute_not_in_set      → one of the requested
   *                                          attribute keys is not in
   *                                          the product's attribute set
   *                                          AND no other field changed
   *   - skipped, url_key_taken             → left off a channel where another
   *                                          product has its URL key (issue #3268)
   *   - failed,  validation_failed         → any other write rejection
   */
  async bulkUpdate(
    scope: AdminProductReadScope,
    req: BulkUpdateProductsRequest,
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
    for (let from = 0; from < total; from += PRE_CHECK_CHUNK) {
      const chunk = req.productIds.slice(from, from + PRE_CHECK_CHUNK);
      const checks = await this.preCheckChunk(scope, chunk, req.fields);
      const channels = this.salesChannelMembership ? req.fields.salesChannels : undefined;
      // With a sales-channel edit the chunk goes in steps: every product's own fields, the
      // memberships of the whole chunk in one write per channel, then the rest of each product.
      const written = new Map<number, BulkUpdateOutcome | ProductInProgress>();
      let joined: ReadonlyMap<string, ChunkJoin> = new Map();
      if (channels) {
        for (const [index, productId] of chunk.entries()) {
          written.set(index, await this.writeProductFields(scope, productId, req, completeness, checks));
        }
        const joining = [...written.values()].flatMap((entry) => ('inProgress' in entry ? [entry.productId] : []));
        joined = await this.joinChunk(scope, joining, channels.channelIds);
      }
      for (const [index, productId] of chunk.entries()) {
        const step = written.get(index) ?? (await this.writeProductFields(scope, productId, req, completeness, checks));
        const outcome =
          'inProgress' in step ? await this.finishProduct(scope, step, req, completeness, joined.get(productId.toLowerCase())) : step;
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
    }

    const summary = {
      succeeded: results.filter((r) => r.status === 'succeeded').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed').length,
      total: results.length,
    };

    // Issue #2474 — the run's summary is its own Command, after every product's write has
    // committed on its own transaction (no batch abort): the bus records it for the operator
    // the run acts for, inline or queued.
    await this.catalogAdmin.runBulkEditSummary(bulkEditSummaryCommand(bulkOperationId, req, results, summary));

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

  /**
   * Spec 202 — the visibility and governed-channel reads of one chunk, one statement each rather
   * than one per product. The in-transaction re-checks (the Restore's, the scope Command's) stay per
   * product, on their own transaction.
   */
  private async preCheckChunk(
    scope: AdminProductReadScope,
    chunk: readonly string[],
    fields: BulkUpdateProductsRequest['fields'],
  ): Promise<ChunkPreChecks> {
    // Spec 202 (FR-033, TM-3 (2)) — for the caller (or, in the worker, the requester) as of now. A
    // failure to read the scope is not caught: the run fails rather than writing past it.
    const hidden = await this.catalogAdmin.hiddenProductIds(scope, chunk);
    const governedScoped = fields.scopedStatus
      ? await this.governedScopedReactivations(chunk.filter(isUuidShape), fields.scopedStatus)
      : new Map();
    return { hidden, governedScoped };
  }

  /**
   * {@link governedScopedReactivation} for a chunk: the product rows, their cells at the channel and
   * their membership read once each, and whether the channel is governed asked once. A read that
   * fails fails each product it was asked for (closed — nothing of it is written), never the run —
   * except a switched-off owner (`ModuleDisabledError`), which is the run's answer and fails it
   * (`rethrowIfModuleDisabled`; spec 214 research N-13).
   */
  private async governedScopedReactivations(
    productIds: readonly string[],
    field: BulkScopedStatus,
  ): Promise<ChunkPreChecks['governedScoped']> {
    const answers = new Map<string, { governed: { channelId: string; rule: string } } | { error: unknown }>();
    if (!this.salesChannelMembership || productIds.length === 0) return answers;
    if (field.languageCode !== null || field.value === 'inactive') return answers;
    let candidates: string[] = [];
    try {
      const em = this.emFactory();
      const products = await em.find(Product, { id: { $in: [...new Set(productIds.map((id) => id.toLowerCase()))] } });
      const cells = new Map(
        (await em.find(ProductChannelScope, { productId: { $in: products.map((p) => p.id) }, salesChannelId: field.channelId })).map(
          (cell) => [cell.productId.toLowerCase(), cell],
        ),
      );
      candidates = products
        .filter((product) => {
          const after = field.value === 'inherit' ? product.status : field.value;
          if (after !== 'active') return false;
          return (cells.get(product.id.toLowerCase())?.status ?? product.status) !== 'active';
        })
        .map((product) => product.id.toLowerCase());
      if (candidates.length === 0) return answers;
      const members = await this.salesChannelMembership.filterEntityIdsInChannel(field.channelId, 'product', candidates);
      candidates = members.map((id) => id.toLowerCase());
      if (candidates.length === 0) return answers;
      const governed = await this.salesChannelMembership.isGoverned('product', field.channelId);
      if (governed) for (const id of candidates) answers.set(id, { governed: { channelId: field.channelId, rule: governed.ruleLabel } });
    } catch (error) {
      // A switched-off owner is the run's answer, not a product's: never fail it closed per product.
      rethrowIfModuleDisabled(error);
      for (const id of candidates.length > 0 ? candidates : productIds.map((p) => p.toLowerCase())) answers.set(id, { error });
    }
    return answers;
  }

  /** One product's own fields. Answers its outcome, or how far it got when more of the edit follows. */
  private async writeProductFields(
    scope: AdminProductReadScope,
    productId: string,
    req: BulkUpdateProductsRequest,
    completeness: ScopeCompletenessGateMode | undefined,
    checks: ChunkPreChecks,
  ): Promise<BulkUpdateOutcome | ProductInProgress> {
    const em = this.emFactory();
    if (!isUuidShape(productId)) {
      return { productId, status: 'skipped', reason: 'product_not_found' };
    }
    const product = await em.findOne(Product, { id: productId });
    if (!product) {
      return { productId, status: 'skipped', reason: 'product_not_found' };
    }
    // Spec 202 (FR-033, TM-3 (2)) — the chunk's read, just ahead of its writes, for the caller (or,
    // in the worker, the requester) as of then: a product hidden from them is a product not found.
    // This is the fast path only; FR-033's check is the one each write below makes on its own
    // transaction (`beforeWrite`), for a product hidden since this read.
    if (checks.hidden.has(productId)) {
      return { productId, status: 'skipped', reason: 'product_not_found' };
    }
    const beforeWrite = (txEm?: EntityManager): Promise<void> => this.#refuseHidden(scope, productId, txEm);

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
          ? await this.catalogAdmin.archiveProduct(productId, undefined, { beforeWrite })
          : await this.catalogAdmin.restoreProductForBulkEdit(productId, {
              beforeWrite,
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
      // Read for the chunk (`preCheckChunk`), answered per product: a governor that cannot answer
      // fails this product (closed — nothing of it is written), never the whole inline request or
      // queued run.
      const answer = checks.governedScoped.get(productId.toLowerCase());
      if (answer && 'error' in answer) return this.classifyPerProductError(productId, answer.error);
      if (answer) return this.governedReactivationOutcome(productId, answer.governed);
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
            // Spec 202 (FR-033) — asked inside the item Command, first, on every write.
            beforeWrite,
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
    return { inProgress: true, productId, changedFields, warnings, attributeSkipReason };
  }

  /** The rest of a product {@link writeProductFields} left in progress: channels, then the status at a scope. */
  private async finishProduct(
    scope: AdminProductReadScope,
    { productId, changedFields: written, warnings, attributeSkipReason }: ProductInProgress,
    req: BulkUpdateProductsRequest,
    completeness: ScopeCompletenessGateMode | undefined,
    join: ChunkJoin | undefined,
  ): Promise<BulkUpdateOutcome> {
    const { fields } = req;
    let changedFields = written;
    const beforeWrite = (txEm?: EntityManager): Promise<void> => this.#refuseHidden(scope, productId, txEm);

    // Sales channels run AFTER the product update because they live on a
    // different bridge table and use a dedicated service.
    if (fields.salesChannels && join) {
      const { refusals } = join;
      if (join.changed) changedFields = Array.from(new Set([...changedFields, 'salesChannels']));
      try {
        if ('error' in join) throw join.error;
        if (refusals.length === 0 && fields.salesChannels.mode === 'replace') {
          const left = await this.leaveOtherChannels(productId, fields.salesChannels.channelIds, () => beforeWrite());
          if (left) changedFields = Array.from(new Set([...changedFields, 'salesChannels']));
        }
        if (refusals.length > 0) {
          return this.#keepCommitted(urlKeyTakenOutcome(productId, refusals.map((refusal) => refusal.details)), changedFields);
        }
      } catch (err) {
        return this.#keepCommitted(this.classifyPerProductError(productId, err), changedFields);
      }
    }

    // Feature 163 (FR-050, FR-051) — the status at one scope, after the channel
    // memberships so a run that also adds the channel writes into it. A scope the
    // product cannot hold skips the product (never adds it to the channel).
    if (fields.scopedStatus) {
      const scoped = await this.applyScopedStatus(productId, fields.scopedStatus, completeness, warnings, beforeWrite);
      if (scoped.status !== 'succeeded') return this.#keepCommitted(scoped, changedFields);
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
    /** Spec 202 (FR-033) — the per-write visibility check, asked first inside the scope Command. */
    refuseHidden: (em: EntityManager) => Promise<void>,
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
        // FR-033 — the visibility check first, on the same transaction, so a hidden product is not
        // found before its governance is asked.
        beforeWrite: async (txEm) => {
          await refuseHidden(txEm);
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

  /**
   * Spec 202 FR-033 — the per-write visibility check: `404 PRODUCT_NOT_FOUND` when `scope` hides
   * the product, so the write refuses it exactly as a missing product and
   * {@link classifyPerProductError} reports it `skipped`, `product_not_found`. `em` is the write's
   * own, so the check runs on its transaction; absent (the sales-channel membership, which has no
   * catalog transaction), a fresh read. A scope that narrows nothing (system, unrestricted, the
   * module off) issues no statement. A failure to read is not caught (TM-3 (4)).
   */
  async #refuseHidden(scope: AdminProductReadScope, productId: string, em?: EntityManager): Promise<void> {
    if (await this.catalogAdmin.isProductHidden(scope, productId, em)) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
  }

  /**
   * Spec 202 R9-N1 — a bulk edit of several kinds of field runs separate writes (the item Command,
   * then the membership, then the scope Command), each committed on its own. A product a later
   * write refuses as not found (hidden since, or deleted since) is `skipped`, `product_not_found`,
   * and its earlier writes stay (so do those of a product left off a channel, `url_key_taken`): its `changedFields` names them, so neither the result nor the
   * run's summary audit entry reports a committed write as unwritten. Any other refusal is
   * reported as before.
   */
  #keepCommitted(outcome: BulkUpdateOutcome, committed: readonly string[]): BulkUpdateOutcome {
    if (outcome.status !== 'skipped' || !(outcome.reason === 'product_not_found' || outcome.reason === 'url_key_taken') || committed.length === 0) return outcome;
    return { ...outcome, changedFields: [...committed] };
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
      // Issue #3268 — a fallback the default channel refuses: the removal did not happen.
      if (err.code === ERROR_CODES.URL_KEY_TAKEN) return urlKeyTakenOutcome(productId, [err.details]);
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

  /**
   * The chunk's products added to each target channel, through `salesChannelMembershipPort`: one
   * batch per channel, each committed on its own — no catalog transaction holds them. Spec 202
   * (FR-033, R9-N2): the visibility check is therefore a fresh read made **immediately before** the
   * writes, not a check inside a transaction with them; a product hidden between that read and the
   * writes is not caught here (plan.md, *Review round 1, addendum 2*, FR-033, rejected (b)). Asked
   * even when no pair changes, so a hidden product that is already where the edit puts it is not
   * found rather than a no-op (as the archive's check).
   *
   * Issue #3268 — a product whose URL key another product has on the channel is left off it and
   * answered in `refusals`; the check is one read for the batch. A batch that fails is repeated one
   * product at a time, so the failure is only the product's it belongs to.
   */
  private async joinChunk(
    scope: AdminProductReadScope,
    productIds: readonly string[],
    channelIds: readonly string[],
  ): Promise<ReadonlyMap<string, ChunkJoin>> {
    const out = new Map<string, ChunkJoin>();
    const ids = [...new Set(productIds.map((id) => id.toLowerCase()))];
    if (ids.length === 0) return out;
    const svc = this.salesChannelMembership!;
    // The requester, whom the queued worker acts for: a product hidden from them is not named.
    const options = { onGoverned: 'refuse' as const, ...actingAdminId() };
    const hidden = await this.catalogAdmin.hiddenProductIds(scope, ids);
    for (const id of ids) {
      out.set(id, {
        changed: false,
        refusals: [],
        ...(hidden.has(id) ? { error: new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.') } : {}),
      });
    }
    const add = async (channelId: string, batch: readonly string[]): Promise<void> => {
      const { changedIds, admissionRefusals = [] } = await svc.addManyToChannel(channelId, 'product', batch, options);
      for (const id of changedIds) out.get(id)!.changed = true;
      for (const refusal of admissionRefusals) out.get(refusal.entityId)!.refusals.push(refusal);
    };
    for (const channelId of new Set(channelIds)) {
      const batch = ids.filter((id) => !('error' in out.get(id)!));
      if (batch.length === 0) break;
      try {
        await add(channelId, batch);
      } catch (err) {
        rethrowIfModuleDisabled(err);
        for (const id of batch) {
          try {
            await add(channelId, [id]);
          } catch (error) {
            rethrowIfModuleDisabled(error);
            out.get(id)!.error = error;
          }
        }
      }
    }
    return out;
  }

  /**
   * `replace`: the product leaves the channels the edit does not name. Not called for a product a
   * channel refused, so it never ends with fewer channels than it had because of a refusal.
   */
  private async leaveOtherChannels(
    productId: string,
    targetChannelIds: readonly string[],
    beforeWrite: () => Promise<void>,
  ): Promise<boolean> {
    const svc = this.salesChannelMembership!;
    const targets = new Set(targetChannelIds);
    const leaving = (await svc.listChannelsForEntity('product', productId)).filter(({ id }) => !targets.has(id));
    if (leaving.length === 0) return false;
    await beforeWrite();
    let changed = false;
    for (const { id } of leaving) {
      const r = await svc.removeFromChannel(id, 'product', productId, {
        fallbackToDefault: true,
        onGoverned: 'refuse',
        ...actingAdminId(),
      });
      if (r.changed) changed = true;
    }
    return changed;
  }
}

/** The ambient administrator as a membership option; nothing outside a tenant context. */
function actingAdminId(): { actorAdminUserId?: string } {
  const context = getTenantContext();
  const id = context ? actorFromContext(context).actorAdminUserId : null;
  return id === null ? {} : { actorAdminUserId: id };
}

/** Issue #3268 — a product left off one or more channels because of its URL key. */
function urlKeyTakenOutcome(productId: string, details: readonly unknown[]): BulkUpdateOutcome {
  const parsed = details.flatMap((entry) => {
    const result = urlKeyTakenDetailsSchema.safeParse(entry);
    return result.success ? [result.data] : [];
  });
  return {
    productId,
    status: 'skipped',
    reason: 'url_key_taken',
    details: {
      code: ERROR_CODES.URL_KEY_TAKEN,
      urlKeyConflicts: parsed.map(({ code, key, language, channel, product }) => ({
        channelCode: channel ?? '',
        key: key ?? '',
        language: language ?? '',
        ...(product === undefined ? {} : { productName: product }),
        ...(code === 'joins_channel_former' ? { former: true } : {}),
      })),
    },
  };
}

/**
 * Issue #2474 — a bulk edit's summary entry: `product.bulk_update` about the run, what it was
 * asked to do and how each product came out. It writes nothing but the entry; the per-product
 * Commands each recorded their own. Catalog records are platform-global, so the entry may name
 * them (`specs/conventions/audit-state.md` §5). Never hookable (FR-113).
 */
function bulkEditSummaryCommand(
  bulkOperationId: string,
  req: BulkUpdateProductsRequest,
  results: BulkUpdateOutcome[],
  summary: BulkUpdateResult['summary'],
): Command<void> {
  return {
    action: 'product.bulk_update',
    objectType: 'bulk_operation',
    objectId: bulkOperationId,
    run: async () => ({
      result: undefined,
      before: null,
      after: {
        selectionIds: req.productIds,
        touchedFields: Object.entries(req.fields)
          .filter(([, v]) => v !== undefined)
          .map(([k]) => k),
        categoryMode: req.fields.categories?.mode ?? null,
        salesChannelMode: req.fields.salesChannels?.mode ?? null,
        resultsSummary: summary,
        perProductOutcomes: results,
      },
    }),
  };
}
