import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Worker } from 'bullmq';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  FEED_DELIVERY_LIMITS,
  PRODUCT_FEED_SETTING_CODES,
  type CatalogCategoryReadPort,
  type CatalogGalleryPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductUrlKeyReadPort,
  type CatalogProductFilterPort,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type CredentialsPort,
  type CustomFieldDefinitionReadPort,
  type LanguageReadPort,
  type ObjectStoragePort,
  type PinnedPriceBookPublishability,
  type PriceListReadPort,
  type TaxServicePort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled, SalesChannel, storefrontAddressFor } from '@endora-commerce/platform/kernel';
import type { PlatformLogger, SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { ArtefactStore, type ArtefactStorePort } from './services/artefact-store.js';
import {
  createProductFeedRefusal,
  createProductFeedSelectionRefusal,
  createProductFeedViewer,
  type ProductFeedActorRestriction,
} from './product-visibility-refusal.js';
import {
  NoopFeedTokenCache,
  RedisFeedTokenCache,
  type FeedTokenCache,
} from './services/feed-cache-invalidator.js';
import {
  FeedGenerationService,
  type AnonymousPriceResolver,
  type NamedListPriceResolver,
  type PublicImageUrlResolver,
  type VariantAvailabilityResolver,
} from './services/feed-generation.service.js';
import { FeedRunService } from './services/feed-run.service.js';
import {
  createNamedListPriceResolver,
  type NamedListPricePort,
} from './services/named-list-price-resolver.js';
import { ItemFieldResolver } from './services/item-field-resolver.js';
import type { ItemFieldResolverPort } from './services/item-field-resolver.interface.js';
import { FeedTemplateService } from './services/feed-template.service.js';
import { FeedTemplateIoService } from './services/feed-template-io.service.js';
import {
  feedableProductFieldDefinitions,
  type ProductFieldDefinition,
} from './services/field-source-catalogue.js';
import { ProductFeedService } from './services/product-feed.service.js';
import { TemplatePreviewService } from './services/template-preview.service.js';
import {
  ProductSelectionService,
  type CatalogSelectionPort,
  type SelectionPricePort,
} from './services/product-selection.service.js';
import {
  createFeedGenerationQueue,
  createFeedReaperQueue,
  type createFeedGenerationWorker,
  type createFeedReaperWorker,
} from './services/queues/feed-generation-queue.js';
import {
  BullFeedScheduler,
  NoopFeedScheduler,
  type FeedScheduler,
  type ReconcileResult,
} from './services/queues/feed-scheduler.js';
import { EarlyRunService } from './services/early-run.service.js';
import { FeedChangeMarker } from './services/feed-change-marker.js';
import {
  DEFAULT_STALE_CLAIM_TIMEOUT_MINUTES,
  FeedRunReaperService,
} from './services/feed-run-reaper.service.js';
import {
  ArtefactRetentionService,
  DEFAULT_ARTEFACT_RETENTION_COUNT,
} from './services/artefact-retention.service.js';
import {
  FailedRunNotifier,
  type AdminNotificationRecorder,
} from './services/failed-run-notifier.js';
import {
  FeedScheduleReconciler,
  type TaxonomyRefreshSchedulePort,
} from './services/feed-schedule-reconciler.js';
import { buildFeedGenerationWorker } from './workers/feed-generation-worker.js';
import {
  ensureReaperSchedule,
  buildFeedRunReaperWorker,
} from './workers/feed-run-reaper-worker.js';
import { reconcilePredefinedTemplates } from './seeds/predefined-templates.js';
import {
  registerProductFeedsAdminRoutes,
} from './routes.admin.js';
import { registerProductFeedsDeliveryRoutes } from './routes.delivery.js';
import { DeliveryConfigService } from './services/delivery/delivery-config.service.js';
import { DeliveryService } from './services/delivery/delivery.service.js';
import type { FeedDeliveryAdapter } from './services/delivery/delivery-adapter.interface.js';
import { HttpDeliveryAdapter } from './services/delivery/adapters/http-delivery-adapter.js';
import { SftpDeliveryAdapter } from './services/delivery/adapters/sftp-delivery-adapter.js';
import { FtpDeliveryAdapter } from './services/delivery/adapters/ftp-delivery-adapter.js';
import { createFeedDeliveryQueue } from './services/queues/feed-delivery-queue.js';
import { buildFeedDeliveryWorker } from './workers/feed-delivery-worker.js';
import { registerProductFeedsPublicRoutes } from './routes.public.js';
import { registerProductFeedsTemplateRoutes } from './routes.templates.js';
import { registerProductFeedsTaxonomyRoutes } from './routes.taxonomies.js';
import { TaxonomyMappingService } from './services/taxonomy-mapping.service.js';
import { TaxonomyReconcilerService } from './services/taxonomy-reconciler.service.js';
import { TaxonomyRefreshService } from './services/taxonomy-refresh.service.js';
import { TaxonomyRevisionService } from './services/taxonomy-revision.service.js';
import { TaxonomyRevisionRetentionService } from './services/taxonomy-revision-retention.service.js';
import { TaxonomySourceFetcher } from './services/taxonomy-source-fetcher.js';
import type { TaxonomySourceFetcherPort } from './services/taxonomy-source-fetcher.interface.js';
import { createTaxonomyRefreshQueue } from './services/queues/taxonomy-refresh-queue.js';
import {
  ensureTaxonomyRefreshSchedule,
  buildTaxonomyRefreshWorker,
  removeTaxonomyRefreshSchedule,
} from './workers/taxonomy-refresh-worker.js';
import {
  DEFAULT_TAXONOMY_FETCH_CRON,
  DEFAULT_TAXONOMY_SOURCE_URLS,
} from '../manifest.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * The attach function this module hands its composition root.
 *
 * Typed on `fastify`'s own `FastifyInstance` rather than on the platform's
 * `ModulePlugin`, which `contracts/host-package.md` §1.4g classifies **A**: the
 * host does not publish it, so a packaged module cannot name it. The
 * already-packaged `quote_requests` types its attach function the same way.
 */
type ModuleAttach = (app: FastifyInstance) => Promise<void>;

/**
 * Composition root for the Product Feed module — feature 067.
 *
 * Every cross-module collaborator arrives as an **injected option** wired in
 * `composition.ts` (Principle I): the module never reaches into another
 * module's internals, and deleting it leaves no dangling reference. Where the
 * collaborator publishes a formal contract (`pricing-service.interface.ts`) the
 * option is typed by that contract, so an overlay can replace it with `tsc` as
 * the gate (Principle XV); where it does not, the option is typed by the
 * service's own public class, which is the pattern `catalog/plugin.ts` already
 * uses for exactly these collaborators.
 *
 * Lifecycle gating is applied once, by `backend.ts` mounting this plugin
 * through `ctx.routes` — a disabled module answers `503` with `Retry-After` on
 * both the admin and the public surface. This file registers an encapsulated
 * context and no gate: wrapping again here would add a second, identical check
 * per request.
 *
 * **No Redis ⇒ no queue, no cache, no scheduler, and everything still works.**
 * That is not a convenience: `backend/test/helpers/test-server.ts` runs
 * `setupBackendServer()` once per test file in a single fork, and adding
 * Redis/BullMQ connections there has previously taken ~225 test files down with
 * "too many clients" — a failure a targeted vitest run never reveals
 * (research §R18). Tests drive `handle.generation.generateNow(...)` directly.
 */

// ---------------------------------------------------------------------------
// Module-owned ports
// ---------------------------------------------------------------------------

/**
 * Availability indication, injected as a lambda — never a raw `stock_levels`
 * read. Only `inStock` and `backorder` are consumed: a feed's `availability` field
 * is a signal, not a quantity, so the module deliberately asks for less than the
 * inventory service returns.
 */
export type FeedAvailabilityResolver = (
  productIds: string[],
  salesChannelId: string,
) => Promise<Map<string, { inStock: boolean; backorder?: true }>>;

/**
 * Category-subtree expansion, injected as a lambda for the same reason
 * availability is: `product_categories` is the catalog's bridge table, and a
 * criteria rule on a category must include its descendants (FR-025) without
 * this module learning the catalog's tree shape.
 */
export type FeedCategoryExpander = (
  categoryIds: string[],
) => Promise<Map<string, Set<string>>>;

/** Narrow reader over the Settings module. */
export interface ProductFeedsSettingsReader {
  get<T>(code: string, salesChannelId: string | null, schema: z.ZodType<T>): Promise<T>;
}

/** The four typed reads this module makes of its own settings. */
export interface ProductFeedsSettingsAccess {
  getNumber(code: string, fallback: number): Promise<number>;
  /** Where links to the channel's shop start; empty when no usable address is configured. */
  storefrontAddress(salesChannelId: string): Promise<string>;
  getBoolean(code: string, fallback: boolean): Promise<boolean>;
  getString(code: string, fallback: string): Promise<string>;
}

/**
 * The module's own settings reads, each defaulting to the manifest value.
 *
 * Three of the four are **platform-wide** (`null`): a run's page size, its
 * concurrency and its artefact retention are properties of the job runner, not
 * of a storefront. Only `storefrontAddress` names a channel, and it is the
 * one that genuinely varies per feed.
 *
 * The three used to pass the nil UUID — a well-formed id that addresses no row,
 * so resolution landed on `global_value ?? default_value` by accident rather
 * than by saying so (feature 072, D-41).
 *
 * **The tolerance is narrow, and the presence answer is not part of it**
 * (composition checklist item 7). `settings.get` is `settingsReadPort`, so
 * these reads can raise `ModuleDisabledError`, and answering the manifest
 * default for one would let this module go on running from defaults while the
 * platform refuses every other read of the same store. What the `catch` is
 * genuinely for is a setting the boot reconciler has not written yet, and a
 * stored value the schema refuses; neither is a statement about `settings`
 * being there. `settings` declares `activation.nonDeactivatable` today, so the
 * re-throw is unreachable — which is why it is written now rather than left for
 * whoever withdraws that lock to discover.
 *
 * A named factory rather than an object literal inside `productFeedsModule`, so
 * that the four `catch` blocks can be driven from a test.
 */
export function productFeedsSettingsAccess(
  settings: ProductFeedsSettingsReader,
): ProductFeedsSettingsAccess {
  return {
    async getNumber(code: string, fallback: number): Promise<number> {
      try {
        return await settings.get(code, null, z.number());
      } catch (error) {
        rethrowIfModuleDisabled(error);
        // Not registered yet (first boot, before the manifest reconciler ran)
        // or unreadable — the manifest default is the answer.
        return fallback;
      }
    },
    async storefrontAddress(salesChannelId: string): Promise<string> {
      const address = await storefrontAddressFor(async (id) => {
        try {
          return await settings.get('sales_channels.storefront_url', id, z.string());
        } catch (error) {
          rethrowIfModuleDisabled(error);
          return null;
        }
      }, salesChannelId);
      return address ?? '';
    },
    async getBoolean(code: string, fallback: boolean): Promise<boolean> {
      try {
        return await settings.get(code, null, z.boolean());
      } catch (error) {
        rethrowIfModuleDisabled(error);
        return fallback;
      }
    },
    async getString(code: string, fallback: string): Promise<string> {
      try {
        const value = await settings.get(code, null, z.string());
        return value.trim() !== '' ? value.trim() : fallback;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        return fallback;
      }
    },
  };
}

/** The `EventBus` surface this module uses. */
export interface ProductFeedsEventBus {
  emit(eventName: string, payload: unknown): void | Promise<void>;
  on(eventName: string, handler: (payload: unknown) => void | Promise<void>): () => void;
}

/**
 * Structured, non-fatal logging for the workers. A background sweep that cannot
 * log must still sweep, so this can never throw and never takes a logger
 * dependency the module would otherwise not have.
 */
function warn(message: string, detail: Record<string, unknown>): void {
  console.warn(JSON.stringify({ level: 'warn', msg: message, ...detail }));
}

// ---------------------------------------------------------------------------
// Module wiring
// ---------------------------------------------------------------------------

/**
 * The slice of `price_lists`' `pricingService` a feed run resolves — feature
 * 075, Phase C.
 *
 * Declared here as a shape rather than imported, in the idiom
 * `NamedListPricePort` above it already uses. `PricingServiceContract` stays in
 * `price_lists/services/pricing-service.interface.ts` on purpose — it is the
 * target of the feature-057 overlay decoration and moving it would move the
 * contract gate (`packages/contracts/src/price-lists.ts:332-335`) — so a
 * consumer that only needs two of its five methods names those two.
 *
 * `product` is `CatalogProductRecord`, which is what the engine reads off it:
 * `id` and `attributeValues`, and nothing else.
 */
export interface FeedPricingPort extends NamedListPricePort {
  /**
   * Feature 160 (FR-029, owner ruling 2026-10-23) — whether a pinned book
   * publishes prices now, and why not; while it does not, `namedListPrices`
   * answers nothing. The admin feed row shows the reason, and a run withdraws
   * the feed's published file while it does not.
   */
  namedListPublishability(input: {
    priceListId: string;
    currencyCode: string;
    salesChannelId: string;
  }): Promise<PinnedPriceBookPublishability>;
  /** Feature 160 — the batched entry point; a feed resolves a batch in one call. */
  resolveLinePrices(input: {
    lines: ReadonlyArray<{ key: string; product: CatalogProductRecord; variantId?: string | null; quantity: number }>;
    context: {
      organization?: null;
      customerGroupId?: string | null;
      salesChannel: { id: string; defaultCurrency: string };
      currencyCode?: string;
    };
  }): Promise<Map<string, { amount: string; isSale: boolean } | null>>;
}

type FeedPriceLine = Parameters<FeedPricingPort['resolveLinePrices']>[0]['lines'][number];

export interface ProductFeedsModuleOptions {
  emFactory: () => EntityManager;
  requireAdmin: RequireAdminFactory;
  /**
   * `specs/202-product-visibility-rules/` D27 (FR-087, TM-22) — whether the acting administrator's
   * product visibility is restricted. A restricted administrator is refused feed create, duplicate,
   * token rotate, both file downloads and the delivery target update; since D28 – D30 (FR-105 –
   * FR-107) they also get the masked link on every feed answer, and both previews, the run issue
   * list and its export are narrowed through `narrowerFor`. Required: a composition
   * without it fails to compile rather than serve feed files nobody checked. The module's own
   * composition answers it from `adminProductVisibilityPort` through the `degrades-without` shell.
   */
  feedActorRestriction: ProductFeedActorRestriction;
  /** The acting administrator of a request that passed `requireAdmin` (spec 202, FR-087). */
  resolveAdminUserId: (request: FastifyRequest) => string;
  /** The module's logger — each refusal of FR-087 is reported on it. */
  log: Pick<PlatformLogger, 'warn'>;
  commandBus: CommandBus;
  eventBus: ProductFeedsEventBus;
  /**
   * `assets_library`' published object store — bytes only, never an `Asset` row
   * (FR-043). Which bucket this deployment writes to, with which credentials,
   * and nothing about the asset library itself.
   */
  objectStorage: ObjectStoragePort;
  /** The ONE sanctioned channel accessor (Principle XII). */
  salesChannelMembership: SalesChannelMembershipPort;
  pricingService: FeedPricingPort;
  taxService: TaxServicePort;
  /**
   * Feature 075, Phase C — the product rows a feed line is built from. They
   * used to be `em.find(Product, …)` against `catalog`'s table, which
   * deactivation cannot reach: a run kept publishing a catalogue the operator
   * had switched off. `catalog` is a binding dependency of this manifest, so
   * the port fails closed and the run records the failure.
   */
  catalogProducts: CatalogProductReadPort;
  /**
   * The selection scan (feature 075). The criteria compiler emits `catalog`'s
   * published filter grammar and this port runs it — with the eligibility floor
   * and the keyset cursor on the owner's side, where an operator's rule cannot
   * compose past them.
   */
  catalogProductFilter: CatalogProductFilterPort;
  /** The category tree the taxonomy screens and a run's provider mapping read. */
  catalogCategories: CatalogCategoryReadPort;
  /**
   * The gallery of a hydration batch (feature 075 / D-87). `listForProducts`,
   * not `list`: the per-product call costs three round-trips and a run walks
   * the whole sellable catalogue.
   */
  catalogGallery: CatalogGalleryPort;
  /** Feature 167 (FR-033) — effective URL keys per channel language, for the feed `link`. */
  catalogUrlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  /** Feature 174 (FR-030) — effective name and description at the feed's (channel, language). */
  catalogTexts?: Pick<CatalogProductAvailabilityPort, 'effectiveTexts'>;
  /** Feed validation refuses a price list that no longer exists (FR-021). */
  priceLists: PriceListReadPort;
  resolveAvailability: FeedAvailabilityResolver;
  /** Issue #3571 — the same for variants, by variant id. */
  resolveVariantAvailability: VariantAvailabilityResolver;
  /** Category-subtree expansion for the criteria compiler (FR-025). */
  expandCategoryProductIds: FeedCategoryExpander;
  /**
   * Maps asset ids to stable, publicly reachable URLs. Anything not publicly
   * readable must be ABSENT from the result, never present as a signed URL
   * (FR-043) — which is why this is a port and not a direct adapter call.
   */
  resolvePublicImageUrls: PublicImageUrlResolver;
  /** Product-host attributes and custom fields — one registry since feature 061. */
  customFieldDefinitions: CustomFieldDefinitionReadPort;
  languageService: LanguageReadPort;
  /**
   * Operator notification on a failed run (FR-056). Optional because the
   * notifying path itself lands with US6 (T106); declaring it here keeps the
   * seam in one place.
   *
   * The **recorder** shape rather than `admin_notifications`' service: absence
   * is an answer this module reads off the return type (D-60), not an exception
   * it catches after the fact.
   */
  adminNotificationService?: AdminNotificationRecorder;
  settings: ProductFeedsSettingsReader;
  /** Origin the public feed URL is built on (`PUBLIC_API_BASE_URL`). */
  publicBaseUrl: string;
  /**
   * `SETTINGS_SECRET_ENCRYPTION_KEY`. Lets a newly issued feed token be stored
   * recoverably so the admin can show its link again. Optional: without it the
   * module behaves exactly as it did before — the link is shown once.
   */
  tokenEncryptionKey?: string | undefined;
  /** `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`: keys a stored token may still be under. */
  previousTokenEncryptionKeys?: readonly string[] | undefined;
  redis?: Redis;
  /** Start this module's BullMQ consumer here (`BACKEND_ROLE !== 'api'`). */
  runWorkers?: boolean;
  /** Whether an operator has the module on now (issue #439). Absent: always. */
  isPresent?: () => boolean;
  /** Override the scheduler (tests, overlay). Defaults to the no-op. */
  scheduler?: FeedScheduler;
  /** Override the artefact store (tests, overlay). */
  artefactStore?: ArtefactStorePort;
  /** Override the item field resolver (overlay seam, Principle XV). */
  itemFieldResolver?: ItemFieldResolverPort;
  /**
   * The credentials module, which owns every secret a delivery target needs
   * (feature 070 / FR-107). Optional: without it the module behaves exactly as
   * it did before delivery existed — no delivery routes, no delivery worker,
   * and a feed that is fetched rather than pushed.
   */
  credentials?: CredentialsPort;
  /**
   * The delivery transports. Defaults to the three shipped adapters; an overlay
   * replaces or extends the map to speak a partner's bespoke protocol with
   * `tsc` as the contract gate (Principle XV). Tests inject stubs so **no test
   * in this repository opens a socket**.
   */
  deliveryAdapters?: Map<FeedDeliveryAdapter['protocol'], FeedDeliveryAdapter>;
  /** Root of the bundled taxonomy files. Tests point it at a small fixture. */
  taxonomyDataRoot?: string;
  /**
   * The taxonomy egress transport (overlay seam, Principle XV; research §R24).
   * Tests inject a stub so **no test in this repository can reach the network**
   * — the same reason `taxonomyDataRoot` points at a path that does not exist.
   */
  taxonomySourceFetcher?: TaxonomySourceFetcherPort;
}

export interface ProductFeedsModuleHandle {
  artefactStore: ArtefactStorePort;
  scheduler: FeedScheduler;
  feeds: ProductFeedService;
  /** Template CRUD and the FR-009 validations the structure editor relies on. */
  templates: FeedTemplateService;
  /** Deterministic export and untrusted-document import (FR-012 – FR-018). */
  templateIo: FeedTemplateIoService;
  generation: FeedGenerationService;
  runs: FeedRunService;
  /** Releases claims held by a worker that died (FR-036). */
  reaper: FeedRunReaperService;
  /** Records on the feeds that a product started or stopped being sellable (issue #439). */
  changeMarker: FeedChangeMarker;
  /** Starts the early runs that are due; the worker's five-minute tick calls it. */
  earlyRuns: EarlyRunService;
  /** Bounded artefact history — object first, then row (FR-052). */
  retention: ArtefactRetentionService;
  /** Postgres → Redis schedule reconciliation (FR-031). */
  schedules: FeedScheduleReconciler;
  /** Criteria compilation and match counting — the preview surface (FR-028). */
  selection: ProductSelectionService;
  /**
   * Feed delivery (feature 070). Null on a deployment wired without the
   * credentials module — delivery cannot store a password without it, and
   * storing one anywhere else is what FR-107 forbids.
   */
  delivery: {
    config: DeliveryConfigService;
    service: DeliveryService;
  } | null;
  tokenCache: FeedTokenCache;
  taxonomies: TaxonomyMappingService;
  taxonomyReconciler: TaxonomyReconcilerService;
  /** One check for a newer provider revision; installs INACTIVE (FR-086). */
  taxonomyRefresh: TaxonomyRefreshService;
  /** Revisions list, impact preview and the two operator Commands. */
  taxonomyRevisions: TaxonomyRevisionService;
  /** Installs any missing predefined template (FR-007, FR-008). */
  reconcileTemplates: () => Promise<number>;
  /**
   * Installs any missing bundled taxonomy revision and re-evaluates mappings
   * for staleness. **This path reads files only and opens no socket**; it is a
   * no-op once installed, and it marks a bundled revision current only when the
   * provider has none, so an upgrade never activates a revision an operator did
   * not choose (FR-078, FR-086).
   */
  reconcileTaxonomies: () => Promise<void>;
  /**
   * Re-assert every per-feed Job Scheduler plus the module-wide sweep from
   * Postgres. Idempotent; safe on every boot of every worker process, and the
   * one thing that makes a flushed Redis cost a tick rather than a feed
   * (research §R5.2).
   */
  reconcileSchedules: () => Promise<ReconcileResult>;
}

export interface ProductFeedsModuleResult {
  plugin: ModuleAttach;
  handle: ProductFeedsModuleHandle;
  /**
   * The queue consumers this composition constructed, **ungated**.
   *
   * `backend.ts` hands each one to `ctx.worker`, which is what applies
   * `defineModuleWorker('product_feeds', …)` — the wrapper the module used to
   * call itself in `workers/*.ts`. `kernel/lifecycle/plugin-helpers` is
   * classified **A** for those four symbols by
   * `contracts/host-package.md` §1.4c: a composed module uses `ctx.worker`, and
   * publishing the wrapper would re-open by bare specifier the seam
   * `check:subscribe-seam` closed by relative path.
   *
   * Empty when this process runs no consumers (`BACKEND_ROLE=api`) or has no
   * Redis, which is the same condition that used to decide whether they were
   * constructed at all.
   */
  workers: readonly Worker[];
  /** Closes queues, workers and subscriptions (graceful shutdown / tests). */
  close: () => Promise<void>;
}

export function productFeedsModule(
  options: ProductFeedsModuleOptions,
): ProductFeedsModuleResult {
  const artefactStore: ArtefactStorePort =
    options.artefactStore ?? new ArtefactStore(options.objectStorage);
  const tokenCache: FeedTokenCache = options.redis
    ? new RedisFeedTokenCache(options.redis)
    : new NoopFeedTokenCache();

  const settings = productFeedsSettingsAccess(options.settings);

  const runs = new FeedRunService(options.emFactory);

  /**
   * A named price list is used verbatim (FR-020) — no rule evaluation. The read
   * goes through the `pricingService` port (issue #132), so an operator who has
   * switched `price_lists` off stops the feed run instead of letting it publish
   * prices the platform is refusing to serve.
   */
  const namedListPrices = createNamedListPriceResolver(options.pricingService);
  const resolveNamedListPrice: NamedListPriceResolver = async (input) => namedListPrices.many(input);

  /**
   * The anonymous storefront resolution: no organization, no customer group
   * (R12).
   *
   * **The two nulls are the ruling, not a default that has not been filled in
   * yet.** A product feed shows the prices of the sales channel it is generated
   * for and takes no organisation into account — `input.salesChannel` is the
   * feed's own channel, resolved once in `FeedGenerationService.prepare`, and
   * `organization` is `null` because the file is fetched by Google, which is
   * nobody's buyer.
   *
   * So if a per-viewer price arrives on this port for some other caller, a feed
   * keeps passing `null` here. An optional parameter that one caller supplies
   * and another deliberately does not is exactly the shape issues #164 and #251
   * were about, and the reason it is safe here is written above rather than
   * left to be re-derived by whoever widens the port.
   */
  const resolveAnonymousPrice: AnonymousPriceResolver = async (input) => {
    const out = new Map<string, { amount: string; isSale: boolean }>();
    if (input.products.length === 0) return out;
    // Issue #3571 — one line per variant where the feed lists variants, else one per product.
    const variantIds = new Map<string, string[]>();
    for (const variant of input.variants ?? []) {
      variantIds.set(variant.parentProductId, [...(variantIds.get(variant.parentProductId) ?? []), variant.id]);
    }
    const resolved = await options.pricingService.resolveLinePrices({
      lines: input.products.flatMap((product): FeedPriceLine[] => {
        const own = variantIds.get(product.id);
        if (!own) return [{ key: product.id, product, variantId: null, quantity: 1 }];
        return own.map((variantId) => ({ key: variantId, product, variantId, quantity: 1 }));
      }),
      context: {
        organization: null,
        customerGroupId: null,
        salesChannel: input.salesChannel,
        currencyCode: input.currencyCode,
      },
    });
    for (const [id, price] of resolved) {
      if (price) out.set(id, { amount: price.amount, isSale: price.isSale });
    }
    return out;
  };

  /**
   * Prices for a criteria batch (FR-025 "price range"). Deliberately the same
   * two paths generation uses — the named list verbatim, otherwise the
   * anonymous channel resolution — so the count an operator sees before saving
   * is computed from the prices the next run will actually emit (FR-028).
   */
  const resolveSelectionPrices: SelectionPricePort = async (input) => {
    const out = new Map<string, string>();
    if (input.productIds.length === 0) return out;
    const em = options.emFactory();

    if (input.priceListId) {
      // Same port, same list, same amounts as generation reads (issue #132), so
      // the count an operator sees before saving is computed from the prices the
      // next run will emit (FR-028).
      return namedListPrices.many({
        priceListId: input.priceListId,
        productIds: input.productIds,
        currencyCode: input.currencyCode,
        salesChannelId: input.salesChannelId,
      });
    }

    const { salesChannelId } = input;
    const channel = await em.findOne(SalesChannel, { id: salesChannelId });
    if (!channel) return out;
    // The ids come from the channel-scoped selection; the channel is bound above
    // so the scoping is visible here too (Principle XII's accessor clause).
    const products = await options.catalogProducts.findByIds(input.productIds);
    const resolved = await resolveAnonymousPrice({
      products,
      salesChannel: { id: channel.id, defaultCurrency: channel.defaultCurrency },
      currencyCode: input.currencyCode,
    });
    for (const [productId, price] of resolved) out.set(productId, price.amount);
    return out;
  };

  const catalogSelection: CatalogSelectionPort = {
    expandCategoryProductIds: (categoryIds) => options.expandCategoryProductIds(categoryIds),
    listProductFieldKeys: async () => {
      // One registry since feature 061: product attributes and product custom
      // fields are both `custom_field_definitions` rows on the `product` host.
      const definitions = await options.customFieldDefinitions.listForEntity('product');
      return new Set(definitions.map((entry) => entry.definition.key));
    },
  };

  const selection = new ProductSelectionService({
    membership: options.salesChannelMembership,
    catalog: catalogSelection,
    productFilter: options.catalogProductFilter,
    productReads: options.catalogProducts,
    resolveAvailability: options.resolveAvailability,
    resolvePrices: resolveSelectionPrices,
  });

  const retention = new ArtefactRetentionService({
    emFactory: options.emFactory,
    artefactStore,
    retentionCount: () =>
      settings.getNumber(
        PRODUCT_FEED_SETTING_CODES.ARTEFACT_RETENTION_COUNT,
        DEFAULT_ARTEFACT_RETENTION_COUNT,
      ),
    logWarn: warn,
  });

  // FR-056 — optional because the notification surface is an injected
  // collaborator; without it the run row is still the record, it just does not
  // ring a bell.
  const failedRunNotifier = options.adminNotificationService
    ? new FailedRunNotifier({
        emFactory: options.emFactory,
        notifications: options.adminNotificationService,
        logWarn: warn,
      })
    : null;

  // -------------------------------------------------------------------------
  // Delivery (feature 070)
  //
  // Present iff the credentials module is wired: every secret a target needs
  // lives there (FR-107), and a delivery configuration that could not store a
  // password would be a screen that silently loses one. A deployment without it
  // behaves exactly as it did before delivery existed.
  // -------------------------------------------------------------------------
  const deliveryAdapters: Map<FeedDeliveryAdapter['protocol'], FeedDeliveryAdapter> =
    options.deliveryAdapters ??
    new Map<FeedDeliveryAdapter['protocol'], FeedDeliveryAdapter>([
      ['http', new HttpDeliveryAdapter()],
      ['sftp', new SftpDeliveryAdapter()],
      ['ftp', new FtpDeliveryAdapter()],
    ]);

  const deliveryConfig = options.credentials
    ? new DeliveryConfigService({
        emFactory: options.emFactory,
        commandBus: options.commandBus,
        credentials: options.credentials,
      })
    : null;

  const deliveryService = deliveryConfig
    ? new DeliveryService({
        emFactory: options.emFactory,
        config: deliveryConfig,
        artefactStore,
        adapters: deliveryAdapters,
        testRateLimitPerHour: () =>
          settings.getNumber(
            PRODUCT_FEED_SETTING_CODES.DELIVERY_TEST_RATE_LIMIT_PER_HOUR,
            FEED_DELIVERY_LIMITS.DEFAULT_TEST_RATE_LIMIT_PER_HOUR,
          ),
        logWarn: warn,
      })
    : null;

  const generation = new FeedGenerationService({
    emFactory: options.emFactory,
    catalogProducts: options.catalogProducts,
    catalogCategories: options.catalogCategories,
    catalogGallery: options.catalogGallery,
    catalogUrlKeys: options.catalogUrlKeys,
    ...(options.catalogTexts ? { catalogTexts: options.catalogTexts } : {}),
    selection,
    runs,
    artefactStore,
    enforceRetention: (feedId, protectedArtefactId) =>
      retention.enforce(feedId, 'feed', protectedArtefactId),
    ...(failedRunNotifier
      ? { notifyFailedRun: (input) => failedRunNotifier.notify(input) }
      : {}),
    // FR-102 — the port exists whenever delivery does; whether anything is
    // actually sent is the feed's own configuration, resolved downstream.
    //
    // With Redis this only enqueues, which is what keeps the upload out of the
    // generation job (Principle X) and its retries away from the published run
    // (FR-103). **Without Redis it delivers inline**, because the alternative is
    // a deployment where an operator configures a target, sees no error, and is
    // never delivered to. That path is safe by construction: the run is finished
    // and published before either branch runs, and the caller absorbs whatever
    // comes back. `deliver()` throws for one thing — `credentials` being
    // switched off — so the inline branch calls `deliverInline`, which records
    // that as a failed attempt naming the module rather than letting the caller
    // discard it: refusing would report a failure for work that succeeded, and
    // saying nothing would leave the operator no reason (feature 134 D18).
    ...(deliveryService
      ? {
          deliverArtefact: async ({ feedId, runId, artefactId }) => {
            if (deliveryQueue) {
              await deliveryQueue.add('deliver', {
                productFeedId: feedId,
                feedRunId: runId,
                feedArtefactId: artefactId,
              });
              return;
            }
            await deliveryService.deliverInline({
              feedId,
              runId,
              artefactId,
              attempt: 1,
              // One attempt: with no queue there is nothing to schedule a
              // retry on, and pretending otherwise would record an attempt
              // count that never happens.
              maxAttempts: 1,
            });
          },
        }
      : {}),
    resolver: options.itemFieldResolver ?? new ItemFieldResolver(),
    settings,
    resolveNamedListPrice,
    pinnedPriceBookPublishability: (input) => options.pricingService.namedListPublishability(input),
    // The withdrawal moved the pointer to nothing; drop this process's cached
    // answers for the feed's tokens now rather than at the TTL.
    onPublicationWithdrawn: (feedId) => tokenCache.dropAllForFeed(feedId),
    resolveAnonymousPrice,
    resolveTaxRate: async ({ countryCode, productType }) => {
      const resolved = await options.taxService.taxRateFor({
        country: countryCode,
        productType: productType as 'simple' | 'configurable' | 'grouped' | 'bundle' | 'virtual',
        // A feed has no buyer, so no VAT status can be inferred; the ordinary
        // taxable-buyer rule is the only defensible assumption (R12).
        vatStatus: 'vat_payer',
      });
      // `source: 'none'` means no rule and no default matched. On a gross feed
      // that is a run warning, never a silent zero-VAT price (R12).
      return resolved.source === 'none' ? null : resolved.rate;
    },
    resolveAvailability: options.resolveAvailability,
    resolveVariantAvailability: options.resolveVariantAvailability,
    resolvePublicImageUrls: options.resolvePublicImageUrls,
    loadTaxonomyResolution: (providerCode) => taxonomies.resolutionContext(providerCode),
    listActiveLanguages: async () => {
      const languages = await options.languageService.listActive();
      return languages.map((l) => ({
        code: l.code,
        fallbackCode: l.fallbackCode ?? null,
        isDefault: l.isDefault,
      }));
    },
  });

  const taxonomyReconciler = new TaxonomyReconcilerService({
    emFactory: options.emFactory,
    ...(options.taxonomyDataRoot !== undefined ? { dataRoot: options.taxonomyDataRoot } : {}),
  });
  const taxonomies = new TaxonomyMappingService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    catalogCategories: options.catalogCategories,
  });

  // -------------------------------------------------------------------------
  // Taxonomy revision refresh (FR-086 – FR-099)
  //
  // The whole mechanism ships OFF (`taxonomy_fetch_enabled` defaults to
  // `false`), and off is a fully supported state: with the switch off no Job
  // Scheduler exists, `POST /checks` is refused, and nothing here opens a
  // socket. That is also why off is the state every dev environment and every
  // CI run exercises — a supported configuration that is never the default is a
  // configuration that rots.
  // -------------------------------------------------------------------------
  const taxonomyFetchEnabled = (): Promise<boolean> =>
    settings.getBoolean(PRODUCT_FEED_SETTING_CODES.TAXONOMY_FETCH_ENABLED, false);

  const taxonomySourceUrl = async (
    providerCode: 'google_merchant' | 'meta',
    language: 'en' | 'pl',
  ): Promise<string> => {
    const code =
      providerCode === 'google_merchant'
        ? language === 'en'
          ? PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_GOOGLE_EN
          : PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_GOOGLE_PL
        : language === 'en'
          ? PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_META_EN
          : PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_META_PL;
    return settings.getString(code, DEFAULT_TAXONOMY_SOURCE_URLS[providerCode][language]);
  };

  const taxonomyRetention = new TaxonomyRevisionRetentionService({
    emFactory: options.emFactory,
    retentionCount: () =>
      settings.getNumber(PRODUCT_FEED_SETTING_CODES.TAXONOMY_REVISION_RETENTION_COUNT, 3),
    logWarn: warn,
  });

  const taxonomyRefresh = new TaxonomyRefreshService({
    emFactory: options.emFactory,
    fetcher: options.taxonomySourceFetcher ?? new TaxonomySourceFetcher(),
    reconciler: taxonomyReconciler,
    retention: taxonomyRetention,
    settings: { enabled: taxonomyFetchEnabled, sourceUrl: taxonomySourceUrl },
    ...(failedRunNotifier
      ? {
          notifyNotFound: (input) =>
            failedRunNotifier.notifyTaxonomyNotFound({
              providerCode: input.providerCode,
              checkId: input.checkId,
              detail: input.detail,
            }),
        }
      : {}),
    logWarn: warn,
  });

  const feeds = new ProductFeedService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    publicBaseUrl: options.publicBaseUrl,
    tokenEncryptionKey: options.tokenEncryptionKey,
    previousTokenEncryptionKeys: options.previousTokenEncryptionKeys,
    languages: options.languageService,
    priceLists: options.priceLists,
    pinnedPriceBookPublishability: (input) => options.pricingService.namedListPublishability(input),
  });

  /**
   * The product-host definition registry, read once per call. Attributes and
   * product custom fields are the same rows since feature 061, so the template
   * editor's picker and its save-time key validation resolve identically —
   * which is what stops the editor offering a binding the save then refuses.
   */
  const listProductFieldDefinitions = async (): Promise<ProductFieldDefinition[]> => {
    const definitions = await options.customFieldDefinitions.listForEntity('product');
    // Feature 172 (FR-044) — a Page Builder content attribute is never a feed field.
    return feedableProductFieldDefinitions(
      definitions.map(({ definition }) => ({
        key: definition.key,
        label: definition.labelDefault || definition.key,
        description: null,
        valueType: definition.valueType,
      })),
    );
  };
  const listProductFieldKeys = async (): Promise<Set<string>> =>
    new Set((await listProductFieldDefinitions()).map((entry) => entry.key));

  const templates = new FeedTemplateService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    listProductFieldKeys,
  });

  const templateIo = new FeedTemplateIoService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    templates,
    listProductFieldKeys,
  });

  const templatePreview = new TemplatePreviewService({
    emFactory: options.emFactory,
    catalogProducts: options.catalogProducts,
    generation,
    resolver: options.itemFieldResolver ?? new ItemFieldResolver(),
    listProductFieldKeys,
    listActiveLanguages: async () => {
      const languages = await options.languageService.listActive();
      return languages.map((l) => ({
        code: l.code,
        fallbackCode: l.fallbackCode ?? null,
        isDefault: l.isDefault,
      }));
    },
    loadTaxonomyResolution: (providerCode) => taxonomies.resolutionContext(providerCode),
    storefrontOriginFor: (salesChannelId) => settings.storefrontAddress(salesChannelId),
  });

  // Producer + consumer. With no Redis the producer is a no-op: the route still
  // answers 202 with a `queued` run (FR-032), which is exactly what a
  // producer-only API process does when the worker lives elsewhere.
  const queue = options.redis ? createFeedGenerationQueue(options.redis) : undefined;
  const reaperQueue = options.redis ? createFeedReaperQueue(options.redis) : undefined;
  const taxonomyRefreshQueue = options.redis
    ? createTaxonomyRefreshQueue(options.redis)
    : undefined;
  // Delivery has a queue of its own so a failed upload and its retries can never
  // reach the generation run that has already published (FR-103).
  const deliveryQueue =
    options.redis && deliveryService ? createFeedDeliveryQueue(options.redis) : undefined;

  // The real scheduler exists only where a queue does. Everywhere else the
  // no-op stands in, so no caller needs a null check and no test opens a
  // connection (research §R18).
  const scheduler: FeedScheduler =
    options.scheduler ?? (queue ? new BullFeedScheduler(queue) : new NoopFeedScheduler());

  const reaper = new FeedRunReaperService({
    emFactory: options.emFactory,
    artefactStore,
    staleTimeoutMinutes: () =>
      settings.getNumber(
        PRODUCT_FEED_SETTING_CODES.STALE_CLAIM_TIMEOUT_MINUTES,
        DEFAULT_STALE_CLAIM_TIMEOUT_MINUTES,
      ),
    ...(failedRunNotifier
      ? { notifyFailedRun: (input) => failedRunNotifier.notify(input) }
      : {}),
  });

  // Issue #439 — an early run for products that started or stopped being sellable. The marker runs
  // in every process that changes products; the start belongs to the worker's five-minute tick.
  const changeMarker = new FeedChangeMarker({
    emFactory: options.emFactory,
    isPresent: options.isPresent ?? (() => true),
    logWarn: warn,
  });
  const earlyRuns = new EarlyRunService({
    emFactory: options.emFactory,
    enqueueRun: async (job) => {
      if (!queue) throw new Error('no generation queue in this process');
      await queue.add('generate', job);
    },
    logWarn: warn,
  });

  // "Exists iff the setting is on" — turning the switch off REMOVES the job
  // rather than leaving one that wakes weekly and returns early (FR-087).
  const taxonomyRefreshSchedule: TaxonomyRefreshSchedulePort | undefined = taxonomyRefreshQueue
    ? {
        ensure: (cron) => ensureTaxonomyRefreshSchedule(taxonomyRefreshQueue, cron),
        remove: () => removeTaxonomyRefreshSchedule(taxonomyRefreshQueue),
      }
    : undefined;

  const taxonomyRevisions = new TaxonomyRevisionService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    catalogCategories: options.catalogCategories,
    reconciler: taxonomyReconciler,
    refresh: taxonomyRefresh,
    fetchEnabled: taxonomyFetchEnabled,
    ...(taxonomyRefreshQueue
      ? {
          enqueueCheck: async ({ providerCode, checkId }) => {
            await taxonomyRefreshQueue.add('check', { providerCode, checkId });
          },
        }
      : {}),
  });

  const schedules = new FeedScheduleReconciler({
    emFactory: options.emFactory,
    scheduler,
    ...(taxonomyRefreshSchedule ? { taxonomyRefreshSchedule } : {}),
    taxonomyRefreshSettings: {
      enabled: taxonomyFetchEnabled,
      cron: () =>
        settings.getString(
          PRODUCT_FEED_SETTING_CODES.TAXONOMY_FETCH_CRON,
          DEFAULT_TAXONOMY_FETCH_CRON,
        ),
    },
    logWarn: warn,
  });

  // The schedule lifecycle (research §R5.4) and the taxonomy master switch both
  // react to events; `backend.ts` registers both through `ctx.subscribe`, which
  // is what stops them when an operator switches this module off.

  let worker: ReturnType<typeof createFeedGenerationWorker> | undefined;
  let reaperWorker: ReturnType<typeof createFeedReaperWorker> | undefined;
  let taxonomyRefreshWorker: ReturnType<typeof buildTaxonomyRefreshWorker> | undefined;
  let deliveryWorker: ReturnType<typeof buildFeedDeliveryWorker> | undefined;
  if (options.redis && options.runWorkers) {
    worker = buildFeedGenerationWorker({
      redis: options.redis,
      generation,
      runs,
      logWarn: warn,
    });
    reaperWorker = buildFeedRunReaperWorker({
      redis: options.redis,
      reaper,
      earlyRuns,
      logWarn: warn,
    });
    taxonomyRefreshWorker = buildTaxonomyRefreshWorker({
      redis: options.redis,
      refresh: taxonomyRefresh,
      logWarn: warn,
    });
    if (deliveryService) {
      deliveryWorker = buildFeedDeliveryWorker({
        redis: options.redis,
        delivery: deliveryService,
        maxAttempts: () =>
          settings.getNumber(
            PRODUCT_FEED_SETTING_CODES.DELIVERY_MAX_ATTEMPTS,
            FEED_DELIVERY_LIMITS.DEFAULT_MAX_ATTEMPTS,
          ),
        // AS-3 — an exhausted delivery reaches the operator through the same
        // path a failed run does, rather than sitting silently in a table.
        ...(failedRunNotifier
          ? { notifyExhausted: (input) => failedRunNotifier.notifyDeliveryExhausted(input) }
          : {}),
        logWarn: warn,
      });
    }
  }

  const handle: ProductFeedsModuleHandle = {
    artefactStore,
    scheduler,
    feeds,
    templates,
    templateIo,
    generation,
    runs,
    reaper,
    changeMarker,
    earlyRuns,
    retention,
    schedules,
    selection,
    delivery:
      deliveryConfig && deliveryService
        ? { config: deliveryConfig, service: deliveryService }
        : null,
    tokenCache,
    taxonomies,
    taxonomyReconciler,
    taxonomyRefresh,
    taxonomyRevisions,
    reconcileTemplates: () => reconcilePredefinedTemplates(options.emFactory()),
    reconcileTaxonomies: async () => {
      await taxonomyReconciler.reconcile();
      // Point each provider's templates at its current revision so a
      // `provider_category` field resolves without operator action.
      await taxonomyReconciler.linkTemplatesToCurrentTaxonomies();
    },
    reconcileSchedules: async () => {
      const result = await schedules.reconcile();
      // The module-wide sweep is installed alongside the per-feed schedules, so
      // a flushed Redis rebuilds both in one place.
      if (reaperQueue && options.runWorkers) await ensureReaperSchedule(reaperQueue);
      // FR-087 / FR-089 — and the taxonomy check scheduler, whose desired state
      // is the master switch. A flushed Redis rebuilds all three in one place.
      if (options.runWorkers) await schedules.reconcileTaxonomyRefreshSchedule();
      return result;
    },
  };

  // Spec 202 (FR-087) — built once, shared by the admin and the delivery routes.
  const refuseRestricted = createProductFeedRefusal({
    restriction: options.feedActorRestriction,
    resolveAdminUserId: options.resolveAdminUserId,
    log: options.log,
  });
  // Spec 202 D32 (FR-110) — the `PATCH` refusal of a selection change, from the same restriction;
  // it reads the stored feed only for a restricted administrator whose body carries a selection field.
  const refuseRestrictedSelectionChange = createProductFeedSelectionRefusal({
    restriction: options.feedActorRestriction,
    resolveAdminUserId: options.resolveAdminUserId,
    log: options.log,
    storedSelection: (feedId) => feeds.findSelection(feedId),
  });
  // Spec 202 (FR-105 – FR-107) — built once beside the refusal, from the same restriction: the
  // token view and the narrower of the previews and the run issues, read per request.
  const viewer = createProductFeedViewer({
    restriction: options.feedActorRestriction,
    resolveAdminUserId: options.resolveAdminUserId,
    log: options.log,
  });

  // Encapsulated, not gated — `backend.ts` mounts this through `ctx.routes`,
  // which already applies `defineModuleRoutes('product_feeds', …)` (feature 072).
  const plugin = async (outer: FastifyInstance): Promise<void> => {
    await outer.register(async (app: FastifyInstance) => {
    await registerProductFeedsAdminRoutes(app, {
      requireAdmin: options.requireAdmin,
      refuseRestricted,
      refuseRestrictedSelectionChange,
      viewer,
      emFactory: options.emFactory,
      feeds,
      selection,
      catalogProducts: options.catalogProducts,
      artefactStore,
      tokenCache,
      enqueueRun: async ({ productFeedId, feedRunId }) => {
        if (!queue) return;
        await queue.add('generate', { productFeedId, feedRunId });
      },
    });
    if (deliveryConfig && deliveryService) {
      await registerProductFeedsDeliveryRoutes(app, {
        requireAdmin: options.requireAdmin,
        refuseRestricted,
        config: deliveryConfig,
        delivery: deliveryService,
      });
    }
    await registerProductFeedsTemplateRoutes(app, {
      requireAdmin: options.requireAdmin,
      viewer,
      templates,
      io: templateIo,
      preview: templatePreview,
      listProductFieldDefinitions,
    });
    await registerProductFeedsTaxonomyRoutes(app, {
      requireAdmin: options.requireAdmin,
      mappings: taxonomies,
      revisions: taxonomyRevisions,
    });
    await registerProductFeedsPublicRoutes(app, {
      emFactory: options.emFactory,
      artefactStore,
      tokenCache,
      hitRateLimitPerMinute: () =>
        settings.getNumber(PRODUCT_FEED_SETTING_CODES.PUBLIC_FETCH_RATE_LIMIT_PER_MINUTE, 60),
    });
    });
  };

  return {
    plugin,
    handle,
    workers: [worker, reaperWorker, taxonomyRefreshWorker, deliveryWorker].filter(
      (w): w is NonNullable<typeof w> => w !== undefined,
    ),
    close: async () => {
      await changeMarker.close();
      await worker?.close().catch(() => undefined);
      await reaperWorker?.close().catch(() => undefined);
      await taxonomyRefreshWorker?.close().catch(() => undefined);
      await deliveryWorker?.close().catch(() => undefined);
      await queue?.close().catch(() => undefined);
      await reaperQueue?.close().catch(() => undefined);
      await taxonomyRefreshQueue?.close().catch(() => undefined);
      await deliveryQueue?.close().catch(() => undefined);
    },
  };
}
