import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ASSET_CHANGED_EVENT,
  configuredStorefrontAddress,
  type AssetChangedEvent,
} from '@endora-commerce/contracts';
import type {
  AdminI18nTranslatePort,
  AdminUserReadPort,
  AssetReadPort,
  AssetsLibraryPort,
  ObjectStoragePort,
  StoredObjectErasurePort,
  PermissionReadPort,
  ReportingTimeZonePort,
  SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import {
  effectiveState,
  lazyPort,
  resolvePublicApiBaseUrl,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type {
  RequireAdminFactory,
  SalesChannelResolutionPort,
  SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { assetsLibraryModule } from './plugin.js';
import { reportingTimeZoneOf } from './services/reporting-time-zone.js';
import { AssetReadService } from './services/asset-read-port.js';
import { ObjectStorageAdapter } from './services/storage/object-storage-port.js';
import { StoredObjectErasure } from './services/storage/stored-object-erasure.js';
import { AssetFolder } from './entities/asset-folder.entity.js';
import { Asset } from './entities/asset.entity.js';
import { AssetObjectCleanup } from './entities/asset-object-cleanup.entity.js';
import { AssetAccessDay } from './entities/asset-access-day.entity.js';
import { AssetQrCode } from './entities/asset-qr-code.entity.js';
import { AssetPermalinkRelease } from './entities/asset-permalink-release.entity.js';
import { startAssetRetentionSweep } from './workers/retention-sweep-worker.js';
import { createRetentionDaysValidator } from './services/storage/retention-days-validator.js';
import type { Redis } from 'ioredis';
import { runBootStorageCheck } from './services/storage/boot-storage-check.js';

/**
 * `assets_library` — the module whose permission gate defaulted to open
 * (feature 072, wave 1, T092).
 *
 * The conversion is otherwise unremarkable: one construction site per root, one
 * plugin, a registry three other modules register their reference resolvers
 * into. What is worth stopping on is the option shape it had:
 *
 *     // Permission gate factory. When omitted, a permissive no-op is used.
 *     requireAdmin?: RequireAdminFactory;
 *
 * Both roots do pass one, so nothing was open in production. But a **security
 * gate that defaults to permissive** is the class of latent defect this wave has
 * now removed three times over — `addresses`' unvalidated writes,
 * `customer_accounts`' MFA-less auth service, `orders`' unarmed address service.
 * An optional argument whose omission is silent, whose default is the unsafe
 * direction, and which no test notices because the safe path is the one
 * exercised. Resolving `requireAdmin` from the container removes the option
 * entirely: there is no omission left to be silent about.
 *
 * **One registration holds the whole module result**, plugin and handle
 * together. Registering them separately would mean two `assetsLibraryModule`
 * calls per composition — the routes serving one `AssetsLibraryService` and one
 * `AssetReferenceRegistry` while `catalog`, `cms` and `megamenu` registered
 * their resolvers into a different pair. That is exactly the multi-instance
 * defect this wave keeps removing, and it is easy to write by accident here,
 * because the factory returns two things that look independent.
 */

/** The address of a channel's shop, owned by `sales_channels` and read through the kernel. */
const STOREFRONT_URL_SETTING = 'sales_channels.storefront_url';

type AssetsLibraryResult = ReturnType<typeof assetsLibraryModule>;

export interface AssetsLibraryCradle {
  readonly emFactory: () => EntityManager;
  /** Runs every asset and folder write as a Command, which records its audit entry (issue #2474). */
  readonly commandBus: CommandBus;
  /** The host's in-process bus — where a committed asset write is announced (issue #363). */
  readonly eventBus: EventBus<Record<string, EventBase>>;
  readonly requireAdmin: RequireAdminFactory;
  readonly assetsLibrary: AssetsLibraryResult;
  /** Whether this process consumes queues (a `BACKEND_ROLE=worker` process does). */
  readonly processRunsWorkers: boolean;
  /** The connection module queues are built on, when the composition offers one. */
  readonly moduleQueueRedis: Redis | undefined;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    assetsLibrary: ctx
      .asFunction(({ emFactory, commandBus }: AssetsLibraryCradle) =>
        assetsLibraryModule({
          emFactory,
          // Issue #333 — every `assets.*` setting through the platform's read,
          // platform-wide, so the value an operator saves in Admin Settings is
          // the value used. Resolved per call: `settingsReadPort` is kernel-owned
          // and needs no manifest edge.
          settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          // D-223 — this module resolves the deployment's public API origin
          // itself, the idiom `payu`, `tpay` and `inpost` already use for their
          // callback origins, and every URL it produces is built on it when the
          // storage adapter's own configured base is blank. It is read here,
          // inside the factory, so the value is the one this composition boots
          // with; the platform has already refused a production boot that has
          // no origin at all (issue #218), so there is no new failure mode.
          publicApiBaseUrl: resolvePublicApiBaseUrl(),
          // Resolved per check, not captured. Awilix's strict mode refuses a
          // singleton holding the transient `requireAdmin` port, and it is
          // right to: a captured guard keeps admitting requests after `auth`
          // goes away. This indirection is what the gate being non-optional
          // buys — there is one guard, and it is always the live one.
          requireAdmin: deferRequireAdmin(() => ctx.cradle<AssetsLibraryCradle>().requireAdmin),
          commandBus,
          logError: (message, context) => ctx.log.error(context, message),
          // Who replaced an asset's previous version (feature 156, research
          // R-14). Resolved per call, so a later `admin_users` composition is
          // seen; the manifest declares the edge.
          adminUserReadPort: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          // Issue #363 — announce, do not call. Whoever caches an answer that
          // embeds an asset (`cms`) subscribes and drops its own; this module
          // does not learn who they are. Dispatched in a bus scope and awaited,
          // so the write answers once every subscriber has dropped its entries
          // and the next request reads the new asset. The bus is read per write.
          announceAssetsChanged: async (assetIds) => {
            const bus = ctx.cradle<AssetsLibraryCradle>().eventBus;
            const payload: EventBase & AssetChangedEvent = {
              eventId: randomUUID(),
              occurredAt: new Date().toISOString(),
              assetIds,
            };
            await bus.run(async () => {
              bus.emit(ASSET_CHANGED_EVENT, payload);
            });
          },
          log: ctx.log,
          // Which assets a reader may see (`specs/166-asset-reference-visibility/`
          // research R-3, R-4): presence is read per evaluation, so an owner
          // switched off and on again is answered without a restart, and the
          // permission read is `admin_roles`' port, resolved per call — the
          // manifest declares the edge, and `admin_roles` cannot be switched off.
          isModulePresent: (moduleId) => effectiveState.isPresent(moduleId),
          permissions: () => lazyPort<PermissionReadPort>(ctx, 'permissionService'),
          // The domains a QR code can be printed with (`specs/225-asset-qr-codes/`). Both reads are
          // kernel-owned; `sales_channels` declares this module, so nothing here may need it.
          channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          shopAddress: async (channelId) => {
            const read = await lazyPort<SettingsReadPort>(ctx, 'settingsReadPort').getMany([STOREFRONT_URL_SETTING], channelId);
            const setting = read.get(STOREFRONT_URL_SETTING);
            return configuredStorefrontAddress({
              setting: setting?.ok === true && typeof setting.value === 'string' ? setting.value : null,
              env: process.env['STOREFRONT_BASE_URL'],
            });
          },
          reportingTimeZone: reportingTimeZoneOf({
            present: () => effectiveState.isPresent('analytics'),
            port: lazyPort<ReportingTimeZonePort>(ctx, 'reportingTimeZonePort'),
          }),
          logWarn: ctx.log,
          // Issue #2730 — words a reference in the reader's language, from its owner's bundle.
          translate: lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService'),
        }),
      )
      .singleton(),
  });

  /**
   * The contribution seam, deliberately **ungated** (feature 072, D-39).
   *
   * `catalog`, `cms`, `blog` and `megamenu` push their reference scanners in
   * from `ctx.onBoot`, and boot hooks run regardless of effective state. As a
   * `providePort` this was a transient gate, so switching `assets_library` off
   * made all four hooks throw `MODULE_DISABLED` during composition and the
   * backend stopped starting. A descriptor is inert; `assetsLibraryPort`, which
   * reads and writes assets, is the port and does fail closed. (That sentence
   * named `assetsLibraryService` until T118c, which is the container name the
   * roots contributed rather than a port — it was never gated, and it is gone.)
   *
   * Whether an entry is honoured while its contributor is absent is answered at
   * enumeration — see `services/reference-registry.ts`.
   *
   * `AssetReferenceRegistryPort` is published over this name all the same, which
   * is not a reason to convert it back (issue #192): a published shape and a
   * gated registration are different questions, and only the first is what F4
   * packages.
   */
  ctx.di.register({
    assetReferenceRegistry: ctx
      .asFunction(({ assetsLibrary }: AssetsLibraryCradle) => assetsLibrary.handle.referenceRegistry)
      .singleton(),
  });

  /**
   * Feature 171 (US6, research R9) — an administrator's author avatar is a use of the
   * asset. `admin_users` cannot contribute the descriptor itself: this module depends
   * on it, so the edge would be a cycle. The descriptor is registered here and reads
   * through the port `admin_users` publishes; `admin_users` is non-deactivatable, and a
   * deleted administrator holds no avatar.
   */
  ctx.onBoot(() => {
    ctx.cradle<AssetsLibraryCradle>().assetsLibrary.handle.referenceRegistry.register({
      ownerModuleId: 'admin_users',
      async findReferences(assetIds: string[]) {
        if (assetIds.length === 0) return [];
        const admins = await lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort').findByAvatarAssetIds(assetIds);
        return admins.map((admin) => {
          const name = `${admin.firstName} ${admin.lastName}`.trim() || admin.email;
          return {
            assetId: admin.avatarAssetId!,
            kind: 'admin_user_avatar',
            entityId: admin.id,
            label: `Administrator "${name}"`,
            message: { key: 'assetReferences.administrator', params: { name } },
          };
        });
      },
    });
  });

  /**
   * Issue #332 — `assets.soft_delete_retention_days` is held to 1–3650 whole
   * days at every write path, through `settings`' validator registry. A
   * **contribution** hook and unprobed, in the `admin_search` / `cms` shape:
   * the registry itself skips a validator whose contributor is absent.
   */
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createRetentionDaysValidator(),
    );
  });

  /**
   * Issue #2619 — whether the local assets directory can be written, checked
   * once per process start (API and worker). A work hook, so it asks first
   * whether this module is present. It only ever logs: a deployment that
   * cannot store new files still serves the rest, and a throwing boot hook
   * would stop the process.
   */
  ctx.onBoot(async () => {
    if (!effectiveState.isPresent('assets_library')) return;
    await runBootStorageCheck({
      getActive: () => ctx.cradle<AssetsLibraryCradle>().assetsLibrary.handle.adapters.getActive(),
      log: ctx.log,
    });
  });

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // `assetReadPort` replaces the five `em.findOne(Asset, …)` calls `catalog`
  // and `orders` make to validate an id an admin supplied before attaching it.
  //
  // `assetsLibraryPort` is the narrow face of the library service that
  // `pim_ergonode` uses during an import — upload, read, patch the alternate
  // text, soft-delete what an item stopped pointing at. Since T118c it is also
  // what `cms` resolves to turn an embedded asset id into the detail a
  // storefront response carries. Since issue #694 it also replaces a file in
  // place, for a module keeping an asset in step with an external source —
  // the service's own `replace`, under the same gate as the other four.
  //
  // **Phase C has retired the root's entry** (`specs/110-instance-repository/`
  // T118c). This note used to read *"the existing `assetsLibraryService` name is
  // still contributed by a composition root; the root's entry stays until Phase
  // C retires it, and the two resolve the same instance"*. Both roots
  // contributed that name and, by the time it was drained, **no module resolved
  // it**: `pim_ergonode` moved to this port at feature 075's cut and the second,
  // ungated hold on the same service stayed behind. So the drain cost nothing
  // and bought the one thing the duplicate could not have — there is now exactly
  // one way in, and it is gated.
  //
  // What is still a composition's, and why it is not an omission. This note
  // read *"five reaches … `resolveUrl` (three of them, two of those also
  // folding in the host's public API base URL)"* against a tree holding
  // **eight** reaches, **four** of them `resolveUrl` and **three** of those
  // absolutizing. The count is not written down again (D-100):
  // `grep -n 'assetsLibrary\.' backend/src/composition.ts` answers it. What is
  // true of the reaches that remain is that each needs something this port does
  // not publish — `resolveUrl`, or the storage adapters' byte-streaming surface
  // (`invoices`' logo embed, `product_feeds`' artefact writer).
  //
  // **What no reach does any more is absolutize** (D-223). The three that did
  // did it three ways — `absolutizePublicUrl` reading `BACKEND_PUBLIC_URL`
  // first at two of them, `configuredPublicApiBaseUrl` plus a hand-written join
  // reading `PUBLIC_API_BASE_URL` first at the third — while the fourth
  // `resolveUrl` reach did not absolutize at all, so one asset had three
  // answers depending on which consumer asked, and the two composition roots
  // disagreed at two of the sites. This module resolves the origin itself now
  // and every URL it returns is absolute.
  //
  // **`objectStoragePort` is the byte-store answer** (T118c), and it is a
  // sibling of `assetsLibraryPort` rather than four more methods on it: what
  // `product_feeds` borrows is *which bucket this deployment writes to, with
  // which credentials*, and it creates no `Asset` row. `invoices`' logo embed
  // asks the identical question through a composition root and drains onto the
  // same port. The published shape's own doc block carries its retiring
  // condition — this is really an object store, and it lives here because the
  // configuration does.
  //
  // **And the URL answer is `assetReadPort.resolvePublicUrls`, in batch.** This
  // note read *"a consumer that wants a URL for an asset id takes
  // `AssetsLibraryPort.getAsset`, which already carries one"*, and that is the
  // right answer for `cms` resolving a handful of embeds on one page. Measured
  // for a consumer that asks about hundreds at a time, it is not: `getAsset`
  // builds the full detail, and the detail carries the deletion-protection
  // `references` list, which is one query per registered reference descriptor —
  // roughly ten queries per asset against a feed hydration batch of 500
  // products. The batched read is one query and a string build per row, and it
  // is the *rule* that moves with it rather than only the loop: only this
  // module can tell a stable URL from a signed one, so the filter belongs here
  // and the absence is the return type (composition checklist item 7).
  // ---------------------------------------------------------------------------

  ctx.di.providePort<AssetReadPort>(
    'assetReadPort',
    ctx
      .asFunction(
        ({ emFactory, assetsLibrary }: AssetsLibraryCradle) =>
          // The registry is read per call, never captured: it is rebuilt when
          // the active-backend setting changes, and a URL built by yesterday's
          // adapter points at a bucket this deployment no longer writes to.
          new AssetReadService(
            emFactory,
            () => assetsLibrary.handle.adapters,
            () => assetsLibrary.handle.visibility,
            () => assetsLibrary.handle.loadRetentionDays(),
          ),
      )
      .singleton(),
  );

  ctx.di.providePort<AssetsLibraryPort>(
    'assetsLibraryPort',
    ctx
      .asFunction(({ assetsLibrary }: AssetsLibraryCradle) => assetsLibrary.handle.service)
      .singleton(),
  );

  ctx.di.providePort<ObjectStoragePort>(
    'objectStoragePort',
    ctx
      .asFunction(
        ({ assetsLibrary }: AssetsLibraryCradle) =>
          new ObjectStorageAdapter(assetsLibrary.handle.adapters),
      )
      .singleton(),
  );

  // Issue #3915 — what an erasure pass of another module gets of the store, marked in `erasurePorts.grants`.
  ctx.di.providePort<StoredObjectErasurePort>(
    'storedObjectErasurePort',
    ctx
      .asFunction(
        ({ assetsLibrary }: AssetsLibraryCradle) =>
          new StoredObjectErasure(new ObjectStorageAdapter(assetsLibrary.handle.adapters)),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<AssetsLibraryCradle>();
    await cradle.assetsLibrary.plugin(app);

    // The clock of the retention sweep (specs/156-asset-stable-url/): a Job
    // Scheduler and its consumer. Until this call nothing ran the hard-delete
    // worker at all — see `workers/retention-sweep-worker.ts`. `ctx.worker`
    // stops the consumer with the module. Built only where the host says this
    // process consumes queues and offers a connection; the shared test server
    // says neither, and drives `sweep()` directly.
    await startAssetRetentionSweep({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      sweeper: cradle.assetsLibrary.handle.sweeper,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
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
 */
export const entities = [
  AssetFolder,
  Asset,
  AssetPermalinkRelease,
  AssetObjectCleanup,
  AssetQrCode,
  AssetAccessDay,
];
