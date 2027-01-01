import type { EntityManager } from '@mikro-orm/postgresql';
import { randomUUID } from 'crypto';
import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ERROR_CODES,
  isOrderMinimumEligibleType,
  isValidOrderMinimum,
  PRICE_FIELDS_REFUSED_ON_PRODUCTS,
  // Aliased: the private method below keeps the name, so the shared function
  // needs one the class body cannot shadow.
  slugify as slugifyText,
  type AdminAttributeUsage,
  type AdminProductVariantProblems,
  type AdminProductAttributeFilters,
  type CatalogAdminAuditContext,
  type CreateAttributeRequest,
  type CreateProductRequest,
  type CreateVariantRequest,
  type CustomFieldMerge,
  type UpdateAttributeRequest,
  type UpdateProductRequest,
  type ProductArchivedMode,
  type ProductScopedValuesHookScope,
  type ProductStatus,
  type ProductStockFilter,
  type ScopeCompletenessGateMode,
  type ScopeWarning,
  type UpdateVariantRequest,
  uuidSchema,
  isUuidShape,
} from '@endora-commerce/contracts';
import { escapeLikePattern } from '@endora-commerce/contracts';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';

export interface CatalogEvents extends Record<string, EventBase> {
  'product.created.v1': EventBase & { productId: string; sku: string };
  'product.updated.v1': EventBase & { productId: string; changedFields: string[] };
  'product.archived.v1': EventBase & { productId: string };
  /**
   * `formerUrlKeys` (feature 163, T155 CACHE-1) — the redirect keys, former Global keys and channel keys
   * (issue #3532) the deletion removed, so a subscriber dropping the product's cached pages can still name them.
   */
  'product.deleted.v1': EventBase & { productId: string; formerUrlKeys?: string[] };
  'attribute.updated.v1': EventBase & {
    attributeKey: string;
    isSearchable: boolean;
    isFilterable: boolean;
  };
  /**
   * Feature 172 (research R-9) — one product × content attribute value was
   * saved, and nothing else of the product changed. A separate event rather
   * than a cause of `product.updated.v1`, because that one is what `search`,
   * `seo` and `price_lists` react to, and a content document is on none of
   * their projections: saving a paragraph drops the product's storefront page
   * cache and re-indexes nothing (FR-035).
   */
  'product.content.updated.v1': EventBase & { productId: string; attributeKey: string };
}

export type CatalogEventBus = EventBus<CatalogEvents>;

/** Feature 163 (R30.4) — the admin product list's tab badges. */
export interface ProductListCounts {
  all: number;
  active: number;
  inactive: number;
  archived: number;
}

/** Spec 202 — the badges of a scope that sees no product (`deny`, FR-023). */
const NO_PRODUCTS: Readonly<ProductListCounts> = Object.freeze({ all: 0, active: 0, inactive: 0, archived: 0 });

/**
 * How a duplicate inherits the source's per-warehouse low-stock thresholds
 * (issue #185).
 *
 * The rows live in `inventory`'s `product_warehouse_low_stock_thresholds`, and
 * this service used to write them with an `insert … select` of its own — no
 * import specifier for the boundary check to see, no gate, and no audit row on
 * the owner's side. `inventory` publishes the copy now.
 *
 * `'not-present'` rather than a throw or a `catch`: `inventory` is
 * deactivatable and this module declares the edge `degrades-without`, so
 * absence is **decided** in front of the gate by the wiring in `backend.ts` and
 * arrives here in the return type. A duplicate made while the module is off
 * carries no per-warehouse thresholds and falls back to the product-level and
 * warehouse-level chain — which is what a duplicate looks like on a deployment
 * that never installed `inventory`.
 */
export type CatalogWarehouseThresholdCopy = (input: {
  sourceProductId: string;
  targetProductId: string;
}) => Promise<{ copied: number } | 'not-present'>;

/**
 * The admin products list's filters (feature 163, issue #1624), as
 * {@link CatalogAdminService.listProducts} and
 * {@link CatalogAdminService.resolveProductIds} take them.
 */
export interface AdminProductListQuery {
  /**
   * Feature 163 (FR-113, R30.4) — which archived products are listed, on
   * `archived_at` and independently of the status. Default `exclude`.
   */
  archived?: ProductArchivedMode | undefined;
  status?: ProductStatus | undefined;
  type?: 'simple' | 'configurable' | 'grouped' | 'bundle' | 'virtual' | undefined;
  q?: string | undefined;
  /** Legacy: restrict to products in this category (by slug) or any descendant. */
  categorySlug?: string | undefined;
  /** Issue #1624 — restrict to products in this category or any descendant. */
  categoryId?: string | undefined;
  /** Issue #1624 — restrict to products bound to this sales channel. */
  salesChannelId?: string | undefined;
  /** Issue #1624 — the Inventory list's *Low stock* / *Out of stock*. */
  stock?: ProductStockFilter | undefined;
  /**
   * Spec 208 (R-8) — `filter[attr.<key>]`, product- and variant-level (`admin-list-attribute-filter.ts`).
   * It narrows the page, its total and `resolveProductIds`; the tab badges ignore it, as every other filter.
   */
  attributeFilters?: AdminProductAttributeFilters | undefined;
  /** Issue #3088 — exactly the products these stored slugs mean: by the Global key, or by one they had before. */
  slugs?: readonly string[] | undefined;
}

/** Spec 208 (S8) — the bound of the list and total statements while an attribute filter is asked. */
const ATTRIBUTE_FILTER_STATEMENT_TIMEOUT = '5s';

const hasAttributeFilters = (options: AdminProductListQuery): boolean => (options.attributeFilters?.length ?? 0) > 0;

/** PostgreSQL's `query_canceled`, which a reached `statement_timeout` raises; MikroORM copies `code` onto its exception. */
const isStatementTimeout = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '57014';

/**
 * A PostgreSQL array literal of uuids, bound as **one** parameter
 * (`= any(?::uuid[])`), so a large id set never meets the driver's limit on
 * bound parameters. Every element is a uuid read from the database.
 */
function uuidArrayLiteral(ids: Iterable<string>): string {
  return `{${[...ids].join(',')}}`;
}

/**
 * Issue #1624 — what the admin products list's stock filter asks of `inventory`.
 *
 * `available()` is the presence probe the list answers as `stockFilterAvailable`,
 * so the admin offers the filter only while it can be applied. `predicate()` is
 * the gated port call and is **not** probed: with `inventory` off it throws
 * `ModuleDisabledError` (503), because a stock filter that is silently ignored
 * would hand "select all matching" the whole catalogue (`refuses-without`). The
 * predicate is SQL placed inside this module's statement — the Inventory list's
 * definitions, owned by `inventory`, over this module's own columns — so the
 * database filters and pages; this module never names `inventory`'s tables.
 */
export interface CatalogStockFilterSource {
  available(): boolean;
  predicate(
    state: ProductStockFilter,
    columns: { productId: string; manageStock: string; lowStockThreshold: string },
  ): { sql: string; params: string[] };
}

/**
 * Feature 174 (FR-119, T151) — `seo`'s product metadata copied at every scope a duplicate's
 * source holds, through `seo`'s write port **on the duplicate Command's em** (no audit of its
 * own: the duplicate's entry covers it). Presence is decided by the wiring in front of the port;
 * with `seo` off the copy is skipped and the answer is `'not-present'` — a duplicate nobody asked
 * SEO of is not refused for it (Principle XVII).
 */
export type CatalogSeoProductMetaCopy = (
  em: EntityManager,
  input: { sourceProductId: string; targetProductId: string },
) => Promise<{ copied: number } | 'not-present'>;
import { HttpError } from '@endora-commerce/platform/http';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import { Category } from '../entities/category.entity.js';
import {
  checkedVariantValues,
  assertVariantValuesFree,
  namesUnknownKeyOrOption,
  variantAxesBySet,
  variantProblems,
  type SameVariantValues,
} from './variant-values.js';
import { galleryItemsByVariant } from './variant-gallery.js';
import { Product } from '../entities/product.entity.js';
import { ProductUrlKey } from '../entities/product-url-key.entity.js';
import { ProductUrlRedirect } from '../entities/product-url-redirect.entity.js';
import { allocateFreeSlug } from './url-key.service.js';
import { currentCategorySlug } from './category-former-slugs.js';
import { dropFormerProductSlugs, formerProductSlugs, productsByStoredSlugs } from './product-former-slugs.js';
import { bumpScopeVersion } from './scoped-values-state.js';
import { ProductVariant } from '../entities/product-variant.entity.js';
import { ProductChannelScope } from '../entities/product-channel-scope.entity.js';
import { ProductChannelLanguageScope } from '../entities/product-channel-language-scope.entity.js';
import { globalScopeFields } from './product-availability.service.js';
import { toChannelRecord, toLanguageRecord } from './product-scopes.service.js';
import type { ScopeCompletenessGate } from './scope-completeness.js';
import {
  hiddenProductIds,
  isNarrowed,
  isProductHidden,
  predicateClause,
  requireVisibility,
  type AdminProductReadScope,
  type CatalogAdminProductVisibility,
  type ProductVisibilityClause,
} from './admin-product-visibility.js';
import type { SqlFragment } from '@endora-commerce/contracts';
import { ATTRIBUTE_FILTER_VARIANT_ID, attributeFilterClause } from './admin-list-attribute-filter.js';
import {
  assertVirtualDownloadFields,
  ProductTypeValidationError,
} from './product-type-validations.js';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { Command, CommandBus, CommandEvent } from '@endora-commerce/platform/commands';
import { withCallerOptions, type CallerOptions } from '@endora-commerce/platform/commands';
import {
  PRODUCT_BULK_UPDATE_ITEM_ACTION,
  PRODUCT_BULK_UPDATE_RESTORE_ACTION,
  changedAttributeKeysOf,
  duplicateHookScopes,
  productCreateHookData,
  productDuplicateHookData,
  productOutbox,
  productUpdateHookData,
} from '../commands/product-hook-data.js';
import { isProductSkuUniqueViolation } from './sku-unique-violation.js';
// D-77 — the apply seam is named once in this module, by `attribute-commands.ts`
// (see the re-export there for why it is a re-export and not a local
// declaration). This file takes it as it is: since T053(b) the write path
// widens it with nothing.
import type { CustomFieldDefinitionApplyApi } from '../commands/attribute-commands.js';

import type {
  CatalogAttributeReadService,
  CatalogAttributeView,
} from './catalog-attribute-read.service.js';
import {
  createAttributeCommand,
  createAttributeOptionCommand,
  deleteAttributeCommand,
  deleteAttributeOptionCommand,
  updateAttributeCommand,
  updateAttributeOptionCommand,
  type AttributeCommandDeps,
  type AttributeOptionCommandTarget,
  type AttributeOptionResult,
} from '../commands/attribute-commands.js';
import { assetNotFound, requireLinkableAsset, type LinkableAssetReader } from './linkable-asset.js';
import { assertDefinedOrderHasWarehouses } from './fulfilment-strategy-check.js';
import { downloadProblem, refuseFieldsWrittenElsewhere } from './product-request-fields.js';
import {
  attributeSetExists,
  findSkuHolder,
  missingCategoryIds,
  missingRequiredAttributeKeys,
  PRODUCT_SKU_MAX,
  productCategoryIds,
  reconcileProductCategories,
} from './product-global-field-rules.js';
import { assertNoContentAttributeValues } from './content-attribute-rules.js';
import { readAttributeUsage } from './attribute-usage.js';
import { withProductStatusHookData } from '../commands/product-status-hook-data.js';

// Feature 061 — the API-form mapping helpers moved next to the R7 map; the
// re-exports keep the long-standing import site (routes, tests) stable.
export { dbToApiAttributeType, resolveAttributeApiType } from './attribute-type-mapping.js';


/**
 * How many free-looking slug candidates `allocateUniqueSlug` locks at once (Phase 16
 * review): enough that a concurrent writer winning one does not fail the allocation.
 */
const SLUG_CANDIDATE_LOCKS = 3;

/*
 * `CatalogCustomFieldsPort` used to stand here — this module's own widening of
 * `custom_fields`' apply seam with one extra method, `getById`. T053(b)
 * removed it in both directions: the widening was a **read**, which now names
 * `CustomFieldDefinitionReadPort.getById` through the read model, and what the
 * write path takes from the owner is exactly the apply seam and nothing
 * around it. A consumer widening another module's published shape is the form
 * D-97.3 refuses at the optional member; a required one is quieter and no
 * better founded — the owner declares its port, and `lazyPort<T>` is an
 * unchecked cast, so a method the consumer adds is a method nothing verifies.
 */

/**
 * Optional metadata used to attach audit entries to admin mutations.
 *
 * Published as `CatalogAdminAuditContext` in feature 075's Phase P — the
 * write port's two audited methods take it — and aliased back here so the two
 * cannot drift.
 */
export type AdminAuditContext = CatalogAdminAuditContext;

/**
 * Feature 160 (FR-043) — a product has no price of its own: a price is a row of
 * a price book (D-287 §5.8). The old *default price* keys of `attributeValues`
 * are refused on every write rather than stored where nothing reads them, with
 * a code that says where prices are set. Exported for the routes, which refuse
 * the same names at the top level of an old client's body.
 */
export function refusePriceFields(fields: Readonly<Record<string, unknown>> | undefined, pathPrefix = ''): void {
  if (!fields) return;
  const named = PRICE_FIELDS_REFUSED_ON_PRODUCTS.filter((key) => Object.prototype.hasOwnProperty.call(fields, key));
  if (named.length === 0) return;
  throw new HttpError(
    400,
    ERROR_CODES.PRICE_SET_IN_PRICE_BOOKS,
    'Prices are set in price books, not on the product.',
    named.map((key) => ({ path: `${pathPrefix}${key}`, issue: 'prices are set in price books' })),
  );
}

/**
 * Feature 068 — the width of `products.sku` / `product_variants.sku` and the
 * cap the create and update contracts enforce. Nothing may write a longer
 * identifier, derived or otherwise.
 */
const SKU_MAX_LENGTH = 255;

/**
 * Catalog write-path service (admin write surface).
 * Every mutation emits a typed event on the shared bus so the search indexer
 * (T067) and webhook bridge (Phase 2 T037) can react.
 */

/**
 * Feature 163 (FR-060) — an operator's write asking for the completeness gate: the
 * mode read once for the request, and where to put the warnings of `warn`. Absent, the
 * write is not gated (imports, connectors, the API-key upsert — A-6).
 */
export interface ProductUpdateGate {
  completeness?: ScopeCompletenessGateMode | undefined;
  /** Receives the `completeness` warnings in `warn` mode. */
  warnings?: ScopeWarning[];
  /**
   * Feature 163 (S-W3) — the API key an integration wrote through, recorded in the
   * audit entry's after-state (the entry has no API-key column; the Command derives
   * its actor from the ambient context, whose admin id is `null` for a key).
   */
  apiKeyId?: string | null | undefined;
  /**
   * Spec 202 (`specs/202-product-visibility-rules/` FR-059, owner 2026-11-30) — asked on the
   * write's own em, inside its transaction, when the write switches the product on (global status
   * inactive → active on a product neither archived nor deleted); it throws to refuse the write,
   * which then changes nothing. Only the bulk edit passes it: `product.bulk_update.item` and
   * `product.bulk_update.restore` (where it is asked when the restore switches the product on) are
   * not hookable (`specs/193-admin-form-extensions/` D-300.8, FR-113), so the website rule cannot
   * act on them.
   */
  beforeReactivation?: ((em: EntityManager) => Promise<void>) | undefined;
  /**
   * Spec 202 (`specs/202-product-visibility-rules/` FR-033, threat model TM-1) — asked on the
   * write's own em, inside its transaction, right after the product row is read (and, where the
   * write locks it, locked), before any other refusal and before anything of the row changes; it
   * throws to refuse, and the write then changes nothing. The bulk edit passes it on every write it
   * makes — the item Command, the archive, the restore — to re-check the requester's visibility of
   * the product at the moment of the write.
   */
  beforeWrite?: ((em: EntityManager) => Promise<void>) | undefined;
  /**
   * `specs/193-admin-form-extensions/` WP-P2 (FR-127) — handed the editor version
   * (`products.scope_version`) the write moved to, so the admin `PATCH` can answer it and
   * the editor's one Save can send its scoped write next under it. Called inside the
   * transaction: a caller reads it only once the write has returned.
   */
  onVersion?: ((version: string) => void) | undefined;
}

