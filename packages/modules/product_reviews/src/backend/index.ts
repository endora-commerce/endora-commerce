import type { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  PRODUCT_REVIEW_EVENTS,
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE,
  PRODUCT_REVIEWS_SETTING_CODES,
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS,
  createDegradingAdminProductVisibility,
  type AdminI18nTranslatePort,
  type AdminNotificationRecordPort,
  type AdminProductVisibilityPort,
  type CatalogListingRatingSourceRegistryPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CustomerAccountAnonymizedEventV1,
  type CatalogProductUrlKeyReadPort,
  type CommunicationConsentPort,
  type CommunicationConsentPurposeRegistryPort,
  type CustomerAccountReadPort,
  type EmailDefaultsRegistryPort,
  type OrderReadPort,
  type ProductReviewImportPort,
  type ReturnRefundReadPort,
  type SettingNoticeRegistryPort,
  type SettingWriteValidatorRegistryPort,
  type TransactionalEmailSender,
  type TransactionalEmailStatePort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import {
  effectiveState,
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
  type RequireCustomerGuard,
  type SalesChannelResolutionPort,
  type SettingsReadPort,
  storefrontAddressFor,
} from '@endora-commerce/platform/kernel';
import { PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION } from './commands/review-erasure.command.js';
import { REVIEW_REQUEST_EMAIL_CODE, REVIEW_REQUEST_EMAIL_DEFAULT } from './email-templates/transactional-defaults.js';
import { ProductReview } from './entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from './entities/product-review-author-write.entity.js';
import { ProductReviewRatingSummary } from './entities/product-review-rating-summary.entity.js';
import { ProductReviewReport } from './entities/product-review-report.entity.js';
import { ProductReviewRequest } from './entities/product-review-request.entity.js';
import { ReviewOrganizationMergeParticipant, type ReviewMergeParticipantDeps } from './merge/organization-merge-participant.js';
import { registerAdminReviewRoutes } from './routes.admin.js';
import { registerCustomerReviewRoutes } from './routes.customer.js';
import { registerPublicReviewRoutes } from './routes.public.js';
import { registerRequestConsentRoutes } from './routes.request-consent.js';
import { AdminReviewService, type AdminPermissionCheck } from './services/admin-review.service.js';
import { AuthorReviewService } from './services/author-review.service.js';
import { createPendingNotifier, type PendingNotifier } from './services/pending-notifier.js';
import { PublicReviewReadService } from './services/public-review-read.service.js';
import { PurchaseVerificationService } from './services/purchase-verification.service.js';
import { RatingSummaryService } from './services/rating-summary.service.js';
import { ReviewScope } from './services/review-scope.js';
import { ReviewImportService } from './services/review-import.service.js';
import { ReviewErasureService } from './services/review-erasure.service.js';
import { createRequestSenderNotice } from './services/request-sender-notice.js';
import { createReviewRequestPurpose } from './services/review-request-purpose.js';
import {
  ORDER_STATUS_CHANGED_EVENT,
  createReviewRequestScheduler,
  type ReviewRequestScheduler,
} from './services/review-request-scheduler.js';
import { createRequestDelayValidator } from './services/request-delay.js';
import { createPageSizeValidator } from './services/page-size.js';
import { ReviewRequestService } from './services/review-request.service.js';
import { createVerificationStatementValidator } from './services/verification-statement.js';
import { ReviewRetentionService } from './services/review-retention.service.js';
import { REVERIFY_EVENTS, ReverificationService, reverifyRequestOf } from './services/reverification.service.js';
import { createListingRatingSource } from './services/listing-rating-source.js';
import { ProductReviewsRevalidation, SettingsFingerprintPass } from './services/storefront-revalidation.js';
import {
  PRODUCT_REVIEWS_DRIFT_SCOPE_REASON,
  PRODUCT_REVIEWS_ERASURE_SCOPE_REASON,
  PRODUCT_REVIEWS_RETENTION_SCOPE_REASON,
  PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON,
  PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_SCOPE_REASON,
  createReverifyProducer,
  startProductReviewsMaintenance,
  type ProductReviewsMaintenanceJobDeps,
  type ReverifyProducer,
} from './workers/product-reviews-maintenance.js';
import { startProductReviewRequests, type ProductReviewRequestsJobDeps } from './workers/product-reviews-requests.js';

/**
 * `product_reviews` — composed by the kernel container (`specs/215-product-reviews/` plan).
 *
 * **One file, deliberately**: `check:port-dependencies` reads a module's registrations from the file
 * that exports `registerModule` and from no other, so every registration, route, subscriber and
 * worker of this module is written here, one delimited section per area.
 */

/** The foreign ports, resolved per call and never captured. Every owner is non-deactivatable. */
interface ProductReviewsPorts {
  readonly communicationConsents: CommunicationConsentPort;
  readonly customerAccounts: CustomerAccountReadPort;
  readonly permissions: AdminPermissionCheck;
  readonly products: CatalogProductReadPort;
  readonly productAvailability: CatalogProductAvailabilityPort;
  readonly orders: OrderReadPort;
  readonly productUrlKeys: CatalogProductUrlKeyReadPort;
  readonly settings: SettingsReadPort;
  readonly salesChannels: SalesChannelResolutionPort;
  readonly emailState: TransactionalEmailStatePort;
  /** `degrades-without`: resolved only after `effectiveState.isPresent('returns')` answered yes. */
  readonly returns: ReturnRefundReadPort;
  /** `degrades-without`: resolved only after `effectiveState.isPresent('admin_notifications')` answered yes. */
  readonly adminNotifications: AdminNotificationRecordPort<EntityManager>;
}

/** What this module reads from the container: the platform's services and its own. */
interface ProductReviewsCradle {
  /** An accessor, called and not read through `lazyPort`, which forwards methods only. */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly redis: Redis | undefined;
  readonly requireAdmin: RequireAdminFactory;
  readonly productReviewsPorts: ProductReviewsPorts;
  readonly productReviewsStorefrontRevalidator: StorefrontRevalidator;
  readonly productReviewsRevalidation: ProductReviewsRevalidation;
  readonly productReviewsPendingNotifier: PendingNotifier;
  readonly productReviewsAdminService: AdminReviewService;
  readonly productReviewsReverification: ReverificationService;
  readonly productReviewsReverifyProducer: ReverifyProducer;
  readonly productReviewsRatingSummaryService: RatingSummaryService;
  readonly productReviewsErasureService: ReviewErasureService;
  readonly productReviewsRetentionService: ReviewRetentionService;
  readonly productReviewsMaintenanceDeps: ProductReviewsMaintenanceJobDeps;
  readonly requireCustomer: RequireCustomerGuard;
  readonly productReviewsScope: ReviewScope;
  readonly productReviewsPurchaseVerification: PurchaseVerificationService;
  readonly productReviewsAuthorService: AuthorReviewService;
  readonly productReviewsPublicReadService: PublicReviewReadService;
  readonly productReviewsRequestScheduler: ReviewRequestScheduler;
  readonly productReviewsRequestService: ReviewRequestService;
  readonly productReviewsImportService: ReviewImportService;
  readonly productReviewsRequestsDeps: ProductReviewRequestsJobDeps;
}

export function registerModule(ctx: ModuleContext): void {
  // --- Organization merge (`specs/192-organization-merge/`), under the manifest's key --------------
  const mergeDeps = (): ReviewMergeParticipantDeps => ctx.cradle<ReviewMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'product-reviews',
    new ReviewOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );
  // --- end of Organization merge -------------------------------------------------------------------

  // --- Foreign ports -------------------------------------------------------------------------------
  // Each is a `lazyPort` under a literal name, so `check:port-dependencies` sees the edge.
  ctx.di.register({
    productReviewsPorts: ctx
      .asFunction(
        (): ProductReviewsPorts => ({
          communicationConsents: lazyPort<CommunicationConsentPort>(ctx, 'communicationConsentPort'),
          customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          permissions: lazyPort<AdminPermissionCheck>(ctx, 'permissionService'),
          products: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          productAvailability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
          orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
          productUrlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
          settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          salesChannels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          emailState: lazyPort<TransactionalEmailStatePort>(ctx, 'transactionalEmailStatePort'),
          returns: lazyPort<ReturnRefundReadPort>(ctx, 'returnRefundReadPort'),
          adminNotifications: lazyPort<AdminNotificationRecordPort<EntityManager>>(ctx, 'adminNotificationRecordPort'),
        }),
      )
      .singleton(),
  });
  // --- end of Foreign ports ------------------------------------------------------------------------

  // --- Own services --------------------------------------------------------------------------------
  // The revalidator drops the storefront's cached reads by tag, best-effort: a no-op unless
  // `STOREFRONT_BASE_URL` and `REVALIDATE_SECRET` are configured, and an unreachable storefront is
  // logged and fails nothing. The erasure grant (`specs/189-command-middleware/` D-296.13) is closed
  // over by the erasure service and never registered.
  const erasure = ctx.erasureGrant(PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION);
  // Issue #3915 — the maintenance run runs it while the module is on, the platform's daily job while it is off.
  const erasurePass = ctx.erasurePass({
    id: 'reviews',
    scopeReason: PRODUCT_REVIEWS_ERASURE_SCOPE_REASON,
    hasWork: () => ctx.cradle<ProductReviewsCradle>().productReviewsErasureService.hasWork(),
    accounts: (page) => ctx.cradle<ProductReviewsCradle>().productReviewsErasureService.accounts(page),
    erase: (customerAccountId) => ctx.cradle<ProductReviewsCradle>().productReviewsErasureService.erase(customerAccountId),
  });
  ctx.di.register({
    productReviewsStorefrontRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),
    productReviewsRevalidation: ctx
      .asFunction(
        ({ productReviewsStorefrontRevalidator }: ProductReviewsCradle) =>
          new ProductReviewsRevalidation({ revalidator: () => productReviewsStorefrontRevalidator, log: ctx.log }),
      )
      .singleton(),
    productReviewsRatingSummaryService: ctx
      .asFunction(({ emFactory }: ProductReviewsCradle) => new RatingSummaryService(emFactory))
      .singleton(),
    productReviewsErasureService: ctx
      .asFunction(
        ({ emFactory, commandBus, productReviewsStorefrontRevalidator }: ProductReviewsCradle) =>
          new ReviewErasureService({
            emFactory,
            commandBus,
            revalidator: productReviewsStorefrontRevalidator,
            erasure,
          }),
      )
      .singleton(),
    productReviewsRetentionService: ctx
      .asFunction(({ emFactory, commandBus }: ProductReviewsCradle) => new ReviewRetentionService({ emFactory, commandBus }))
      .singleton(),
  });
  // --- end of Own services -------------------------------------------------------------------------

  // --- Settings validation (research R-27) ---------------------------------------------------------
  // A contribution hook into `settings`' validator registry (the `blog` precedent): the registry skips
  // a contributor that is off, and `settings` refuses a write to an absent module's settings anyway.
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry');
    validators.register(createVerificationStatementValidator());
    validators.register(createRequestDelayValidator());
    validators.register(createPageSizeValidator());
  });
  // --- end of Settings validation ------------------------------------------------------------------

  // --- Storefront API (contracts/storefront-api.md §1, §2) -----------------------------------------
  // Each foreign port is read per call through `productReviewsPorts`; `returns` only while present.
  ctx.di.register({
    productReviewsScope: ctx
      .asFunction(
        ({ productReviewsPorts }: ProductReviewsCradle) =>
          new ReviewScope({
            settings: { get: (code, channelId, schema) => productReviewsPorts.settings.get(code, channelId, schema) },
            channels: { listAll: () => productReviewsPorts.salesChannels.listAll() },
            consentSenderStated: (channelId) => productReviewsPorts.communicationConsents.offeredOn(channelId),
            log: ctx.log,
          }),
      )
      .singleton(),
    productReviewsPurchaseVerification: ctx
      .asFunction(
        ({ productReviewsPorts }: ProductReviewsCradle) =>
          new PurchaseVerificationService({
            orders: () => productReviewsPorts.orders,
            returnsPresent: () => effectiveState.isPresent('returns'),
            returns: () => productReviewsPorts.returns,
          }),
      )
      .singleton(),
    productReviewsAuthorService: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          productReviewsPorts,
          productReviewsScope,
          productReviewsPurchaseVerification,
          productReviewsRatingSummaryService,
          productReviewsRevalidation,
        }: ProductReviewsCradle) =>
          new AuthorReviewService({
            emFactory,
            commandBus,
            scope: productReviewsScope,
            verification: productReviewsPurchaseVerification,
            summaries: productReviewsRatingSummaryService,
            customerAccounts: () => productReviewsPorts.customerAccounts,
            availability: () => productReviewsPorts.productAvailability,
            urlKeys: () => productReviewsPorts.productUrlKeys,
            revalidation: productReviewsRevalidation,
          }),
      )
      .singleton(),
    productReviewsPublicReadService: ctx
      .asFunction(
        ({ emFactory, productReviewsPorts, productReviewsScope, productReviewsRatingSummaryService }: ProductReviewsCradle) =>
          new PublicReviewReadService({
            emFactory,
            scope: productReviewsScope,
            summaries: productReviewsRatingSummaryService,
            availability: () => productReviewsPorts.productAvailability,
          }),
      )
      .singleton(),
  });

  // Through `ctx.routes`, which answers 503 `MODULE_DISABLED` while the module is off.
  ctx.routes(async (app) => {
    await registerPublicReviewRoutes(app, {
      service: () => ctx.cradle<ProductReviewsCradle>().productReviewsPublicReadService,
    });
    await registerCustomerReviewRoutes(app, {
      service: () => ctx.cradle<ProductReviewsCradle>().productReviewsAuthorService,
      requireCustomer: (request) => ctx.cradle<ProductReviewsCradle>().requireCustomer(request),
    });
  });
  // --- end of Storefront API -----------------------------------------------------------------------

  // --- Admin API (contracts/admin-api.md) ----------------------------------------------------------
  // Product visibility through the `degrades-without` shell the manifest declares: the presence probe
  // answers first, so with `product_visibility_rules` absent nobody is narrowed and the port is never
  // resolved. Read per call: a mapping change applies on the next request.
  const productVisibility = createDegradingAdminProductVisibility({
    isPresent: () => effectiveState.isPresent('product_visibility_rules'),
    port: () => lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort'),
  });
  ctx.di.register({
    productReviewsAdminService: ctx
      .asFunction(
        ({ emFactory, commandBus, productReviewsPorts, productReviewsRatingSummaryService, productReviewsRevalidation }: ProductReviewsCradle) =>
          new AdminReviewService({
            emFactory,
            commandBus,
            summaries: productReviewsRatingSummaryService,
            visibility: productVisibility,
            products: () => productReviewsPorts.products,
            availability: () => productReviewsPorts.productAvailability,
            customerAccounts: () => productReviewsPorts.customerAccounts,
            orders: () => productReviewsPorts.orders,
            permissions: () => productReviewsPorts.permissions,
            revalidation: productReviewsRevalidation,
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    await registerAdminReviewRoutes(app, {
      service: () => ctx.cradle<ProductReviewsCradle>().productReviewsAdminService,
      requireAdmin: (code) => ctx.cradle<ProductReviewsCradle>().requireAdmin(code),
    });
  });
  // --- end of Admin API ----------------------------------------------------------------------------

  // --- Pending notification (FR-025) ---------------------------------------------------------------
  // The setting first, then the bell's presence, decided in front of its port (`degrades-without`).
  ctx.di.register({
    productReviewsPendingNotifier: ctx
      .asFunction(({ commandBus, productReviewsPorts }: ProductReviewsCradle) =>
        createPendingNotifier({
          notifyPending: () => productReviewsPorts.settings.get(PRODUCT_REVIEWS_SETTING_CODES.NOTIFY_PENDING, null, z.boolean()),
          isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          adminNotifications: () => productReviewsPorts.adminNotifications,
          commandBus,
          names: async (productId, salesChannelId) => {
            const channels = await productReviewsPorts.salesChannels.listAll();
            const channel = channels.find((candidate) => candidate.id === salesChannelId);
            const texts = await productReviewsPorts.productAvailability.effectiveTexts([productId], {
              channelId: salesChannelId,
              languageCode: null,
            });
            return {
              product: texts.get(productId)?.name ?? null,
              channel: channel ? (channel.name['en'] ?? channel.name[channel.defaultLanguage] ?? channel.code) : salesChannelId,
            };
          },
        }),
      )
      .singleton(),
  });
  for (const eventName of [PRODUCT_REVIEW_EVENTS.SUBMITTED, PRODUCT_REVIEW_EVENTS.STATUS_CHANGED]) {
    ctx.subscribe(eventName, async (payload) => {
      await ctx.cradle<ProductReviewsCradle>().productReviewsPendingNotifier.onReviewEvent(eventName, payload);
    });
  }
  // --- end of Pending notification -----------------------------------------------------------------

  // --- The rating order of product lists (issue #2678) ----------------------------------------------
  // A contribution without a presence probe: the registry asks for this module's presence at every read.
  ctx.onBoot(() => {
    lazyPort<CatalogListingRatingSourceRegistryPort>(ctx, 'catalogListingRatingSourceRegistry').register(
      createListingRatingSource(() => ({ scope: ctx.cradle<ProductReviewsCradle>().productReviewsScope })),
    );
  });
  // --- end of The rating order of product lists ----------------------------------------------------

  // --- Storefront revalidation (research R-19, FR-039) ---------------------------------------------
  // Every own event drops its product; a channel setting the public answers depend on drops them all.
  // Writes that emit no event are revalidated by their service after `commandBus.run`.
  for (const eventName of Object.values(PRODUCT_REVIEW_EVENTS)) {
    ctx.subscribe(eventName, async (payload) => {
      await ctx.cradle<ProductReviewsCradle>().productReviewsRevalidation.onReviewEvent(payload);
    });
  }
  ctx.subscribe('settings.value_changed', async (payload) => {
    await ctx.cradle<ProductReviewsCradle>().productReviewsRevalidation.onSettingChanged(payload);
  });
  // --- end of Storefront revalidation --------------------------------------------------------------

  // --- Re-check of purchases (FR-019, research R-5a) -----------------------------------------------
  // A subscriber may run in a customer's request, so it only enqueues; the worker decides in its own
  // system scope. A module that is off hears nothing, and the daily run catches up.
  ctx.di.register({
    productReviewsReverification: ctx
      .asFunction(
        ({ emFactory, commandBus, productReviewsPorts, productReviewsPurchaseVerification, productReviewsRatingSummaryService }: ProductReviewsCradle) =>
          new ReverificationService({
            emFactory,
            commandBus,
            verification: productReviewsPurchaseVerification,
            customerAccounts: () => productReviewsPorts.customerAccounts,
            orders: () => productReviewsPorts.orders,
            summaries: productReviewsRatingSummaryService,
            log: ctx.log,
          }),
      )
      .singleton(),
    productReviewsReverifyProducer: ctx
      .asFunction(({ moduleQueueRedis }: ProductReviewsCradle) => createReverifyProducer(moduleQueueRedis))
      .singleton(),
  });
  for (const eventName of REVERIFY_EVENTS) {
    ctx.subscribe(eventName, async (payload) => {
      const request = reverifyRequestOf(eventName, payload);
      if (request !== null) await ctx.cradle<ProductReviewsCradle>().productReviewsReverifyProducer.enqueue(request);
    });
  }
  // --- end of Re-check of purchases ----------------------------------------------------------------

  // --- Review requests (FR-060 – FR-064, research R-14) --------------------------------------------
  // Two contributions without a presence probe, because the registries filter by the contributor's
  // presence at every read: the consent purpose, and the default e-mail.
  const messages = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
  ctx.onBoot(() => {
    lazyPort<CommunicationConsentPurposeRegistryPort>(ctx, 'communicationConsentPurposeRegistry').register(
      createReviewRequestPurpose((moduleId, key, language) => messages.translate(moduleId, key, language)),
    );
    lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort').register(
      REVIEW_REQUEST_EMAIL_CODE,
      REVIEW_REQUEST_EMAIL_DEFAULT,
      'product_reviews',
    );
    lazyPort<SettingNoticeRegistryPort>(ctx, 'settingNoticeRegistry').register(
      createRequestSenderNotice({
        listChannels: () => ctx.cradle<ProductReviewsCradle>().productReviewsPorts.salesChannels.listAll(),
        requestsSwitchedOn: (channelId) => ctx.cradle<ProductReviewsCradle>().productReviewsScope.requestsSwitchedOn(channelId),
        consentSenderStated: (channelId) => ctx.cradle<ProductReviewsCradle>().productReviewsPorts.communicationConsents.offeredOn(channelId),
        canBeAgreedTo: (salesChannelId, language) =>
          ctx
            .cradle<ProductReviewsCradle>()
            .productReviewsPorts.communicationConsents.canBeAgreedTo(PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, { salesChannelId, language }),
      }),
    );
  });
  ctx.di.register({
    productReviewsRequestScheduler: ctx
      .asFunction(({ commandBus, productReviewsPorts, productReviewsScope }: ProductReviewsCradle) =>
        createReviewRequestScheduler({
          triggerStatus: () => productReviewsPorts.settings.get(PRODUCT_REVIEWS_SETTING_CODES.REQUEST_TRIGGER_STATUS, null, z.string()),
          delayDays: () => productReviewsPorts.settings.get(PRODUCT_REVIEWS_SETTING_CODES.REQUEST_DELAY_DAYS, null, z.number()),
          requestsOffered: (channelId) => productReviewsScope.requestsOffered(channelId),
          orders: () => productReviewsPorts.orders,
          consents: () => productReviewsPorts.communicationConsents,
          commandBus,
        }),
      )
      .singleton(),
    productReviewsRequestService: ctx
      .asFunction(
        ({ emFactory, commandBus, productReviewsPorts, productReviewsScope }: ProductReviewsCradle) =>
          new ReviewRequestService({
            emFactory,
            commandBus,
            isPresent: () => effectiveState.isPresent('product_reviews'),
            requestsOffered: (channelId) => productReviewsScope.requestsOffered(channelId),
            channels: () => productReviewsPorts.salesChannels,
            storefrontAddress: (channelId) =>
              storefrontAddressFor((id) => productReviewsPorts.settings.get('sales_channels.storefront_url', id, z.string()), channelId),
            consents: () => productReviewsPorts.communicationConsents,
            orders: () => productReviewsPorts.orders,
            customerAccounts: () => productReviewsPorts.customerAccounts,
            availability: () => productReviewsPorts.productAvailability,
            urlKeys: () => productReviewsPorts.productUrlKeys,
            returnsPresent: () => effectiveState.isPresent('returns'),
            returns: () => productReviewsPorts.returns,
            emailSender: () => ctx.cradle<ProductReviewsCradle>().transactionalEmailSenderAccessor(),
            emailState: () => productReviewsPorts.emailState,
            log: ctx.log,
          }),
      )
      .singleton(),
    productReviewsRequestsDeps: ctx
      .asFunction(
        ({ productReviewsRequestService }: ProductReviewsCradle): ProductReviewRequestsJobDeps => ({
          isPresent: () => effectiveState.isPresent('product_reviews'),
          hasWork: (now) => productReviewsRequestService.hasWork(now),
          sweep: (now) => productReviewsRequestService.sweep(now),
          log: ctx.log,
        }),
      )
      .singleton(),
  });
  // A producer: it writes the row, and the worker below sends the e-mail.
  ctx.subscribe(ORDER_STATUS_CHANGED_EVENT, async (payload) => {
    await ctx.cradle<ProductReviewsCradle>().productReviewsRequestScheduler.onOrderStatusChanged(payload);
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<ProductReviewsCradle>();
    await registerRequestConsentRoutes(app, {
      consents: () => ctx.cradle<ProductReviewsCradle>().productReviewsPorts.communicationConsents,
      orders: () => ctx.cradle<ProductReviewsCradle>().productReviewsPorts.orders,
      requestsOffered: (channelId) => ctx.cradle<ProductReviewsCradle>().productReviewsScope.requestsOffered(channelId),
      requireCustomer: (request) => ctx.cradle<ProductReviewsCradle>().requireCustomer(request),
    });
    await startProductReviewRequests({
      deps: cradle.productReviewsRequestsDeps,
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });
  // --- end of Review requests ----------------------------------------------------------------------

  // --- Import and export (FR-050 – FR-055) ----------------------------------------------------------
  // The import/export centre's screen, routes and permission gates call it; this module has none.
  ctx.di.register({
    productReviewsImportService: ctx
      .asFunction(
        ({ emFactory, commandBus, productReviewsPorts, productReviewsRatingSummaryService, productReviewsRevalidation }: ProductReviewsCradle) =>
          new ReviewImportService({
            emFactory,
            commandBus,
            products: () => productReviewsPorts.products,
            channels: () => productReviewsPorts.salesChannels,
            summaries: productReviewsRatingSummaryService,
            revalidation: productReviewsRevalidation,
            translate: (key, language, params) => messages.translate('product_reviews', key, language, params),
          }),
      )
      .singleton(),
  });
  ctx.di.providePort(
    'productReviewImportPort',
    ctx.asFunction(({ productReviewsImportService }: ProductReviewsCradle): ProductReviewImportPort => productReviewsImportService).singleton(),
  );
  // --- end of Import and export --------------------------------------------------------------------

  // --- Erasure (FR-070) ----------------------------------------------------------------------------
  // Erased within the step that anonymised the account. A failure is the bus's to log and never fails
  // that step; `ctx.subscribe` stops the subscriber with the module. The erasure pass catches both.
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as CustomerAccountAnonymizedEventV1;
    await ctx.cradle<ProductReviewsCradle>().productReviewsErasureService.eraseForAccount(customerAccountId);
  });
  // --- end of Erasure ------------------------------------------------------------------------------

  // --- Maintenance (research R-10, R-15, R-30) -----------------------------------------------------
  ctx.di.register({
    productReviewsMaintenanceDeps: ctx
      .asFunction(
        ({
          productReviewsRatingSummaryService,
          productReviewsRetentionService,
          productReviewsStorefrontRevalidator,
          productReviewsRevalidation,
          productReviewsScope,
          productReviewsPorts,
          productReviewsReverification,
          redis,
        }: ProductReviewsCradle): ProductReviewsMaintenanceJobDeps => {
          const fingerprint = new SettingsFingerprintPass({
            store: () => redis,
            current: async () => {
              const channels = await productReviewsPorts.salesChannels.listAll();
              const settings = await Promise.all(channels.map(async (channel) => [channel.id, await productReviewsScope.channelSettings(channel.id)] as const));
              return Object.fromEntries(settings);
            },
            revalidation: productReviewsRevalidation,
          });
          return {
            isPresent: () => effectiveState.isPresent('product_reviews'),
            erasure: erasurePass,
            drift: {
              scopeReason: PRODUCT_REVIEWS_DRIFT_SCOPE_REASON,
              hasWork: () => productReviewsRatingSummaryService.hasWork(),
              run: async () => {
                const repaired = await productReviewsRatingSummaryService.repairDrift();
                if (repaired.length === 0) return;
                // A corrected count is a changed public answer.
                await productReviewsStorefrontRevalidator.revalidate([
                  ...repaired.map(PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.product),
                  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS.summaries,
                ]);
              },
            },
            retention: {
              scopeReason: PRODUCT_REVIEWS_RETENTION_SCOPE_REASON,
              hasWork: (now) => productReviewsRetentionService.hasWork(now),
              run: (now) => productReviewsRetentionService.run(now),
            },
            reverification: {
              scopeReason: PRODUCT_REVIEWS_REVERIFY_SCOPE_REASON,
              hasWork: (now) => productReviewsReverification.hasWork(now),
              run: (now) => productReviewsReverification.recheck(now),
              onOrderEvent: (request) => productReviewsReverification.onOrderEvent(request),
            },
            settingsFingerprint: {
              scopeReason: PRODUCT_REVIEWS_SETTINGS_FINGERPRINT_SCOPE_REASON,
              hasWork: (now) => fingerprint.hasWork(now),
              run: (now) => fingerprint.run(now),
            },
            log: ctx.log,
          };
        },
      )
      .singleton(),
  });

  // Where `app.log` exists. The consumer is built only where the host says this process runs workers,
  // and attached through `ctx.worker`, which stops it with the module and leaves its job waiting.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<ProductReviewsCradle>();
    cradle.productReviewsStorefrontRevalidator.setLogger(app.log);
    app.addHook('onClose', () => cradle.productReviewsReverifyProducer.close());
    await startProductReviewsMaintenance({
      deps: cradle.productReviewsMaintenanceDeps,
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });
  // --- end of Maintenance --------------------------------------------------------------------------
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one array and no named class
 * export (D-168). The platform reads this array when the package is installed.
 *
 * The reviews, the reports, the review requests and the author writes are `@CustomerScoped`; the rating summaries are
 * `@GlobalEntity` counts (research R-3).
 */
export const entities = [
  ProductReview,
  ProductReviewReport,
  ProductReviewRequest,
  ProductReviewRatingSummary,
  ProductReviewAuthorWrite,
];
