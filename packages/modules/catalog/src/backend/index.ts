import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { ChannelMemberEntityType } from '@endora-commerce/contracts';
import {
  CATALOG_WEBHOOK_EVENT_TYPES,
  ERROR_CODES,
  SEARCH_INDEX_PRODUCTS_SYNCED_EVENT,
  createBuyerTaxRateReader,
  type ListingPriceOrderPort,
  type ListingPriceRangePort,
  type ListingPricePort,
  type ListingPriceDetailPort,
  type WebhookEventRegistryPort,
} from '@endora-commerce/contracts';
import type { AuditReferenceRegistryPort } from '@endora-commerce/contracts';
import type { AdminProductVisibilityPort, PermissionReadPort, ProductRuleGovernancePort, SeoSitemapSourceRegistry, UrlAddressSourceRegistryPort, UrlRedirectRuleReadPort } from '@endora-commerce/contracts';
import type { RedirectShadowSource } from './services/category-redirect-shadows.js';
import { ListingRatingSourceRegistry, type ListingRatingReads } from './services/listing-rating-source-registry.js';
import { createCatalogAdminProductVisibility, hiddenProductIds, NO_PRODUCT_HIDDEN } from './services/admin-product-visibility.js';
import { SALES_CHANNEL_HOOKABLE_ACTIONS, toScopeChannel } from '@endora-commerce/contracts';
import type { GovernedChannelsSource } from './services/governed-pending.js';
import type {
  AdminI18nTranslatePort,
  AdminSearchProviderRegistryPort,
  AssetReadPort,
  AssetReferenceRegistryPort,
  AdminNotificationRecordPort,
  AdminUserReadPort,
  CatalogAttachmentPort,
  CatalogAttributeReadPort,
  CatalogAttributeSetPort,
  CatalogBulkImportPort,
  PromptActionBulkProgressRegistryPort,
  PromptActionToolRegistryPort,
  CatalogCategoryCommandPort,
  CatalogCategoryReadPort,
  CatalogGalleryPort,
  CatalogBundlePort,
  CatalogGroupedPort,
  CatalogPackagingPort,
  CatalogProductFilterPort,
  CatalogProductLinkPort,
  CatalogProductReadPort,
  CatalogReturnableReadPort,
  CatalogProductCommandPort,
  CatalogAttributeCommandPort,
  CatalogPromoAttributePort,
  CatalogQuickSearchPort,
  CatalogProductAvailabilityPort,
  CatalogProductUrlKeyReadPort,
  CatalogStorefrontLinkPort,
  SeoProductMetaPort,
  SeoMetaOverrideReadPort,
  SeoProductMetaWritePort,
  ScopeRef,
  ScopedWriteOp,
  InventoryProductThresholdWritePort,
  InventoryStockReadPort,
  SearchQueryPort,
  SearchReindexPort,
  LanguageReadPort,
  OrganizationDetailsPort,
  OrganizationTaxProfilePort,
  ProductAvailability,
  TaxServicePort,
} from '@endora-commerce/contracts';
import type { AdminPermissionChecker, AuditPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  lazyEntityExtensionReads,
  createStorefrontAddressResolver,
  lazyPort,
  type EntityExtensionReads,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import { effectiveState, messageLanguageOf } from '@endora-commerce/platform/kernel';
import { CATALOG_MERGE_PARTICIPATION_KEY, CatalogMergeParticipant } from './merge/organization-merge-participant.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { ChannelMembershipAdmissionRegistryPort, SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SchemaExtensionReads, SettingsReadPort } from '@endora-commerce/platform/kernel';
import { createCategoryAdminSearchProvider, createProductAdminSearchProvider } from './admin-search-provider.js';
import { CatalogAdminSearchService } from './services/catalog-admin-search.service.js';
import { createCatalogSitemapChanges } from './services/sitemap-changes.js';
import { createCategoriesSitemapSource, createProductsSitemapSource, type CatalogSitemapSource } from './services/sitemap-sources.js';
import { createCategoryAddressSource, createProductAddressSource } from './services/url-address-sources.js';
import { AttachmentType } from './entities/attachment-type.entity.js';
import { AttributeSetAttribute } from './entities/attribute-set-attribute.entity.js';
import { AttributeSet } from './entities/attribute-set.entity.js';
import { BulkOperation } from './entities/bulk-operation.entity.js';
import { BundleSlotOption } from './entities/bundle-slot-option.entity.js';
import { BundleSlot } from './entities/bundle-slot.entity.js';
import { Category } from './entities/category.entity.js';
import { GalleryItemScopeOverride } from './entities/gallery-item-scope-override.entity.js';
import { GalleryRoleScopeOverride } from './entities/gallery-role-scope-override.entity.js';
import { ProductAttachmentScopeOverride } from './entities/product-attachment-scope-override.entity.js';
import { ProductPackagingUnitScopeOverride } from './entities/product-packaging-unit-scope-override.entity.js';
import { GalleryItemLabel } from './entities/gallery-item-label.entity.js';
import { VariantGalleryItem } from './entities/variant-gallery-item.entity.js';
import { GalleryItem } from './entities/gallery-item.entity.js';
import { GroupedItem } from './entities/grouped-item.entity.js';
import { ProductAttachment } from './entities/product-attachment.entity.js';
import { ProductAttribute } from './entities/product-attribute.entity.js';
import { ProductChannelLanguageScope } from './entities/product-channel-language-scope.entity.js';
import { ProductChannelScope } from './entities/product-channel-scope.entity.js';
import { ProductContentValue } from './entities/product-content-value.entity.js';
import { ProductUrlKey } from './entities/product-url-key.entity.js';
import { CategoryUrlKey } from './entities/category-url-key.entity.js';
import { CategoryFormerSlug } from './entities/category-former-slug.entity.js';
import { ProductFormerSlug } from './entities/product-former-slug.entity.js';
import { CategoryUpgradeSlugRename } from './entities/category-upgrade-slug-rename.entity.js';
import { ProductUrlRedirect } from './entities/product-url-redirect.entity.js';
import { ProductEditorPreference } from './entities/product-editor-preference.entity.js';
import { ProductLink } from './entities/product-link.entity.js';
import { ProductListSavedView } from './entities/product-list-saved-view.entity.js';
import { ProductPackagingUnit } from './entities/product-packaging-unit.entity.js';
import { ProductValueOverride } from './entities/product-value-override.entity.js';
import { ProductVariant } from './entities/product-variant.entity.js';
import { Product } from './entities/product.entity.js';
import { catalogModule, type CatalogModuleOptions } from './plugin.js';
// D-77 — the apply seam's type comes from this module's single naming of it in
// `commands/attribute-commands.ts`, never a second reach of its own.
import type { CustomFieldDefinitionApplyApi } from './commands/attribute-commands.js';
import { CatalogAdminService } from './services/catalog-admin.service.js';
import { CatalogBulkImportService } from './services/catalog-bulk-import.service.js';
import { ProductAvailabilityService, type RuleExcludedSource } from './services/product-availability.service.js';
import { StorefrontLinkService } from './services/storefront-link.service.js';
import { ProductUrlKeyReadService } from './services/url-key-resolution.service.js';
import {
  PRODUCT_PAGE_CHANGE_EVENTS,
  ProductPageRevalidation,
  governedChannelIdsSource,
  indexSyncedHandler,
  productPageChangeHandler,
} from './services/product-page-revalidation.js';
import { productPageKeys } from './services/product-page-keys.js';
import { UrlKeyService } from './services/url-key.service.js';
import {
  PublicationWindowSweep,
  startPublicationWindowSweep,
} from './services/publication-window-sweep.js';
import {
  createTableMaintenanceProducer,
  startTableMaintenanceWorker,
  type TableMaintenanceProducer,
} from './services/table-maintenance-queue.js';
import { CategoryAdminService, type CategoryEventBus } from './services/category-admin.service.js';
import {
  CATALOG_CATEGORY_CHANNELS_CHANGED_EVENT,
  revalidateCategories,
  withCategoryRevalidationBatch,
} from './services/category-revalidation-batch.js';
import {
  CategoryUpgradeAnnouncer,
  createCategoryUpgradeAnnounceQueue,
  enqueueCategoryUpgradeAnnounceOnBoot,
  hasUnannouncedRenames,
  startCategoryUpgradeAnnounce,
} from './workers/category-upgrade-announce-worker.js';
import { CatalogCategoryCommandService } from './services/catalog-category-command-port.js';
import { AttributeSetService } from './services/attribute-set.service.js';
import { GalleryService } from './services/gallery.service.js';
import { AttachmentService } from './services/attachment.service.js';
import { ProductLinkService, publicLinkRows } from './services/product-link.service.js';
import { assertPublicLinkKinds, PUBLIC_LINK_KINDS } from './services/public-link-kinds.js';
import { GroupedService } from './services/grouped.service.js';
import { BundleService } from './services/bundle.service.js';
import { PackagingUnitService } from './services/packaging-unit.service.js';
import { CatalogAttributeReadService } from './services/catalog-attribute-read.service.js';
import { CatalogCategoryReadService } from './services/catalog-category-read.service.js';
import { CatalogProductFilterService } from './services/catalog-product-filter.service.js';
import { CatalogReturnableReadService } from './services/catalog-returnable-read-port.js';
import { CatalogProductReadService } from './services/catalog-product-read.service.js';
import { CatalogQueryService, type CatalogCursorSeal } from './services/catalog-query.service.js';
import { ProductCountCache, readAllowListedOrganizationIds } from './services/product-count-cache.js';
import { CatalogQuickSearchService } from './services/catalog-quick-search.service.js';
import { AttributeValueKeyService } from './services/attribute-value-key.service.js';
import type { CatalogAttributeValueKeyApi } from '../ports/index.js';
import {
  createCatalogAttributeCommandPort,
  createCatalogProductCommandPort,
} from './services/catalog-command-ports.js';
import {
  createCatalogPromoAttributePort,
} from './services/catalog-write-ports.js';
import type {
  CatalogEventBus,
  CatalogSeoProductMetaCopy,
  CatalogStockFilterSource,
  CatalogWarehouseThresholdCopy,
} from './services/catalog-admin.service.js';
import { registerCatalogAssetReferences } from './services/asset-references.js';
import { registerCatalogAuditReferences } from './services/audit-references.js';
import { presenceAwareBulkRecorder } from './services/bulk-operation.service.js';
import { productFieldSetRegistrationWith } from './forms/product-field-set.js';
import {
  catalogBulkProgressReader,
  catalogPromptMutationTools,
  catalogPromptResolverTools,
  type CatalogPromptToolsDeps,
} from './prompt-tools.js';

/**
 * `catalog` — seven services each composition built **twice** (feature 072,
 * wave 4, T142; the last module in the sweep).
 *
 * `catalogAdmin`, `categoryAdmin`, `attributeSets`, `gallery`, `attachments`,
 * `productLinks` and `grouped` were written out as `new X(...)` in each root
 * purely to hand to `pim_ergonode`, while this module constructed its own set
 * inside its plugin. Two live instances of each, per composition, differing by
 * whichever constructor arguments a root happened to repeat — the T131 note
 * called it "issue #44's shape in a second module and at seven times the size",
 * and this is where it drains. They are ports now, so there is one of each and
 * the Ergonode importer writes through the same instance the admin API does.
 *
 * `catalogQueryPort` is the other half of #44. Each composition built a
 * `CatalogQueryService` for `promotions` with two constructor arguments left
 * `undefined`, and this module built its own; the note in `promotions/backend.ts`
 * predicted it would drain here. It does.
 *
 * **Two options only production passed.** `adminNotificationService` and
 * `mailer` were absent from the harness, so the bulk-operation completion
 * notice and its e-mail were exercised by nothing — the shape this wave has
 * removed a dozen times. Both are ports the module resolves now.
 *
 * `runBulkOperationWorker` stays root-supplied and stays a value (Principle X):
 * whether this process runs the BullMQ consumer is a deployment decision, read
 * at construction because it decides whether the consumer is built at all.
 * `reindexSearchIndexes` stays contributed for the reason `ksef` and
 * `product_feeds` keep theirs — production runs a real Meilisearch reindex and
 * the harness must not, so what a test composition substitutes is information
 * about the seam rather than boilerplate to normalise away.
 */

/** What `catalog` resolves from the container, and the names it owns. */
export interface CatalogCradle {
  /**
   * Feature 120 (FR-015) — the platform's channel-bridge registry, resolved by
   * **container name** rather than imported. The shape is the narrow one this
   * module needs, which is what `ctx.cradle<C>()` asks an author to declare;
   * the registry itself is the kernel's and is published on no barrel.
   */
  readonly salesChannelBridgeRegistry: {
    register(bridge: {
      entityType: ChannelMemberEntityType;
      table: string;
      entityIdColumn: string;
    }): void;
  };
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  readonly commandBus: CommandBus;
  readonly auditLogService: AuditPort;
  readonly moduleQueueRedis: Redis | undefined;
  /**
   * Issue #497 — the platform's cursor seal, a host value both composition
   * roots register; declared here in the narrow shape the price walks use.
   */
  readonly cursorSeal: CatalogCursorSeal;
  /**
   * Whether this process consumes queues — the host's answer; the shared test
   * server says no and drives the publication-window sweep directly.
   */
  readonly processRunsWorkers: boolean;
  /** Issue #409 — the `catalog.table-maintenance` producer; a recorder in a test that asks. */
  readonly catalogTableMaintenance: TableMaintenanceProducer;
  /** Spec 217 — this module's pages in every channel's sitemap. */
  readonly catalogSitemapSources: { readonly products: CatalogSitemapSource; readonly categories: CatalogSitemapSource };
  /**
   * The process connection, distinct from `moduleQueueRedis`: the assistant's
   * bulk tools delegate over the same queue in both compositions, which is a
   * property the harness asserts.
   */
  readonly redis: Redis;
  readonly requireAdmin: RequireAdminFactory;
  readonly salesChannelMembershipPort: SalesChannelMembershipPort;
  readonly customFieldValueService: NonNullable<CatalogModuleOptions['customFieldValues']>;
  /**
   * `custom_fields`' published definition read model — the definitions this
   * module composes its attribute read model out of, and the filterable set the
   * storefront query merges in.
   *
   * The name is `customFieldDefinitionReadPort` since D-98.2: the container
   * name a contract publishes, rather than the owner's own CRUD registration.
   */
  readonly customFieldDefinitionReadPort: NonNullable<
    CatalogModuleOptions['customFieldDefinitions']
  >;
  /**
   * The apply seam, and a **different question** from the read port above.
   *
   * The two used to be one name here: both roots passed the owner's
   * `CustomFieldDefinitionService` for `customFieldDefinitions` and for
   * `customFieldsPort` because one service satisfies both shapes, so all four
   * of this module's resolutions named `customFieldDefinitionService` — the two
   * answers under one key that the `catalog:customFieldDefinitionService` ledger
   * entry recorded. The read half names the published port now; this half
   * cannot, because every `apply*` method of `CustomFieldDefinitionApplyApi`
   * takes the caller's `EntityManager` (FR-034 keeps a MikroORM type out of
   * `@endora-commerce/contracts`) and `fk_product_attributes_custom_field_definition` is
   * what holds it co-transactional (D-77).
   *
   * T053(b) finished the split the ledger entry describes: the last read this
   * name answered — one definition by id — is
   * `customFieldDefinitionReadPort.getById` now, so what is left here is the
   * six co-transactional writes and the post-commit invalidation that is a step
   * of their own protocol.
   */
  readonly customFieldDefinitionService: CustomFieldDefinitionApplyApi;
  readonly pricingService: NonNullable<CatalogModuleOptions['pricingService']>;
  readonly languageService: NonNullable<CatalogModuleOptions['languageService']>;
  /**
   * `admin_notifications`' gated port — wrapped below, never handed on raw.
   * The name is `adminNotificationRecordPort` since D-98.2: the container name
   * a contract publishes, rather than the owner's class registration.
   */
  readonly adminNotificationRecordPort: AdminNotificationRecordPort;
  readonly emailMailer: NonNullable<CatalogModuleOptions['mailer']>;
  readonly requireApiKey: NonNullable<CatalogModuleOptions['requireApiKey']>;
  readonly requireBoundApiKey: NonNullable<CatalogModuleOptions['requireBoundApiKey']>;
  /** Root-supplied (Principle X): the harness runs no bulk-operation consumer. */
  readonly catalogRunBulkOperationWorker: boolean;
  /** Root-shaped: how this deployment names the acting admin on an audit record. */
  readonly catalogAdminAuditContext: NonNullable<CatalogModuleOptions['resolveAdminAuditContext']>;
  /** The platform's acting-admin resolver (401 for a caller that is not an administrator). */
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  /**
   * How a stock availability band is resolved for the external catalog
   * namespace, the storefront image placeholder, and the full reindex an
   * attribute's `searchable` flip runs.
   *
   * **Defaulted by this module since `specs/117-instance-bring-up/` Phase 6**
   * (FR-033). All three were contributed by `backend/src/composition.ts` and by
   * `backend/test/helpers/test-server.ts` and by nothing else, so a composition
   * that is neither — which is every client instance — could resolve none of
   * them, and `catalog` is in the default module set, so every one of the three
   * was a 500 waiting on a storefront listing, a product image and an attribute
   * edit. A root that answers differently still contributes over them: the test
   * harness pins the reindex to a no-op, because a `searchable` flag flips in a
   * good number of catalog tests and forwarding would push every product of
   * every channel into Meilisearch each time.
   */
  readonly catalogExternalAvailability: NonNullable<
    CatalogModuleOptions['resolveExternalAvailability']
  >;
  readonly catalogImagePlaceholderUrl: NonNullable<
    CatalogModuleOptions['resolveProductImagePlaceholderUrl']
  >;
  readonly catalogSearchReindex: NonNullable<CatalogModuleOptions['reindexSearchIndexes']>;
  /** Feature 163 — `seo`'s product metadata, `null` while `seo` is off (`seoProductMetaPort`). */
  readonly catalogSeoProductMeta: NonNullable<CatalogModuleOptions['resolveSeoProductMeta']>;
  /** Feature 163 (T118c) — `seo`'s scopes of a product, `[]` while `seo` is off. */
  readonly catalogSeoProductScopes: NonNullable<CatalogModuleOptions['listSeoProductScopes']>;
  /** Feature 174 (T123) — `seo`'s view of a product at one scope, `null` while `seo` is off. */
  readonly catalogSeoProductScoped: NonNullable<CatalogModuleOptions['readSeoProductScoped']>;
  /**
   * Owned by `assets_library`: the registry that refuses to delete an asset a
   * product gallery, attachment, virtual download or category image points at.
   *
   * Typed as the published contract since feature 075 — an ungated
   * `ctx.di.register` on the owner's side (D-39), so this stays a plain cradle
   * read rather than a `lazyPort`, and the shape crossing the boundary is a
   * `@endora-commerce/contracts` interface rather than `assets_library`'s class.
   */
  readonly assetReferenceRegistry: AssetReferenceRegistryPort;
  /**
   * Owned by `prompt_actions`: the assistant's tool catalogue. An ungated
   * registration this module pushes into once, from a boot hook — declared as a
   * `contributes-to` edge rather than a dependency (D-44).
   */
  readonly promptActionToolRegistry: PromptActionToolRegistryPort;
  /**
   * Owned by `prompt_actions`: where a delegated bulk request reads its live
   * progress from. The same shape as the tool catalogue above, and new for the
   * same reason (D-72 point 4) — until it existed, `promptActionsBulkProgressResolver`
   * was a single name `prompt_actions` defaulted and a composition root
   * overwrote with this module's resolver, which is the one thing a module may
   * not do. A table it can push into, so the contribution moves here with the
   * other five.
   */
  readonly promptActionBulkProgressRegistry: PromptActionBulkProgressRegistryPort;
  readonly catalogAttributeReadPort: CatalogAttributeReadService;
  readonly catalogQueryPort: CatalogQueryService;
  readonly catalogAdminService: CatalogAdminService;
  readonly categoryAdminService: CategoryAdminService;
  readonly attributeSetService: AttributeSetService;
  readonly galleryService: GalleryService;
  readonly attachmentService: AttachmentService;
  readonly productLinkService: ProductLinkService;
  readonly groupedService: GroupedService;
  readonly bundleService: BundleService;
  readonly packagingUnitService: PackagingUnitService;
  readonly catalogCategoryRevalidator: StorefrontRevalidator;
  readonly catalogProductPageRevalidation: ProductPageRevalidation;
  readonly catalog: ReturnType<typeof catalogModule>;
  /** `specs/221-numbered-pagination/` — the product count's cache, handed to the public routes. */
  readonly catalogProductCountCache: ProductCountCache;
}

export function registerModule(ctx: ModuleContext): void {
  /**
   * Feature 120 (FR-015) — the sales-channel membership bridges this module owns.
   *
   * The platform used to hold a map **total** over
   * `ChannelMemberEntityTypeSchema`, naming this module's bridge table from
   * inside the kernel. That is D-52/D-53's prohibition expressed in a contract
   * instead of an import, and it meant a membership call for 'product', 'category' on an
   * instance that never installed this module executed SQL against a relation
   * that is not there (D-226). The module whose migration creates the table is
   * the one that says where it is; a member nothing registers now refuses at
   * the call instead.
   *
   * A **contribution** hook and deliberately **unprobed** (D-62/D-68): a
   * registration is an inert statement about the schema rather than a
   * capability, the rows outlive an operator switching this module off, and
   * probing would make a runtime activation flip require a restart. It is
   * declared first in this module so any later hook of its own that binds a
   * membership finds the bridge already there.
   */
  ctx.onBoot(() => {
    const { salesChannelBridgeRegistry } = ctx.cradle<CatalogCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  /**
   * The events this module offers to outbound webhooks — a **contribution**
   * hook.
   *
   * It pushes three event names into `webhookEventRegistry`, an ungated
   * registry `webhooks` owns, and carries no presence probe: the registry
   * leaves out a contributor that is not present when it is read. `webhooks`
   * names none of these events — a module owns its events (Principle I), so it
   * is this module that says which of them may leave the instance. `webhooks`
   * bridges each pushed type through its own gated subscription and sends the
   * event payload whole, which is why the three have strict schemas in the
   * contracts package.
   *
   * Nothing is read back and nothing degrades: with `webhooks` off the events
   * are emitted as ever and nobody is told; in an instance without `webhooks`
   * the push is dropped by the platform.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<WebhookEventRegistryPort>(ctx, 'webhookEventRegistry');
    for (const eventType of CATALOG_WEBHOOK_EVENT_TYPES) registry.register({ ownerModuleId: 'catalog', eventType });
  });

  const cradle = (): CatalogCradle => ctx.cradle<CatalogCradle>();

  /**
   * The two API-key gates, with the presence probe D-44 requires of a
   * `degrades-without` edge.
   *
   * The manifest withdraws the flip-time refusal on these, so `api_keys` may be
   * absent while these routes are mounted — route *registration* runs whatever
   * any module's effective state is. `requireApiKey` is a gated port, and a
   * closed gate **throws** rather than resolving to `undefined`, so optional
   * chaining defends against nothing here: the probe has to come first.
   *
   * Per request rather than per registration, because the operator flips
   * between the two. The absent answer is the same 401 an unauthenticated
   * caller gets — the door is shut, not broken.
   *
   * Written out twice rather than parameterised by the port name: a computed
   * cradle read is a name `check-port-dependencies.ts` cannot verify, and it
   * refuses the shape rather than guessing at it.
   */
  const apiKeysPresent = (): void => {
    if (!effectiveState.isPresent('api_keys')) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'API key required.');
    }
  };

  const requireApiKeyGate =
    (scope: string) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      apiKeysPresent();
      return cradle().requireApiKey(scope)(request, reply);
    };

  const requireBoundApiKeyGate =
    (scope: string) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      apiKeysPresent();
      return cradle().requireBoundApiKey(scope)(request, reply);
    };

  /**
   * Issue #185 — the per-warehouse threshold copy product duplication makes.
   *
   * `duplicateProduct` used to run an `insert … select` into
   * `product_warehouse_low_stock_thresholds` on its own `EntityManager`. The
   * table is `inventory`'s, created by `inventory`'s migration, and the
   * statement named no import specifier, asked no gate and left no audit row on
   * that module's side — so the copy went on happening with `inventory`
   * switched off.
   *
   * The same D-44 shape as the two API-key gates above, and for the same
   * reason: this module declares `inventoryProductThresholdWritePort`
   * `degrades-without`, so a closed gate must never be *met*. Presence is
   * decided here, in front of the resolution, and the absent answer travels in
   * the return type rather than through a `catch` that would read a genuine
   * inventory failure as "this deployment has no warehouses".
   */
  const inventoryThresholds = lazyPort<InventoryProductThresholdWritePort>(
    ctx,
    'inventoryProductThresholdWritePort',
  );
  const copyWarehouseThresholds: CatalogWarehouseThresholdCopy = async (input) => {
    if (!effectiveState.isPresent('inventory')) return 'not-present';
    return inventoryThresholds.copyProductWarehouseThresholds(input);
  };

  /**
   * Issue #1624 — the admin products list's stock filter. `catalog` declares
   * `inventoryStockReadPort` `refuses-without`: `available()` is the probe the
   * list answers as `stockFilterAvailable`, and `predicate()` is deliberately
   * **not** probed — with `inventory` off the gate throws and the filtered list,
   * or the selection resolved from it, answers 503. Ignoring the filter instead
   * would let "select all matching" reach the whole catalogue.
   */
  /**
   * Spec 202 (T038, R-7, TM-3 (4)) — `product_visibility_rules`' admin scope. `catalog` declares
   * `adminProductVisibilityPort` `degrades-without`: presence is decided here, in front of the
   * resolution — absent, every admin read is the system scope and no predicate is asked for;
   * present, a failing call is not caught, so a request whose scope cannot be read answers 5xx,
   * never unfiltered.
   */
  const productVisibilityPort = lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort');
  const adminProductVisibility = createCatalogAdminProductVisibility({
    isPresent: () => effectiveState.isPresent('product_visibility_rules'),
    port: () => productVisibilityPort,
  });

  /**
   * Spec 202 T070 (FR-093, I-4, N6) — the governed channels a write may name for a product the
   * rule has not admitted yet (values stored pending admission, no membership added). `catalog`
   * declares `productRuleGovernancePort` `degrades-without`: presence is decided here, in front of
   * the resolution — absent, nothing is governed and a non-member channel is `SCOPE_INVALID` as
   * before (FR-073); present, a failing call is not caught. Languages are the channel's own.
   */
  const productRuleGovernance = lazyPort<ProductRuleGovernancePort>(ctx, 'productRuleGovernancePort');
  const governedChannels: GovernedChannelsSource = async () => {
    if (!effectiveState.isPresent('product_visibility_rules')) return [];
    const governed = await productRuleGovernance.governedChannels();
    if (governed.length === 0) return [];
    const resolution = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
    const channels = await Promise.all(governed.map((entry) => resolution.getById(entry.salesChannelId)));
    return channels
      .filter((channel): channel is NonNullable<typeof channel> => channel !== null)
      .map((channel) => ({ ...toScopeChannel(channel), code: channel.code, name: channel.name }));
  };

  /**
   * Spec 202 FR-090, FR-091 (`ProductAvailabilityScope.admitRuleExcluded`, research R-24) — the
   * products a governed channel's website rule alone leaves out, for `filterAvailable`'s sales-team
   * paths. The same presence probe as above: absent, nothing is governed, so nothing is admitted
   * and the answer is today's (FR-073); present, a failing call is not caught, so the caller's read
   * fails rather than admitting anything.
   */
  const ruleExcludedProducts: RuleExcludedSource = async (channelId, productIds) => {
    if (!effectiveState.isPresent('product_visibility_rules')) return new Set();
    const answers = await productRuleGovernance.excludedOnlyByRule(
      channelId,
      productIds.map((productId) => ({ productId })),
    );
    return new Set(productIds.filter((_, index) => answers[index] === true));
  };

  const inventoryStockRead = lazyPort<InventoryStockReadPort>(ctx, 'inventoryStockReadPort');
  const stockFilter: CatalogStockFilterSource = {
    available: () => effectiveState.isPresent('inventory'),
    predicate: (state, columns) => inventoryStockRead.stockStatePredicate(state, columns),
  };

  /**
   * Feature 174 (FR-119, T151) — a duplicate's SEO values at every scope its source holds, read
   * and written through `seo`'s write port on the duplicate Command's em, so they commit or roll
   * back with the copy and its one audit entry. The same D-44 shape as the threshold copy: presence
   * is decided here, in front of both ports — with `seo` off a duplicate copies no metadata and is
   * not refused for it — and the write port is resolved only when the source holds SEO rows.
   */
  const seoProductMetaRead = lazyPort<SeoProductMetaPort>(ctx, 'seoProductMetaPort');
  const seoProductMetaWrite = lazyPort<SeoProductMetaWritePort<EntityManager>>(ctx, 'seoProductMetaWritePort');
  // Spec 216 — the stored product overrides for the products export, resolved per call after the probe.
  const seoMetaOverrideRead = lazyPort<SeoMetaOverrideReadPort>(ctx, 'seoMetaOverrideReadPort');
  const copySeoProductMeta: CatalogSeoProductMetaCopy = async (em, { sourceProductId, targetProductId }) => {
    if (!effectiveState.isPresent('seo')) return 'not-present';
    let copied = 0;
    for (const held of await seoProductMetaRead.listScopesForProduct(sourceProductId)) {
      // A locale-only row has no product scope any more (FR-010): nothing to copy it to.
      if (held.channelId === null && held.languageCode !== null) continue;
      if (held.fields.length === 0) continue;
      const scope: ScopeRef =
        held.channelId === null
          ? { level: 'global' }
          : held.languageCode === null
            ? { level: 'channel', channelId: held.channelId }
            : { level: 'channel_language', channelId: held.channelId, languageCode: held.languageCode };
      const own = await seoProductMetaWrite.readWithin(em, { productId: sourceProductId, scope, fields: held.fields });
      const changes: Partial<Record<keyof typeof own, ScopedWriteOp<string>>> = {};
      for (const [field, value] of Object.entries(own) as Array<[keyof typeof own, (typeof own)[keyof typeof own]]>) {
        if (value === undefined || !('own' in value)) continue;
        changes[field] = typeof value.own === 'string' ? { op: 'set', value: value.own } : { op: 'empty' };
      }
      if (Object.keys(changes).length === 0) continue;
      await seoProductMetaWrite.applyWithin(em, { productId: targetProductId, scope, changes });
      copied += 1;
    }
    return { copied };
  };

  /**
   * Feature 214, ruling OQ-4a (research R-19) — the redirect-shadow check of a category key write.
   * `catalog` declares `urlRedirectRuleReadPort` `degrades-without`: presence is decided here, in
   * front of the resolution — absent, the port is not resolved and no key write asks or warns;
   * present, a failing read is not caught, so the save fails rather than skipping the warning.
   */
  const urlRedirectRules = lazyPort<UrlRedirectRuleReadPort>(ctx, 'urlRedirectRuleReadPort');
  const redirectShadowSource: RedirectShadowSource = {
    isPresent: () => effectiveState.isPresent('url_redirects'),
    port: () => urlRedirectRules,
  };

  /**
   * The three names a composition root supplied on this module's behalf until
   * `specs/117-instance-bring-up/` Phase 6 (FR-033).
   *
   * Each reaches something this module may not read directly, and each reaches
   * it through a seam that already exists here: two gated ports whose owners
   * this manifest declares `degrades-without`, and two platform registrations.
   * None of the three carried a deployment judgement — the availability closure
   * was `effectiveState.isPresent('inventory')` plus a port, which is literally
   * the shape a module writes for itself.
   */
  ctx.di.register({
    catalogTableMaintenance: ctx
      .asFunction(({ moduleQueueRedis }: CatalogCradle) =>
        createTableMaintenanceProducer({
          redis: moduleQueueRedis,
          onError: (err) => ctx.log.warn({ err }, 'catalog: could not ask for the vacuum after an import; autovacuum remains the fallback'),
        }),
      )
      .singleton(),
    /**
     * The availability band the external catalog namespace decorates a product
     * with. D-61: `catalog` declares `inventory` `degrades-without`, and the
     * degrade is the empty map — availability is an indication on a catalog
     * read, never a reason to fail one.
     *
     * The probe comes **before** the resolution and there is no `catch`. A
     * closed gate throws rather than resolving to `undefined`, so optional
     * chaining would defend against nothing, and a `catch` would swallow a
     * genuine `inventory` failure along with the absence — which is what this
     * closure did before D-61.
     */
    catalogExternalAvailability: ctx
      .asFunction((): CatalogCradle['catalogExternalAvailability'] => {
        const availability = lazyPort<{
          resolveAvailabilityBands(
            productIds: string[],
            salesChannelId: string,
            organizationId: string | null,
          ): Promise<Map<string, ProductAvailability>>;
        }>(ctx, 'inventoryAvailabilityPort');
        return async (productIds: string[], salesChannelId: string, organizationId: string | null) => {
          if (!effectiveState.isPresent('inventory')) {
            return new Map<string, ProductAvailability>();
          }
          return availability.resolveAvailabilityBands(productIds, salesChannelId, organizationId);
        };
      })
      .singleton(),

    /**
     * The full Meilisearch reindex an attribute's `searchable` flip runs, as a
     * `search_reindex` bulk operation.
     *
     * Probed for the same reason the availability read is: with `search` off
     * there is no index to rebuild, so "nothing was indexed" is the honest
     * answer and 503-ing an attribute edit is not. The alternative — letting
     * the gate throw — would make an operator's supported off-switch fail an
     * unrelated admin write.
     */
    catalogSearchReindex: ctx
      .asFunction((): CatalogCradle['catalogSearchReindex'] => {
        const reindex = lazyPort<SearchReindexPort>(ctx, 'searchReindexPort');
        return async () => {
          if (!effectiveState.isPresent('search')) return { documentCount: 0 };
          return reindex.reindexAll();
        };
      })
      .singleton(),

    /**
     * Feature 163 (R13) — the product page's metadata per sales channel ×
     * language. `catalog` declares `seoProductMetaPort` `degrades-without`: the
     * probe comes **before** the resolution and the absent answer is `null` in
     * the return type, so the page serves its derived metadata — there is no
     * `catch` to swallow a genuine `seo` failure with the absence.
     */
    catalogSeoProductMeta: ctx
      .asFunction((): CatalogCradle['catalogSeoProductMeta'] => {
        const seoMeta = lazyPort<SeoProductMetaPort>(ctx, 'seoProductMetaPort');
        return async (input) => {
          if (!effectiveState.isPresent('seo')) return null;
          const { sources: _sources, ...values } = await seoMeta.resolveForProduct(input);
          return values;
        };
      })
      .singleton(),

    /**
     * Feature 163 (T118c) — `seo`'s scopes of one product for the scope overview, by
     * the same probe-before-resolve as the page's metadata above: with `seo` off the
     * overview lists no SEO field and answers no error, and there is no `catch` to
     * hide a genuine `seo` failure behind that absence.
     */
    /**
     * Feature 174 (T123, FR-092) — `seo`'s view of the product at the editor's scope, by the same
     * probe-before-resolve: with `seo` off the read answers `seo: null` and no SEO section shows.
     */
    catalogSeoProductScoped: ctx
      .asFunction((): CatalogCradle['catalogSeoProductScoped'] => {
        const seoMeta = lazyPort<SeoProductMetaPort>(ctx, 'seoProductMetaPort');
        return async (productId, scope) => {
          if (!effectiveState.isPresent('seo')) return null;
          return seoMeta.readScoped(productId, scope);
        };
      })
      .singleton(),
    catalogSeoProductScopes: ctx
      .asFunction((): CatalogCradle['catalogSeoProductScopes'] => {
        const seoMeta = lazyPort<SeoProductMetaPort>(ctx, 'seoProductMetaPort');
        return async (productId) => {
          if (!effectiveState.isPresent('seo')) return [];
          return seoMeta.listScopesForProduct(productId);
        };
      })
      .singleton(),

    /**
     * The storefront product-image placeholder
     * (`general.product_image_placeholder_url`), resolved per channel.
     *
     * An unknown code falls back to the system-default channel, which always
     * exists (D-48); the placeholder is a per-storefront property, so the
     * default channel's value is the wanted answer and not the platform-wide
     * one. Both names are the **platform's** registrations, so this is not a
     * module edge and needs no manifest entry.
     *
     * The `catch` stays and is not a port catch: a placeholder is decoration on
     * a product listing, and a settings hiccup must not break one.
     */
    catalogImagePlaceholderUrl: ctx
      .asFunction((): CatalogCradle['catalogImagePlaceholderUrl'] => {
        const cradle = (): {
          salesChannelResolutionPort: SalesChannelResolutionPort;
          settingsReadPort: SettingsReadPort;
        } => ctx.cradle();
        return async (salesChannelCode?: string) => {
          try {
            const channels = cradle().salesChannelResolutionPort;
            const channelId =
              (salesChannelCode ? await channels.getByCode(salesChannelCode) : null)?.id ??
              (await channels.getSystemDefault()).id;
            const url = await cradle().settingsReadPort.get(
              'product_image_placeholder_url',
              channelId,
              z.string(),
            );
            const trimmed = url.trim();
            return trimmed === '' ? null : trimmed;
          } catch {
            return null;
          }
        };
      })
      .singleton(),

    /**
     * Feature 068 — the storefront serves the category tree from a fetch cache
     * tagged `catalog:categories`, flushed on every category write so an
     * activation toggle shows immediately. A no-op unless STOREFRONT_BASE_URL
     * and REVALIDATE_SECRET are configured.
     *
     * Registered here rather than built in the plugin body because the
     * subscription that drives it belongs in this file (issue #107); the plugin
     * still hands it `app.log` when the Fastify instance exists.
     */
    catalogCategoryRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),

    /**
     * Feature 163 (T155 finding CACHE-1) — drops a product's cached storefront
     * product-page reads after an availability-changing write (subscriptions
     * below). Rides the category revalidator: the same storefront endpoint, and
     * the plugin hands it `app.log`.
     */
    catalogProductPageRevalidation: ctx
      .asFunction(
        ({ emFactory, catalogCategoryRevalidator }: Pick<CatalogCradle, 'emFactory' | 'catalogCategoryRevalidator'>) =>
          new ProductPageRevalidation({
            revalidator: catalogCategoryRevalidator,
            keysOf: (productIds) => productPageKeys(emFactory(), productIds),
            // Spec 202 (FR-059, FR-061) — a membership change on a governed channel also drops the
            // listing and search reads; with `product_visibility_rules` off nothing is governed (FR-073).
            governedChannelIds: governedChannelIdsSource({
              isPresent: () => effectiveState.isPresent('product_visibility_rules'),
              port: () => productRuleGovernance,
            }),
            log: { warn: (obj, msg) => ctx.log.warn(obj as object, msg) },
          }),
      )
      .singleton(),

    /**
     * `specs/221-numbered-pagination/` (research R-9) — the product count's cache, on the process
     * connection `redis` (the cache is a value, not a queue). The allow-listed set it keys an
     * organisation's count by is read from this module's own tables.
     */
    catalogProductCountCache: ctx
      .asFunction(
        ({ redis, emFactory }: CatalogCradle) =>
          new ProductCountCache({
            redis,
            allowListedOrganizationIds: (channelId) => readAllowListedOrganizationIds(emFactory(), channelId),
            log: ctx.log,
          }),
      )
      .singleton(),

    catalog: ctx
      .asFunction(
        ({
          emFactory,
          eventBus,
          commandBus,
          auditLogService,
          moduleQueueRedis,
          catalogRunBulkOperationWorker,
          cursorSeal,
          catalogProductCountCache,
        }: CatalogCradle) =>
          catalogModule({
            emFactory,
            eventBus,
            commandBus,
            auditLogService,
            cursorSeal,
            productCountCache: catalogProductCountCache,
            ...(moduleQueueRedis === undefined ? {} : { redis: moduleQueueRedis }),
            runBulkOperationWorker: catalogRunBulkOperationWorker,
            // `specs/193-admin-form-extensions/` D-300.1, FR-127 — `?extensions=` on the admin
            // product detail and `PATCH`; resolved per call from the kernel registration.
            schemaExtensionReads: {
              attach: (em, host, records, requested) =>
                ctx.cradle<{ schemaExtensionReads: SchemaExtensionReads }>().schemaExtensionReads.attach(em, host, records, requested),
            },
            log: ctx.log,
            // The lifecycle gate, threaded in rather than imported. The
            // consumer is built inside the attach function — it needs `app.log`
            // and an `onClose` hook — so `plugin.ts` has no `ModuleContext`
            // where the worker exists; it called
            // `defineModuleWorker('catalog', …)` for itself until T051, which
            // `contracts/host-package.md` §1.4c classifies **A**. Same gate,
            // through the seam a composed module is meant to use.
            registerWorker: (worker, workerOptions) => {
              ctx.worker(worker, workerOptions);
            },
            customFieldValues: lazyPort<CatalogCradle['customFieldValueService']>(
              ctx,
              'customFieldValueService',
            ),
            // D-98.2 / issue #196 — the definition *read*, under the name a
            // contract publishes. `customFieldDefinitionService` is the owner's
            // own CRUD registration and answers a different question; it is
            // still the apply seam below, which no contract can publish.
            customFieldDefinitions: lazyPort<CatalogCradle['customFieldDefinitionReadPort']>(
              ctx,
              'customFieldDefinitionReadPort',
            ),
            // The apply seam (D-77): every `apply*` method takes the caller's
            // `EntityManager`, so it stays off `@endora-commerce/contracts` and keeps
            // naming the owner's own registration.
            customFieldsPort: lazyPort<CustomFieldDefinitionApplyApi>(
              ctx,
              'customFieldDefinitionService',
            ),
            attributeReadService: lazyPort<CatalogAttributeReadService>(
              ctx,
              'catalogAttributeReadPort',
            ),
            pricingService: lazyPort<CatalogCradle['pricingService']>(ctx, 'pricingService'),
            salesChannelMembership: lazyPort<SalesChannelMembershipPort>(
              ctx,
              'salesChannelMembershipPort',
            ),
            // Feature 163 (W5 = A) — the registered availability port, for the
            // external bulk-price probe.
            productAvailability: lazyPort<CatalogProductAvailabilityPort>(
              ctx,
              'catalogProductAvailabilityPort',
            ),
            // Feature 075 — the *read* port rather than the whole admin service.
            // The two consumers in this module ask two questions between them,
            // `listActive` and `getDefault`, which is what `languageReadPort`
            // publishes.
            languageService: lazyPort<LanguageReadPort>(ctx, 'languageReadPort'),
            // Feature 163 (FR-060) — the completeness gate's mode, a platform-wide
            // setting; the platform's own registration, so no module edge.
            settingsReadPort: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            // Absent from the harness before T142, so the bulk-operation
            // completion notice and its e-mail ran in no test.
            //
            // D-60 — the bell's absence is decided here, in front of the gate,
            // and reaches the bulk-operation service as `not-present` in the
            // return type. A `catch` at the call site fused "the operator
            // switched notifications off" with "the write failed".
            adminNotificationService: presenceAwareBulkRecorder(
              // D-98.2 / issue #196 — `adminNotificationRecordPort` is the name
              // the contract publishes and the one that answers with a record;
              // `adminNotificationService` is the class registration, whose
              // `record` hands back the `AdminNotification` entity.
              lazyPort<AdminNotificationRecordPort>(ctx, 'adminNotificationRecordPort'),
            ),
            mailer: lazyPort<CatalogCradle['emailMailer']>(ctx, 'emailMailer'),
            // Issue #2580 — the bulk-operation e-mail in its requester's admin
            // language, from this module's bundle. Resolved per call, so the gate
            // stays live; `_i18n` is a declared dependency.
            bulkOperationTranslate: (key, language, params) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('catalog', key, language, params),
            // Issue #153 — `search`'s listing backend, resolved rather than
            // constructed. `plugin.ts` used to `new SearchQueryService(...)`
            // out of `search`'s class, so a composition held two Meilisearch
            // clients and the public product list reached the index through no
            // gate at all. Whether the listing uses it is still decided before
            // the call by `effectiveState.isPresent('search')`.
            searchQueryService: lazyPort<SearchQueryPort>(ctx, 'searchQueryPort'),
            // Feature 075 — `assets_library`'s read port. It fails closed, which
            // is right for both of its uses: an attach that cannot verify the
            // asset would store a dangling id, and a listing that cannot read
            // the asset row has no image URL to render. The module declares
            // `assets_library` in `dependencies`, so an operator cannot switch
            // it off underneath this.
            assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            // Feature 075 — the external namespace's calling organisation, and
            // the bulk-operation requester's e-mail address. Both were reads of
            // another module's entity against another module's table.
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            // Issue #852 — the buyer's VAT rate per product, by the rule the
            // cart uses: `organizations`' tax profile and `taxes`' rules, both
            // owners non-deactivatable.
            productTaxRates: createBuyerTaxRateReader({
              taxProfiles: lazyPort<OrganizationTaxProfilePort>(ctx, 'organizationTaxProfilePort'),
              taxes: lazyPort<TaxServicePort>(ctx, 'taxService'),
            }),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            // Feature 163, checkpoint F (S-3) — the queued bulk operation's requester
            // is re-checked at worker start. `admin_roles` is declared in
            // `dependencies`; with it absent the gated port throws and the
            // operation fails closed.
            permissionChecker: lazyPort<AdminPermissionChecker>(ctx, 'permissionService'),
            requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
            requireApiKey: requireApiKeyGate,
            requireBoundApiKey: requireBoundApiKeyGate,
            resolveAdminAuditContext: (req: FastifyRequest) =>
              cradle().catalogAdminAuditContext(req),
            resolveExternalAvailability: (productIds, salesChannelId, organizationId) =>
              cradle().catalogExternalAvailability(productIds, salesChannelId, organizationId),
            resolveProductImagePlaceholderUrl: (salesChannelCode) =>
              cradle().catalogImagePlaceholderUrl(salesChannelCode),
            reindexSearchIndexes: () => cradle().catalogSearchReindex(),
            shareSearchReindexEnqueuer: (enqueue) => cradle().catalogAdminService.setSearchReindexEnqueuer(enqueue),
            resolveSeoProductMeta: (input) => cradle().catalogSeoProductMeta(input),
            listSeoProductScopes: (productId) => cradle().catalogSeoProductScopes(productId),
            readSeoProductScoped: (productId, scope) => cradle().catalogSeoProductScoped(productId, scope),
            // Feature 174 (T123) — the save's SEO cells, written on its Command's em (refuses-without).
            seoProductMetaWrite: () => seoProductMetaWrite,
            // Feature 172 (FR-051, research R-13) — the product page carries its
            // Page Builder content only while `cms` is effectively present.
            //
            // Owner ruling OR-8: this probe is deliberately portless, and no
            // `dependencies` or `nonBindingDependencies` entry names `cms`.
            //  1. `catalog` is `nonDeactivatable`, so a `dependencies` entry on
            //     `cms` would make `cms.enabled` a dead switch
            //     (`module-composition.md` item 4a).
            //  2. `cms` is deactivatable, so its absence is a normal state to
            //     answer, not a wiring fault to fail on.
            //  3. The probe gates only a projection of `catalog`'s own data (the
            //     PDP's `contentAttributes`). It calls no `cms` code and reads no
            //     `cms` data, so there is no port to declare — and a soft edge
            //     (`nonBindingDependencies`) needs a port name this edge has not.
            // Read the ruling here rather than re-raising it in review.
            isPageBuilderPresent: () => effectiveState.isPresent('cms'),
            listingRatings: lazyPort<ListingRatingReads>(ctx, 'catalogListingRatingSourceRegistry'),
            categoryRevalidator: cradle().catalogCategoryRevalidator,
            // Feature 214, ruling OQ-4a — the admin category saves' redirect-shadow check.
            redirectShadows: redirectShadowSource,
            copyWarehouseThresholds,
            copySeoProductMeta,
            stockFilter,
            adminProductVisibility,
            governedChannels,
            resolveAdminUserId: (req: FastifyRequest) => cradle().adminContextResolver(req).adminUserId,
          }),
      )
      .singleton(),
  });

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // `catalog` is the heaviest provider in the tree: 107 inbound import sites
  // across fourteen modules, sixty of them on the `Product` and `Category`
  // entity classes. The nine ports below this block hand out *services*, which
  // is what the sweep's consumers type themselves against; these five are what
  // they rewire to, and none of them lets an entity across the boundary.
  //
  // The two read ports replace the sixty entity reads. The three adapters
  // narrow three large admin services to the methods `pim_ergonode` and
  // `promotions` measurably call — ten of `CatalogAdminService`'s hundred, two
  // of `CatalogQueryService`'s.
  //
  // `product_feeds`' predicate-driven product scan was deliberately unmet here
  // and escalated to the `product_feeds` cut, which ruled it: the module keeps
  // its selection DSL and compiles it to `CatalogProductFilter` — a grammar
  // narrower than MikroORM, published in `@endora-commerce/contracts` — and this module
  // translates and runs it, with the eligibility floor and the keyset cursor
  // inside `catalogProductFilterPort` rather than in the caller's conjunction.
  // ---------------------------------------------------------------------------

  // `specs/187-side-table-extensions/` FR-058 — `include` on the record reads
  // of both ports; resolved only for a read that names one.
  const extensionReads = (): EntityExtensionReads =>
    lazyEntityExtensionReads(() => ctx.cradle<{ entityExtensionReads: EntityExtensionReads }>().entityExtensionReads);

  ctx.di.providePort<CatalogProductReadPort>(
    'catalogProductReadPort',
    ctx
      // Spec 202 (T043) — the admin-name page narrows by the scope its caller passes.
      .asFunction(
        ({ emFactory }: CatalogCradle) =>
          new CatalogProductReadService(emFactory, {
            extensionReads: extensionReads(),
            visibility: adminProductVisibility,
            variantLabels: {
              attributes: lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort'),
              yesNo: async (language) => {
                const i18n = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
                return {
                  yes: await i18n.translate('catalog', 'variantLabel.yes', messageLanguageOf(language)),
                  no: await i18n.translate('catalog', 'variantLabel.no', messageLanguageOf(language)),
                };
              },
            },
          }),
      )
      .singleton(),
  );

  // Issue #905 — whether any product of the shop may be returned.
  ctx.di.providePort<CatalogReturnableReadPort>(
    'catalogReturnableReadPort',
    ctx.asFunction(({ emFactory }: CatalogCradle) => new CatalogReturnableReadService(emFactory)).singleton(),
  );

  ctx.di.providePort<CatalogCategoryReadPort>(
    'catalogCategoryReadPort',
    ctx
      .asFunction(
        // Issue #2680 — the membership port is a gate, read at the point of use rather than captured.
        ({ emFactory }: CatalogCradle) =>
          new CatalogCategoryReadService(
            emFactory,
            extensionReads(),
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          ),
      )
      .singleton(),
  );

  /**
   * The selection scan `product_feeds` walks a channel with. Separate from
   * `catalogProductReadPort` because it answers a different question: that port
   * resolves rows a caller can already name, this one *finds* them — and it is
   * the only place the sellable floor and the keyset cursor are applied, so
   * neither can be composed away by a caller.
   */
  ctx.di.providePort<CatalogProductFilterPort>(
    'catalogProductFilterPort',
    ctx
      .asFunction(
        ({ emFactory }: CatalogCradle) =>
          new CatalogProductFilterService(
            emFactory,
            // Feature 163 — a feed's scoped floor is effective availability:
            // the registered `catalogProductAvailabilityPort` instance (typed as
            // the service for its `scopeChannel`, as `catalogAttributeReadPort`
            // is below), never a second one (code review N4).
            lazyPort<ProductAvailabilityService>(ctx, 'catalogProductAvailabilityPort'),
          ),
      )
      .singleton(),
  );

  /**
   * `specs/186-aggregate-ports/` US6 (issue #1825) — the Product aggregate's write port and the
   * attribute-definition port. Each method calls the service method its admin route calls, on
   * the container's `catalogAdminService` (no completeness gate, A-6), resolved per call; the
   * scoped write is the connector's Command `product.scoped_values.import` on the save's
   * planner and writers.
   */
  ctx.di.providePort<CatalogProductCommandPort>(
    'catalogProductCommandPort',
    ctx
      .asFunction(({ emFactory, commandBus }: CatalogCradle) => {
        const membership = lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort');
        const urlKeys = new UrlKeyService(emFactory, membership, commandBus, undefined, governedChannels);
        const attributes = lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort');
        return createCatalogProductCommandPort({
          admin: () => ctx.cradle<CatalogCradle>().catalogAdminService,
          commandBus: () => commandBus,
          importDeps: () => ({
            membership,
            listAttributes: () => attributes.listAll(),
            urlKeys: () => urlKeys,
            // Spec 202 (T070) — a governed channel's cells stay pending, as on the save.
            governedChannels,
          }),
        });
      })
      .singleton(),
  );

  ctx.di.providePort<CatalogAttributeCommandPort>(
    'catalogAttributeCommandPort',
    ctx
      .asFunction(() =>
        createCatalogAttributeCommandPort({ admin: () => ctx.cradle<CatalogCradle>().catalogAdminService }),
      )
      .singleton(),
  );

  // Feature 174 (T083) — `catalogProductValueOverrideWritePort` (feature 089) is retired: a
  // connector's Channel and Channel × language values go through
  // `catalogProductCommandPort.applyScopedValues`.

  /**
   * The value-key rename seam (`specs/134-paid-module-extraction/research.md`
   * D12). Its interface is on this module's `./ports` rather than in
   * `@endora-commerce/contracts` because the method takes the caller's
   * `EntityManager` (D-169, FR-034): the product values and `custom_fields`'
   * definition key must move in one transaction.
   */
  ctx.di.providePort<CatalogAttributeValueKeyApi>(
    'catalogAttributeValueKeyPort',
    ctx.asFunction(() => new AttributeValueKeyService()).singleton(),
  );

  // --- Category aggregate port (`specs/186-aggregate-ports/` US8, #1826) ---
  /**
   * The Category aggregate's write port: the admin routes' Commands, through
   * the runner they share (`CategoryAdminService`), with the ambient actor.
   */
  ctx.di.providePort<CatalogCategoryCommandPort>(
    'catalogCategoryCommandPort',
    ctx
      .asFunction(
        () => new CatalogCategoryCommandService(() => ctx.cradle<CatalogCradle>().categoryAdminService),
      )
      .singleton(),
  );

  // --- end Category aggregate port ---

  /**
   * D-74 — the bulk import surface. `import_export` parses the spreadsheet;
   * this module owns the validation, the within-run slug index, the transaction
   * and the audit row, because every row a catalogue import writes lands in this
   * module's tables and in nobody else's.
   */
  ctx.di.providePort<CatalogBulkImportPort>(
    'catalogBulkImportPort',
    ctx
      .asFunction(
        ({ commandBus, emFactory, eventBus, catalogTableMaintenance, catalogCategoryRevalidator }: CatalogCradle) => {
          const membership = lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort');
          const attributes = lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort');
          const urlKeys = new UrlKeyService(emFactory, membership, commandBus, undefined, governedChannels);
          return new CatalogBulkImportService(
            commandBus,
            membership,
            {
              emFactory,
              eventBus,
              // Feature 174 (T084) — each product row through the scoped import's planner and writers.
              importDeps: {
                membership,
                listAttributes: () => attributes.listAll(),
                urlKeys: () => urlKeys,
                governedChannels,
                // Spec 216 (FR-005, FR-061) — the products import's SEO cells: checked once per call and
                // written inside each row's Command through `seo`'s write port, while `seo` is present
                // (`refuses-without`: absent, its cells are refused `not_supported` and the rest applies).
                seo: { isPresent: () => effectiveState.isPresent('seo'), port: () => seoProductMetaWrite },
              },
              // Issue #409 — a products import that wrote asks for the vacuum of the tables it rewrote.
              requestTableMaintenance: () => catalogTableMaintenance.request(),
              // Feature 214 — a categories import posts `catalog:categories` once, however many keys it changed.
              categoryRevalidator: catalogCategoryRevalidator,
              // Spec 217 — an import announces no product event, so it reports the pages itself.
              onImported: () => sitemapChanges.imported(),
              // Spec 216 (`contracts/ports.md` §4) — the products export's SEO columns, read from `seo`
              // only while it is present (`degrades-without`: absent, the file carries no SEO column).
              seoRead: { isPresent: () => effectiveState.isPresent('seo'), port: () => seoMetaOverrideRead },
            },
            // Feature 172 (FR-041) — which keys are Page Builder content attributes.
            attributes,
            // Feature 214 — the one category URL-key writer.
            undefined,
            // Feature 214, ruling OQ-4a — the categories file warns about keys at a rule's source.
            redirectShadowSource,
          );
        },
      )
      .singleton(),
  );

  /**
   * Issue #174 — the buyer's type-ahead, which `quick_order` was answering
   * with its own knex `select` against `products`.
   *
   * There was no import specifier, so `check:module-boundary` read clean over
   * it and no ledger shard could key it; and the query filtered
   * `status = 'active'` and nothing else, so a signed-in buyer saw every active
   * product on the platform whatever channel they were shopping. The predicate
   * is a catalogue question in every part — which rows are active, which are on
   * the channel, and which attribute values are searchable — so it is published
   * from here, scoped by `sales_channel_products` like every other
   * customer-facing read in this module.
   */
  ctx.di.providePort<CatalogQuickSearchPort>(
    'catalogQuickSearchPort',
    ctx
      .asFunction(
        ({ emFactory }: CatalogCradle) =>
          new CatalogQuickSearchService(
            emFactory,
            lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort'),
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          ),
      )
      .singleton(),
  );

  /**
   * Feature 163 — the one way another module asks whether a product is
   * available at (sales channel, language) to an audience, now
   * (`specs/163-product-data-scopes/contracts/product-scopes.md` §3, FR-002).
   * Consumers replace their own status, membership and audience tests with
   * one call and keep their single not-found answer.
   */
  ctx.di.providePort<CatalogProductAvailabilityPort>(
    'catalogProductAvailabilityPort',
    ctx
      .asFunction(
        ({ emFactory }: CatalogCradle) =>
          new ProductAvailabilityService(
            emFactory,
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
            ruleExcludedProducts,
          ),
      )
      .singleton(),
  );

  /**
   * Feature 163 (R28) — the effective URL key per channel language of each
   * product a channel carries, for whole-channel readers (`seo`'s sitemap). Every
   * product URL those readers emit is then `productPath()` over this key.
   */
  ctx.di.providePort<CatalogProductUrlKeyReadPort>(
    'catalogProductUrlKeyReadPort',
    ctx
      .asFunction(
        ({ emFactory }: CatalogCradle) =>
          new ProductUrlKeyReadService(
            emFactory,
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          ),
      )
      .singleton(),
  );

  /** Issue #3269 — full product and category addresses in a channel's shop, for e-mails. */
  ctx.di.providePort<CatalogStorefrontLinkPort>(
    'catalogStorefrontLinkPort',
    ctx
      .asFunction(({ storefrontBaseUrl }: { storefrontBaseUrl: string }) => {
        const settings = lazyPort<SettingsReadPort>(ctx, 'settingsReadPort');
        return new StorefrontLinkService({
          channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          urlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
          availability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
          categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
          storefrontAddress: createStorefrontAddressResolver(
            (salesChannelId) => settings.get('sales_channels.storefront_url', salesChannelId, z.string()),
            storefrontBaseUrl,
          ),
        });
      })
      .singleton(),
  );

  ctx.di.providePort<CatalogPromoAttributePort>(
    'catalogPromoAttributePort',
    ctx
      .asFunction(() =>
        createCatalogPromoAttributePort(() => ctx.cradle<CatalogCradle>().catalogQueryPort),
      )
      .singleton(),
  );

  // The nine ports. Seven of them were a second instance each root built for
  // `pim_ergonode`; the last two are the `CatalogQueryService` and attribute
  // read model that issue #44 recorded.
  //
  // Six of them gain a Phase-P contract type as their `providePort` parameter,
  // which is the compile-time proof that the class still satisfies what was
  // published. All six already returned contract DTOs, so none needed an
  // adapter — the two that returned entities did, and are above.
  ctx.di.providePort<CatalogAttributeReadPort>(
    'catalogAttributeReadPort',
    ctx
      .asFunction(
        ({ emFactory }: CatalogCradle) =>
          new CatalogAttributeReadService(
            emFactory,
            // The definition read, under the published name (D-98.2).
            lazyPort<CatalogCradle['customFieldDefinitionReadPort']>(
              ctx,
              'customFieldDefinitionReadPort',
            ),
          ),
      )
      .singleton(),
  );

  // Issue #2678 — where a listing's rating order comes from. Never gated: a contributor registers at
  // boot whether or not it is on, and its presence is asked at every read.
  ctx.di.register({
    catalogListingRatingSourceRegistry: ctx
      .asFunction(
        () => new ListingRatingSourceRegistry({ isPresent: (moduleId) => effectiveState.isPresent(moduleId), log: ctx.log }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'catalogQueryPort',
    ctx
      .asFunction(
        ({ emFactory, cursorSeal }: CatalogCradle) =>
          new CatalogQueryService(
            emFactory,
            undefined,
            undefined,
            lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort'),
            lazyPort<ListingPriceDetailPort>(ctx, 'pricingService'),
            lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            // Feature 086 — the ordering slice, off the same container and the
            // same declared edge. Two `lazyPort` calls rather than one widened
            // type, because a captured gate keeps answering after its owner is
            // switched off and both of these are handed to a singleton.
            lazyPort<ListingPriceOrderPort & ListingPriceRangePort>(ctx, 'pricingService'),
            ctx.log,
            cursorSeal,
          ),
      )
      .singleton(),
  );

  ctx.di.providePort(
    'catalogAdminService',
    ctx
      .asFunction(
        ({ emFactory, eventBus, auditLogService, commandBus }: CatalogCradle) =>
          new CatalogAdminService(
            emFactory,
            eventBus as unknown as CatalogEventBus,
            auditLogService,
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            commandBus,
            lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort'),
            // The apply seam, not the definition source. Both roots once passed
            // the same service for this and for the definition source, which is
            // why one name answered both questions; the read half names
            // `customFieldDefinitionReadPort` now and this half stays here,
            // unpublished by D-77 because every `apply*` method takes the
            // caller's `EntityManager`.
            //
            // The type argument names the **owner's** interface rather than an
            // indexed access into this module's own cradle: `lazyPort<T>` is an
            // unchecked cast either way, and a cradle lookup reaches the owner's
            // declaration by a route nothing states (!951's consumer-side
            // finding, in the same shape).
            lazyPort<CustomFieldDefinitionApplyApi>(ctx, 'customFieldDefinitionService'),
            copyWarehouseThresholds,
            // No completeness gate on the published port (it is the admin routes' alone).
            undefined,
            // Feature 166 (FR-006) — a download file the caller may not see is not linked.
            lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            // Feature 174 (FR-119) — a duplicate made through the port copies SEO as well.
            copySeoProductMeta,
            // No stock filter and no admin visibility on the published port (the admin routes' alone).
            undefined,
            undefined,
            // Spec 208 — an attribute filter that reached its statement timeout is logged here.
            ctx.log,
          ),
      )
      .singleton(),
  );

  ctx.di.providePort(
    'categoryAdminService',
    ctx
      .asFunction(
        ({ emFactory, commandBus, eventBus, catalogCategoryRevalidator }: CatalogCradle) =>
          new CategoryAdminService(
            emFactory,
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            commandBus,
            lazyPort<CatalogCradle['customFieldValueService']>(ctx, 'customFieldValueService'),
            // The Command Bus dispatches each Command's own event; the bus is here for a
            // Command's second one (feature 214: `category.url_keys.updated.v1` beside
            // `category.updated.v1` or `category.created.v1`), emitted inside the Command's
            // scope so it too dispatches on commit and is dropped on rollback.
            eventBus as unknown as CategoryEventBus,
            // Feature 166 (FR-006) — a main image the caller may not see is not linked.
            lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            // Feature 214 — a write that announces two category events posts `catalog:categories`
            // once: catalog's subscribers record the tag inside the write's revalidation scope.
            catalogCategoryRevalidator,
            // Feature 214, ruling OQ-4a — the URL redirects rules at a key's new address.
            redirectShadowSource,
          ),
      )
      .singleton(),
  );

  ctx.di.providePort<CatalogAttributeSetPort>(
    'attributeSetService',
    ctx
      .asFunction(({ emFactory, commandBus }: CatalogCradle): CatalogAttributeSetPort => {
        const sets = new AttributeSetService(
          emFactory,
          commandBus,
          lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort'),
        );
        // Spec 202 (FR-031) — the published port answers as the system: every product counts.
        return {
          listSets: () => sets.listSets(null),
          getSetDetail: (id) => sets.getSetDetail(id, null),
          createSet: (input) => sets.createSet(input),
          assignAttributes: (id, input) => sets.assignAttributes(id, input, null),
        };
      })
      .singleton(),
  );

  ctx.di.providePort<CatalogGalleryPort>(
    'galleryService',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: CatalogCradle) =>
          new GalleryService(
            emFactory,
            commandBus,
            lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          ),
      )
      .singleton(),
  );

  ctx.di.providePort<CatalogAttachmentPort>(
    'attachmentService',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: CatalogCradle) =>
          new AttachmentService(
            emFactory,
            commandBus,
            lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          ),
      )
      .singleton(),
  );

  ctx.di.providePort<CatalogProductLinkPort>(
    'productLinkService',
    ctx
      .asFunction(({ emFactory, commandBus }: CatalogCradle): CatalogProductLinkPort => {
        const links = new ProductLinkService(
          emFactory,
          commandBus,
          lazyPort<ListingPricePort>(ctx, 'pricingService'),
          lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
          lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
        );
        // Spec 202 (FR-080) — the published port answers as the system: no administrator's
        // visibility narrows a caller that holds no admin scope. The admin routes pass theirs.
        // Spec 208 (R-5, FR-035) — a narrowing adapter over the internal service: the port reads and
        // writes the public kinds only. The admin routes keep the module's own instance, which reads and
        // writes `accessory` too.
        return {
          listForAdmin: (sourceProductId, kind) => links.listForAdmin(sourceProductId, kind, NO_PRODUCT_HIDDEN),
          bulkCreate: async (sourceProductId, inputs) => {
            assertPublicLinkKinds(inputs);
            return publicLinkRows(await links.bulkCreate(sourceProductId, inputs, NO_PRODUCT_HIDDEN));
          },
          removeLink: (sourceProductId, linkId) =>
            links.removeLink(sourceProductId, linkId, NO_PRODUCT_HIDDEN, PUBLIC_LINK_KINDS),
        };
      })
      .singleton(),
  );

  ctx.di.providePort<CatalogGroupedPort>(
    'groupedService',
    ctx
      .asFunction(({ emFactory, commandBus }: CatalogCradle): CatalogGroupedPort => {
        const grouped = new GroupedService(emFactory, commandBus);
        // Spec 202 (FR-080) — the published port answers as the system (see `productLinkService`).
        return {
          list: (parentProductId) => grouped.list(parentProductId, NO_PRODUCT_HIDDEN),
          addItem: (parentProductId, input) => grouped.addItem(parentProductId, input, NO_PRODUCT_HIDDEN),
          updateItem: (parentProductId, itemId, input) => grouped.updateItem(parentProductId, itemId, input, NO_PRODUCT_HIDDEN),
          removeItem: (parentProductId, itemId) => grouped.removeItem(parentProductId, itemId, NO_PRODUCT_HIDDEN),
        };
      })
      .singleton(),
  );

  ctx.di.providePort<CatalogBundlePort>(
    'bundleService',
    ctx
      .asFunction(({ emFactory, commandBus }: CatalogCradle): CatalogBundlePort => {
        const bundles = new BundleService(emFactory, commandBus);
        // Spec 202 (FR-080) — the published port answers as the system (see `productLinkService`).
        return {
          listSlots: (parentProductId) => bundles.listSlots(parentProductId, NO_PRODUCT_HIDDEN),
          createSlot: (parentProductId, input) => bundles.createSlot(parentProductId, input),
          updateSlot: (parentProductId, slotId, input) => bundles.updateSlot(parentProductId, slotId, input),
          deleteSlot: (parentProductId, slotId) => bundles.deleteSlot(parentProductId, slotId),
          addOption: (parentProductId, slotId, input) => bundles.addOption(parentProductId, slotId, input, NO_PRODUCT_HIDDEN),
          removeOption: (parentProductId, slotId, optionId) =>
            bundles.removeOption(parentProductId, slotId, optionId, NO_PRODUCT_HIDDEN),
        };
      })
      .singleton(),
  );

  ctx.di.providePort<CatalogPackagingPort>(
    'packagingUnitService',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: CatalogCradle) =>
          new PackagingUnitService(emFactory, commandBus),
      )
      .singleton(),
  );

  /**
   * FR-030 — the four edges that block deleting an asset this module points at
   * (T143a): a gallery item, a product attachment, a virtual download and a
   * category's main image.
   *
   * Both roots pushed these descriptors into `assets_library`' registry, so the
   * "in use by" answer an operator got was assembled from whichever modules the
   * *root* had been taught about — and `catalog` being switched off did not
   * remove its four edges, because a root's registration passes through no
   * lifecycle seam.
   *
   * `ctx.onBoot` rather than a registration: the registry is *read*, once per
   * delete, by the module that owns it. Boot hooks run after every module has
   * registered and before any request is served, so the edges are in place from
   * the first delete on.
   */
  ctx.onBoot(() => {
    const { assetReferenceRegistry, emFactory } = cradle();
    // Feature 172 — the product-content descriptor labels a hit with the
    // attribute's key, asked of this module's own attribute read model.
    registerCatalogAssetReferences(
      assetReferenceRegistry,
      emFactory,
      lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort'),
    );
  });

  /**
   * The assistant tools this module contributes, and the bulk-progress reader
   * that goes with them (D-44; D-72 point 4 for the second half).
   *
   * Both roots built these from `catalog`'s own services and pushed them into
   * `prompt_actions`' registry, because pushing from here would have made
   * `prompt_actions` a declared dependency — and that declaration is what would
   * have made an optional assistant undeactivatable for as long as `catalog` is
   * present. `nonBindingDependencies` is the declaration without that claim, so
   * the contribution moves to the module whose services it is built from.
   *
   * The progress reader was the one of the five D-44 could not move, and not
   * for a presence reason: `promptActionsBulkProgressResolver` was a single
   * name `prompt_actions` defaulted, and a module may not write a name another
   * module owns. Now that the host keeps a table instead, it pushes from here
   * like everything else, and neither composition root names
   * `catalog/prompt-tools.js`.
   *
   * A push, not a pull: nothing is read back out of either registry here. Both
   * are plain `ctx.di.register`, so the resolution cannot ask a gate, and both
   * drop an entry whose recorded owner is not effectively present — so a
   * switched-off `catalog` contributes tools nobody can see and progress
   * nobody folds in, and a switched-off `prompt_actions` holds two tables
   * nobody walks.
   */
  ctx.onBoot(() => {
    // `redis`, not `moduleQueueRedis`: this is the connection both roots handed
    // these tools, and the harness deliberately registers the first while
    // withholding the second. Switching to the queue-shaped name here would
    // quietly stop the > 50-selection delegation in every test that exercises
    // it, which is a behaviour change this move has no business making.
    const deps: CatalogPromptToolsDeps = {
      emFactory: cradle().emFactory,
      events: cradle().eventBus,
      auditLogService: cradle().auditLogService,
      salesChannelMembership: cradle().salesChannelMembershipPort,
      redis: cradle().redis,
      // Feature 163 (P-1 = A), issue #241 — the bus every mutation tool's writes are
      // audited through. Read only when registered: a composition without a bus (the
      // absent-owner harness) still boots, and no mutation tool is offered.
      ...('commandBus' in cradle() ? { commandBus: cradle().commandBus } : {}),
      // Spec 202 (FR-081, TM-3 (2)) — each tool resolves the invoking admin's scope at execution.
      adminProductVisibility,
    };
    const registry = cradle().promptActionToolRegistry;
    for (const tool of [
      ...catalogPromptResolverTools(deps),
      ...catalogPromptMutationTools(deps),
    ]) {
      registry.register(tool);
    }
    cradle().promptActionBulkProgressRegistry.register('catalog', catalogBulkProgressReader(deps));
  });

  /**
   * The Product and Category record types for admin global search
   * (`specs/150-admin-global-search/`, T049) — one **contribution** hook for
   * both: it pushes two inert providers into `admin_search`'s ungated registry
   * and does nothing else, so it carries no presence probe (D-67/D-68).
   */
  ctx.onBoot(() => {
    const service = new CatalogAdminSearchService(
      () => cradle().emFactory(),
      lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort'),
      adminProductVisibility,
    );
    const i18n = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
    const registry = lazyPort<AdminSearchProviderRegistryPort>(ctx, 'adminSearchProviderRegistry');
    registry.register(
      createProductAdminSearchProvider({
        // Spec 202 (T040, FR-034) — the searching admin's scope, per search.
        search: async (query) => service.searchProducts(await adminProductVisibility.scopeFor(query.adminUserId), query),
        translate: (key, language) => i18n.translate('catalog', key, language),
      }),
    );
    registry.register(createCategoryAdminSearchProvider({ search: (query) => service.searchCategories(query) }));
  });

  // Issue #3268 — a sales channel has one product per URL key, whoever joins it and whatever it offers.
  const channelUrlKeys = () =>
    new UrlKeyService(() => cradle().emFactory(), lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'));
  /**
   * The products hidden from the acting administrator, left unnamed in a refusal; none for the system.
   * Asked ahead of the locks: under them nothing may need a second connection.
   */
  const hiddenFrom = async (em: EntityManager, adminUserId: string | null) => {
    const scope = adminUserId === null ? null : await adminProductVisibility.scopeFor(adminUserId);
    return async (ids: readonly string[]) => (scope === null ? new Set<string>() : hiddenProductIds(em, adminProductVisibility, scope, ids));
  };
  ctx.commandHooks([
    {
      id: 'url-keys-follow-channel-languages',
      on: SALES_CHANNEL_HOOKABLE_ACTIONS.update,
      phase: 'beforeCommit',
      handler: async ({ em, data, actor, run }) => channelUrlKeys().followChannelLanguages(em, run, data, await hiddenFrom(em, actor.actorAdminUserId)),
    },
  ]);
  ctx.onBoot(() => {
    // The kernel's membership mutator asks before it adds a product to a channel. A contribution
    // hook: presence is asked per mutation.
    const urlKeys = channelUrlKeys();
    lazyPort<ChannelMembershipAdmissionRegistryPort>(ctx, 'salesChannelMembershipAdmissionChecks').register({
      moduleId: 'catalog',
      entityTypes: ['product'],
      prepare: (em, { channelIds, entityIds }) => urlKeys.lockJoins(em, channelIds, entityIds),
      refusals: async (em, { channelId, entityIds, actorAdminUserId, movedToDefault }) =>
        urlKeys.joinRefusals(em, { channelId, productIds: entityIds, movedToDefault }, await hiddenFrom(em, actorAdminUserId)),
    });
  });

  /**
   * `specs/213-url-redirects/` T041 and T041b — the `product` and `category` address sources for
   * `url_redirects`' entity targets and, for categories, its automatic redirects. A **contribution**
   * hook: it pushes inert sources into the ungated registry and does nothing else, so it carries no
   * presence probe; the registry lists only sources whose contributor is present.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<UrlAddressSourceRegistryPort>(ctx, 'urlAddressSourceRegistry');
    registry.register(
      createProductAddressSource({
        emFactory: () => cradle().emFactory(),
        availability: lazyPort<ProductAvailabilityService>(ctx, 'catalogProductAvailabilityPort'),
        channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
        visibility: adminProductVisibility,
        permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
      }),
      'catalog',
    );
    registry.register(
      createCategoryAddressSource({
        emFactory: () => cradle().emFactory(),
        channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
        membership: lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
        permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
      }),
      'catalog',
    );
  });

  ctx.di.register({
    catalogSitemapSources: ctx
      .asFunction(({ emFactory }: CatalogCradle) => {
        const membership = lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort');
        return {
          products: createProductsSitemapSource({
            emFactory,
            membership,
            availability: lazyPort<ProductAvailabilityService>(ctx, 'catalogProductAvailabilityPort'),
            assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
          }),
          categories: createCategoriesSitemapSource({ emFactory, membership }),
        };
      })
      .singleton(),
  });

  /**
   * `specs/217-sitemap-index/` — the `products` and `categories` sources of every channel's
   * sitemap. A **contribution** hook, like the one above: it pushes inert sources and carries no
   * presence probe.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<SeoSitemapSourceRegistry>(ctx, 'seoSitemapSourceRegistry');
    const sources = cradle().catalogSitemapSources;
    registry.register(sources.products);
    registry.register(sources.categories);
  });

  /** `specs/217-sitemap-index/` (research R-4) — what changes those pages, reported by their owner. */
  const sitemapChanges = createCatalogSitemapChanges(() => cradle().catalogSitemapSources);
  ctx.subscribe('product.created.v1', sitemapChanges.productChanged);
  ctx.subscribe('product.updated.v1', sitemapChanges.productChanged);
  ctx.subscribe('product.archived.v1', sitemapChanges.productChanged);
  ctx.subscribe('product.deleted.v1', sitemapChanges.productChanged);
  ctx.subscribe('category.created.v1', sitemapChanges.categoryCreated);
  ctx.subscribe('category.deleted.v1', sitemapChanges.categoryDeleted);
  ctx.subscribe('category.updated.v1', sitemapChanges.categoryMoved);
  ctx.subscribe('category.url_keys.updated.v1', sitemapChanges.categoryMoved);
  ctx.subscribe('sales_channels.membership_changed', sitemapChanges.membershipChanged);

  /**
   * Feature 068's cache flush (issue #107).
   *
   * It was a bare `eventBus.on` in the plugin body, so a switched-off `catalog`
   * still posted revalidation requests at the storefront on every category
   * write. `ctx.subscribe` stops it with the module — and the storefront's own
   * category surface is gone at that point anyway.
   */
  ctx.subscribe('category.updated.v1', () => {
    void revalidateCategories(cradle().catalogCategoryRevalidator);
  });

  /**
   * The same flush for a saved category page content.
   *
   * The storefront reads that document under the `catalog:categories` tag the
   * tree is under, so one tag keeps an operator's save visible immediately.
   * It is a second subscription rather than a second emitter of the event
   * above because `search` re-indexes a whole subtree of products on that one,
   * and a paragraph on a category page is on no product document.
   */
  ctx.subscribe('category.content.updated.v1', () => {
    void revalidateCategories(cradle().catalogCategoryRevalidator);
  });

  /**
   * Issue #1971 — a created or deleted category reaches the navigation tree at
   * once rather than when the tag's TTL runs out. Search re-indexes a deleted
   * category's products on `category.deleted.v1` in its own subscription.
   */
  ctx.subscribe('category.created.v1', () => {
    void revalidateCategories(cradle().catalogCategoryRevalidator);
  });
  ctx.subscribe('category.deleted.v1', () => {
    void revalidateCategories(cradle().catalogCategoryRevalidator);
  });

  /**
   * Feature 214 (`specs/214-category-url-keys/` `contracts/ports-and-events.md` §5) — a change of a
   * category's Channel or Channel × language URL key announces only `category.url_keys.updated.v1`,
   * not `category.updated.v1` (it changes no product document, so search has nothing to re-index),
   * and the storefront's category reads are under the same tag. Internal: not offered to webhooks.
   */
  ctx.subscribe('category.url_keys.updated.v1', () => {
    void revalidateCategories(cradle().catalogCategoryRevalidator);
  });

  /** Feature 214 (research R-22) — the announcer of the upgrade's renames, its chunks under one revalidation each. */
  const categoryUpgradeAnnouncer = (): CategoryUpgradeAnnouncer =>
    new CategoryUpgradeAnnouncer({
      emFactory: cradle().emFactory,
      eventBus: cradle().eventBus,
      batch: (fn) => withCategoryRevalidationBatch(cradle().catalogCategoryRevalidator, fn),
    });

  /**
   * Feature 214 (research R-22) — boot only enqueues the upgrade's announcement: one `exists`
   * select, and the one job with its fixed id when something is unannounced. Not awaited, so boot
   * never waits on Redis; a failure is logged and the next boot asks again. Where the composition
   * offers no queue connection (the shared test server) nothing is asked. Its own hook, apart from
   * every contribution hook (the mixed-boot-hook rule); catalog is non-deactivatable.
   */
  ctx.onBoot(() => {
    // A composition that registers no queue connection at all (a kernel test's) asks nothing; the
    // queue is opened only once the answer is yes, so an upgraded instance boots with one select.
    void enqueueCategoryUpgradeAnnounceOnBoot({
      cradle: cradle(),
      hasUnannounced: () => hasUnannouncedRenames(cradle().emFactory()),
      openQueue: (redis) => createCategoryUpgradeAnnounceQueue(redis),
      log: ctx.log,
    });
  });

  /**
   * Feature 163 (T155 finding CACHE-1) — a product's storefront page follows its
   * availability at once. Every committed write that can change whether or where a
   * product is available announces `product.updated.v1` (status at any scope, window,
   * audience, URL keys, restore, the bulk and import paths, the window sweep) or
   * `product.archived.v1`; channel membership is the kernel's
   * `sales_channels.membership_changed`. Next keeps only a `200`, so without this a
   * product switched off went on showing. Coalesced and best-effort
   * (`ProductPageRevalidation`); `ctx.subscribe` stops it with the module.
   *
   * Spec 202 (owner ruling 2026-11-30, FR-059, FR-061) — a membership change on a
   * channel a website rule governs also drops the listing and search reads
   * (`catalog:products`) once per batch; any other channel keeps their 60 s window.
   * Issue #3212 — so does a change of a product's URL keys, at most once in 30 s.
   *
   * Feature 172 (FR-035) — a saved content attribute value announces
   * `product.content.updated.v1`, which joins the list: the next product page
   * load shows the change, and nothing re-indexes.
   */
  for (const eventName of PRODUCT_PAGE_CHANGE_EVENTS) {
    ctx.subscribe(
      eventName,
      productPageChangeHandler(() => cradle().catalogProductPageRevalidation),
    );
  }
  ctx.subscribe('product.deleted.v1', (payload) => {
    const productId = productIdOf(payload);
    if (!productId) return;
    const former = (payload as { formerUrlKeys?: unknown }).formerUrlKeys;
    const formerKeys = Array.isArray(former) ? former.filter((key): key is string => typeof key === 'string') : [];
    cradle().catalogProductPageRevalidation.productRemoved(productId, formerKeys);
  });
  /**
   * Issue #2680 — whether a category's channel change waits for the storefront post below. Set by the
   * first such change and cleared by the signal, which every event of the commit is queued before:
   * all of a commit's events are queued before the first is dispatched, and one emitted meanwhile is
   * queued behind them. Internal: nothing outside `catalog` may subscribe to the signal.
   */
  let categoryChannelsChanged = false;
  ctx.subscribe(CATALOG_CATEGORY_CHANNELS_CHANGED_EVENT as never, () => {
    if (!categoryChannelsChanged) return;
    categoryChannelsChanged = false;
    void revalidateCategories(cradle().catalogCategoryRevalidator);
  });
  ctx.subscribe('sales_channels.membership_changed', (payload) => {
    const change = payload as { entityType?: unknown; entityId?: unknown; channelId?: unknown };
    // Issue #2680 — which categories a channel shows follows its category assignments, and the
    // storefront reads the tree per channel under `catalog:categories`: flushed as for a write.
    // Collected (#2680): a commit assigning many categories posts the tag once, on the signal queued
    // behind its events, as `search` re-projects them (`CATALOG_CATEGORY_CHANNELS_CHANGED_EVENT`).
    if (change.entityType === 'category') {
      if (!categoryChannelsChanged) {
        categoryChannelsChanged = true;
        cradle().eventBus.emit(
          CATALOG_CATEGORY_CHANNELS_CHANGED_EVENT as never,
          { eventId: randomUUID(), occurredAt: new Date().toISOString() } as never,
        );
      }
      return;
    }
    if (change.entityType === 'product' && typeof change.entityId === 'string') {
      const revalidation = cradle().catalogProductPageRevalidation;
      if (typeof change.channelId === 'string') revalidation.membershipChanged(change.entityId, change.channelId);
      else revalidation.productChanged(change.entityId);
    }
  });
  /**
   * Spec 202 (research R-21 as amended, R-22 item 8) — `search` queues its index updates, so the
   * drop above lands before the index holds a governed channel's admitted products. Once the
   * drain has caught up on the channels a membership change named, it announces
   * `search.index.products_synced`, and a governed one among them drops the listing and search
   * reads again. A hint: only the channel ids are read (`indexSyncedHandler`). Dispatched in the
   * process that drains — a worker — so that process needs the storefront revalidation settings
   * too.
   */
  ctx.subscribe(
    SEARCH_INDEX_PRODUCTS_SYNCED_EVENT,
    indexSyncedHandler(() => cradle().catalogProductPageRevalidation, {
      warn: (obj, msg) => ctx.log.warn(obj as object, msg),
    }),
  );

  ctx.routes(async (app) => {
    await cradle().catalog(app);

    // Feature 163 (R9, FR-024) — the publication-window sweep's clock: a Job
    // Scheduler and its consumer, where the host says this process consumes
    // queues. `ctx.worker` stops the consumer with the module; the watermark
    // lives on the process connection, beside nothing it could be mistaken for.
    const c = cradle();
    await startPublicationWindowSweep({
      processRunsWorkers: c.processRunsWorkers,
      moduleQueueRedis: c.moduleQueueRedis,
      sweep: new PublicationWindowSweep(c.emFactory, c.redis, (event) =>
        c.eventBus.emit('product.updated.v1', event),
      ),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });

    // Feature 214 (research R-22) — the consumer of the upgrade's announcement, where the host says
    // this process consumes queues; `ctx.worker` stops it with the module. The boot hook below only
    // enqueues.
    await startCategoryUpgradeAnnounce({
      processRunsWorkers: c.processRunsWorkers,
      moduleQueueRedis: c.moduleQueueRedis,
      announcer: categoryUpgradeAnnouncer(),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });

    // Issue #409 — `VACUUM (ANALYZE)` of `products` / `product_variants` after
    // an import, on a connection outside any transaction; same gating.
    app.addHook('onClose', () => c.catalogTableMaintenance.close());
    startTableMaintenanceWorker({
      processRunsWorkers: c.processRunsWorkers,
      moduleQueueRedis: c.moduleQueueRedis,
      connection: () => c.emFactory().getConnection(),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });

  /**
   * What an audit row about a product is called, and where the admin app shows it
   * (feature 075, D-87 drain).
   *
   * `audit_logs` used to answer both by hand — one SQL statement naming this
   * module's table, and this module's admin route spelled into its own switch.
   * A read port would have been the wrong repair: `audit_logs` is a
   * cross-cutting reader, and five ports into it would be five edges pointing
   * from the record towards the things it records. One of the five contributors
   * (`inventory`) is switchable, and `audit_logs` is `nonDeactivatable`, so that
   * edge would also have taken the operator's switch away. A push costs nothing
   * and reads the same for all five.
   *
   * A **contribution** hook: it pushes an inert resolver into
   * `auditReferenceRegistry`, an ungated registry, and carries no presence probe
   * (D-67/D-68). The registry's own enumeration policy is what drops this entry
   * while the module is absent — probing here would make the drop survive a
   * reactivation until the next restart.
   */
  ctx.onBoot(() => {
    registerCatalogAuditReferences(
      lazyPort<AuditReferenceRegistryPort>(ctx, 'auditReferenceRegistry'),
      cradle().emFactory,
    );
  });

  // `specs/193-admin-form-extensions/` WP-P1 (FR-041, FR-081, FR-113) — the
  // writers of the product field set: the four hookable actions (the scoped two
  // per saved scope) and the bulk edit's `product.bulk_update.item`, a
  // rule-check-only writer (D-300.8). Composition seals them against the
  // manifest's `fieldSets` and `hookableActions`. WP-P7a (D-300.86): with the
  // attribute family's live members, read through the attribute read model, for
  // the operator screen's detail.
  ctx.fieldSets([productFieldSetRegistrationWith(() => lazyPort<CatalogAttributeReadService>(ctx, 'catalogAttributeReadPort'))]);

  // `specs/192-organization-merge/` T064 — this module's part of an
  // Organization merge: the audience allow-lists name the survivor, through
  // this module's own Command, then the changed products' pages and search
  // documents are refreshed (FR-055). `search` is probed before the port is
  // resolved, as `catalogSearchReindex` does: with it off there is no index.
  ctx.merge.participate(
    'organization',
    CATALOG_MERGE_PARTICIPATION_KEY,
    new CatalogMergeParticipant({
      emFactory: () => cradle().emFactory(),
      commandBus: { run: (command) => cradle().commandBus.run(command) },
      reindexProducts: async (productIds) => {
        if (!effectiveState.isPresent('search')) return;
        await lazyPort<SearchReindexPort>(ctx, 'searchReindexPort').reindexProducts(productIds);
      },
      revalidateProducts: (productIds) => {
        for (const productId of productIds) cradle().catalogProductPageRevalidation.productChanged(productId);
      },
      warn: (message, error) => ctx.log.warn({ err: error }, message),
      visibility: adminProductVisibility,
    }),
  );
}

/**
 * Every entity class this module owns, as one array — the `./backend` subpath's
 * contribution to the ORM (D-168).
 *
 * A module package publishes this array and **no entity class by name**, type-only
 * exports included: `import { Product } from '@endora-commerce/mod-catalog/backend'`
 * has to fail in a stranger's compiler, where none of this repository's checks run.
 * A host program that has to construct one picks it out by name with `entityNamed`
 * (`backend/src/packages/package-entity-lookup.ts`), which resolves against this
 * array — the same one the ORM registered, so there is exactly one copy of each
 * class in the process (D-160.6, D-160.6.1).
 *
 * The order is the one `db/entities-registry.generated.ts` declared before this
 * module became a package, so the registered set is the same list in the same
 * sequence.
 */
export const entities = [
  AttachmentType,
  AttributeSetAttribute,
  AttributeSet,
  BulkOperation,
  BundleSlotOption,
  BundleSlot,
  Category,
  CategoryFormerSlug,
  CategoryUpgradeSlugRename,
  CategoryUrlKey,
  GalleryItemLabel,
  VariantGalleryItem,
  GalleryItemScopeOverride,
  GalleryItem,
  GalleryRoleScopeOverride,
  GroupedItem,
  ProductAttachment,
  ProductAttachmentScopeOverride,
  ProductAttribute,
  ProductChannelLanguageScope,
  ProductChannelScope,
  ProductContentValue,
  ProductEditorPreference,
  ProductFormerSlug,
  ProductLink,
  ProductListSavedView,
  ProductPackagingUnit,
  ProductPackagingUnitScopeOverride,
  ProductUrlKey,
  ProductUrlRedirect,
  ProductValueOverride,
  ProductVariant,
  Product,
];

/**
 * The catalogue read surface a host program needs, published **by name**.
 *
 * `@endora-commerce/demo-composition`'s attribute helper maps a legacy attribute
 * value type onto the unified custom-field model. That is a package an
 * instance installs, so it may name this one by its published door and by nothing
 * else: a filesystem path would evaluate the file a second time, and in an instance
 * there is no source to name.
 *
 * D-168 bars an **entity class** from leaving by this door; a service and a pure
 * mapping function are not entities, and `inventory`'s `WarehouseChannelReconciler` /
 * `price_lists`' `seedDemoPriceBooks` are the precedent for exactly this shape.
 *
 * `CatalogQueryService` is published as a **type** for `src/composition.ts`, which
 * declares the cradle slot `promotions`, `quick_order` and `search` each resolve their
 * own instance from. It is the same rewrite the root has already done for nine other
 * packaged modules; a type import evaluates nothing, so it raises no second copy.
 */
export { CatalogProductReadService } from './services/catalog-product-read.service.js';
export {
  legacyToCfType,
  type LegacyAttributeValueType,
} from './services/attribute-type-mapping.js';
export type { CatalogQueryService } from './services/catalog-query.service.js';

/**
 * The sales-channel membership bridges this module owns (feature 120, FR-015).
 *
 * Exported as well as registered because the owning module is the only honest
 * source for it: a caller that composes no platform — the bare-database test
 * harness, which constructs the kernel's membership service directly — declares
 * these from here rather than from a list of nine it keeps itself, which is
 * exactly the total map this feature deleted.
 */
export const salesChannelBridges: ReadonlyArray<{
  readonly entityType: ChannelMemberEntityType;
  readonly table: string;
  readonly entityIdColumn: string;
}> = [
  { entityType: 'product', table: 'sales_channel_products', entityIdColumn: 'product_id' },
  { entityType: 'category', table: 'sales_channel_categories', entityIdColumn: 'category_id' },
];

/** An event payload's `productId`, when it is a string (security review L1). */
function productIdOf(payload: unknown): string | null {
  const productId = (payload as { productId?: unknown } | null)?.productId;
  return typeof productId === 'string' ? productId : null;
}