/** Issue #241 — value equality for a product field the update compares before it writes. */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class CatalogAdminService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly events: CatalogEventBus,
    /**
     * Unread since issue #241: the last write it recorded by hand, the bulk edit's
     * `product.update`, now runs the Command. Kept so the positional signature the
     * composition and the fixtures construct this service with does not move.
     */
    _auditLog?: AuditPort,
    /**
     * Feature 005 / T027 — when injected, every newly-created Product
     * that does not declare explicit channel membership lands in the
     * system-default Sales Channel automatically (FR-011). Optional so
     * existing tests that construct this service without sales-channels
     * keep compiling; production composition.ts always provides it.
     */
    private readonly salesChannelMembership?: SalesChannelMembershipPort,
    /**
     * Feature 054 — when injected, `updateProductAudited` records the admin
     * single-update through the Command Bus (co-transactional audit + event).
     */
    private readonly commandBus?: CommandBus,
    /**
     * Feature 061 — composed attribute read model. Required for every
     * attribute/option method; optional in the signature so legacy product-only
     * fixtures keep constructing the service without attribute wiring.
     */
    private readonly attributeRead?: CatalogAttributeReadService,
    /**
     * Feature 061 — the custom_fields transactional apply seam. Required for
     * attribute/option mutations. The committed-state definition read it used
     * to carry alongside them is `attributeRead`'s since T053(b).
     */
    private readonly customFields?: CustomFieldDefinitionApplyApi,
    /**
     * Issue #185 — `inventory`'s per-warehouse threshold copy, presence-decided
     * by the wiring. Optional for the same reason every collaborator above it
     * is: fixtures that duplicate a product without an inventory composition
     * keep constructing this service, and a duplicate with no thresholds copied
     * is the module's declared degrade rather than a failure.
     */
    private readonly copyWarehouseThresholds?: CatalogWarehouseThresholdCopy,
    /**
     * Feature 163 (FR-060, FR-061) — the completeness gate for an operator's change of
     * the global status. Composed into the admin routes' instance only; it runs only
     * when a call passes a mode ({@link ProductUpdateGate}), so the integration ports
     * and the API-key upsert, which never do, are never gated (A-6).
     */
    private readonly completenessGate?: ScopeCompletenessGate,
    /**
     * Feature 166 (FR-006) — `assets_library`'s read port, asked before a
     * download file is linked. Optional so fixtures without the library keep
     * constructing the service; a create that names a file without it fails
     * closed ({@link CatalogAdminService.#requireAssets}).
     */
    private readonly assets?: LinkableAssetReader,
    /** Feature 174 (FR-119) — `seo`'s metadata copy for a duplicate, presence-decided by the wiring. */
    private readonly copySeoProductMeta?: CatalogSeoProductMetaCopy,
    /**
     * Issue #1624 — the admin list's stock filter. Optional so fixtures keep
     * constructing the service; a stock filter without it fails loudly rather
     * than being ignored.
     */
    private readonly stockFilter?: CatalogStockFilterSource,
    /**
     * Spec 202 (R-7, TM-3) — `product_visibility_rules`' predicates for a narrowed admin scope.
     * Optional so fixtures keep constructing the service; a narrowed scope reaching an instance
     * built without it refuses ({@link requireVisibility}), never widens.
     */
    private readonly visibility?: CatalogAdminProductVisibility,
    /**
     * Spec 208 (review, fix round 1) — where an attribute filter that reached its statement timeout is
     * logged in full before the caller is answered `400`. Optional so fixtures keep constructing the service.
     */
    private readonly log?: Pick<PlatformLogger, 'warn'>,
  ) {}

  /** Issue #1624 — whether the admin list can apply a stock filter right now. */
  stockFilterAvailable(): boolean {
    return this.stockFilter?.available() ?? false;
  }

  #requireAssets(): LinkableAssetReader {
    if (!this.assets) {
      throw new Error('CatalogAdminService: the asset read port is not wired — a download file cannot be linked.');
    }
    return this.assets;
  }

  /** The gate's mode for an operator's write, read once per request; `undefined` where no gate is composed. */
  async completenessMode(): Promise<ScopeCompletenessGateMode | undefined> {
    return this.completenessGate?.mode();
  }

  /**
   * Feature 172 (FR-014) — the early refusal of a content attribute's key on a
   * product write, before any row is read or a transaction opened. Reads the
   * attribute model only when the write carries attribute values at all.
   */
  async #refuseContentAttributeValues(attributeValues: Record<string, unknown> | undefined): Promise<void> {
    if (!attributeValues || Object.keys(attributeValues).length === 0) return;
    assertNoContentAttributeValues(attributeValues, await this.#requireAttributeRead().listAll());
  }

  #requireAttributeRead(): CatalogAttributeReadService {
    if (!this.attributeRead) {
      throw new Error(
        'CatalogAdminService: CatalogAttributeReadService is not wired — attribute reads are unavailable.',
      );
    }
    return this.attributeRead;
  }

  #requireCustomFields(): CustomFieldDefinitionApplyApi {
    if (!this.customFields) {
      throw new Error(
        'CatalogAdminService: the custom_fields definition port is not wired — attribute writes are unavailable.',
      );
    }
    return this.customFields;
  }

  #attributeCommandDeps(): AttributeCommandDeps {
    const read = this.#requireAttributeRead();
    return {
      apply: this.#requireCustomFields(),
      // T053(b) — the definition read comes off the published read port, not
      // off the apply seam. Two collaborators rather than one because they are
      // two questions: a co-transactional write that must take the caller's
      // `EntityManager`, and a committed-state read that must not.
      readDefinition: (id) => read.getDefinitionById(id),
    };
  }

  /**
   * Feature 061 — run a catalog Command through the bus (audited) or, in
   * bus-less fixtures, directly on a transactional em (no audit — same
   * fallback contract as {@link #auditedWrite}). The domain event declared on
   * the command is emitted either way (on commit only).
   */
  async #runCommand<T>(command: Command<T>, caller?: CallerOptions): Promise<T> {
    if (this.commandBus) {
      // `specs/186-aggregate-ports/` (#1825) — an aggregate port's `source` and `extensions`.
      return this.commandBus.run(caller ? withCallerOptions(command, caller) : command);
    }
    const em = this.emFactory();
    const result = await em.transactional(async (tem) => {
      const outcome = await command.run({
        em: tem,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
      });
      return outcome.result;
    });
    const evt = command.event?.(result);
    if (evt) {
      this.events.emit(
        evt.eventName as keyof CatalogEvents & string,
        evt.payload as CatalogEvents[keyof CatalogEvents & string],
      );
    }
    return result;
  }

  /**
   * Enqueues a full Meilisearch reindex (a `search_reindex` bulk operation)
   * when an attribute's `searchable` flag flips. Set by the catalog plugin
   * once the BulkOperationService exists (it is constructed after this
   * service). When unset, a flag change still emits `attribute.updated.v1`
   * (the lightweight settings refresh) but no reindex is queued.
   */
  private enqueueSearchReindex?: (ctx: {
    actorAdminUserId: string | null;
    attributeKey: string;
  }) => Promise<void>;

  setSearchReindexEnqueuer(
    fn: (ctx: { actorAdminUserId: string | null; attributeKey: string }) => Promise<void>,
  ): void {
    this.enqueueSearchReindex = fn;
  }

  /**
   * Feature 068 — product creation runs as the `product.create` Command, so the
   * audit entry, the domain event and the row commit or roll back as one unit
   * (Principle XIII). This closed the gap that made every worker-created product
   * unaudited: the audit used to be a hand-written post-commit call that only
   * fired when the caller supplied `auditCtx`, which no background caller has.
   *
   * `_auditCtx` is retained so the long-standing admin call site keeps compiling;
   * the actor is now derived server-side from the ambient TenantContext.
   */
  async createProduct(
    req: CreateProductRequest,
    _auditCtx?: AdminAuditContext,
    caller?: CallerOptions,
  ): Promise<Product> {
    refuseFieldsWrittenElsewhere(req);
    refusePriceFields(req.attributeValues as Record<string, unknown> | undefined, 'attributeValues.');
    // Feature 172 (FR-014) — refused before the Command opens a transaction;
    // the set guard inside it refuses the same keys again for every other path.
    await this.#refuseContentAttributeValues(req.attributeValues as Record<string, unknown> | undefined);
    // Feature 002 (T047): cross-field validation for virtual download
    // fields. Zod's .refine() catches most cases at the boundary; the
    // service-level guard is the belt-and-braces backstop for any
    // call path that bypasses the schema (e.g. internal seeding).
    try {
      assertVirtualDownloadFields({
        type: req.type,
        downloadAssetId: req.downloadAssetId ?? null,
        downloadUrl: req.downloadUrl ?? null,
      });
    } catch (err) {
      if (err instanceof ProductTypeValidationError) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, err.message);
      }
      throw err;
    }
    // Feature 155 (FR-001, D5) — the range and the type rule hold for every
    // caller, not only for the ones a route schema stands in front of.
    assertOrderMinimumAllowed(req.type, req.minOrderQuantity);
    assertDefinedOrderHasWarehouses({}, req);
    // Feature 166 (FR-006) — a download file the caller may not see answers
    // as a missing one, and is never linked.
    if (req.downloadAssetId) await requireLinkableAsset(this.#requireAssets(), req.downloadAssetId);

    // The id is allocated up front so the Command can name its audit target
    // before the row exists (same shape as `duplicateProduct`).
    const productId = randomUUID();
    let product: Product;
    try {
      product = await this.#runCommand(this.#createProductCommand(productId, req), caller);
    } catch (err) {
      // Only the SKU index: a hook on `product.create` writes on this transaction, and its own
      // unique violation is not a taken SKU (`specs/193-admin-form-extensions/` FR-112).
      if (isProductSkuUniqueViolation(err)) {
        throw new HttpError(409, ERROR_CODES.SKU_ALREADY_EXISTS, `SKU "${req.sku}" already exists.`);
      }
      throw err;
    }

    return product;
  }

  #createProductCommand(productId: string, req: CreateProductRequest): Command<Product> {
    return {
      action: 'product.create',
      objectType: 'product',
      objectId: productId,
      run: async ({ em }) => {
        // Feature 068 — `products.slug` is `@Unique()`, so the derived slug has
        // to be allocated against the live table. Without this, two products
        // sharing a name collided on the slug index and the catch above
        // mislabelled the failure `SKU_ALREADY_EXISTS`.
        const slug = await this.allocateUniqueSlug(em, req.name || req.sku);
        const product = em.create(Product, {
          id: productId,
          sku: req.sku,
          slug,
          type: req.type,
          // Feature 163 (Q1-d) — a product starts switched off.
          status: req.status ?? 'inactive',
          name: req.name,
          description: req.description,
          stockMode: req.stockMode ?? null,
          visibility: req.visibility,
          attributeValues: req.attributeValues as Record<string, unknown>,
          allowedOrganizationIds: req.allowedOrganizationIds ?? [],
          // Feature 002 (T034): use the requested AttributeSet, else fall
          // back to the entity's compile-time default (system Default Set).
          ...(req.attributeSetId ? { attributeSetId: req.attributeSetId } : {}),
          // Feature 002 (T047): persist virtual download fields when set.
          ...(req.downloadAssetId !== undefined
            ? { downloadAssetId: req.downloadAssetId }
            : {}),
          ...(req.downloadUrl !== undefined ? { downloadUrl: req.downloadUrl } : {}),
          // Feature 155 (FR-001, FR-003) — the order rules, when the request names them.
          ...(req.minOrderQuantity !== undefined ? { minOrderQuantity: req.minOrderQuantity } : {}),
          ...(req.returnable !== undefined ? { returnable: req.returnable } : {}),
          // Feature 010 — the stock flags, as the update writes them (issue #3600).
          ...(req.manageStock !== undefined ? { manageStock: req.manageStock } : {}),
          ...(req.backorderEnabled !== undefined ? { backorderEnabled: req.backorderEnabled } : {}),
          ...(req.lowStockThreshold !== undefined ? { lowStockThreshold: req.lowStockThreshold } : {}),
          ...(req.lowStockThresholdMode !== undefined ? { lowStockThresholdMode: req.lowStockThresholdMode } : {}),
          ...(req.fulfilmentStrategy !== undefined ? { fulfilmentStrategy: req.fulfilmentStrategy } : {}),
          ...(req.fulfilmentStrategyWarehouseOrder !== undefined
            ? { fulfilmentStrategyWarehouseOrder: req.fulfilmentStrategyWarehouseOrder }
            : {}),
        });
        // Feature 002 (T023): the keys in `attributeValues` MUST belong to
        // the Product's AttributeSet. The entity defaults `attributeSetId`
        // to the system Default Set; future API surface revisions will let
        // the admin pick a custom Set explicitly. See data-model.md §1.1.
        await this.assertAttributeValueKeysAllowed(
          em,
          product.attributeSetId,
          req.attributeValues as Record<string, unknown>,
        );
        em.persist(product);
        await em.flush();
        // `categoryIds` is a required field of the create request. The bridge
        // rows are written here, after the flush that makes the product row
        // exist for their foreign key and on the Command's own `em`, so they
        // commit or roll back with the product and `product.created.v1` is
        // only ever emitted for a product whose categories are already there.
        // A product that has just been created has no rows to reconcile
        // against, so an empty list is no statement at all.
        const categoryIds = [...new Set(req.categoryIds ?? [])];
        if (categoryIds.length > 0) {
          await this.#reconcileProductCategories(em, product.id, categoryIds);
        }
        // Feature 005 / FR-011 — bind to Default unless this product was already given memberships
        // through some other path. On this transaction (issue #3268): a wait for the channel that
        // runs out leaves no product behind, so the client can send the same create again.
        await this.salesChannelMembership?.bindToDefaultIfEmpty('product', product.id, { em });
        return {
          result: product,
          after: {
            sku: product.sku,
            name: product.name,
            status: product.status,
            visibility: product.visibility,
            stockMode: product.stockMode,
            categoryIds,
            minOrderQuantity: product.minOrderQuantity ?? null,
            returnable: product.returnable,
          },
        };
      },
      event: (product) => ({
        eventName: 'product.created.v1',
        payload: {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          productId: product.id,
          sku: product.sku,
        },
      }),
      // `specs/193-admin-form-extensions/` FR-112 — `PRODUCT_HOOKABLE_ACTIONS.create`.
      hookData: (product) => productCreateHookData(product, [...new Set(req.categoryIds ?? [])]),
      outboxData: (product) => productOutbox(product.id, []),
    };
  }

  /**
   * The unaudited product update: the write, its flush and `product.updated.v1`,
   * with no Command and no audit entry. Only the bus-less fallback of
   * {@link updateProductAudited} and fixtures reach it; every operator, API-key and
   * bulk write runs the `product.update` Command (issue #241, Principle XIII).
   */
  async updateProduct(id: string, req: UpdateProductRequest, gate?: ProductUpdateGate): Promise<Product> {
    const em = this.emFactory();
    const r = await this.#applyProductUpdate(em, id, req, gate);
    await em.flush();
    // Issue #241 — a write that changed nothing announces nothing.
    if (r.changedFields.length === 0) return r.product;
    // Feature 163 (FR-010) — a status write never archives, so this write has
    // one announcement; `product.archived.v1` belongs to the Archive action.
    this.events.emit('product.updated.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      productId: r.product.id,
      changedFields: r.changedFields,
    });
    return r.product;
  }

  /** The completeness gate for `product`'s global status going to `status` (FR-060). */
  async #gateGlobalStatus(
    em: EntityManager,
    product: Product,
    status: ProductStatus,
    mode: ScopeCompletenessGateMode,
  ): Promise<ScopeWarning[]> {
    const gate = this.completenessGate!;
    // In turn, not `Promise.all`: `em` holds one pg client for the transaction (issue #1634).
    const channelRows = await em.find(ProductChannelScope, { productId: product.id });
    const languageRows = await em.find(ProductChannelLanguageScope, { productId: product.id });
    const channels = await gate.memberChannels(product.id);
    const before = {
      global: globalScopeFields(product),
      channelRows: channelRows.map(toChannelRecord),
      languageRows: languageRows.map(toLanguageRecord),
    };
    const after = { ...before, global: { ...before.global, status } };
    return gate.enforce(em, product, before, after, channels, mode);
  }

  /**
   * `product.archived.v1` — the product was archived by the Archive action
   * (feature 163, FR-019). Emitted by {@link archiveProduct} alone, after the
   * write has committed and after its `product.updated.v1` `['archivedAt']`,
   * inside the event scope that method opens. Once per transition: archiving an
   * archived product announces nothing.
   */
  #emitArchived(productId: string): void {
    this.events.emit('product.archived.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      productId,
    });
  }

  /**
   * Feature 054 — admin single-update path, audited co-transactionally via the
   * Command Bus (one audit row + the event on commit, none on rollback; none either
   * when nothing changed, issue #241). Falls back to the unaudited `updateProduct`
   * when no bus is injected (bus-less tests).
   */
  /**
   * Whether product writes run through the Command Bus, and so are audited. A bulk
   * edit refuses to run when they do not (issue #241): its per-product writes would
   * fall back to the unaudited `updateProduct`.
   */
  hasCommandBus(): boolean {
    return this.commandBus !== undefined;
  }

  /**
   * Issue #2474 — a bulk edit's summary entry (`product.bulk_update` about the run), a Command
   * of its own on this service's bus, run after the per-product Commands have each committed. It
   * writes nothing but its entry, so the bus names the operator the run acts for. Like the
   * per-product writes, it needs the bus.
   */
  async runBulkEditSummary(command: Command<void>): Promise<void> {
    if (!this.commandBus) {
      throw new Error('CatalogAdminService: a bulk edit needs the Command Bus to record its summary.');
    }
    await this.commandBus.run(command);
  }

  async updateProductAudited(
    id: string,
    req: UpdateProductRequest,
    gate?: ProductUpdateGate,
    caller?: CallerOptions,
  ): Promise<Product> {
    // Feature 172 (FR-014) — before the transaction, as on create.
    await this.#refuseContentAttributeValues(req.attributeValues as Record<string, unknown> | undefined);
    if (!this.commandBus) return this.updateProduct(id, req, gate);
    // Spec 202 T049 — hookable (`CATALOG_HOOKABLE_ACTIONS.productUpdate`).
    const command = withProductStatusHookData(this.#updateProductCommand(id, req, gate), [id]);
    return this.commandBus.run(caller ? withCallerOptions(command, caller) : command);
  }

  /**
   * `specs/193-admin-form-extensions/` D-300.8 — one product's write of a bulk edit (inline
   * and queued): the {@link updateProductAudited} write under its own action,
   * `product.bulk_update.item`, which is not hookable. The same `run`, audit state,
   * `product.updated.v1` and hook data (for the field-rule check); no outbox data, since no
   * `afterCommit` handler can exist for it. Not reachable from `catalogProductCommandPort`,
   * and it takes no caller options: a bulk edit carries no `extensions`.
   */
  async updateProductForBulkEdit(id: string, req: UpdateProductRequest, gate?: ProductUpdateGate): Promise<Product> {
    await this.#refuseContentAttributeValues(req.attributeValues as Record<string, unknown> | undefined);
    if (!this.commandBus) {
      throw new Error('CatalogAdminService: a bulk edit needs the Command Bus to audit its product writes.');
    }
    return this.commandBus.run(this.#updateProductCommand(id, req, gate, undefined, PRODUCT_BULK_UPDATE_ITEM_ACTION));
  }

  /**
   * `specs/186-aggregate-ports/` (#1825, research R-19.2) — the product's custom-field values
   * are its attribute values: `catalogProductCommandPort.setCustomFieldValues` runs the admin
   * `PATCH`'s own Command, `product.update`, with the bag `merge` answers for the stored one.
   * Keys `merge` drops are removed (the `PATCH` can only add or change keys); everything a
   * changed key meets is the `PATCH`'s `attributeValues` rule — the attribute set, the set's
   * required attributes, no price key, no content attribute — and `version` its editor version.
   */
  async setAttributeValues(
    id: string,
    merge: CustomFieldMerge,
    version?: string,
    caller?: CallerOptions,
  ): Promise<Product> {
    if (!this.commandBus) {
      throw new Error('CatalogAdminService: setAttributeValues needs the Command Bus.');
    }
    // Spec 202 T049 — the same hookable `product.update` as the `PATCH`, so it carries the same data.
    const command = withProductStatusHookData(
      this.#updateProductCommand(id, version === undefined ? {} : { version }, undefined, merge),
      [id],
    );
    return this.commandBus.run(caller ? withCallerOptions(command, caller) : command);
  }

  #updateProductCommand(
    id: string,
    req: UpdateProductRequest,
    gate?: ProductUpdateGate,
    merge?: CustomFieldMerge,
    /** `product.update`, or the bulk edit's `product.bulk_update.item` (D-300.8), which has no outbox data. */
    action: 'product.update' | typeof PRODUCT_BULK_UPDATE_ITEM_ACTION = 'product.update',
  ): Command<Product> {
    let changedFields: string[] = [];
    let changedAttributeKeys: string[] = [];
    return {
      action,
      objectType: 'product',
      objectId: id,
      run: async ({ em }) => {
        const r = await this.#applyProductUpdate(em, id, req, gate, merge);
        changedFields = r.changedFields;
        changedAttributeKeys = r.changedAttributeKeys;
        // Issue #241 — a write that changed nothing records no entry and announces
        // nothing. The editor's version bump still commits, as on a no-op scope write.
        if (changedFields.length === 0) return { result: r.product, skipAudit: true };
        return {
          result: r.product,
          before: r.stateBefore,
          after: { ...r.stateAfter, changedFields, ...(gate?.apiKeyId ? { apiKeyId: gate.apiKeyId } : {}) },
        };
      },
      event: (product) =>
        changedFields.length === 0
          ? undefined
          : {
              eventName: 'product.updated.v1',
              payload: {
                eventId: randomUUID(),
                occurredAt: new Date().toISOString(),
                productId: product.id,
                changedFields,
              },
            },
      // `specs/193-admin-form-extensions/` FR-112 — `PRODUCT_HOOKABLE_ACTIONS.update`. The
      // categories are the set this write stored, when it named one (`categoryIds` is canonical);
      // the attribute codes are the members it changed (WP-P7b, D-300.35).
      hookData: (product) => productUpdateHookData(product, changedFields, req.categoryIds, changedAttributeKeys),
      ...(action === 'product.update' ? { outboxData: (product: Product) => productOutbox(product.id, changedFields) } : {}),
    };
  }

  /**
   * Pure product-update write on the given em — no flush, no audit, no event.
   * Shared by the legacy `updateProduct` and the audited Command path.
   */
  async #applyProductUpdate(
    em: EntityManager,
    id: string,
    req: UpdateProductRequest,
    gate?: ProductUpdateGate,
    merge?: CustomFieldMerge,
  ): Promise<{
    product: Product;
    stateBefore: Record<string, unknown>;
    stateAfter: Record<string, unknown>;
    changedFields: string[];
    /** The attribute codes whose value this write set, changed or removed (WP-P7b). */
    changedAttributeKeys: string[];
  }> {
    refuseFieldsWrittenElsewhere(req);
    refusePriceFields(req.attributeValues as Record<string, unknown> | undefined, 'attributeValues.');
    if (!isUuidShape(id)) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const product = await em.findOne(Product, { id });
    if (!product) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    // Spec 202 (FR-033) — the bulk edit's per-write visibility check, first: a hidden product
    // answers as a missing one, before any other refusal could tell them apart.
    if (gate?.beforeWrite) await gate.beforeWrite(em);
    // Issue #3600 — the stored type may be sent again (the SKU upsert always sends it); no other.
    if (req.type !== undefined && req.type !== product.type) {
      throw new HttpError(
        409,
        ERROR_CODES.FIELD_IMMUTABLE,
        `The type of a product cannot be changed: it is "${product.type}".`,
        { field: 'type' },
      );
    }
    // Feature 155 (FR-001, D5) — refused before anything on the row changes.
    assertOrderMinimumAllowed(product.type, req.minOrderQuantity);
    // Feature 174 (C2/C3 code review 1) — the existence rules the scoped save holds for the same
    // Global-only fields (`product-global-field-rules.ts`), checked before anything is written:
    // an unknown attribute set or an unknown or deleted category used to reach the foreign key
    // (a 500), and a deleted category was linked silently.
    if (
      req.attributeSetId !== undefined &&
      req.attributeSetId !== product.attributeSetId &&
      !(await attributeSetExists(em, req.attributeSetId))
    ) {
      throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'unknown_attribute_set');
    }
    if (req.categoryIds !== undefined) {
      const missing = await missingCategoryIds(em, req.categoryIds);
      if (missing.length > 0) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `unknown_category_ids: ${missing.join(', ')}`);
      }
    }
    assertDefinedOrderHasWarehouses(product, req);
    // Issue #3600 — the scoped save's check of the download, only when the request names it.
    const download = await downloadProblem(this.assets, product, req);
    if (download?.kind === 'file') throw assetNotFound(download.assetId);
    if (download) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, download.message, {
        field: req.downloadUrl === undefined ? 'downloadAssetId' : 'downloadUrl',
      });
    }
    // Feature 174 (R7, contract §6) — a product-row write is Save-overwritable: it moves the
    // editor's version, and a `version` the caller sends is compared first (stale → 409).
    const version = await bumpScopeVersion(em, id, req.version);
    gate?.onVersion?.(version);
    const stateBefore = await this.#updatableState(em, product, req);
    const changedFields: string[] = [];
    // Feature 012 / FR-016 — SKU is mutable. Refused with 400 sku_in_use
    // when the new SKU collides with another product. The internal UUID
    // (product.id) is the canonical reference; snapshot tables keep the
    // SKU value frozen at snapshot time so historical orders / RFQs /
    // invoices stay stable.
    if (req.sku !== undefined && req.sku.trim() !== product.sku) {
      const trimmed = req.sku.trim();
      // Feature 068 — 255 is the width of `products.sku` and the cap the
      // create contract enforces. This guard used to read 160 while the
      // column held 64, so a 100-character rename passed validation and then
      // failed at the database; all three now agree.
      if (trimmed.length === 0 || trimmed.length > PRODUCT_SKU_MAX) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          'invalid_sku',
        );
      }
      // Feature 025 — SKUs share a global namespace with variants (see createVariant).
      const holder = await findSkuHolder(em, product.id, trimmed);
      if (holder) {
        // Issue #624 (#86) — create's code and status for the same refusal;
        // the token says which kind of row holds the SKU. The SKU travels as
        // `sku`: `details.code` is the envelope's token slot.
        throw new HttpError(
          409,
          ERROR_CODES.SKU_ALREADY_EXISTS,
          `SKU "${trimmed}" is already used by another ${'productId' in holder ? 'product' : 'variant'}.`,
          'productId' in holder
            ? { code: 'held_by_product', sku: trimmed, conflictingProductId: holder.productId }
            : { code: 'held_by_variant', sku: trimmed, conflictingVariantId: holder.variantId },
        );
      }
      product.sku = trimmed;
      changedFields.push('sku');
    }
    // Issue #241 — a field is changed only when its value moves: a write that
    // restates what is stored records no audit entry and announces nothing.
    if (req.name && req.name !== product.name) { product.name = req.name; changedFields.push('name'); }
    // Issue #3601 — `null` and an empty text both clear the description, stored as `null`.
    if (req.description !== undefined && (req.description || null) !== (product.description || null)) {
      product.description = req.description || null;
      changedFields.push('description');
    }
    if (req.stockMode !== undefined && req.stockMode !== (product.stockMode ?? null)) {
      product.stockMode = req.stockMode;
      changedFields.push('stockMode');
    }
    if (req.visibility && req.visibility !== product.visibility) {
      product.visibility = req.visibility;
      changedFields.push('visibility');
    }
    // Feature 022 — status field. Feature 163 (FR-010, FR-019, O-5): a status
    // write never sets or clears `archivedAt` — `inactive` is plain off and
    // `active` does not restore. Archiving is the Archive / Restore action.
    if (req.status !== undefined && req.status !== product.status) {
      // Spec 202 (FR-059) — the bulk edit's refusal, before the gate and before the row changes.
      if (req.status === 'active' && !product.archivedAt && !product.deletedAt && gate?.beforeReactivation) {
        await gate.beforeReactivation(em);
      }
      // Feature 163 (FR-060, US6 #3) — a change of the global switch runs the
      // completeness gate over every pair it turns on, before the row changes: in
      // `refuse` one failing pair refuses the whole write (N3). It reads status
      // only, so an archived product set `active` is gated too.
      if (gate?.completeness && this.completenessGate) {
        const warnings = await this.#gateGlobalStatus(em, product, req.status, gate.completeness);
        gate.warnings?.push(...warnings);
      }
      product.status = req.status;
      changedFields.push('status');
    }
    // Feature 002 (T034) — attribute_set_id swap. Persist BEFORE
    // attribute_values so the validation sees the new set's allowed keys.
    if (req.attributeSetId !== undefined && req.attributeSetId !== product.attributeSetId) {
      product.attributeSetId = req.attributeSetId;
      changedFields.push('attributeSetId');
    }
    if (merge) {
      // `specs/186-aggregate-ports/` (R-19.2) — the caller's read-modify-write over the bag, on
      // this transaction's row. The changed keys meet the PATCH's rules below; a refusal `merge`
      // throws propagates and writes nothing.
      const current = product.attributeValues ?? {};
      const next = await merge({ ...current });
      const changed = Object.fromEntries(
        Object.entries(next).filter(([key, value]) => !sameValue(current[key], value)),
      );
      const removed = Object.keys(current).filter((key) => !Object.prototype.hasOwnProperty.call(next, key));
      refusePriceFields(changed, 'attributeValues.');
      if (Object.keys(changed).length > 0) {
        assertNoContentAttributeValues(changed, await this.#requireAttributeRead().listAll());
      }
      await this.assertAttributeValueKeysAllowed(
        em,
        product.attributeSetId,
        changed,
        new Set(Object.keys(current)),
      );
      if (Object.keys(changed).length > 0 || removed.length > 0) {
        product.attributeValues = { ...next };
        changedFields.push('attributeValues');
      }
    }
    if (req.attributeValues) {
      // Feature 002 (T023) — validate the patched keys against the
      // Product's current AttributeSet. The merged object keys are all
      // valid as long as both pre-existing and incoming keys live in
      // the set; we validate the incoming patch only since the existing
      // values were already validated at their time of write.
      await this.assertAttributeValueKeysAllowed(
        em,
        product.attributeSetId,
        req.attributeValues as Record<string, unknown>,
        new Set(Object.keys(product.attributeValues ?? {})),
      );
      const current = product.attributeValues ?? {};
      const patch = req.attributeValues as Record<string, unknown>;
      if (Object.keys(patch).some((key) => !sameValue(current[key], patch[key]))) {
        product.attributeValues = { ...current, ...patch };
        changedFields.push('attributeValues');
      }
    }
    // Feature 012 / FR-013 — refuse the save if any required attribute
    // in the assigned set is left without a value. The merged map is
    // the source of truth here (a previously-set value satisfies the
    // requirement even when the current patch omits it).
    if (
      product.attributeSetId &&
      (req.attributeValues !== undefined ||
        req.attributeSetId !== undefined ||
        merge !== undefined)
    ) {
      await this.assertRequiredAttributesPresent(
        em,
        product.attributeSetId,
        product.attributeValues ?? {},
      );
    }
    if (req.allowedOrganizationIds && !sameValue(req.allowedOrganizationIds, product.allowedOrganizationIds)) {
      product.allowedOrganizationIds = req.allowedOrganizationIds;
      changedFields.push('allowedOrganizationIds');
    }
    // Feature 022 — category membership writes. `categoryIds` is the
    // canonical set; rows are diffed against the current `product_categories`
    // bridge and only added/removed rows are touched. Callers wanting
    // `add` (union) semantics compute the union before passing it in
    // (see CatalogBulkUpdateService).
    if (req.categoryIds !== undefined) {
      const changed = await this.#reconcileProductCategories(em, product.id, req.categoryIds);
      if (changed) {
        changedFields.push('categoryIds');
      }
    }
    // Feature 010 — per-product stock-management flags.
    if (req.manageStock !== undefined && req.manageStock !== product.manageStock) {
      product.manageStock = req.manageStock;
      changedFields.push('manageStock');
    }
    if (req.backorderEnabled !== undefined && req.backorderEnabled !== product.backorderEnabled) {
      product.backorderEnabled = req.backorderEnabled;
      changedFields.push('backorderEnabled');
    }
    if (req.lowStockThreshold !== undefined && req.lowStockThreshold !== (product.lowStockThreshold ?? null)) {
      product.lowStockThreshold = req.lowStockThreshold;
      changedFields.push('lowStockThreshold');
    }
    if (req.lowStockThresholdMode !== undefined && req.lowStockThresholdMode !== product.lowStockThresholdMode) {
      product.lowStockThresholdMode = req.lowStockThresholdMode;
      changedFields.push('lowStockThresholdMode');
    }
    if (req.fulfilmentStrategy !== undefined && req.fulfilmentStrategy !== (product.fulfilmentStrategy ?? null)) {
      product.fulfilmentStrategy = req.fulfilmentStrategy;
      changedFields.push('fulfilmentStrategy');
    }
    if (
      req.fulfilmentStrategyWarehouseOrder !== undefined &&
      !sameValue(req.fulfilmentStrategyWarehouseOrder, product.fulfilmentStrategyWarehouseOrder ?? null)
    ) {
      product.fulfilmentStrategyWarehouseOrder = req.fulfilmentStrategyWarehouseOrder;
      changedFields.push('fulfilmentStrategyWarehouseOrder');
    }
    // Feature 155 (FR-001, FR-003, D5) — the pieces minimum and the returnable flag.
    if (req.minOrderQuantity !== undefined && req.minOrderQuantity !== (product.minOrderQuantity ?? null)) {
      product.minOrderQuantity = req.minOrderQuantity;
      changedFields.push('minOrderQuantity');
    }
    if (req.returnable !== undefined && req.returnable !== product.returnable) {
      product.returnable = req.returnable;
      changedFields.push('returnable');
    }
    // Feature 002 (T047) — the download, checked above on the row this write leaves (issue #3600).
    if (req.downloadAssetId !== undefined && req.downloadAssetId !== (product.downloadAssetId ?? null)) {
      product.downloadAssetId = req.downloadAssetId;
      changedFields.push('downloadAssetId');
    }
    if (req.downloadUrl !== undefined && req.downloadUrl !== (product.downloadUrl ?? null)) {
      product.downloadUrl = req.downloadUrl;
      changedFields.push('downloadUrl');
    }
    // Feature 163 (FR-023) — the global publication window, written as a pair:
    // an omitted bound keeps its stored value, and the pair that results must
    // start before it ends. It never touches a channel's window (FR-013).
    if (req.publishFrom !== undefined || req.publishUntil !== undefined) {
      const from =
        req.publishFrom === undefined
          ? (product.publishFrom ?? null)
          : req.publishFrom === null
            ? null
            : new Date(req.publishFrom);
      const until =
        req.publishUntil === undefined
          ? (product.publishUntil ?? null)
          : req.publishUntil === null
            ? null
            : new Date(req.publishUntil);
      if (from !== null && until !== null && from.getTime() >= until.getTime()) {
        throw new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          'The publication window must start before it ends.',
          { field: 'window' },
        );
      }
      if (
        (from?.getTime() ?? null) !== (product.publishFrom?.getTime() ?? null) ||
        (until?.getTime() ?? null) !== (product.publishUntil?.getTime() ?? null)
      ) {
        product.publishFrom = from;
        product.publishUntil = until;
        changedFields.push('publicationWindow');
      }
    }
    const stateAfter = await this.#updatableState(em, product, req);
    const changedAttributeKeys = changedFields.includes('attributeValues')
      ? changedAttributeKeysOf(stateBefore['attributeValues'] as Record<string, unknown>, product.attributeValues ?? {})
      : [];
    return { product, stateBefore, stateAfter, changedFields, changedAttributeKeys };
  }

  /**
   * Every field `product.update` can write, for its entry's two states: one function, so a field
   * cannot be recorded on one side only, or be written and left out. The categories are rows of
   * their own, so they are read, and recorded, only for a write that names them.
   */
  async #updatableState(em: EntityManager, product: Product, req: UpdateProductRequest): Promise<Record<string, unknown>> {
    return {
      sku: product.sku,
      name: product.name,
      description: product.description,
      stockMode: product.stockMode ?? null,
      visibility: product.visibility,
      status: product.status,
      archivedAt: product.archivedAt ?? null,
      attributeSetId: product.attributeSetId ?? null,
      attributeValues: { ...product.attributeValues },
      allowedOrganizationIds: [...product.allowedOrganizationIds],
      manageStock: product.manageStock,
      backorderEnabled: product.backorderEnabled,
      lowStockThreshold: product.lowStockThreshold ?? null,
      lowStockThresholdMode: product.lowStockThresholdMode,
      fulfilmentStrategy: product.fulfilmentStrategy ?? null,
      fulfilmentStrategyWarehouseOrder: product.fulfilmentStrategyWarehouseOrder ?? null,
      // Feature 155 (FR-005) — always present, whether or not this write touched it.
      minOrderQuantity: product.minOrderQuantity ?? null,
      returnable: product.returnable,
      downloadAssetId: product.downloadAssetId ?? null,
      downloadUrl: product.downloadUrl ?? null,
      // Feature 163 (FR-023) — the global publication window.
      publishFrom: product.publishFrom?.toISOString() ?? null,
      publishUntil: product.publishUntil?.toISOString() ?? null,
      ...(req.categoryIds !== undefined ? { categoryIds: await productCategoryIds(em, product.id) } : {}),
    };
  }

  /**
   * Makes `product_categories` hold exactly `categoryIds` for one product, on
   * the caller's `em` and inside its transaction: the current rows are read,
   * and only the difference is deleted or inserted. Returns whether anything
   * was written.
   *
   * The one writer of that bridge for both the create Command and the update
   * path, so a product's categories commit, roll back and are audited with the
   * write that named them. A repeated id is one membership: the bridge's
   * primary key is the pair, and an unfiltered insert would turn a duplicate
   * in the request into a constraint violation.
   */
  async #reconcileProductCategories(
    em: EntityManager,
    productId: string,
    categoryIds: readonly string[],
  ): Promise<boolean> {
    return reconcileProductCategories(em, productId, categoryIds);
  }

  /**
   * Duplicate an existing Product: copies the core row plus bridge tables
   * (categories, sales-channel memberships, gallery items + labels,
   * attachments, packaging units, related/up-sell/cross-sell links, grouped
   * children, bundle slots + options, variants) and, since feature 174
   * (FR-119), every scoped value at Global, Channel and Channel × language.
   *
   * The duplicated row gets a fresh UUID; the SKU is derived from the
   * source by appending `-copy`, then `-copy-2`, `-copy-3`, … until a
   * free slot is found. Status is reset to `'inactive'` and `archivedAt`
   * is cleared (feature 163, Q1-d) so the operator can review before
   * switching it on — also when the source is archived and `active`.
   *
   * Variants have their own globally-unique SKUs; each is suffixed in
   * the same way against the variant SKU space.
   */
  /**
   * Feature 054 — run a catalog write through the Command Bus (co-transactional
   * audit) or a plain forked em (bus-less tests). `write` performs the mutation
   * on the given em and returns the caller value + before/after snapshot.
   */
  async #auditedWrite<T>(
    action: string,
    objectType: string,
    objectId: string,
    write: (em: EntityManager) => Promise<{
      result: T;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }>,
    caller?: CallerOptions,
    /**
     * `specs/193-admin-form-extensions/` T110 — the Command's hook data, for a write that is a
     * (rule-check-only) writer of the product field set: the bus asks for it after `run`.
     */
    hookData?: (result: T) => unknown,
  ): Promise<T> {
    if (this.commandBus) {
      const command: Command<T> = { action, objectType, objectId, run: ({ em }) => write(em), ...(hookData ? { hookData } : {}) };
      return this.commandBus.run(caller ? withCallerOptions(command, caller) : command);
    }
    // Unaudited without a Command Bus, but still one transaction: the URL-key
    // advisory locks a write takes (`allocateUniqueSlug`) hold only inside one.
    return this.emFactory().transactional(async (em) => {
      const w = await write(em);
      await em.flush();
      return w.result;
    });
  }

  async duplicateProduct(id: string): Promise<Product> {
    const em = this.emFactory();
    if (!isUuidShape(id)) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const source = await em.findOne(Product, { id });
    if (!source) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }

    // Feature 174 (FR-119, T151) — the copy is ONE Command: the product row, every catalog-owned
    // bridge and every scoped value at Global, Channel and Channel × language, empty overrides and
    // inherit states included, commit or roll back together with the one audit entry. What other
    // modules own runs through their own audited Commands after it (the warehouse thresholds): a Command cannot nest inside another's transaction. URL keys are never
    // copied beyond the fresh Global key, and status is reset at every scope (163 Q1-d).
    const dupId = randomUUID();
    // `specs/193-admin-form-extensions/` T110 (D-300.35, D-300.50) — the duplicate is a scoped
    // rule-check-only create writer of the product field set: what it copied, read back on the
    // Command's em after the copy, is held to the field rules at every scope it was copied to.
    let copiedCategoryIds: string[] = [];
    let copiedScopes: ProductScopedValuesHookScope[] = [];
    const dup = await this.#auditedWrite('product.duplicate', 'product', dupId, async (cem) => {
      // Inside the Command's transaction (Phase 16 review): the slug's URL-key lock is
      // a transaction lock, so on a bare em it was released before the insert.
      const newSku = await this.allocateCopySku(cem, source.sku);
      const newSlug = await this.allocateCopySlug(cem, source.slug);
      const created = cem.create(Product, {
        id: dupId,
        sku: newSku,
        slug: newSlug,
        type: source.type,
        status: 'inactive',
        archivedAt: null,
        name: this.suffixCopyName(source.name),
        description: source.description,
        stockMode: source.stockMode ?? null,
        visibility: source.visibility,
        attributeValues: { ...source.attributeValues },
        allowedOrganizationIds: [...source.allowedOrganizationIds],
        attributeSetId: source.attributeSetId,
        ...(source.downloadAssetId !== undefined && source.downloadAssetId !== null
          ? { downloadAssetId: source.downloadAssetId }
          : {}),
        ...(source.downloadUrl !== undefined && source.downloadUrl !== null
          ? { downloadUrl: source.downloadUrl }
          : {}),
        manageStock: source.manageStock,
        backorderEnabled: source.backorderEnabled,
        ...(source.lowStockThreshold !== undefined && source.lowStockThreshold !== null
          ? { lowStockThreshold: source.lowStockThreshold }
          : {}),
        lowStockThresholdMode: source.lowStockThresholdMode,
        ...(source.fulfilmentStrategy !== undefined && source.fulfilmentStrategy !== null
          ? { fulfilmentStrategy: source.fulfilmentStrategy }
          : {}),
        ...(source.fulfilmentStrategyWarehouseOrder !== undefined &&
        source.fulfilmentStrategyWarehouseOrder !== null
          ? {
              fulfilmentStrategyWarehouseOrder: [
                ...source.fulfilmentStrategyWarehouseOrder,
              ],
            }
          : {}),
        // Feature 174 (FR-119) — the Global order rules and publication window.
        minOrderQuantity: source.minOrderQuantity ?? null,
        returnable: source.returnable,
        publishFrom: source.publishFrom ?? null,
        publishUntil: source.publishUntil ?? null,
      });
      await cem.flush();
      const copied = await this.#copyCatalogRows(cem, source, dupId);
      const seo = this.copySeoProductMeta
        ? await this.copySeoProductMeta(cem, { sourceProductId: source.id, targetProductId: dupId })
        : 'not-present';
      // Feature 172 (FR-060, research R-16) — the product's Page Builder content
      // is copied in this transaction, atomic with the row it belongs to. The
      // audit row counts the attributes, never the documents.
      const copiedContent = (await cem.execute(
        `insert into product_content_values
           (id, product_id, product_attribute_id, content, summary, created_at, updated_at)
         select gen_random_uuid(), ?, product_attribute_id, content, summary, now(), now()
           from product_content_values where product_id = ?
         returning id`,
        [dupId, source.id],
      )) as Array<{ id: string }>;
      ({ categoryIds: copiedCategoryIds, scopes: copiedScopes } = await this.#copiedValues(cem, dupId));
      // The channel assortment, through the kernel's membership service (issue #185, Principles XII
      // and XIII): each membership is audited. On this transaction, as the create's (issue #3268).
      await this.salesChannelMembership?.copyMemberships('product', source.id, dupId, { em: cem });
      return {
        result: created,
        before: null,
        after: {
          sku: newSku,
          slug: newSlug,
          sourceProductId: id,
          copied: { ...copied, seoScopes: seo === 'not-present' ? null : seo.copied },
          contentAttributeCount: copiedContent.length,
        },
      };
    }, undefined, (result) => productDuplicateHookData(result, copiedCategoryIds, copiedScopes));

    // Per-(product, warehouse) low-stock thresholds, so the duplicate inherits
    // the source's alerting profile. `inventory`'s rows and `inventory`'s
    // Command since issue #185 — this used to be an `insert … select` into that
    // module's table from here, which kept writing while an operator had the
    // module switched off. No `catch` around it: the wiring decides presence in
    // front of the gate and the degrade arrives as `'not-present'`.
    if (this.copyWarehouseThresholds) {
      await this.copyWarehouseThresholds({
        sourceProductId: source.id,
        targetProductId: dup.id,
      });
    }

    this.events.emit('product.created.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      productId: dup.id,
      sku: dup.sku,
    });

    return dup;
  }

  /**
   * `specs/193-admin-form-extensions/` T110 — what a duplicate holds once its rows are copied, read
   * on the Command's em: its categories, and its own values at Channel and Channel × language in
   * the scoped save's shape ({@link duplicateHookScopes}), for the field-rule check.
   */
  async #copiedValues(
    em: EntityManager,
    productId: string,
  ): Promise<{ categoryIds: string[]; scopes: ProductScopedValuesHookScope[] }> {
    // One after another: the three reads share the Command's transaction and its one connection.
    const categories = await em.execute<Array<{ category_id: string }>>(
      `select "category_id" from "product_categories" where "product_id" = ? order by "category_id"`,
      [productId],
    );
    const overrides = await em.execute<Array<{ attribute_key: string; channel_id: string; language_code: string | null; value: { v?: unknown } | null }>>(
      `select "attribute_key", "channel_id", "language_code", "value" from "product_value_overrides" where "product_id" = ?`,
      [productId],
    );
    const channelRows = await em.execute<
      Array<{
        sales_channel_id: string;
        window_overridden: boolean;
        publish_from: Date | string | null;
        publish_until: Date | string | null;
        visibility: string | null;
        allowed_organization_ids: string[] | null;
      }>
    >(
      `select "sales_channel_id", "window_overridden", "publish_from", "publish_until", "visibility", "allowed_organization_ids"
         from "product_channel_scopes" where "product_id" = ?`,
      [productId],
    );
    return {
      categoryIds: categories.map((row) => row.category_id),
      scopes: duplicateHookScopes(
        overrides.map((row) => ({
          attributeKey: row.attribute_key,
          channelId: row.channel_id,
          languageCode: row.language_code,
          value: row.value?.v ?? null,
        })),
        channelRows.map((row) => ({
          channelId: row.sales_channel_id,
          windowOverridden: row.window_overridden,
          publishFrom: row.publish_from,
          publishUntil: row.publish_until,
          visibility: row.visibility,
          allowedOrganizationIds: row.allowed_organization_ids,
        })),
      ),
    };
  }

  /**
   * Feature 174 (FR-119, T151) — every catalog-owned row of `source` copied onto `targetId`, on the
   * Command's em: the bridges (categories, gallery with its Global roles, attachments, packaging
   * units, links, grouped children, bundle slots, variants) and every scoped value at Channel and
   * Channel × language — value overrides (texts and attributes), channel scope rows, gallery item,
   * gallery role, attachment and packaging-unit overrides — verbatim, so a deliberately empty
   * override stays empty and a scope holding nothing still inherits. Child-row overrides are
   * re-pointed through an old → new id map passed as one JSON parameter.
   *
   * Not copied: URL keys and redirects (unique per channel; the copy has its fresh Global key),
   * status at Channel and Channel × language (the copy starts `inactive` everywhere, 163 Q1-d).
   * Orphaned rows (a scope the source no longer sells on) are copied like the rest: they keep
   * what the source keeps, and come back to life in the same way when the scope does.
   */
  async #copyCatalogRows(em: EntityManager, source: Product, targetId: string): Promise<Record<string, number>> {
    const count = async (sql: string, params: unknown[]): Promise<number> =>
      ((await em.execute(sql, params)) as unknown[]).length;
    const idMap = async (table: string): Promise<Record<string, string>> => {
      const rows = (await em.execute(`select "id" from "${table}" where "product_id" = ?`, [source.id])) as Array<{
        id: string;
      }>;
      return Object.fromEntries(rows.map((row) => [row.id, randomUUID()]));
    };
    const remap = (column: string) => `(?::jsonb ->> o."${column}"::text)::uuid`;

    // product_categories (bridge)
    await em.execute(
      `insert into "product_categories" ("product_id", "category_id")
         select ?, "category_id" from "product_categories" where "product_id" = ?`,
      [targetId, source.id],
    );

    // Texts and attributes at C and C×L.
    const valueOverrides = await count(
      `insert into "product_value_overrides"
         ("id", "product_id", "attribute_key", "channel_id", "language_code", "value", "created_at", "updated_at")
         select gen_random_uuid(), ?, o."attribute_key", o."channel_id", o."language_code", o."value", now(), now()
           from "product_value_overrides" o where o."product_id" = ?
         returning "id"`,
      [targetId, source.id],
    );

    // Window, audience, MOQ and returnable at C; status inherits (the copy is reviewed first).
    // `specs/192-organization-merge/` FR-047: the copied audience names
    // Organizations in SQL the flush guard cannot see.
    const audiences = await em.execute<Array<{ allowed_organization_ids: unknown }>>(
      `select "allowed_organization_ids" from "product_channel_scopes" where "product_id" = ?`,
      [source.id],
    );
    assertMergeWritable('organization', audiences.map((row) => row.allowed_organization_ids));
    const channelScopes = await count(
      `insert into "product_channel_scopes"
         ("product_id", "sales_channel_id", "status", "window_overridden", "publish_from", "publish_until",
          "visibility", "allowed_organization_ids", "min_order_quantity_overridden", "min_order_quantity",
          "returnable", "created_at", "updated_at")
         select ?, o."sales_channel_id", null, o."window_overridden", o."publish_from", o."publish_until",
                o."visibility", o."allowed_organization_ids", o."min_order_quantity_overridden",
                o."min_order_quantity", o."returnable", now(), now()
           from "product_channel_scopes" o where o."product_id" = ?
         returning "product_id"`,
      [targetId, source.id],
    );

    // Gallery: the items with their Global alt text and hidden flag, the Global roles, the overrides.
    const items = await idMap('gallery_items');
    const itemsJson = JSON.stringify(items);
    const galleryItems = await count(
      `insert into "gallery_items" ("id", "product_id", "asset_id", "position", "alt_text", "hidden", "created_at", "updated_at")
         select ${remap('id')}, ?, o."asset_id", o."position", o."alt_text", o."hidden", now(), now()
           from "gallery_items" o where o."product_id" = ?
         returning "id"`,
      [itemsJson, targetId, source.id],
    );
    const galleryRoles = await count(
      `insert into "gallery_item_labels" ("gallery_item_id", "product_id", "label")
         select ${remap('gallery_item_id')}, ?, o."label"
           from "gallery_item_labels" o where o."product_id" = ?
         returning "label"`,
      [itemsJson, targetId, source.id],
    );
    const galleryItemOverrides = await count(
      `insert into "gallery_item_scope_overrides"
         ("id", "gallery_item_id", "product_id", "sales_channel_id", "language_code", "field", "value", "created_at", "updated_at")
         select gen_random_uuid(), ${remap('gallery_item_id')}, ?, o."sales_channel_id", o."language_code", o."field", o."value", now(), now()
           from "gallery_item_scope_overrides" o where o."product_id" = ?
         returning "id"`,
      [itemsJson, targetId, source.id],
    );
    // An empty role (no holder) keeps its `null`: `->>` of a null key is null.
    const galleryRoleOverrides = await count(
      `insert into "gallery_role_scope_overrides"
         ("id", "product_id", "sales_channel_id", "language_code", "label", "gallery_item_id", "created_at", "updated_at")
         select gen_random_uuid(), ?, o."sales_channel_id", o."language_code", o."label", ${remap('gallery_item_id')}, now(), now()
           from "gallery_role_scope_overrides" o where o."product_id" = ?
         returning "id"`,
      [targetId, itemsJson, source.id],
    );

    // Attachments with their Global hidden flag, then their overrides.
    const attachmentIds = JSON.stringify(await idMap('product_attachments'));
    const attachments = await count(
      `insert into "product_attachments"
         ("id", "product_id", "asset_id", "attachment_type_id", "name", "description", "position", "hidden", "created_at", "updated_at")
         select ${remap('id')}, ?, o."asset_id", o."attachment_type_id", o."name", o."description", o."position", o."hidden", now(), now()
           from "product_attachments" o where o."product_id" = ?
         returning "id"`,
      [attachmentIds, targetId, source.id],
    );
    const attachmentOverrides = await count(
      `insert into "product_attachment_scope_overrides"
         ("id", "attachment_id", "product_id", "sales_channel_id", "language_code", "field", "value", "created_at", "updated_at")
         select gen_random_uuid(), ${remap('attachment_id')}, ?, o."sales_channel_id", o."language_code", o."field", o."value", now(), now()
           from "product_attachment_scope_overrides" o where o."product_id" = ?
         returning "id"`,
      [attachmentIds, targetId, source.id],
    );

    // Packaging units, then their name overrides.
    const unitIds = JSON.stringify(await idMap('product_packaging_units'));
    const packagingUnits = await count(
      `insert into "product_packaging_units"
         ("id", "product_id", "name", "base_quantity", "position", "is_default", "min_order_units", "created_at", "updated_at")
         select ${remap('id')}, ?, o."name", o."base_quantity", o."position", o."is_default", o."min_order_units", now(), now()
           from "product_packaging_units" o where o."product_id" = ?
         returning "id"`,
      [unitIds, targetId, source.id],
    );
    const packagingUnitOverrides = await count(
      `insert into "product_packaging_unit_scope_overrides"
         ("id", "packaging_unit_id", "product_id", "sales_channel_id", "language_code", "field", "value", "created_at", "updated_at")
         select gen_random_uuid(), ${remap('packaging_unit_id')}, ?, o."sales_channel_id", o."language_code", o."field", o."value", now(), now()
           from "product_packaging_unit_scope_overrides" o where o."product_id" = ?
         returning "id"`,
      [unitIds, targetId, source.id],
    );

    // product_links (only outgoing links are copied — incoming links from
    // other products toward the source product stay attached to the source)
    await em.execute(
      `insert into "product_links"
         ("id", "source_product_id", "target_product_id", "kind", "position", "created_at", "updated_at")
         select gen_random_uuid(), ?, "target_product_id", "kind", "position", now(), now()
           from "product_links" where "source_product_id" = ?`,
      [targetId, source.id],
    );

    // grouped_items (children of a grouped product)
    if (source.type === 'grouped') {
      await em.execute(
        `insert into "grouped_items"
           ("id", "parent_product_id", "child_product_id", "quantity", "position", "created_at", "updated_at")
           select gen_random_uuid(), ?, "child_product_id", "quantity", "position", now(), now()
             from "grouped_items" where "parent_product_id" = ?`,
        [targetId, source.id],
      );
    }

    // bundle_slots + bundle_slot_options
    if (source.type === 'bundle') {
      const slotRows = (await em.execute(
        `select "id", "name", "min_quantity", "max_quantity", "position"
           from "bundle_slots" where "parent_product_id" = ?`,
        [source.id],
      )) as Array<{
        id: string;
        name: unknown;
        min_quantity: number;
        max_quantity: number;
        position: number;
      }>;
      for (const slot of slotRows) {
        const newSlotId = randomUUID();
        await em.execute(
          `insert into "bundle_slots"
             ("id", "parent_product_id", "name", "min_quantity", "max_quantity", "position", "created_at", "updated_at")
             values (?, ?, ?::jsonb, ?, ?, ?, now(), now())`,
          [
            newSlotId,
            targetId,
            JSON.stringify(slot.name),
            slot.min_quantity,
            slot.max_quantity,
            slot.position,
          ],
        );
        await em.execute(
          `insert into "bundle_slot_options"
             ("id", "slot_id", "option_product_id", "default_quantity", "position", "created_at", "updated_at")
             select gen_random_uuid(), ?, "option_product_id", "default_quantity", "position", now(), now()
               from "bundle_slot_options" where "slot_id" = ?`,
          [newSlotId, slot.id],
        );
      }
    }

    // product_variants (configurable products) — each variant has its own
    // unique SKU; we allocate copies the same way as the parent SKU.
    if (source.type === 'configurable') {
      const variants = await em.find(ProductVariant, { parentProductId: source.id });
      const copyOf: Record<string, string> = {};
      for (const v of variants) {
        const variantSku = await this.allocateCopySku(em, v.sku);
        const newVariant = em.create(ProductVariant, {
          parentProductId: targetId,
          sku: variantSku,
          variantAttributeValues: { ...v.variantAttributeValues },
          ...(v.stockLevel != null ? { stockLevel: v.stockLevel } : {}),
        });
        em.persist(newVariant);
        copyOf[v.id] = newVariant.id;
      }
      await em.flush();
      // Issue #377 — each copy names the copies of its images.
      await em.execute(
        `insert into "product_variant_gallery_items" ("variant_id", "gallery_item_id")
           select ${remap('variant_id')}, ${remap('gallery_item_id')} from "product_variant_gallery_items" o
             join "gallery_items" i on i."id" = o."gallery_item_id" and i."product_id" = ?`,
        [JSON.stringify(copyOf), itemsJson, source.id],
      );
    }

    return {
      valueOverrides,
      channelScopes,
      galleryItems,
      galleryItemOverrides,
      galleryRoles,
      galleryRoleOverrides,
      attachments,
      attachmentOverrides,
      packagingUnits,
      packagingUnitOverrides,
    };
  }

  /**
   * Find a free SKU derived from `baseSku` by appending `-copy`,
   * `-copy-2`, `-copy-3`, … until both Product and ProductVariant tables
   * are clear (SKUs share a global namespace per `createVariant`).
   * Bounded by 1000 attempts so a pathological collision can't hang.
   *
   * Feature 068 — the result must fit `SKU_MAX_LENGTH`. It is the *base* that
   * gets shortened to make room, never the suffix: cutting the suffix would
   * collapse every attempt onto the same string, so a long-SKU product could
   * never be duplicated at all.
   */
  private async allocateCopySku(em: EntityManager, baseSku: string): Promise<string> {
    for (let i = 0; i < 1000; i += 1) {
      const suffix = i === 0 ? '-copy' : `-copy-${i + 1}`;
      const base = baseSku.slice(0, SKU_MAX_LENGTH - suffix.length);
      const candidate = `${base}${suffix}`;
      // Issue #693 — a deleted product or variant does not hold its SKU.
      const productHit = await em.findOne(Product, { sku: candidate, deletedAt: null });
      if (productHit) continue;
      const variantHit = await em.findOne(ProductVariant, { sku: candidate, deletedAt: null });
      if (variantHit) continue;
      return candidate;
    }
    throw new HttpError(
      409,
      ERROR_CODES.SKU_ALREADY_EXISTS,
      `Could not allocate a unique SKU derived from "${baseSku}".`,
    );
  }

  private async allocateCopySlug(em: EntityManager, baseSlug: string): Promise<string> {
    return this.allocateUniqueSlug(em, `${baseSlug}-copy`);
  }

  /**
   * Find a free slug derived from `source`: the slugified value itself, then
   * `-2`, `-3`, … until `products.slug` (which is `@Unique()`) is clear.
   * Bounded by 1000 attempts so a pathological collision can't hang.
   *
   * Feature 068 — used by the create path as well as the duplication path; a
   * name collision on create used to reach the database and be reported as a
   * SKU conflict.
   *
   * Feature 163 (A-11) — a new product's slug is its key in every language, so
   * "free" means free as a URL key: no product's global key, and no live
   * product's current or redirecting key in any language.
   *
   * Must run inside the caller's transaction (the Command's): the decisive check is
   * made under the candidates' URL-key locks, which are transaction locks. The first
   * {@link SLUG_CANDIDATE_LOCKS} candidates that look free without a lock are locked
   * together, **once and in sorted order** — the order every key writer locks in, so
   * the two cannot deadlock — and re-checked under the locks in index order; the first
   * still free wins. A held lock is never released before the transaction ends, so
   * locking candidates one at a time after a lost race would acquire them out of
   * sorted order (`root-10` sorts before `root-9`). Losing every candidate of the set
   * to concurrent writers is refused like an exhausted search.
   */
  private async allocateUniqueSlug(em: EntityManager, source: string): Promise<string> {
    const root = this.slugify(source);
    const candidates = Array.from({ length: 1000 }, (_, i) => (i === 0 ? root : this.slugify(`${root}-${i + 1}`)));
    // Feature 174 (T039) — the URL-key service's allocation: probe, lock in sorted order, re-check.
    const slug = await allocateFreeSlug(em, candidates, SLUG_CANDIDATE_LOCKS);
    if (slug !== null) return slug;
    throw new HttpError(
      409,
      ERROR_CODES.VALIDATION_FAILED,
      `Could not allocate a unique slug derived from "${source}".`,
    );
  }

  /**
   * Feature 174 — the copy's Global name with a "(copy)" suffix, so the duplicate is obviously a
   * clone in lists. Its Channel and Channel × language names are copied verbatim (FR-119).
   */
  private suffixCopyName(name: string): string {
    return name.trim() === '' ? name : `${name} (copy)`.slice(0, 255);
  }

  /**
   * Feature 163 (FR-019, research R30.3) — Archive one product: the `product.archive`
   * Command sets `archivedAt` and touches no status at any scope, and no
   * completeness gate runs. Announces `product.updated.v1` `['archivedAt']`, then
   * `product.archived.v1`, both after commit and in that order (one event scope,
   * dispatched in order and waited for — the search indexer's removal has finished
   * before this returns). Archiving an archived product is a no-op: no audit row,
   * no event, `changed: false`.
   *
   * 404 `PRODUCT_NOT_FOUND` for an unknown, soft-deleted or non-UUID id.
   *
   * Spec 202 (FR-033) — the bulk edit passes `gate.beforeWrite`, asked on the Command's em after
   * the row lock and before the no-op check (a hidden, already archived product is not found). The
   * action stays the hookable `product.archive`.
   */
  async archiveProduct(
    id: string,
    caller?: CallerOptions,
    gate?: Pick<ProductUpdateGate, 'beforeWrite'>,
  ): Promise<{ product: Product; changed: boolean }> {
    return this.#setArchived(id, true, caller, undefined, gate);
  }

  /**
   * Feature 163 (FR-019) — Restore one product: the `product.restore` Command clears
   * `archivedAt`, announces `product.updated.v1` `['archivedAt']`, and leaves the
   * status where it is (an `inactive` product stays off). No-op on a product that is
   * not archived.
   */
  async restoreProduct(id: string, caller?: CallerOptions): Promise<{ product: Product; changed: boolean }> {
    return this.#setArchived(id, false, caller);
  }

  /**
   * Spec 202 (FR-059) and `specs/193-admin-form-extensions/` FR-113 — one product's Restore of a
   * bulk edit (inline and queued): the {@link restoreProduct} write under its own action,
   * `product.bulk_update.restore`, which is not hookable — the bulk run is reversible, so no module
   * hook may act on it. `beforeReactivation` is asked on the Command's em, after the row lock,
   * when the restore switches the product on (archived → not archived, global status active); it
   * throws to refuse, and the Command then writes nothing. Same audit state and events otherwise.
   * Spec 202 (FR-033) — `beforeWrite` is asked first, after the row lock and before the no-op check.
   */
  async restoreProductForBulkEdit(
    id: string,
    gate: Pick<ProductUpdateGate, 'beforeReactivation' | 'beforeWrite'> = {},
  ): Promise<{ product: Product; changed: boolean }> {
    return this.#setArchived(id, false, undefined, gate);
  }

  async #setArchived(
    id: string,
    archive: boolean,
    caller?: CallerOptions,
    /** Present = the bulk edit's restore: its own unhookable action, and this gate. */
    bulk?: Pick<ProductUpdateGate, 'beforeReactivation' | 'beforeWrite'>,
    /** The bulk edit's archive: the hookable `product.archive`, with its per-write check (FR-033). */
    archiveGate?: Pick<ProductUpdateGate, 'beforeWrite'>,
  ): Promise<{ product: Product; changed: boolean }> {
    // A non-UUID id would reach PostgreSQL as an invalid `uuid` literal.
    if (!uuidSchema.safeParse(id).success) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const outcome = { changed: false };
    // The Command declares `product.updated.v1`; the Command Bus dispatches it
    // when its own scope ends, after commit. `product.archived.v1` is emitted
    // after that, into the scope opened here, so it is dispatched second.
    return this.events.run(async () => {
      // Spec 202 T049 — `product.restore` is hookable; an archive carries the same data. The bulk
      // edit's restore carries none: its action is not hookable (FR-113).
      const product = bulk
        ? await this.#runCommand(this.#bulkRestoreCommand(id, outcome, bulk), caller)
        : await this.#runCommand(withProductStatusHookData(this.#archiveCommand(id, archive, outcome, archiveGate), [id]), caller);
      if (outcome.changed && archive) this.#emitArchived(product.id);
      return { product, changed: outcome.changed };
    });
  }

  /** The bulk edit's restore: the restore's own Command under `product.bulk_update.restore`. */
  #bulkRestoreCommand(
    id: string,
    outcome: { changed: boolean },
    gate: Pick<ProductUpdateGate, 'beforeReactivation' | 'beforeWrite'>,
  ): Command<Product> {
    const restore = this.#archiveCommand(id, false, outcome, gate);
    return { ...restore, action: PRODUCT_BULK_UPDATE_RESTORE_ACTION, run: (ctx) => restore.run(ctx) };
  }

  #archiveCommand(
    id: string,
    archive: boolean,
    outcome: { changed: boolean },
    gate?: Pick<ProductUpdateGate, 'beforeReactivation' | 'beforeWrite'>,
  ): Command<Product> {
    return {
      action: archive ? 'product.archive' : 'product.restore',
      objectType: 'product',
      objectId: id,
      run: async ({ em }) => {
        // Checkpoint C code review (C-W1) — the row lock serialises a single and a bulk
        // Archive of one product: the second reads the first's `archivedAt` and is the
        // no-op, so the transition is audited and announced once.
        if (!isUuidShape(id)) {
          throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
        }
        const product = await em.findOne(Product, { id, deletedAt: null }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!product) {
          throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
        }
        // Spec 202 (FR-033) — the bulk edit's per-write visibility check, on the locked row and before
        // the no-op check: a hidden product that is already in the requested state is not found.
        if (gate?.beforeWrite) await gate.beforeWrite(em);
        const before = product.archivedAt ?? null;
        if ((before !== null) === archive) {
          outcome.changed = false;
          return { result: product, skipAudit: true };
        }
        // Spec 202 (FR-059) — the bulk edit's refusal: a restore that switches the product on (it is
        // not deleted, and its global status is active), before the row changes.
        if (!archive && product.status === 'active' && gate?.beforeReactivation) {
          await gate.beforeReactivation(em);
        }
        product.archivedAt = archive ? new Date() : null;
        em.persist(product);
        await em.flush();
        outcome.changed = true;
        return {
          result: product,
          before: { archivedAt: before?.toISOString() ?? null },
          after: { archivedAt: product.archivedAt?.toISOString() ?? null },
        };
      },
      event: (product) =>
        outcome.changed
          ? {
              eventName: 'product.updated.v1',
              payload: {
                eventId: randomUUID(),
                occurredAt: new Date().toISOString(),
                productId: product.id,
                changedFields: ['archivedAt'],
              },
            }
          : undefined,
    };
  }

  async assertProductDeletable(em: EntityManager, productId: string): Promise<void> {
    // `em.execute`, not `em.getKnex()`: the caller is `product.delete`'s Command
    // body, so this guard runs inside `CommandBus.run`'s transaction, and a knex
    // instance is connection-level — it read the state outside the transaction
    // whose write it is guarding (issue #200). `check:transaction-context`
    // cannot see this one: it is a method call away from the `run` that carries
    // the transaction, and following that hop would mean guessing at callers.
    const orderRows = (await em.execute(
      `select count(*)::int as count from "order_items" where "product_id" = ?`,
      [productId],
    )) as Array<{ count: string | number }>;
    if (Number(orderRows[0]?.count ?? 0) > 0) {
      throw new HttpError(
        409,
        ERROR_CODES.PRODUCT_DELETE_BLOCKED,
        'Product cannot be deleted because it is referenced by order lines.',
      );
    }
    const cartRows = (await em.execute(
      `select count(*)::int as count from "cart_items" where "product_id" = ?`,
      [productId],
    )) as Array<{ count: string | number }>;
    if (Number(cartRows[0]?.count ?? 0) > 0) {
      throw new HttpError(
        409,
        ERROR_CODES.PRODUCT_DELETE_BLOCKED,
        'Product cannot be deleted because it is referenced by cart lines.',
      );
    }
  }

  /**
   * Feature 068 — soft-delete runs as the `product.delete` Command: the write,
   * the audit entry and `product.deleted.v1` share one transaction. `_auditCtx`
   * is retained for the existing admin call site; the actor is server-derived.
   */
  async deleteProduct(id: string, _auditCtx?: AdminAuditContext, caller?: CallerOptions): Promise<void> {
    await this.#runCommand(this.#deleteProductCommand(id), caller);
  }

  #deleteProductCommand(id: string): Command<{ id: string; formerUrlKeys: string[] }> {
    return {
      action: 'product.delete',
      objectType: 'product',
      objectId: id,
      run: async ({ em }) => {
        if (!isUuidShape(id)) {
          throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
        }
        const product = await em.findOne(Product, { id, deletedAt: null });
        if (!product) {
          throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
        }
        await this.assertProductDeletable(em, id);
        const stateBefore = {
          status: product.status,
          sku: product.sku,
          name: product.name,
          deletedAt: product.deletedAt ?? null,
        };
        const formerSlugs = await dropFormerProductSlugs(em, id);
        product.deletedAt = new Date();
        // Issue #693 — the variants are deleted with their product, at the same instant, so
        // their SKUs are freed with the product's: uniqueness holds among live rows only.
        await em.nativeUpdate(ProductVariant, { parentProductId: id, deletedAt: null }, { deletedAt: product.deletedAt });
        await em.flush();
        // Feature 163 (FR-072) — a deleted product's old URL keys stop redirecting. Issue #3532 — its
        // keys on sales channels are free for another product; the Global key stays taken. After the
        // flush: a key write that holds the product's row has committed what it wrote by then.
        const urlRedirects = (await em.find(ProductUrlRedirect, { productId: id })).map((row) => ({
          id: row.id,
          languageCode: row.languageCode ?? null,
          key: row.key,
        }));
        if (urlRedirects.length > 0) await em.nativeDelete(ProductUrlRedirect, { productId: id });
        const urlKeys = (await em.find(ProductUrlKey, { productId: id })).map((row) => ({
          channelId: row.salesChannelId,
          languageCode: row.languageCode ?? null,
          key: row.key,
        }));
        if (urlKeys.length > 0) await em.nativeDelete(ProductUrlKey, { productId: id });
        return {
          result: { id: product.id, formerUrlKeys: [...new Set([...urlRedirects, ...urlKeys].map((row) => row.key).concat(formerSlugs))] },
          before: { ...stateBefore, urlRedirects, urlKeys },
          after: {
            ...stateBefore,
            deletedAt: product.deletedAt?.toISOString() ?? null,
          },
        };
      },
      event: (result) => ({
        eventName: 'product.deleted.v1',
        payload: {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          productId: result.id,
          formerUrlKeys: result.formerUrlKeys,
        },
      }),
    };
  }

  // ------------------------------------------------------------------
  // Attributes
  // ------------------------------------------------------------------

  async createAttribute(req: CreateAttributeRequest, caller?: CallerOptions): Promise<CatalogAttributeView> {
    const read = this.#requireAttributeRead();
    // Definition sort order: append after the current tail (matches the CF
    // admin surface's manual ordering semantics).
    const existing = await read.listAll();
    const nextSortOrder = existing.length;
    const extensionId = randomUUID();
    await this.#runCommand(
      createAttributeCommand(this.#attributeCommandDeps(), req, {
        extensionId,
        sortOrder: nextSortOrder,
      }),
      caller,
    );
    await this.#requireCustomFields().publishInvalidate('product');
    const view = await read.getByIdOrKey(extensionId);
    if (!view) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute "${req.key}" not found.`);
    }
    return view;
  }

  async updateAttributeByIdOrKey(
    idOrKey: string,
    req: UpdateAttributeRequest,
    auditCtx?: Pick<AdminAuditContext, 'actorAdminUserId'>,
    caller?: CallerOptions,
  ): Promise<CatalogAttributeView> {
    const attr = await this.getAttributeByIdOrKey(idOrKey);
    return this.applyAttributeUpdate(attr, req, auditCtx, caller);
  }

  async updateAttribute(
    key: string,
    req: UpdateAttributeRequest,
    auditCtx?: AdminAuditContext,
  ): Promise<CatalogAttributeView> {
    const attr = await this.getAttributeByIdOrKey(key);
    return this.applyAttributeUpdate(attr, req, auditCtx);
  }

  private async applyAttributeUpdate(
    attr: CatalogAttributeView,
    req: UpdateAttributeRequest,
    auditCtx?: Pick<AdminAuditContext, 'actorAdminUserId'>,
    caller?: CallerOptions,
  ): Promise<CatalogAttributeView> {
    // Capture the searchable flag before applying so we can tell a real
    // flip apart from a save that left it untouched (only a real change
    // warrants a full reindex).
    const previousIsSearchable = attr.isSearchable;
    await this.#runCommand(
      updateAttributeCommand(this.#attributeCommandDeps(), attr.id, req),
      caller,
    );
    await this.#requireCustomFields().publishInvalidate('product');
    const updated = await this.#requireAttributeRead().getByIdOrKey(attr.id);
    if (!updated) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute "${attr.id}" not found.`);
    }

    // Feature: when the `searchable` flag actually flips, queue a full
    // Meilisearch reindex as a bulk operation (the `search:reindex` CLI
    // equivalent). The command's event only refreshes Meili's searchable-field
    // settings; a flag flip needs the documents re-pushed so the field
    // starts/stops contributing to matches. Best-effort — a failure to
    // enqueue must not fail the attribute save.
    if (
      req.isSearchable !== undefined &&
      updated.isSearchable !== previousIsSearchable &&
      this.enqueueSearchReindex
    ) {
      try {
        await this.enqueueSearchReindex({
          actorAdminUserId: auditCtx?.actorAdminUserId ?? null,
          attributeKey: updated.key,
        });
      } catch {
        /* enqueue is best-effort — the save already succeeded */
      }
    }
    return updated;
  }

  // --- Read methods (admin lists / detail) --------------------------------

  /** Issue #3088 — the Global keys these products had before, by product id. */
  async formerSlugs(productIds: readonly string[]): Promise<Map<string, string[]>> {
    return formerProductSlugs(this.emFactory(), productIds);
  }

  /**
   * Spec 202 (FR-030, FR-031, R-7) — a narrowed `scope` puts `product_visibility_rules`'
   * predicate inside both statements (the page and its `total`) and the tab badges, so paging
   * and counts see visible rows only; `system` and `unrestricted` take the unchanged path.
   */
  async listProducts(
    scope: AdminProductReadScope,
    options: AdminProductListQuery & { page?: number | undefined; pageSize?: number | undefined } = {},
  ): Promise<{
    items: Product[];
    page: number;
    pageSize: number;
    total: number;
    counts: ProductListCounts;
  }> {
    const em = this.emFactory();
    const page = Math.max(0, options.page ?? 0);
    const pageSize = Math.min(Math.max(1, options.pageSize ?? 20), 500);
    const archivedMode = options.archived ?? 'exclude';
    const trimmedQ = options.q?.trim();
    const visible = this.#visibleProductsClause(scope, '"products"."id"');
    if (visible === false) {
      await this.#validateAttributeFilters(options);
      return { items: [], page, pageSize, total: 0, counts: { ...NO_PRODUCTS } };
    }
    const narrowed =
      Boolean(trimmedQ) ||
      Boolean(options.categorySlug?.trim()) ||
      options.categoryId !== undefined ||
      options.salesChannelId !== undefined ||
      options.stock !== undefined ||
      options.slugs !== undefined ||
      hasAttributeFilters(options) ||
      visible !== null;

    let items: Product[];
    let total: number;
    if (narrowed) {
      // Text search and/or a narrowing filter: page by statement, then re-hydrate.
      const filters = await this.#adminListFilters(em, scope, options, visible);
      if (!filters) {
        return { items: [], page, pageSize, total: 0, counts: await this.#productListCounts(em, visible) };
      }
      // Spec 202 (R-16) — narrowed by visibility alone (no search, category, channel, stock or
      // type), the total is a sum of the badge rows, which carry the same clause: the predicate is
      // then evaluated twice per request (badges, page) instead of three times.
      const visibilityOnly =
        visible !== null &&
        !trimmedQ &&
        !options.categorySlug?.trim() &&
        options.categoryId === undefined &&
        options.salesChannelId === undefined &&
        options.stock === undefined &&
        options.type === undefined &&
        options.slugs === undefined &&
        // Spec 208 — the badges ignore the attribute filter, so its total is never theirs.
        !hasAttributeFilters(options);
      const badgeRows = visibilityOnly ? await this.#productListCountRows(em, visible) : null;
      total = badgeRows
        ? badgeRows
            .filter((r) => (!options.status || r.status === options.status) && (archivedMode === 'include' || r.archived === (archivedMode === 'only')))
            .reduce((sum, r) => sum + (Number(r.count) || 0), 0)
        : 0;
      // Both pages run through `em.execute`, so a caller inside a transaction
      // is shown the rows that transaction has written (issue #207).
      const { counted, idRows } = await this.#boundedWhenAttributeFiltered(em, options, async (sem) => ({
        counted: badgeRows
          ? null
          : await sem.execute<Array<{ count: string | number }>>(
              `select count(*) as "count" from "products" where ${filters.sql}`,
              [...filters.params],
            ),
        idRows: await sem.execute<Array<{ id: string }>>(
          `select "id" from "products" where ${filters.sql}
            order by "created_at" desc, "id" desc limit ? offset ?`,
          [...filters.params, pageSize, page * pageSize],
        ),
      }));
      if (counted) total = Number(counted[0]?.count ?? 0);
      const ids = idRows.map((r) => r.id);
      if (ids.length === 0) {
        items = [];
      } else {
        const found = await em.find(Product, { id: { $in: ids } });
        // Preserve the SQL ordering (created_at DESC) — `find` returns rows
        // in arbitrary order when filtering by `$in`.
        const byId = new Map(found.map((p) => [p.id, p]));
        items = ids.map((id) => byId.get(id)).filter((p): p is Product => Boolean(p));
      }
      if (badgeRows) return { items, page, pageSize, total, counts: foldProductListCounts(badgeRows) };
    } else {
      // Feature 163 (R30.4) — the status and the archived mode are two independent
      // filters: `status` reads the status column, `archived` reads `archived_at`.
      const where: Record<string, unknown> = { deletedAt: null };
      if (options.status) where['status'] = options.status;
      if (archivedMode === 'exclude') where['archivedAt'] = null;
      else if (archivedMode === 'only') where['archivedAt'] = { $ne: null };
      if (options.type) where['type'] = options.type;
      [items, total] = await em.findAndCount(Product, where, {
        orderBy: { createdAt: 'desc', id: 'desc' },
        offset: page * pageSize,
        limit: pageSize,
      });
    }

    return { items, page, pageSize, total, counts: await this.#productListCounts(em, visible) };
  }

  /**
   * Spec 202 (FR-033, TM-1) — a selection as a narrowed caller may name it: the ids that exist and
   * are visible, in their order. A hidden id goes the way a missing one does; a scope that narrows
   * nothing keeps every id (SC-003). Every id comes back canonical — lower-case, as the database
   * reads it — and once, so a selection naming one product in two spellings writes it once.
   */
  async narrowProductIds(scope: AdminProductReadScope, productIds: readonly string[]): Promise<string[]> {
    const canonical = [...new Set(productIds.map((id) => id.toLowerCase()))];
    const visible = this.#visibleProductsClause(scope, '"products"."id"');
    if (visible === null) return canonical;
    if (visible === false || canonical.length === 0) return [];
    const rows = await this.emFactory().execute<Array<{ id: string }>>(
      `select "id" from "products" where "id" = any(?::uuid[]) and "deleted_at" is null and ${visible.sql}`,
      [uuidArrayLiteral(canonical.filter(isUuidShape)), ...visible.params],
    );
    const kept = new Set(rows.map((r) => r.id));
    return canonical.filter((id) => kept.has(id));
  }

  /** Spec 202 (FR-080) — which of `productIds` exist and are hidden from `scope`. */
  async hiddenProductIds(scope: AdminProductReadScope, productIds: readonly string[]): Promise<ReadonlySet<string>> {
    return hiddenProductIds(this.emFactory(), this.visibility, scope, productIds);
  }

  /**
   * Spec 202 — the product exists and `scope` does not let it through (a write's per-product
   * re-check). `em` is the write's own (FR-033: the check runs on the write's transaction); absent,
   * a fresh one. A scope that narrows nothing issues no statement (SC-003).
   */
  async isProductHidden(scope: AdminProductReadScope, productId: string, em?: EntityManager): Promise<boolean> {
    return isProductHidden(em ?? this.emFactory(), this.visibility, scope, productId);
  }

  /**
   * Spec 202 (FR-031) — the visibility clause over `column` (`"alias"."column"`) for a scope, for a
   * statement of another service of this module that counts products.
   */
  productClause(scope: AdminProductReadScope, column: string): ProductVisibilityClause {
    return this.#visibleProductsClause(scope, column);
  }

  /**
   * Spec 202 — the visibility clause over `column` for a scope: `null` adds nothing (system,
   * unrestricted), `false` matches nothing (`deny`), otherwise a parenthesised fragment.
   */
  #visibleProductsClause(scope: AdminProductReadScope, column: string): SqlFragment | null | false {
    const visibility = requireVisibility(this.visibility, scope);
    return visibility ? predicateClause(visibility.productPredicate(scope, { productId: column })) : null;
  }

  /**
   * Spec 208 (review, fix round 1) — the attribute filter checked on its own, for a scope that sees no
   * product: the same `400` anyone else gets for the same filter, and nothing read about products (every
   * variant counts as hidden, so no clause is built over them).
   */
  async #validateAttributeFilters(options: AdminProductListQuery): Promise<void> {
    await attributeFilterClause(options.attributeFilters, () => this.#requireAttributeRead().listAll(), () => false);
  }

  /**
   * The admin list's filters as one clause, shared by {@link listProducts} and
   * {@link resolveProductIds} so "select all matching" resolves exactly the rows
   * the list shows (issue #1624 — the selection once ignored the category).
   *
   * Answers `null` when a filter is known to match nothing (an unknown or empty
   * category), so the caller can skip the query.
   *
   * - **Category** — the category and its descendants, by id or by the legacy
   *   slug; both given means both apply.
   * - **Sales channel** — the kernel's membership subquery (Principle XII), placed
   *   inside the statement so the page is cut after the channel narrows it.
   * - **Stock** — `inventory`'s predicate for the Inventory list's *Low stock* /
   *   *Out of stock*, correlated on this module's `products` columns and placed
   *   in the statement like the channel subquery. With `inventory` off the
   *   port's gate throws and the request answers 503: never ignored.
   */
  async #adminListFilters(
    em: EntityManager,
    scope: AdminProductReadScope,
    options: AdminProductListQuery,
    visible: SqlFragment | null,
  ): Promise<{ readonly sql: string; readonly params: readonly unknown[] } | null> {
    const archivedMode = options.archived ?? 'exclude';
    const trimmedQ = options.q?.trim();

    // Spec 208 (R-8) — validated before anything else is read: a refused key answers 400 whatever the rest.
    const attributeClause = await attributeFilterClause(
      options.attributeFilters,
      () => this.#requireAttributeRead().listAll(),
      () => {
        const visibility = requireVisibility(this.visibility, scope);
        return visibility
          ? predicateClause(visibility.variantPredicate(scope, { variantId: ATTRIBUTE_FILTER_VARIANT_ID }))
          : null;
      },
    );
    if (attributeClause === false) return null;

    let categoryProductIds: Set<string> | null = null;
    const categorySlug = options.categorySlug?.trim();
    if (categorySlug) {
      categoryProductIds = await this.productIdsInCategoryTree(em, categorySlug);
    }
    if (options.categoryId !== undefined) {
      const byId = await this.#productIdsInCategoryTreeOf(
        em,
        await em.findOne(Category, { id: options.categoryId, deletedAt: null }),
      );
      categoryProductIds = categoryProductIds
        ? new Set([...categoryProductIds].filter((id) => byId.has(id)))
        : byId;
    }
    if (categoryProductIds && categoryProductIds.size === 0) return null;

    let channelSubquery: { sql: string; params: string[] } | null = null;
    if (options.salesChannelId !== undefined) {
      if (!this.salesChannelMembership) {
        throw new Error('CatalogAdminService: the channel membership accessor is not wired — a channel filter cannot be applied.');
      }
      channelSubquery = this.salesChannelMembership.entityIdsInChannelSubquery(options.salesChannelId, 'product');
    }

    let stockClause: { sql: string; params: string[] } | null = null;
    if (options.stock !== undefined) {
      if (!this.stockFilter) {
        throw new Error('CatalogAdminService: the stock filter is not wired — a stock filter cannot be applied.');
      }
      stockClause = this.stockFilter.predicate(options.stock, {
        productId: '"products"."id"',
        manageStock: '"products"."manage_stock"',
        lowStockThreshold: '"products"."low_stock_threshold"',
      });
    }

    // Mirror the list's base rules: soft-deleted rows are never listed or
    // selectable; the status and the archived mode are independent filters
    // (feature 163, R30.4). Every value is a `?` placeholder; the id set goes
    // in as one array literal (`any(?::uuid[])`), never a JS array.
    const where: string[] = ['"deleted_at" is null'];
    const params: unknown[] = [];
    if (options.status) {
      where.push('"status" = ?');
      params.push(options.status);
    }
    if (archivedMode === 'exclude') where.push('"archived_at" is null');
    else if (archivedMode === 'only') where.push('"archived_at" is not null');
    if (options.type) {
      where.push('"type" = ?');
      params.push(options.type);
    }
    if (categoryProductIds) {
      where.push('"products"."id" = any(?::uuid[])');
      params.push(uuidArrayLiteral(categoryProductIds));
    }
    if (channelSubquery) {
      where.push(`"products"."id" in (${channelSubquery.sql})`);
      params.push(...channelSubquery.params);
    }
    if (stockClause) {
      where.push(`(${stockClause.sql})`);
      params.push(...stockClause.params);
    }
    if (trimmedQ) {
      const needle = `%${escapeLikePattern(trimmedQ.toLowerCase())}%`;
      where.push('(LOWER("sku") LIKE ? or LOWER("slug") LIKE ? or LOWER("name"::text) LIKE ?)');
      params.push(needle, needle, needle);
    }
    if (options.slugs) {
      const stored = productsByStoredSlugs(options.slugs);
      where.push(stored.sql);
      params.push(...stored.params);
    }
    if (attributeClause) {
      where.push(attributeClause.sql);
      params.push(...attributeClause.params);
    }
    // Spec 202 — inside the statement, so the page is cut after visibility narrows it (FR-031).
    if (visible) {
      where.push(visible.sql);
      params.push(...visible.params);
    }
    return { sql: where.join(' and '), params };
  }

  /**
   * The admin list's tab badges, across the *full* product set whatever tab is
   * active, so they stay honest (feature 163, R30.4): `all`, `active` and
   * `inactive` over non-archived, non-deleted rows; `archived` over archived,
   * non-deleted rows of either status.
   *
   * `em.execute`, not a statement on a connection of its own: there the badges
   * would be counted from outside a transaction the caller holds open while the
   * page above answers from inside it — one screen, two views of `products`
   * (issue #207).
   */
  async #productListCounts(em: EntityManager, visible: SqlFragment | null): Promise<ProductListCounts> {
    return foldProductListCounts(await this.#productListCountRows(em, visible));
  }

  /** The badge statement's rows: products per (status, archived), non-deleted. */
  async #productListCountRows(em: EntityManager, visible: SqlFragment | null): Promise<ProductListCountRow[]> {
    // Spec 202 (FR-031) — a narrowed scope's badges count visible products only.
    return (await em.execute(
      `select status, (archived_at is not null) as archived, count(*) as count
         from products where deleted_at is null${visible ? ` and ${visible.sql}` : ''}
        group by status, (archived_at is not null)`,
      visible ? [...visible.params] : [],
    )) as ProductListCountRow[];
  }

  /**
   * Feature 033 — return all product ids matching list filters (no pagination).
   * The filters are {@link listProducts}' own clause ({@link #adminListFilters}).
   */
  async resolveProductIds(
    scope: AdminProductReadScope,
    options: AdminProductListQuery = {},
  ): Promise<{ productIds: string[]; total: number }> {
    const maxSelectionSize = Number(process.env['CATALOG_MAX_RESOLVE_IDS'] ?? 10_000);
    const em = this.emFactory();
    const visible = this.#visibleProductsClause(scope, '"products"."id"');
    if (visible === false) {
      await this.#validateAttributeFilters(options);
      return { productIds: [], total: 0 };
    }
    const filters = await this.#adminListFilters(em, scope, options, visible);
    if (!filters) return { productIds: [], total: 0 };

    return this.#boundedWhenAttributeFiltered(em, options, async (sem) => {
      // `em.execute` — see `listProducts` (issue #207).
      const countRows = await sem.execute<Array<{ count: string | number }>>(
        `select count(*) as "count" from "products" where ${filters.sql}`,
        [...filters.params],
      );
      const total = Number(countRows[0]?.count ?? 0);

      if (total > maxSelectionSize) {
        throw new HttpError(
          400,
          ERROR_CODES.SELECTION_TOO_LARGE,
          `Selection matches ${total} products; max ${maxSelectionSize}.`,
          { total, maxSelectionSize },
        );
      }

      const idRows = await sem.execute<Array<{ id: string }>>(
        `select "id" from "products" where ${filters.sql} order by "created_at" desc`,
        [...filters.params],
      );

      const productIds = idRows.map((r) => r.id);
      return { productIds, total: productIds.length };
    });
  }

  /**
   * Spec 208 (S8) — while an attribute filter is asked, the list and total statements run under a
   * statement timeout of {@link ATTRIBUTE_FILTER_STATEMENT_TIMEOUT}, inside a transaction of their own
   * (a savepoint inside a caller's), so they still see what a caller's transaction wrote (issue #207).
   * `set_config(…, true)` is local to that transaction; the previous value is put back after a success,
   * and a failure rolls the setting back with the savepoint. Without an attribute filter nothing changes.
   */
  async #boundedWhenAttributeFiltered<T>(
    em: EntityManager,
    options: AdminProductListQuery,
    run: (em: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (!hasAttributeFilters(options)) return run(em);
    return em.transactional(async (tx) => {
      const [current] = await tx.execute<Array<{ previous: string }>>(
        `select current_setting('statement_timeout') as "previous"`,
      );
      await tx.execute(`select set_config('statement_timeout', ?, true)`, [ATTRIBUTE_FILTER_STATEMENT_TIMEOUT]);
      const result = await run(tx);
      await tx.execute(`select set_config('statement_timeout', ?, true)`, [current?.previous ?? '0']);
      return result;
    }).catch((error: unknown) => {
      // Spec 208 (review, fix round 1) — the timeout above is the filter's own bound, so reaching it is
      // an answer about the filter, not a server fault: `400 VALIDATION_FAILED`, asking to narrow it. Only
      // SQLSTATE 57014 (`query_canceled`), and only here; the original error is logged in full.
      if (!isStatementTimeout(error)) throw error;
      this.log?.warn(
        { err: error, attributeFilters: options.attributeFilters },
        'catalog: the admin product list attribute filter reached its statement timeout',
      );
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'The attribute filter took too long to evaluate. Narrow it: add a search term, a category or fewer filter values.',
        [{ path: 'filter', issue: 'attribute_filter_too_broad' }],
      );
    });
  }

  async getProductById(id: string): Promise<Product> {
    const em = this.emFactory();
    if (!isUuidShape(id)) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const product = await em.findOne(Product, { id, deletedAt: null });
    if (!product) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    return product;
  }

  /** Category membership ids for admin product editor (feature 031). */
  async getProductCategoryIds(productId: string): Promise<string[]> {
    const em = this.emFactory();
    const rows = (await em.execute(
      `select category_id from product_categories where product_id = ?`,
      [productId],
    )) as Array<{ category_id: string }>;
    return rows.map((r) => r.category_id);
  }

  /** Product ids in a category tree (root + descendants), for admin list filters. */
  private async productIdsInCategoryTree(
    em: EntityManager,
    categorySlug: string,
  ): Promise<Set<string>> {
    return this.#productIdsInCategoryTreeOf(em, await em.findOne(Category, { slug: await currentCategorySlug(em, categorySlug), deletedAt: null }));
  }

  async #productIdsInCategoryTreeOf(em: EntityManager, root: Category | null): Promise<Set<string>> {
    if (!root) return new Set();

    const all: string[] = [root.id];
    let frontier: string[] = [root.id];
    while (frontier.length > 0) {
      const children = await em.find(Category, {
        parentCategoryId: { $in: frontier },
        deletedAt: null,
      });
      const nextIds = children.map((c) => c.id);
      all.push(...nextIds);
      frontier = nextIds;
    }

    const rows = await em.execute<{ product_id: string }[]>(
      `select product_id from product_categories where category_id = any(?::uuid[])`,
      [uuidArrayLiteral(all)],
    );
    return new Set(rows.map((r) => r.product_id));
  }

  /**
   * Batch-by-id read. Returns matching products for the given id set,
   * deduped server-side. Includes archived rows so callers can resolve
   * names for already-attached references (e.g. ProductEditor's link
   * tables) regardless of current status. Paginated for callers that
   * stream large id sets across multiple requests.
   */
  async listProductsByIds(
    scope: AdminProductReadScope,
    input: {
      ids: string[];
      page?: number;
      pageSize?: number;
    },
  ): Promise<{ items: Product[]; page: number; pageSize: number; total: number }> {
    const em = this.emFactory();
    const page = Math.max(0, input.page ?? 0);
    const pageSize = Math.min(Math.max(1, input.pageSize ?? 50), 500);
    let uniqueIds = Array.from(new Set(input.ids));
    // Spec 202 (FR-030) — a hidden id is dropped before paging, as an unknown id is.
    const visible = this.#visibleProductsClause(scope, '"products"."id"');
    if (visible === false) uniqueIds = [];
    else if (visible && uniqueIds.length > 0) {
      const rows = await em.execute<Array<{ id: string }>>(
        `select "id" from "products" where "id" = any(?::uuid[]) and ${visible.sql}`,
        [uuidArrayLiteral(uniqueIds), ...visible.params],
      );
      const kept = new Set(rows.map((r) => r.id));
      uniqueIds = uniqueIds.filter((id) => kept.has(id));
    }
    if (uniqueIds.length === 0) {
      return { items: [], page, pageSize, total: 0 };
    }
    const [items, total] = await em.findAndCount(
      Product,
      { id: { $in: uniqueIds } },
      {
        orderBy: { createdAt: 'desc', id: 'desc' },
        offset: page * pageSize,
        limit: pageSize,
      },
    );
    return { items, page, pageSize, total };
  }

  async listAttributes(): Promise<CatalogAttributeView[]> {
    // Legacy list ordering was `key ASC`; preserved for the admin surface.
    const views = await this.#requireAttributeRead().listAll();
    return [...views].sort((a, b) => a.key.localeCompare(b.key));
  }

  /**
   * Feature 012 — read every attribute carrying a given boolean flag.
   * Used by the Promotion Rule editor's criterion picker
   * (`flag = isPromoRule`) and the Compare-page column picker
   * (`flag = isComparable`); `flag = isPriceRule` is the picker payload for
   * price-building rules in a Price List. Other flags are surfaced for symmetry.
   */
  async listAttributesByFlag(
    flag:
      | 'isSearchable'
      | 'isFilterable'
      | 'isComparable'
      | 'isVariantAxis'
      | 'isPromoRule'
      | 'isPriceRule'
      | 'isVisibleOnProductPage'
      | 'isRequired'
      | 'isMassEditable',
  ): Promise<CatalogAttributeView[]> {
    const read = this.#requireAttributeRead();
    // `isRequired` lives on the definition (not an extension column) — filter
    // the composed views. `isMassEditable` is exposed as a separate API flag
    // name; the backing extension field is `massEditable` (no `is` prefix).
    if (flag === 'isRequired') {
      const all = await read.listAll();
      return all
        .filter((v) => v.isRequired)
        .sort((a, b) => a.key.localeCompare(b.key));
    }
    return read.listByFlag(flag === 'isMassEditable' ? 'massEditable' : flag);
  }

  /**
   * Feature 012 / US4 — list every option for one attribute, ordered
   * by sortOrder ASC then value ASC. Backed by `custom_field_options`
   * through the composed view (feature 061); `attributeId` on the result
   * is the attribute (extension) id the admin API has always exposed.
   */
  async listAttributeOptions(attributeId: string): Promise<AttributeOptionResult[]> {
    const attr = await this.getAttributeByIdOrKey(attributeId);
    return [...attr.options]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.value.localeCompare(b.value))
      .map((o) => ({
        id: o.id,
        attributeId: attr.id,
        value: o.value,
        label: o.label,
        labelDefault: o.labelDefault,
        isDefault: o.isDefault,
        sortOrder: o.sortOrder,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
      }));
  }

  /** Feature 061 — the option-command target slice of a composed view. */
  #optionCommandTarget(attr: CatalogAttributeView): AttributeOptionCommandTarget {
    return {
      extensionId: attr.id,
      definitionId: attr.customFieldDefinitionId,
      key: attr.key,
      valueType: attr.valueType,
      options: attr.options,
    };
  }

  /** Feature 061 — resolve the attribute whose option list contains `optionId`. */
  async getAttributeByOptionId(optionId: string): Promise<CatalogAttributeView> {
    const all = await this.#requireAttributeRead().listAll();
    const attr = all.find((v) => v.options.some((o) => o.id === optionId));
    if (!attr) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute option ${optionId} not found.`);
    }
    return attr;
  }

  /** Feature 012 / US4 — append an option (validated cross-list). */
  async addAttributeOption(
    attributeIdOrKey: string,
    input: {
      value: string;
      label?: Record<string, string> | undefined;
      labelDefault: string;
      isDefault?: boolean | undefined;
      sortOrder?: number | undefined;
    },
    caller?: CallerOptions,
    /** The attribute, where the caller has read it. */
    found?: CatalogAttributeView,
  ): Promise<AttributeOptionResult> {
    const attr = found ?? (await this.getAttributeByIdOrKey(attributeIdOrKey));
    const result = await this.#runCommand(
      createAttributeOptionCommand(
        this.#attributeCommandDeps(),
        this.#optionCommandTarget(attr),
        input,
      ),
      caller,
    );
    await this.#requireCustomFields().publishInvalidate('product');
    return result;
  }

  /** Feature 012 / US4 — patch one option (value is immutable per FR-026). */
  async patchAttributeOption(
    optionId: string,
    input: {
      label?: Record<string, string> | undefined;
      labelDefault?: string | undefined;
      isDefault?: boolean | undefined;
      sortOrder?: number | undefined;
    },
    caller?: CallerOptions,
    /** The attribute of the option, where the caller has read it. */
    found?: CatalogAttributeView,
  ): Promise<AttributeOptionResult> {
    const attr = found ?? (await this.getAttributeByOptionId(optionId));
    const result = await this.#runCommand(
      updateAttributeOptionCommand(
        this.#attributeCommandDeps(),
        this.#optionCommandTarget(attr),
        optionId,
        input,
      ),
      caller,
    );
    await this.#requireCustomFields().publishInvalidate('product');
    return result;
  }

  /**
   * Feature 012 / US4 — remove one option. Refused while products carry it (FR-025). Spec 202
   * (FR-031) — the refusal still counts every product, and gives a caller with a narrowed `scope`
   * no count.
   */
  async removeAttributeOption(scope: AdminProductReadScope, optionId: string, caller?: CallerOptions): Promise<void> {
    const attr = await this.getAttributeByOptionId(optionId);
    await this.#runCommand(
      deleteAttributeOptionCommand(
        this.#attributeCommandDeps(),
        this.#optionCommandTarget(attr),
        optionId,
        { discloseProductCount: !isNarrowed(scope) },
      ),
      caller,
    );
    await this.#requireCustomFields().publishInvalidate('product');
  }

  /**
   * Feature 012 — projection of the legacy `enumValues: string[]` shape
   * from the option rows for one attribute. Returns `null` when the
   * attribute has no options.
   */
  async getAttributeOptionValues(attributeId: string): Promise<string[] | null> {
    const view = await this.#requireAttributeRead().getByIdOrKey(attributeId);
    if (!view || view.options.length === 0) return null;
    return [...view.options]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.value.localeCompare(b.value))
      .map((o) => o.value);
  }

  /** Feature 012 — bulk variant of getAttributeOptionValues for the list endpoint. */
  async getAttributeOptionValuesByIds(
    attributeIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (attributeIds.length === 0) return out;
    const wanted = new Set(attributeIds);
    const all = await this.#requireAttributeRead().listAll();
    for (const view of all) {
      if (!wanted.has(view.id) || view.options.length === 0) continue;
      out.set(
        view.id,
        [...view.options]
          .sort((a, b) => a.sortOrder - b.sortOrder || a.value.localeCompare(b.value))
          .map((o) => o.value),
      );
    }
    return out;
  }

  /** Feature 012 — read a single attribute by UUID or snake_case key. */
  async getAttributeByIdOrKey(idOrKey: string): Promise<CatalogAttributeView> {
    const view = await this.#requireAttributeRead().getByIdOrKey(idOrKey);
    if (!view) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Attribute "${idOrKey}" not found.`);
    }
    return view;
  }

  /**
   * Feature 172 (FR-007 – FR-009, research R-21) — what deleting the attribute
   * would meet, for the attributes screen's confirmation dialog. The same query
   * the delete Command's guard runs, so the dialog and the refusal agree.
   */
  async getAttributeUsage(scope: AdminProductReadScope, idOrKey: string): Promise<AdminAttributeUsage> {
    const attr = await this.getAttributeByIdOrKey(idOrKey);
    // Spec 202 (FR-031) — the dialog's counts are the caller's visible products; the delete
    // Command's guard still counts every product, so a delete stays refused while any uses it.
    return readAttributeUsage(
      this.emFactory(),
      { definitionId: attr.customFieldDefinitionId, extensionId: attr.id, key: attr.key },
      this.#visibleProductsClause(scope, '"p"."id"'),
    );
  }

  /**
   * Feature 012 — delete an attribute. Refused while any Attribute Set or
   * product still references it (FR-006). The structured error names the
   * dependent rows so the admin UI can guide the operator. Deletes the
   * extension AND the backing definition (+ options cascade) in one
   * transaction (feature 061). Spec 202 (FR-031) — the refusal still counts every product, and
   * gives a caller with a narrowed `scope` no count.
   */
  async deleteAttribute(scope: AdminProductReadScope, idOrKey: string, caller?: CallerOptions): Promise<void> {
    const attr = await this.getAttributeByIdOrKey(idOrKey);
    await this.#runCommand(
      deleteAttributeCommand(this.#attributeCommandDeps(), {
        idOrKey,
        extensionId: attr.id,
        definitionId: attr.customFieldDefinitionId,
        key: attr.key,
        legacyValueType: attr.valueType,
        discloseProductCount: !isNarrowed(scope),
      }),
      caller,
    );
    await this.#requireCustomFields().publishInvalidate('product');
  }

  // ------------------------------------------------------------------

  // ===== Feature 002 (T054 backend prereq) — Variants CRUD =================

  /**
   * Every variant of a product, by SKU — the admin's view (feature 161): no
   * channel, status or audience filter, unlike the storefront's product read.
   * A deleted or unknown product is `404`.
   */
  async listVariants(scope: AdminProductReadScope, parentProductId: string): Promise<ProductVariant[]> {
    const product = await this.getProductById(parentProductId);
    const em = this.emFactory();
    const variants = await em.find(ProductVariant, { parentProductId: product.id }, { orderBy: { sku: 'asc' } });
    // Spec 202 (RQ-3 A, TM-6) — a restricted caller sees the qualifying variants only.
    const visibility = requireVisibility(this.visibility, scope);
    if (!visibility || variants.length === 0) return variants;
    const clause = predicateClause(visibility.variantPredicate(scope, { variantId: '"product_variants"."id"' }));
    if (clause === false) return [];
    if (clause === null) return variants;
    const rows = await em.execute<Array<{ id: string }>>(
      `select "id" from "product_variants" where "id" = any(?::uuid[]) and ${clause.sql}`,
      [uuidArrayLiteral(variants.map((v) => v.id)), ...clause.params],
    );
    const kept = new Set(rows.map((r) => r.id));
    return variants.filter((v) => kept.has(v.id));
  }

  async createVariant(
    parentProductId: string,
    req: CreateVariantRequest,
    caller?: CallerOptions,
    sameValues: SameVariantValues = 'refuse',
  ): Promise<ProductVariant> {
    const em = this.emFactory();
    if (!isUuidShape(parentProductId)) {
      throw new HttpError(
        404,
        ERROR_CODES.PRODUCT_NOT_FOUND,
        `Product ${parentProductId} not found.`,
      );
    }
    // A deleted parent answers as an unknown one (#869).
    const parent = await em.findOne(Product, { id: parentProductId, deletedAt: null });
    if (!parent) {
      throw new HttpError(
        404,
        ERROR_CODES.PRODUCT_NOT_FOUND,
        `Product ${parentProductId} not found.`,
      );
    }
    if (parent.type !== 'configurable') {
      // Issue #624 (#86) — the stored product type refuses it: the module's
      // type-mismatch code, the token naming the rule.
      throw new HttpError(
        400,
        ERROR_CODES.PRODUCT_TYPE_MISMATCH,
        `Variants can only be added to configurable Products; this Product is ${parent.type}.`,
        { code: 'variants_need_configurable', productId: parentProductId, productType: parent.type },
      );
    }
    // SKU uniqueness MUST hold across both products and variants — among live
    // rows: a deleted product does not hold its SKU (issue #693).
    const existingProduct = await em.findOne(Product, { sku: req.sku, deletedAt: null });
    if (existingProduct) {
      throw new HttpError(
        409,
        ERROR_CODES.SKU_ALREADY_EXISTS,
        `SKU "${req.sku}" already taken by an existing Product.`,
      );
    }
    const axes = await this.#axesFor(parent, null, req.variantAttributeValues);
    const variantId = randomUUID();
    return this.#runCommand<ProductVariant>({
      action: 'product_variant.create',
      objectType: 'product_variant',
      objectId: variantId,
      run: async ({ em: cem }) => {
        const variantAttributeValues = await this.#checkVariantValues(cem, axes, parentProductId, null, req.variantAttributeValues, sameValues);
        const v = cem.create(ProductVariant, {
          id: variantId,
          parentProductId,
          sku: req.sku,
          variantAttributeValues,
          ...(req.stockLevel !== undefined ? { stockLevel: req.stockLevel } : {}),
        });
        try {
          await cem.flush();
        } catch (err) {
          if (err instanceof UniqueConstraintViolationException) {
            throw new HttpError(
              409,
              ERROR_CODES.SKU_ALREADY_EXISTS,
              `SKU "${req.sku}" already taken by an existing Variant.`,
            );
          }
          throw err;
        }
        return { result: v, before: null, after: { parentProductId, sku: req.sku } };
      },
      event: () => variantsChanged(parentProductId),
    }, caller);
  }

  async updateVariant(
    parentProductId: string,
    variantId: string,
    req: UpdateVariantRequest,
    caller?: CallerOptions,
    sameValues: SameVariantValues = 'refuse',
  ): Promise<ProductVariant> {
    let changed = false;
    const axes = req.variantAttributeValues === undefined ? [] : await this.#axesForStored(parentProductId, variantId, req.variantAttributeValues);
    return this.#runCommand<ProductVariant>({
      action: 'product_variant.update',
      objectType: 'product_variant',
      objectId: variantId,
      run: async ({ em }) => {
        if (!isUuidShape(variantId) || !isUuidShape(parentProductId)) {
          throw new HttpError(
            404,
            ERROR_CODES.NOT_FOUND,
            `Variant ${variantId} not found under Product ${parentProductId}.`,
          );
        }
        const v = await em.findOne(ProductVariant, { id: variantId, parentProductId });
        if (!v) {
          throw new HttpError(
            404,
            ERROR_CODES.NOT_FOUND,
            `Variant ${variantId} not found under Product ${parentProductId}.`,
          );
        }
        const state = () => ({ sku: v.sku, variantAttributeValues: { ...v.variantAttributeValues }, stockLevel: v.stockLevel });
        const before = state();
        if (req.variantAttributeValues !== undefined) {
          v.variantAttributeValues = await this.#checkVariantValues(em, axes, parentProductId, v, req.variantAttributeValues, sameValues);
        }
        if (req.stockLevel !== undefined) {
          v.stockLevel = req.stockLevel;
        }
        const after = state();
        changed = !sameValue(before, after);
        // As on a product: a write that changed nothing records no entry and announces nothing.
        return changed ? { result: v, before, after } : { result: v, skipAudit: true };
      },
      event: () => (changed ? variantsChanged(parentProductId) : undefined),
    }, caller);
  }

  /**
   * Issue #3579 — the variant axes to check values against. The definitions are cached: when they
   * would refuse a key or an option that another process made a moment ago, they are read afresh.
   * Asked before the write's transaction, so that the read does not wait for a second connection
   * while the transaction holds one.
   */
  async #axesFor(parent: Product, stored: ProductVariant | null, values: Record<string, unknown>): Promise<CatalogAttributeView[]> {
    // Also asked when what is stored is sent back: another write can change it before this one's transaction.
    if (Object.keys(values).length === 0) return [];
    const axes = await this.#variantAxes(this.emFactory(), parent);
    try {
      checkedVariantValues(axes, values, stored?.variantAttributeValues);
    } catch (refusal) {
      if (!namesUnknownKeyOrOption(axes, refusal)) throw refusal;
      return this.#requireAttributeRead().withStoredDefinitions(axes);
    }
    return axes;
  }

  /** {@link #axesFor} a stored variant; none for one that does not exist, which the write answers. */
  async #axesForStored(parentProductId: string, variantId: string, values: Record<string, unknown>): Promise<CatalogAttributeView[]> {
    if (!isUuidShape(variantId) || !isUuidShape(parentProductId)) return [];
    const em = this.emFactory();
    const stored = await em.findOne(ProductVariant, { id: variantId, parentProductId });
    return stored ? this.#axesFor(await em.findOneOrFail(Product, { id: parentProductId }), stored, values) : [];
  }

  /** Issue #3579 — the values to store; refuses those the variant may not have, inside the write's transaction. */
  async #checkVariantValues(
    em: EntityManager,
    axes: readonly CatalogAttributeView[],
    parentProductId: string,
    stored: ProductVariant | null,
    sent: Record<string, unknown>,
    sameValues: SameVariantValues,
  ): Promise<Record<string, unknown>> {
    if (sameValue(stored?.variantAttributeValues ?? {}, sent)) return sent;
    const values = checkedVariantValues(axes, sent, stored?.variantAttributeValues);
    if (sameValues === 'accept') return values;
    // Two writes with the same values wait for each other here, and the second sees the first.
    await em.execute(`select 1 from products where id = ? for no key update`, [parentProductId]);
    const others = await em.find(ProductVariant, { parentProductId, ...(stored ? { id: { $ne: stored.id } } : {}) });
    assertVariantValuesFree(axes, values, others);
    return values;
  }

  async #variantAxes(em: EntityManager, product: Product): Promise<CatalogAttributeView[]> {
    const setId = product.attributeSetId;
    return (await variantAxesBySet(em, this.#requireAttributeRead(), [setId])).get(setId ?? '') ?? [];
  }

  /** Issue #3579 — the variants of {@link listVariants} with what is wrong with their values. */
  async listVariantsWithProblems(
    scope: AdminProductReadScope,
    parentProductId: string,
  ): Promise<Array<{ variant: ProductVariant; problems: AdminProductVariantProblems; galleryItemIds: string[] }>> {
    const variants = await this.listVariants(scope, parentProductId);
    if (variants.length === 0) return [];
    const em = this.emFactory();
    const axes = await this.#variantAxes(em, await em.findOneOrFail(Product, { id: parentProductId }));
    const problems = variantProblems(axes, variants);
    const images = await galleryItemsByVariant(em, variants.map(({ id }) => id));
    return variants.map((variant) => ({ variant, problems: problems.get(variant.id)!, galleryItemIds: images.get(variant.id) ?? [] }));
  }

  async deleteVariant(parentProductId: string, variantId: string, caller?: CallerOptions): Promise<void> {
    await this.#runCommand<void>({
      action: 'product_variant.delete',
      objectType: 'product_variant',
      objectId: variantId,
      run: async ({ em }) => {
        if (!isUuidShape(variantId) || !isUuidShape(parentProductId)) {
          throw new HttpError(
            404,
            ERROR_CODES.NOT_FOUND,
            `Variant ${variantId} not found under Product ${parentProductId}.`,
          );
        }
        const variant = await em.findOne(ProductVariant, { id: variantId, parentProductId });
        if (!variant) {
          // DELETE is idempotent — but we still 404 here so admins notice
          // typo'd ids. Foundation pattern (admin DELETE on missing rows
          // returns 404 too, e.g. category soft-delete).
          throw new HttpError(
            404,
            ERROR_CODES.NOT_FOUND,
            `Variant ${variantId} not found under Product ${parentProductId}.`,
          );
        }
        const before = { parentProductId, sku: variant.sku };
        em.remove(variant);
        return { result: undefined, before, after: null };
      },
      event: () => variantsChanged(parentProductId),
    }, caller);
  }

  /**
   * Feature 002 (T023) — reject unknown keys in `attributeValues` against
   * the Product's AttributeSet. Empty input is a no-op (a Product with
   * zero attribute values is always valid).
   *
   * Throws 400 ATTRIBUTE_VALUE_REJECTED with `details: [{ path, issue }]`
   * listing the rejected keys.
   */
  private async assertAttributeValueKeysAllowed(
    em: EntityManager,
    attributeSetId: string,
    attributeValues: Record<string, unknown> | undefined,
    // Keys already persisted on the Product. These were validated at their
    // time of write, so re-sending them (e.g. the admin form round-trips the
    // full value map when only the SKU changed, or when the AttributeSet was
    // swapped leaving orphan keys behind) must NOT be rejected — only keys
    // that are genuinely new to this save are checked against the set.
    existingKeys: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    if (!attributeValues) return;
    const keys = Object.keys(attributeValues);
    if (keys.length === 0) return;
    const views = await this.#requireAttributeRead().listAll();
    // Feature 172 (FR-014, research R-7) — a Page Builder content attribute's
    // key is refused **before** the `existingKeys` exemption below: whether it
    // is new to this save or resent as "already stored", its value is a
    // document authored on the product content screen, never an attribute
    // value. This is the one guard every product write crosses.
    assertNoContentAttributeValues(attributeValues, views);

    // Feature 061 — set membership is keyed by definition id; the key lives on
    // the definition, resolved through the composed view (Principle I).
    //
    // `em.execute`, not `em.getConnection().execute`: this guard runs on the
    // Command's `em` inside the create/update transaction, so read on a pooled
    // connection it answered from outside the very transaction it is guarding
    // (issue #207).
    const rows = (await em.execute(
      `select custom_field_definition_id
       from attribute_set_attributes
       where attribute_set_id = ?`,
      [attributeSetId],
    )) as Array<{ custom_field_definition_id: string }>;
    const keyByDefinitionId = new Map(views.map((v) => [v.customFieldDefinitionId, v.key]));
    const allowed = new Set(
      rows
        .map((r) => keyByDefinitionId.get(r.custom_field_definition_id))
        .filter((k): k is string => k !== undefined),
    );

    const rejected = keys.filter(
      (k) =>
        !allowed.has(k) &&
        !existingKeys.has(k),
    );
    if (rejected.length > 0) {
      throw new HttpError(
        400,
        ERROR_CODES.ATTRIBUTE_VALUE_REJECTED,
        `Attribute key(s) not in this Product's Attribute Set: ${rejected.join(', ')}.`,
        rejected.map((k) => ({
          path: `attributeValues.${k}`,
          issue: 'attribute is not assigned to this Product\'s AttributeSet',
        })),
      );
    }
  }

  /**
   * Feature 012 / FR-013 — refuse a product save that leaves any
   * required attribute (from the assigned set) without a value. Called
   * after `assertAttributeValueKeysAllowed`; uses the merged
   * (existing + patched) value map so a previously-set value satisfies
   * the requirement even when the current patch omits it.
   */
  async assertRequiredAttributesPresent(
    em: EntityManager,
    attributeSetId: string,
    mergedAttributeValues: Record<string, unknown>,
  ): Promise<void> {
    // Feature 061 — the required flag lives on the definition (composed view).
    const rows = (await em.execute(
      `select custom_field_definition_id
       from attribute_set_attributes
       where attribute_set_id = ?`,
      [attributeSetId],
    )) as Array<{ custom_field_definition_id: string }>;
    const views = await this.#requireAttributeRead().listAll();
    const viewByDefinitionId = new Map(views.map((v) => [v.customFieldDefinitionId, v]));
    const missing = missingRequiredAttributeKeys(
      rows
        .map((r) => viewByDefinitionId.get(r.custom_field_definition_id))
        .filter((v): v is CatalogAttributeView => v !== undefined),
      mergedAttributeValues,
    );
    if (missing.length > 0) {
      // Issue #624 (#86) — "required" is the attribute's configuration, and the
      // values are the stored ones merged with the patch: a refusal of its own.
      // The keys travel joined, because only a scalar fills a placeholder.
      throw new HttpError(
        400,
        ERROR_CODES.ATTRIBUTE_VALUES_REQUIRED,
        `Required attributes have no value: ${missing.join(', ')}.`,
        { attributeKeys: missing.join(', ') },
      );
    }
  }

  /**
   * Feature 012 / US2 — preview a Set swap on a Product. Returns the
   * shape documented in `contracts/attribute-sets.contract.md` —
   * attributesAdded, attributesRemoved, valuesPreserved (R-7),
   * requiredButMissing.
   */
  async previewAttributeSetSwap(
    productId: string,
    targetSetId: string | null,
  ): Promise<{
    attributesAdded: Array<{ key: string; labelDefault: string; isRequired: boolean }>;
    attributesRemoved: Array<{ key: string; labelDefault: string }>;
    valuesPreserved: Array<{ key: string; valueSample: unknown }>;
    requiredButMissing: Array<{ key: string; labelDefault: string }>;
  }> {
    const em = this.emFactory();
    if (!isUuidShape(productId)) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const product = await em.findOne(Product, { id: productId });
    if (!product) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    // Feature 061 — membership is definition-keyed; identity fields come from
    // the composed view.
    const views = await this.#requireAttributeRead().listAll();
    const viewByDefinitionId = new Map(views.map((v) => [v.customFieldDefinitionId, v]));
    const fetchKeys = async (
      setId: string | null,
    ): Promise<Map<string, { labelDefault: string; isRequired: boolean }>> => {
      const out = new Map<string, { labelDefault: string; isRequired: boolean }>();
      if (!setId) return out;
      const rows = (await em.execute(
        `select custom_field_definition_id
         from attribute_set_attributes
         where attribute_set_id = ?`,
        [setId],
      )) as Array<{ custom_field_definition_id: string }>;
      for (const r of rows) {
        const view = viewByDefinitionId.get(r.custom_field_definition_id);
        if (!view) continue;
        out.set(view.key, { labelDefault: view.labelDefault, isRequired: view.isRequired });
      }
      return out;
    };
    const before = await fetchKeys(product.attributeSetId ?? null);
    const after = await fetchKeys(targetSetId);
    const attributesAdded: Array<{ key: string; labelDefault: string; isRequired: boolean }> = [];
    const attributesRemoved: Array<{ key: string; labelDefault: string }> = [];
    for (const [key, meta] of after) {
      if (!before.has(key)) attributesAdded.push({ key, labelDefault: meta.labelDefault, isRequired: meta.isRequired });
    }
    for (const [key, meta] of before) {
      if (!after.has(key)) attributesRemoved.push({ key, labelDefault: meta.labelDefault });
    }
    const currentValues = product.attributeValues ?? {};
    const valuesPreserved: Array<{ key: string; valueSample: unknown }> = [];
    for (const [key, value] of Object.entries(currentValues)) {
      if (!after.has(key) && value !== undefined && value !== null && value !== '') {
        valuesPreserved.push({ key, valueSample: value });
      }
    }
    const requiredButMissing: Array<{ key: string; labelDefault: string }> = [];
    for (const [key, meta] of after) {
      if (meta.isRequired) {
        const v = currentValues[key];
        if (v === undefined || v === null || v === '') {
          requiredButMissing.push({ key, labelDefault: meta.labelDefault });
        }
      }
    }
    return { attributesAdded, attributesRemoved, valuesPreserved, requiredButMissing };
  }

  /**
   * A product slug — the value that becomes a storefront URL and sits under
   * `products.slug`'s unique index. Callers go through `allocateUniqueSlug`,
   * which allocates against the live table rather than trusting this to be free.
   *
   * The fold is `slugify` from `@endora-commerce/contracts`, **imported, never
   * re-implemented** (issue #245). The private chain this carried normalised
   * with `NFKD` and stripped the combining marks, which does nothing to `ł` —
   * U+0142 has no canonical decomposition — so the `[^a-z0-9]+` collapse
   * deleted it: `Łączniki` produced `aczniki` and `Wiertła` produced `wiert-a`.
   * Every Polish product name reached the storefront a letter short.
   *
   * **The shared fold is NFD, so this gives up NFKD's compatibility mappings**,
   * and here that is worth stating precisely because the slug is
   * unique-constrained: two names `NFKD` kept apart can now fold together
   * (`Kabel²` and `Kabel³` both give `kabel`). It cannot become a constraint
   * violation — `allocateUniqueSlug` probes the table and suffixes `-2`, `-3`,
   * … exactly as it already does for two products sharing a plain name — and
   * the characters that can cause it (`ﬁ`, superscripts, full-width forms) are
   * not typed into product names, while `ł` is in most of them.
   *
   * Slugs already stored are **not** migrated (owner's ruling, 2026-08-19).
   * Nothing re-derives a slug to find an existing product: this runs on create
   * and on duplicate, and duplicate re-slugs an already-slugged string.
   */
  private slugify(value: string): string {
    return slugifyText(value, { maxLength: 160 });
  }

}

