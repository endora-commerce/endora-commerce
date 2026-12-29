import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { EventBus } from '@endora-commerce/platform/events';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type {
  AssetReadPort,
  AssetsLibraryPort,
  ModuleManifest,
  SecretReencryptionCommandPort,
  SettingsAdminPort,
  SettingsManifestCollectionPort,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SettingsCacheInvalidation } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import {
  SettingsAdminService,
  type AdminAuditContext,
  type ModulePresencePort,
} from './services/settings-admin.service.js';
import { SecretReencryptionRegistry } from './services/secret-reencryption-registry.js';
import { reencryptSecrets } from './cli/reencrypt-secrets.js';
import { SettingWriteValidatorRegistry } from './services/setting-write-validators.js';
import { SettingNoticeRegistry } from './services/setting-notices.js';
import { CacheAdminService } from './services/cache-admin.service.js';
import { ShopInfoResolver } from './services/shop-info-resolver.js';
import { createSocialProfilesValidator } from './services/social-profiles-validator.js';
import { createShopLogoValidator } from './services/shop-logo-validator.js';
import { HomepageResolver } from './services/homepage-resolver.js';
import { ProductCardButtonsResolver } from './services/product-card-buttons-resolver.js';
import { SpeculationRulesResolver } from './services/speculation-rules-resolver.js';
import { SettingsManifestCollectionService } from './services/registered-settings-manifests.js';
import {
  SettingPermissionDeclarations,
  assertSettingPermissionsKnown,
} from './services/setting-permissions.js';
import { registerSettingsAdminRoutes } from './routes.admin.js';
import { registerSettingsStorefrontRoutes } from './routes.storefront.js';
import { registerSettingsCacheRoutes } from './routes.cache.js';
import { registerSettingsHomepageRoutes } from './routes.homepage.js';
import { registerSettingsProductCardButtonsRoutes } from './routes.product-card-buttons.js';
import { registerSettingsSpeculationRulesRoutes } from './routes.speculation-rules.js';

/**
 * `settings` — the admin surface, after the kernel took the reader (feature
 * 072, wave 2, T118).
 *
 * The kernel's settings reader behind `settingsReadPort`, its cache and the
 * cache invalidator are composed by a root through `composeSettingsKernel`: a
 * settings read backs behaviour in nearly
 * every module, so it must not be gated on whether an operator wants the
 * settings screens. What is left here is genuinely this module's — the admin
 * write service, the cache-clear action, the four storefront resolvers and six
 * route files.
 *
 * **The optional `requireAdmin` defaulted to a permissive no-op.** Absent, every
 * `/api/v1/admin/settings/*` route — including the write path and the
 * cache-clear action — was reachable by anyone. Both compositions passed a real
 * guard, so nothing was exposed; but of the dozen optional arguments these
 * conversions have removed, this is the only one whose absence *granted* access
 * rather than skipping a step. It is required now.
 *
 * `modulePresence` and `auditLogService` become required for the ordinary
 * reason: absent, FR-033's refusal of writes to a switched-off module's settings
 * simply does not happen, and settings changes go unrecorded. The audit writer
 * has since gone altogether: the service runs its writes as Commands on the
 * required `commandBus` (issue #2474).
 *
 * `dictionaryValidator` is deleted. It was declared "a feature 017 no-op for
 * now; reserved for future typed dictionary-code settings", passed by neither
 * composition, and read nowhere in the module.
 *
 * `secretEncryptionKey` stays optional, on the kernel half, because its absence
 * *refuses* secret writes rather than permitting them.
 */

