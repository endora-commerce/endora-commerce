import type { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CustomerAccountAnonymizedEventV1,
  type CustomerAccountReadPort,
  type OrderReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import { effectiveState, lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
import { PRODUCT_REVIEW_ERASE_PERSONAL_DATA_ACTION } from './commands/review-erasure.command.js';
import { ProductReview } from './entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from './entities/product-review-author-write.entity.js';
import { ProductReviewRatingSummary } from './entities/product-review-rating-summary.entity.js';
import { ProductReviewReport } from './entities/product-review-report.entity.js';
import { ReviewOrganizationMergeParticipant, type ReviewMergeParticipantDeps } from './merge/organization-merge-participant.js';
import { RatingSummaryService } from './services/rating-summary.service.js';
import { ReviewErasureService } from './services/review-erasure.service.js';
import { ReviewRetentionService } from './services/review-retention.service.js';
import {
  PRODUCT_REVIEWS_DRIFT_SCOPE_REASON,
  PRODUCT_REVIEWS_ERASURE_SCOPE_REASON,
  PRODUCT_REVIEWS_RETENTION_SCOPE_REASON,
  startProductReviewsMaintenance,
  type ProductReviewsMaintenanceJobDeps,
} from './workers/product-reviews-maintenance.js';

/**
 * `product_reviews` — composed by the kernel container (`specs/215-product-reviews/` plan).
 *
 * **One file, deliberately**: `check:port-dependencies` reads a module's registrations from the file
 * that exports `registerModule` and from no other, so every registration, route, subscriber and
 * worker of this module is written here, one delimited section per area.
 */

/** The foreign ports, resolved per call and never captured. Every owner is non-deactivatable. */
interface ProductReviewsPorts {
  readonly customerAccounts: CustomerAccountReadPort;
  readonly products: CatalogProductReadPort;
  readonly productAvailability: CatalogProductAvailabilityPort;
  readonly orders: OrderReadPort;
}

/** What this module reads from the container: the platform's services and its own. */
interface ProductReviewsCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly productReviewsPorts: ProductReviewsPorts;
  readonly productReviewsStorefrontRevalidator: StorefrontRevalidator;
  readonly productReviewsRatingSummaryService: RatingSummaryService;
  readonly productReviewsErasureService: ReviewErasureService;
  readonly productReviewsRetentionService: ReviewRetentionService;
  readonly productReviewsMaintenanceDeps: ProductReviewsMaintenanceJobDeps;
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
          customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          products: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          productAvailability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
          orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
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
    productReviewsRatingSummaryService: ctx
      .asFunction(({ emFactory }: ProductReviewsCradle) => new RatingSummaryService(emFactory))
      .singleton(),
    productReviewsErasureService: ctx
      .asFunction(
        ({ emFactory, commandBus, productReviewsPorts, productReviewsStorefrontRevalidator }: ProductReviewsCradle) =>
          new ReviewErasureService({
            emFactory,
            commandBus,
            customerAccounts: productReviewsPorts.customerAccounts,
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

  // --- Erasure (FR-070) ----------------------------------------------------------------------------
  // Erased within the step that anonymised the account. A failure is the bus's to log and never fails
  // that step; `ctx.subscribe` stops the subscriber with the module. The maintenance run catches both.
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
          productReviewsErasureService,
          productReviewsRatingSummaryService,
          productReviewsRetentionService,
          productReviewsStorefrontRevalidator,
        }: ProductReviewsCradle): ProductReviewsMaintenanceJobDeps => ({
          isPresent: () => effectiveState.isPresent('product_reviews'),
          erasure: {
            scopeReason: PRODUCT_REVIEWS_ERASURE_SCOPE_REASON,
            hasWork: () => productReviewsErasureService.hasWork(),
            run: () => productReviewsErasureService.reconcile(),
          },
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
          log: ctx.log,
        }),
      )
      .singleton(),
  });

  // Where `app.log` exists. The consumer is built only where the host says this process runs workers,
  // and attached through `ctx.worker`, which stops it with the module and leaves its job waiting.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<ProductReviewsCradle>();
    cradle.productReviewsStorefrontRevalidator.setLogger(app.log);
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
 * The reviews, the reports and the author writes are `@CustomerScoped`; the rating summaries are
 * `@GlobalEntity` counts (research R-3).
 */
export const entities = [ProductReview, ProductReviewReport, ProductReviewRatingSummary, ProductReviewAuthorWrite];