/**
 * Feature 155 (FR-001, threat F5, D5) — a pieces minimum is an integer in
 * 1…1 000 000 and only a `simple` or `configurable` product may carry one;
 * `null` (clear) and an absent key are always allowed. Refused with
 * `details.field`, the answer an in-process caller gets where no route schema
 * stood in front of it: a value out of range is `422 VALIDATION_FAILED`, a type
 * that takes no minimum `422 MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE` (issue
 * #624, #86 — the product's type refuses it, not the value).
 */
/**
 * `product.updated.v1` `['variants']` — a variant create, update or delete, declared as the
 * variant Command's own event (issue #1987): buffered with the write, dispatched once after
 * its commit and never for a write that rolled back.
 */
function variantsChanged(productId: string): CommandEvent<CatalogEvents['product.updated.v1']> {
  return {
    eventName: 'product.updated.v1',
    payload: {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      productId,
      changedFields: ['variants'],
    },
  };
}

function assertOrderMinimumAllowed(type: string, value: number | null | undefined): void {
  if (value === undefined || value === null) return;
  if (!isValidOrderMinimum(value)) {
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      'The minimum order quantity must be a whole number from 1 to 1000000.',
      { field: 'minOrderQuantity' },
    );
  }
  if (!isOrderMinimumEligibleType(type)) {
    throw new HttpError(
      422,
      ERROR_CODES.MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE,
      `A minimum order quantity applies to simple or configurable products only; got "${type}".`,
      { field: 'minOrderQuantity', productType: type },
    );
  }
}

/** One row of the admin list's badge statement. */
interface ProductListCountRow {
  status: string;
  archived: boolean;
  count: string | number;
}

/**
 * The tab badges from the badge rows (feature 163, R30.4): `all`, `active` and `inactive` over
 * non-archived rows; `archived` over archived rows of either status.
 */
function foldProductListCounts(rows: readonly ProductListCountRow[]): ProductListCounts {
  const counts: ProductListCounts = { all: 0, active: 0, inactive: 0, archived: 0 };
  for (const row of rows) {
    const n = Number(row.count) || 0;
    if (row.archived) {
      counts.archived += n;
      continue;
    }
    counts.all += n;
    if (row.status === 'active') counts.active += n;
    else if (row.status === 'inactive') counts.inactive += n;
  }
  return counts;
}