export interface SettingsCradle {
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly adminAuditActorResolver: (req: FastifyRequest) => AdminAuditContext;
  /** The kernel reader, so the resolvers read through the same cache. */
  readonly settingsReadPort: SettingsReadPort;
  /**
   * The kernel cache the reader reads through, so the **write seam** can drop
   * it and await the drop (issue #45). Root-supplied alongside
   * `settingsReadPort` — the same object, seen from the writing side.
   */
  readonly settingsCache: SettingsCacheInvalidation;
  /** Root-supplied: `redis` for the cache-admin action's flush. */
  readonly redis: Redis;
  /** Root-supplied from `_lifecycle`, so this module keeps no edge into it. */
  readonly settingsModulePresence: ModulePresencePort;
  /** Base64 32-byte key for `secret` values; absent refuses secret writes. */
  readonly settingsSecretEncryptionKey: string | undefined;
  readonly settingsAdminService: SettingsAdminService;
  /**
   * Feature 078, D-95.2 — the contribution seam a setting's **owning** module
   * pushes a validator into. An ordinary registration rather than a port: a
   * contribution is a push made once from a boot hook, and a gate would make it
   * a pull with a failure mode.
   */
  readonly settingWriteValidatorRegistry: SettingWriteValidatorRegistry;
  readonly settingNoticeRegistry: SettingNoticeRegistry;
  /** Issue #3020 — what `settings reencrypt-secrets` covers besides the settings. */
  readonly secretReencryptionRegistry: SecretReencryptionRegistry;
  /** Issue #3721 — the same command, for the modules whose own one stands in for it. */
  readonly secretReencryptionCommand: SecretReencryptionCommandPort;
  readonly settingsCacheAdminService: CacheAdminService;
  readonly settingsShopInfoResolver: ShopInfoResolver;
  readonly settingsHomepageResolver: HomepageResolver;
  readonly settingsProductCardButtonsResolver: ProductCardButtonsResolver;
  readonly settingsSpeculationRulesResolver: SpeculationRulesResolver;
  /**
   * Core manifests plus this deployment's overlay and installed modules — a
   * root-supplied value. Read for the `readPermission` / `writePermission` each
   * setting declares and for the permission codes they may name; nothing else.
   */
  readonly resolvedModuleRegistry: ReadonlyArray<{ manifest: ModuleManifest }>;
  /** What each setting's manifest asks of the generic routes on top of `settings:*`. */
  readonly settingPermissionDeclarations: SettingPermissionDeclarations;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    secretReencryptionRegistry: ctx
      .asFunction(({ settingsModulePresence }: SettingsCradle) => new SecretReencryptionRegistry(settingsModulePresence))
      .singleton(),
    secretReencryptionCommand: ctx
      .asFunction((): SecretReencryptionCommandPort => ({ run: (context) => reencryptSecrets({ ...context, ctx }) }))
      .singleton(),
    settingWriteValidatorRegistry: ctx
      .asFunction(({ settingsModulePresence }: SettingsCradle) => {
        const registry = new SettingWriteValidatorRegistry(settingsModulePresence);
        // Feature 163 (FR-035) — this module's own rule for its own setting:
        // `shop.social_profiles` holds `https:` URLs only.
        registry.register(createSocialProfilesValidator());
        // Issue #544 — a newly set shop logo the administrator may not see in
        // the asset library is refused as a missing one.
        registry.register(createShopLogoValidator(lazyPort<AssetReadPort>(ctx, 'assetReadPort')));
        return registry;
      })
      .singleton(),

    // Issue #930 — the read-side twin of the validator registry: a module says
    // when a setting's stored value is not what is in force.
    settingNoticeRegistry: ctx
      .asFunction(
        ({ settingsModulePresence }: SettingsCradle) =>
          new SettingNoticeRegistry(settingsModulePresence, ctx.log),
      )
      .singleton(),

    settingsCacheAdminService: ctx
      .asFunction(
        ({ redis }: SettingsCradle) =>
          // The third argument is what makes the cache screen reach the
          // storefront's own copy of CMS and megamenu content. A no-op unless
          // STOREFRONT_BASE_URL and REVALIDATE_SECRET are configured.
          new CacheAdminService(redis, undefined, (tags) =>
            new StorefrontRevalidator({
              baseUrl: process.env['STOREFRONT_BASE_URL'],
              secret: process.env['REVALIDATE_SECRET'],
            }).revalidate(tags),
          ),
      )
      .singleton(),

    settingsShopInfoResolver: ctx
      .asFunction(
        () =>
          new ShopInfoResolver(
            lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            // Feature 163 (FR-035) — `shop.logo_asset_id` as the public URL
            // `Organization.logo` carries. The port is resolved per call, never
            // captured. A private asset is not a logo a crawler can fetch, and
            // an asset that is gone (`getAsset` answers 404) leaves the
            // Organization without a logo rather than failing the public read —
            // the narrow tolerance `cms`' embed resolver carries for the same
            // call. An owner's refusal is not that, and goes through.
            async (assetId) => {
              try {
                const asset = await lazyPort<AssetsLibraryPort>(ctx, 'assetsLibraryPort').getAsset(assetId);
                return asset.visibility === 'public' ? asset.url : null;
              } catch (err) {
                rethrowIfModuleDisabled(err);
                return null;
              }
            },
          ),
      )
      .singleton(),

