import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  GOOGLE_ANALYTICS_SETTING_CODES,
  type CmsBlockSeedPort,
  type SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type {
  AuditPort,
  ModuleContext,
  RequireAdminFactory,
  SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';
import { StorefrontRevalidator, outboundDestinationSettingValidator } from '@endora-commerce/platform/http';
import { GaConfigService } from './services/ga-config.service.js';
import {
  GaCustomEventsService,
  type GaChannelPort,
  type GaAuditContext,
} from './services/custom-events.service.js';
import {
  createGaDeliveryQueue,
  createGaDeliveryWorker,
  type GaDeliveryJobData,
} from './services/ss-delivery-queue.js';
import { startGaDeliverySweep } from './services/ss-delivery-sweep.js';
import { makeEnqueuer, makeProcessor } from './services/ss-delivery.service.js';
import { Ga4MpClient } from './services/ga4-mp-client.js';
import { ensureCookieConsentBlock } from './services/cookie-consent-block-seeder.js';
import { GaCustomEvent } from './entities/ga-custom-event.entity.js';
import { registerGoogleAnalyticsAdminRoutes } from './routes.admin.js';
import { registerGoogleAnalyticsStorefrontRoutes } from './routes.storefront.js';

/**
 * `google_analytics` — the last of the four ad modules, and the only one with
 * something to say about *where* a seed belongs (feature 072, wave 2, T102).
 *
 * The off-state leak is the same one `meta_ads`, `linkedin_ads` and
 * `google_tag_manager` carried: routes gated by `defineModuleRoutes`, but the
 * `settings.value_changed` subscription arriving from a root as a bare
 * `eventBus.on`, so a switched-off module kept POSTing to the storefront.
 * `ctx.subscribe` is `subscribeForModule`; the worker moves to `ctx.worker`,
 * which is `defineModuleWorker`. That closes the fourth and last of them.
 *
 * **The CMS block seed stays in `ctx.routes`, not `ctx.onBoot`.** It is the one
 * decision here that is not mechanical. `ensureCookieConsentBlock` seeds a
 * predefined CMS block, so it needs `cms`' tables to exist and it needs sales
 * channels. `ctx.onBoot` would run it earlier, which buys nothing it needs and
 * costs the ordering guarantee it currently has for free by running at plugin
 * attach. `_i18n` taught this lesson the expensive way in wave 1: a seed moved
 * to `onBoot` that silently found nothing.
 *
 * **What changed under it is who writes** (feature 075 / D-87). The seeder used
 * to insert into `cms_blocks` and `cms_block_sales_channels` itself and was
 * wrapped in a `try/catch` that downgraded any failure to a warning, so that a
 * platform composed without the CMS module could still boot. It asks `cms`
 * through `cmsBlockSeedPort` now and decides that module's presence before it
 * calls, so the absence is an answer this body logs rather than an exception a
 * `catch` has to be trusted to tell apart from a real one.
 *
 * `channels` is `salesChannelCodeIdPort` — the code⇄id lookup, which belongs to
 * `sales_channels` and is registered by a root until that module converts
 * (T110). `auditLog` stops being optional, as in the other three.
 */

interface GaServices {
  readonly revalidator: StorefrontRevalidator;
  readonly customEvents: GaCustomEventsService;
  readonly configService: GaConfigService;
  readonly invalidateConfig: () => void;
  readonly enqueueCollect: ReturnType<typeof makeEnqueuer> | undefined;
  /** The producer's queue, for the finished-job sweep (issue #1248); absent without Redis. */
  readonly deliveryQueue: Queue<GaDeliveryJobData> | undefined;
}

export interface GoogleAnalyticsCradle {
  readonly emFactory: () => EntityManager;
  readonly auditLogService: AuditPort;
  readonly settingsReadPort: SettingsReadPort;
  readonly requireAdmin: RequireAdminFactory;
  /** Owned by `sales_channels`; a root registers it until that module converts. */
  readonly salesChannelCodeIdPort: GaChannelPort;
  /** How this composition names the acting admin; `null` for a non-admin caller. */
  readonly adminAuditActorResolver: (request: FastifyRequest) => GaAuditContext;
  /** Absent in a composition that wants no BullMQ queue — see `google_tag_manager`. */
  readonly moduleQueueRedis: Redis | undefined;
  readonly googleAnalyticsServices: GaServices;
}

export function registerModule(ctx: ModuleContext): void {
  // The server-side address is where events are sent: a save is refused unless
  // it points at a public (or allow-listed) address.
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      outboundDestinationSettingValidator({
        contributorModuleId: 'google_analytics',
        codes: [GOOGLE_ANALYTICS_SETTING_CODES.SERVER_SIDE_ENDPOINT],
      }),
    );
  });
  ctx.di.register({
    googleAnalyticsServices: ctx
      .asFunction(
        ({
          emFactory,
          auditLogService,
          moduleQueueRedis,
        }: GoogleAnalyticsCradle): GaServices => {
          const revalidator = new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          });
          const invalidateConfig = (): void => {
            void revalidator.revalidate(['ga:config']);
          };
          const customEvents = new GaCustomEventsService(
            emFactory,
            lazyPort<GaChannelPort>(ctx, 'salesChannelCodeIdPort'),
            auditLogService,
            invalidateConfig,
          );
          const configService = new GaConfigService(
            lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            (channelId) =>
            customEvents.loadForChannel(channelId),
          );
          // Producer side: the API enqueues whether or not this process also
          // runs the consumer.
          const deliveryQueue = moduleQueueRedis
            ? createGaDeliveryQueue(moduleQueueRedis)
            : undefined;
          return {
            revalidator,
            customEvents,
            configService,
            invalidateConfig,
            deliveryQueue,
            enqueueCollect: deliveryQueue
              ? makeEnqueuer(deliveryQueue, (salesChannelId) =>
                  configService.isServerSideOn(salesChannelId),
                )
              : undefined,
          };
        },
      )
      .singleton(),
  });

  // Admin config edits propagate immediately rather than after the TTL — while
  // the module is on.
  ctx.subscribe('settings.value_changed', (payload) => {
    const settingCode = (payload as { settingCode?: unknown }).settingCode;
    if (typeof settingCode !== 'string' || !settingCode.startsWith('google_analytics.')) return;
    ctx.cradle<GoogleAnalyticsCradle>().googleAnalyticsServices.invalidateConfig();
  });

  ctx.routes(async (app) => {
    const {
      googleAnalyticsServices,
      settingsReadPort,
      requireAdmin,
      adminAuditActorResolver,
      moduleQueueRedis,
    } = ctx.cradle<GoogleAnalyticsCradle>();
    googleAnalyticsServices.revalidator.setLogger(app.log);

    // Seed the predefined cookie-consent CMS block (idempotent; runs once
    // channels exist). `cms` owns the write since feature 075 — the seeder asks
    // it through `cmsBlockSeedPort` and answers `cms-absent` rather than
    // throwing when the CMS is not there, so this no longer needs a `catch` to
    // keep a CMS-less platform booting. `lazyPort` built here resolves nothing:
    // it defers to the method call, which the seeder makes only after it has
    // decided presence.
    const seeded = await ensureCookieConsentBlock(
      lazyPort<CmsBlockSeedPort>(ctx, 'cmsBlockSeedPort'),
    );
    if (seeded === 'cms-absent') {
      app.log.info('[google_analytics] cookie-consent CMS block seed skipped — cms is not present');
    }

    // Queue consumer (Principle X): a separable worker entrypoint, gated on
    // role. `ctx.worker` wraps it in `defineModuleWorker`.
    if (process.env['BACKEND_ROLE'] !== 'api' && moduleQueueRedis) {
      ctx.worker(
        createGaDeliveryWorker(
          moduleQueueRedis,
          makeProcessor({ settings: settingsReadPort, client: new Ga4MpClient() }),
        ),
        { logger: app.log },
      );
    }

    // Issue #1248 — the hourly sweep of finished delivery jobs, which carry
    // the visitor's data, attached and gated exactly as the delivery consumer:
    // through `ctx.worker`, so no tick runs while this module is off, and only
    // where this process runs the consumer.
    if (process.env['BACKEND_ROLE'] !== 'api' && moduleQueueRedis && googleAnalyticsServices.deliveryQueue) {
      await startGaDeliverySweep({
        redis: moduleQueueRedis,
        deliveryQueue: googleAnalyticsServices.deliveryQueue,
        log: ctx.log,
        attach: (worker) => ctx.worker(worker, { logger: app.log }),
        onClose: (close) => {
          app.addHook('onClose', close);
        },
      });
    }

    await registerGoogleAnalyticsStorefrontRoutes(app, {
      configService: googleAnalyticsServices.configService,
      ...(googleAnalyticsServices.enqueueCollect
        ? { enqueueCollect: googleAnalyticsServices.enqueueCollect }
        : {}),
    });
    await registerGoogleAnalyticsAdminRoutes(app, {
      customEvents: googleAnalyticsServices.customEvents,
      requireAdmin,
      resolveAuditContext: adminAuditActorResolver,
    });
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 *
 * One class, and the absent named export matters here for a reason this module
 * makes concrete: `ga_custom_events` carries a foreign key into `sales_channels`
 * (D-169), and a foreign key needs the **table**, never the owner's entity
 * class. There is nothing another module can legitimately do with `GaCustomEvent`
 * — D-32 forbids an ORM relation into it, and every cross-module read of this
 * module's data goes through the storefront config shape. With a named export,
 * `import type { GaCustomEvent } from '@endora-commerce/mod-google-analytics/backend'`
 * would compile in any consumer's tree and only a check whose population is this
 * repository could object.
 */
export const entities = [GaCustomEvent];