    settingsHomepageResolver: ctx
      .asFunction(() => new HomepageResolver(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')))
      .singleton(),

    settingsProductCardButtonsResolver: ctx
      .asFunction(() => new ProductCardButtonsResolver(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')))
      .singleton(),

    settingsSpeculationRulesResolver: ctx
      .asFunction(() => new SpeculationRulesResolver(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')))
      .singleton(),

    settingPermissionDeclarations: ctx
      .asFunction(
        ({ resolvedModuleRegistry }: SettingsCradle) =>
          new SettingPermissionDeclarations(resolvedModuleRegistry),
      )
      .singleton(),
  });

  /**
   * A setting that declares a permission code the platform does not know
   * refuses the boot: the code could never be granted, so every role would lose
   * the setting on the generic Settings screen with nothing saying why. The
   * manifests are fixed at composition, so a boot is where the answer is final.
   */
  ctx.onBoot(() => {
    assertSettingPermissionsKnown(ctx.cradle<SettingsCradle>().resolvedModuleRegistry);
  });

  /**
   * Feature 080 (T040b) — how a module registry becomes the boot reconcile's
   * list of settings manifests: this module's own manifest first, so its
   * `general` group exists before anything falling back to it is inserted, and
   * each module code exactly once.
   *
   * Published because both composition roots need it and both used to import
   * this module's source for it. The registry stays the caller's argument —
   * which modules a deployment ships is a composition-root input, which is why
   * `resolvedModuleRegistry` is a platform-owned container name rather than a
   * port.
   */
  ctx.di.providePort<SettingsManifestCollectionPort>(
    'settingsManifestCollectionPort',
    ctx.asFunction(() => new SettingsManifestCollectionService()).singleton(),
  );

  // The type parameter is feature 075 Phase P's compile-time proof that this
  // service still satisfies `SettingsAdminPort` — the write surface six
  // modules reach, each hosting an admin screen over settings it owns. The
  // read side is not published here on purpose: `settingsReadPort` is a kernel
  // port, because every module reads its own settings and the kernel applies
  // the channel-scope rules.
  ctx.di.providePort<SettingsAdminPort>(
    'settingsAdminService',
    ctx
      .asFunction(
        ({
          emFactory,
          eventBus,
          commandBus,
          settingsSecretEncryptionKey,
          settingsModulePresence,
        }: SettingsCradle) =>
          new SettingsAdminService(
            emFactory,
            eventBus,
            // Read per call rather than captured: `settingsCache` is a root
            // contribution, made in the slot *after* `composeModules`, so
            // destructuring it here would resolve a name that does not exist
            // yet. A forwarder is the same shape `returnsBridge` uses.
            {
              invalidateAfterWrite: (code) =>
                ctx.cradle<SettingsCradle>().settingsCache.invalidateAfterWrite(code),
              invalidateAllAfterWrite: () =>
                ctx.cradle<SettingsCradle>().settingsCache.invalidateAllAfterWrite(),
            },
            commandBus,
            settingsSecretEncryptionKey,
            settingsModulePresence,
            // Read per call for the same reason `settingsCache` is: the
            // registry is filled from other modules' boot hooks, which run
            // after this registration is built.
            {
              register: (validator) =>
                ctx
                  .cradle<SettingsCradle>()
                  .settingWriteValidatorRegistry.register(validator),
              forCode: (code) =>
                ctx.cradle<SettingsCradle>().settingWriteValidatorRegistry.forCode(code),
            },
          ),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<SettingsCradle>();
    const requireAdmin = cradle.requireAdmin;

    await registerSettingsAdminRoutes(app, {
      // Lazily, even though the module owns this port: route *registration* runs
      // inside `buildServer` whatever the module's effective state is, so
      // destructuring the gate here would stop the next start instead of
      // stopping the routes (D-40) — and this module is deactivatable on
      // purpose, so that state is one an operator can actually produce.
      adminService: lazyPort<SettingsAdminService>(ctx, 'settingsAdminService'),
      requireAdmin,
      resolveAdminAuditContext: (req) =>
        ctx.cradle<SettingsCradle>().adminAuditActorResolver(req),
      // Read per call: the registry is filled from other modules' boot hooks.
      noticeFor: (input) => ctx.cradle<SettingsCradle>().settingNoticeRegistry.noticeFor(input),
      confirmationFor: (input) =>
        ctx.cradle<SettingsCradle>().settingNoticeRegistry.confirmationFor(input),
      permissionDeclarations: {
        forCode: (code) => ctx.cradle<SettingsCradle>().settingPermissionDeclarations.forCode(code),
      },
    });
    await registerSettingsStorefrontRoutes(app, {
      shopInfoResolver: cradle.settingsShopInfoResolver,
    });
    await registerSettingsCacheRoutes(app, {
      cacheAdminService: cradle.settingsCacheAdminService,
      requireAdmin,
    });
    await registerSettingsHomepageRoutes(app, {
      homepageResolver: cradle.settingsHomepageResolver,
    });
    await registerSettingsProductCardButtonsRoutes(app, {
      productCardButtonsResolver: cradle.settingsProductCardButtonsResolver,
    });
    await registerSettingsSpeculationRulesRoutes(app, {
      speculationRulesResolver: cradle.settingsSpeculationRulesResolver,
    });
  });
}

/**
 * This module owns **no persisted entity**, and says so with an empty array
 * rather than by omission (D-168).
 *
 * The two are not the same thing to the platform. When the package is
 * *installed*, `src/packages/package-runtime.ts` reads `exported['entities']`
 * and answers a missing export with `[]` — so "this module has no table" and
 * "somebody forgot the array" arrive at the host as the same silence, and the
 * only symptom of the second is a query against a table nobody created. The
 * declaration is what makes the first case a statement.
 *
 * The settings *store* is the kernel's (`src/kernel/settings/`), which is why
 * this module reads and writes rows it does not own the classes for.
 *
 * A first entity added here goes in this array in the same merge request, and
 * `test/unit/packages/module-package-entity-surface.test.ts` is what says so.
 */
export const entities: readonly never[] = [];
