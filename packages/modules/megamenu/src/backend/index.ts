import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  ASSET_CHANGED_EVENT,
  CMS_CONTENT_CHANGED_EVENT,
  MEGAMENU_STOREFRONT_CACHE_TAG,
  type AssetChangedEvent,
  type CmsContentChange,
} from '@endora-commerce/contracts';
import type {
  AssetReadPort,
  AssetReferenceRegistryPort,
  CatalogCategoryReadPort,
  CmsBlockReadPort,
  CmsExternalReferenceScanner,
  CmsPageReadPort,
  CustomerAccountReadPort,
  CustomerGroupReadPort,
  DictionaryValidator,
  DictionaryReferenceRegistryPort,
  OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import { MegamenuCache, type MegamenuCacheOptions } from './services/megamenu-cache.js';
import { MegamenuInvalidator } from './services/megamenu-invalidator.js';
import { MegamenuReferenceRegistry } from './services/megamenu-reference-registry.js';
import { MegamenuService } from './services/megamenu-service.js';
import { MegamenuItemService } from './services/megamenu-item-service.js';
import type { MegamenuCrossModulePorts } from './services/cross-module-ports.js';
import { StorefrontResolver } from './services/storefront-resolver.js';
import { registerMegamenuAdminRoutes } from './routes.admin.js';
import { registerMegamenuStorefrontRoutes } from './routes.storefront.js';
import { registerMegamenuAssetReferences } from './services/asset-references.js';
import { registerMegamenuCmsReferences } from './services/cms-references.js';
import { registerMegamenuLanguageReferences } from './services/megamenu-language-reference.js';
import { MegamenuBinding } from './entities/megamenu-binding.entity.js';
import { MegamenuItem } from './entities/megamenu-item.entity.js';
import { Megamenu } from './entities/megamenu.entity.js';

/** This module's own signal: the catalogue changes of a commit are collected (issue #3196). Nothing else may subscribe to it. */
const MEGAMENU_CATALOGUE_CHANGED_EVENT = 'megamenu.catalogue_changes_collected.v1';

/**
 * `megamenu` — the module reads its own cross-module targets
 * (`specs/110-instance-repository/` T118c).
 *
 * Until T118c this block said the opposite, and said it firmly: two dependency
 * bundles stayed in the composition roots because both were raw SQL against
 * `categories`, `cms_pages`, `cms_blocks` and `assets`, and moving *that* into
 * the module would have given it direct reads of three other modules' storage.
 * The reasoning was right and the conclusion had an expiry date the block wrote
 * down itself: *"it belongs to whichever of `catalog`, `cms` and
 * `assets_library` grows the existence-check port first."* All three have.
 * `catalogCategoryReadPort`, `cmsPageReadPort` and `assetReadPort` came out of
 * `specs/075-cross-module-decoupling-sweep/` Phase C, and `cmsBlockReadPort` is
 * this merge request's — the one port the drain still needed and the reason
 * T118c's row picks this target.
 *
 * So the eight closures are gone from both roots and their two interfaces with
 * them. What replaces them is `MegamenuCrossModulePorts`: five published ports,
 * resolved per call by `lazyPort`, with the four judgements that used to sit
 * inside the closures — a storefront URL's shape, which category counts as live,
 * which asset kinds a menu may embed, what an absent language means — in
 * `services/cross-module-ports.ts`, where they have a test.
 *
 * **What the roots were getting wrong, which is the argument for the drain
 * rather than a bonus.** A root's contribution is nobody's declared dependency,
 * so none of these edges appeared in a manifest: an operator switching `cms` off
 * was told nothing about the menu embeds that stop. And the two roots did not
 * agree — production dropped a deactivated or soft-deleted category from the
 * menu where the harness kept it, and production built `/c/<slug>` where the
 * harness built `/catalog/<slug>`, which the storefront serves from nowhere. No
 * test in the tree read either value, so both divergences were invisible.
 *
 * `requireAdmin` stops being optional — `routes.admin.ts` defaulted an absent
 * gate to `?? (async () => {})`, the permissive form, which both roots happened
 * to pass.
 *
 * `megamenuCacheOptions` is a contribution point that **neither** composition
 * currently overrides, and that is deliberate rather than an oversight. Unlike
 * `seo`'s sitemap options, the harness wants this module's cache *on*:
 * `test/integration/megamenu/storefront-cache.test.ts` exists to prove the
 * payload is cached and dropped on write, so a zero TTL there would make the
 * suite assert nothing. The seam stays for a deployment that wants to tune the
 * TTL; the default is the behaviour both compositions actually want.
 */

interface MegamenuServices {
  readonly menuService: MegamenuService;
  readonly itemService: MegamenuItemService;
  readonly storefrontResolver: StorefrontResolver;
  readonly cache: MegamenuCache | undefined;
  /** What the write services hold: the Redis drop, then the storefront notice. */
  readonly invalidator: MegamenuInvalidator;
  /** Feature 168 — the storefront route reads the viewer's customer group through these. */
  readonly ports: MegamenuCrossModulePorts;
}

export interface MegamenuCradle {
  readonly eventBus: EventBus;
  readonly emFactory: () => EntityManager;
  /** Every menu write runs on it (Constitution XIII, feature 168 R-7). */
  readonly commandBus: CommandBus;
  readonly redis: Redis | undefined;
  readonly requireAdmin: RequireAdminFactory;
  readonly dictionaryValidator: DictionaryValidator;
  /** Composition-specific cache tuning; `{}` in production. */
  readonly megamenuCacheOptions: MegamenuCacheOptions;
  /** Posts the menu's cache tag at the storefront's revalidate endpoint. */
  readonly megamenuStorefrontRevalidator: StorefrontRevalidator;
  /**
   * Owned by `assets_library`: the registry that refuses to delete an asset a
   * menu item points at, whether as the item's target or as its icon. Named by
   * its published contract since Phase C, not by that module's class.
   */
  readonly assetReferenceRegistry: AssetReferenceRegistryPort;
  /**
   * Owned by `cms`: the registry that refuses to delete a page or a block a
   * menu item links to. This module contributes the scanner; `cms` calls it.
   */
  readonly cmsReferenceRegistry: { register: (scanner: CmsExternalReferenceScanner) => void };
  readonly megamenuServices: MegamenuServices;
  readonly megamenuReferenceRegistry: MegamenuReferenceRegistry;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    megamenuCacheOptions: ctx.asFunction((): MegamenuCacheOptions => ({})).singleton(),

    /**
     * The storefront keeps the resolved menu in its Data Cache for 60 s under
     * `MEGAMENU_STOREFRONT_CACHE_TAG`; this is what tells it the menu moved. A
     * no-op unless STOREFRONT_BASE_URL and REVALIDATE_SECRET are configured,
     * and best-effort when they are — an unreachable storefront is logged and
     * never fails the write.
     */
    megamenuStorefrontRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),

    megamenuServices: ctx
      .asFunction(
        ({ emFactory, commandBus, redis, megamenuCacheOptions }: MegamenuCradle): MegamenuServices => {
          const cache = redis ? new MegamenuCache(redis, megamenuCacheOptions) : undefined;
          // The revalidator is read per notice rather than captured, and the
          // request is not awaited: the write has its answer already.
          const invalidator = new MegamenuInvalidator(cache, () => {
            void ctx
              .cradle<MegamenuCradle>()
              .megamenuStorefrontRevalidator.revalidate([MEGAMENU_STOREFRONT_CACHE_TAG]);
          });
          const menuService = new MegamenuService(
            emFactory,
            commandBus,
            invalidator,
            lazyPort<DictionaryValidator>(ctx, 'dictionaryValidator'),
          );
          /**
           * The five published ports this module reads outside itself
           * (`specs/110-instance-repository/` T118c). Every one is a `lazyPort`
           * proxy that resolves on the call rather than here, so nothing
           * captures a gated registration — a captured gate keeps answering
           * after its owner is switched off.
           *
           * `assets_library`'s is the read port alone: it answers the stored
           * `kind` and, through `resolveUrls`, the URL — never `getAsset`, whose
           * detail walks every page, block and menu for its "used by" list
           * (issue #685).
           */
          const ports: MegamenuCrossModulePorts = {
            categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            pages: lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
            blocks: lazyPort<CmsBlockReadPort>(ctx, 'cmsBlockReadPort'),
            assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            customerGroups: lazyPort<CustomerGroupReadPort>(ctx, 'customerGroupReadPort'),
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
          };
          return {
            menuService,
            cache,
            invalidator,
            ports,
            itemService: new MegamenuItemService(emFactory, commandBus, menuService, ports, invalidator),
            storefrontResolver: new StorefrontResolver(emFactory, ports, cache),
          };
        },
      )
      .singleton(),
  });

  /**
   * The lookup behind this module's own CMS scanner, deliberately **ungated**
   * (feature 072, D-39).
   *
   * It was a `providePort`, and the only thing that resolves it is this
   * module's own boot hook, twenty lines down — so switching `megamenu` off
   * made `megamenu` throw `MODULE_DISABLED` at its own registration and the
   * backend stopped starting. The gate protected nothing: the sole consumer is
   * the module the gate was about.
   *
   * It stays ungated rather than merely moving: what it feeds is a scanner
   * `cms` walks on delete, and `cms` honours that edge while `megamenu` is off
   * on purpose — the menu items still hold the reference. A gate here would be
   * a second, contradictory answer to a question `cms` has already answered.
   */
  ctx.di.register({
    megamenuReferenceRegistry: ctx
      .asFunction(({ emFactory }: MegamenuCradle) => new MegamenuReferenceRegistry(emFactory))
      .singleton(),
  });

  /**
   * The two reference edges this module holds against other modules' entities
   * (T143a): an asset a menu item targets or uses as an icon, and a CMS page or
   * block a menu item links to. Both refuse the upstream delete with a 409 that
   * names the menu.
   *
   * Both roots used to cross-register these, which had the failure this cluster
   * exists to remove: a root's push survives `megamenu` being switched off, so
   * an operator who had disabled the module still could not delete a page a
   * megamenu item referenced, and the 409 named a menu the platform was no
   * longer serving.
   *
   * `ctx.onBoot` rather than a registration: both registries are *read* by
   * their owners on delete, and a registration declares without resolving.
   */
  ctx.onBoot(() => {
    const { assetReferenceRegistry, cmsReferenceRegistry, megamenuReferenceRegistry, emFactory } =
      ctx.cradle<MegamenuCradle>();
    registerMegamenuAssetReferences(assetReferenceRegistry, emFactory);
    registerMegamenuCmsReferences(cmsReferenceRegistry, megamenuReferenceRegistry);
  });

  /**
   * A menu payload inlines content this module does not own: the tree of every
   * CMS block a panel embeds, and the slug of every CMS page an item links to.
   * Both are cached with the menu — in Redis here and in the storefront's Data
   * Cache — and neither cache can learn that the content moved except from its
   * owner. `cms` publishes that after its write has committed.
   *
   * Nothing records which menu holds which block, so any block or page change
   * drops every menu; there is one small entry per channel and language. A
   * template or a hook is in no menu payload and is ignored.
   *
   * `ctx.subscribe` stops this with the module, so a switched-off `megamenu`
   * posts nothing at the storefront.
   */
  ctx.subscribe(CMS_CONTENT_CHANGED_EVENT, async (payload) => {
    const change = payload as EventBase & CmsContentChange;
    if (change.kind !== 'block' && change.kind !== 'page') return;
    await ctx.cradle<MegamenuCradle>().megamenuServices.invalidator.invalidateAll();
  });

  /**
   * Issue #1089 — a menu payload also inlines assets: an `asset` item's URL and
   * label, and every item's icon URL, each URL carrying `?v=<contentVersion>`.
   * `assets_library` announces `assets_library.asset_changed.v1` after a
   * committed write that changes how an asset renders (a replace, a permalink,
   * a soft delete, an alt-text edit, …), the event `cms` follows for the same
   * reason (issue #363).
   *
   * Nothing records which menu embeds which asset, so any announced asset drops
   * every menu, as a block change does. An event and not a call: this module
   * holds nothing of `assets_library` for it, so an absent library announces
   * nothing, and `ctx.subscribe` stops the handler with this module.
   */
  ctx.subscribe(ASSET_CHANGED_EVENT, async (payload) => {
    const event = payload as EventBase & AssetChangedEvent;
    if (event.assetIds.length === 0) return;
    await ctx.cradle<MegamenuCradle>().megamenuServices.invalidator.invalidateAll();
  });

  /**
   * Feature 214 (FR-011) — a menu payload inlines the catalogue's tree: a category link's name and
   * its URL on the category's effective key at the menu's channel and language. A created or
   * deleted category, a Global key or activation change (`category.updated.v1`, which also carries
   * the upgrade announcement) and a Channel or Channel × language key change
   * (`category.url_keys.updated.v1`) each drop every menu: nothing records which menu shows which
   * category through a `category-tree`.
   *
   * Issue #2680 — and so does a category joining or leaving a channel: which categories a menu shows
   * follows the catalogue's channel rule. The event names the channel by id while the cache is
   * keyed by its code, and every channel's menus are one small entry per language, so all are
   * dropped rather than looked up.
   *
   * Issue #3196 — a bulk import announces one event per category, so the events are collected and
   * the menus dropped once per commit: the bus dispatches the signal after the commit's own events.
   * One signal per event, so that one lost to a switch-off leaves no change waiting.
   */
  let catalogueChanged = false;
  const collectCatalogueChange = (): void => {
    catalogueChanged = true;
    ctx.cradle<MegamenuCradle>().eventBus.emit(MEGAMENU_CATALOGUE_CHANGED_EVENT, { eventId: randomUUID(), occurredAt: new Date().toISOString() });
  };
  ctx.subscribe(MEGAMENU_CATALOGUE_CHANGED_EVENT, async () => {
    if (!catalogueChanged) return;
    catalogueChanged = false;
    await ctx.cradle<MegamenuCradle>().megamenuServices.invalidator.invalidateAll();
  });
  ctx.subscribe('sales_channels.membership_changed', (payload) => {
    if ((payload as { entityType?: unknown }).entityType === 'category') collectCatalogueChange();
  });
  for (const event of [
    'category.created.v1',
    'category.updated.v1',
    'category.deleted.v1',
    'category.url_keys.updated.v1',
  ] as const) {
    ctx.subscribe(event, collectCatalogueChange);
  }

  ctx.routes(async (app) => {
    const { megamenuServices, megamenuStorefrontRevalidator, requireAdmin } =
      ctx.cradle<MegamenuCradle>();
    // The route registrar is where `app.log` exists, so the revalidator picks
    // it up here; until then a failed revalidation has nowhere to be logged.
    megamenuStorefrontRevalidator.setLogger(app.log);
    await registerMegamenuAdminRoutes(app, {
      menuService: megamenuServices.menuService,
      itemService: megamenuServices.itemService,
      requireAdmin,
    });
    await registerMegamenuStorefrontRoutes(app, {
      storefrontResolver: megamenuServices.storefrontResolver,
      ports: megamenuServices.ports,
    });
  });

  /**
   * This module's rows carry a language code, so it answers "who still points at
   * this language?" about its own tables (feature 077, D-87), where the owner used
   * to count them with SQL naming this module's tables.
   *
   * A **contribution** hook: it pushes an inert descriptor into `languageReferenceRegistry`,
   * an ungated registry, and carries no presence probe (D-62/D-68). Probing
   * would be wrong in the dangerous direction — a switched-off module still owns
   * the rows, so its language must still refuse the delete, which is the
   * enumeration policy the registry states.
   */
  ctx.onBoot(() => {
    registerMegamenuLanguageReferences(
      lazyPort<DictionaryReferenceRegistryPort>(ctx, 'languageReferenceRegistry'),
      ctx.cradle<MegamenuCradle>().emFactory,
    );
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table->owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 *
 * The order is the one `db/entities-registry.generated.ts` declared before this
 * module became a package, so the registered set is the same list in the same
 * sequence.
 */
export const entities = [
  MegamenuBinding,
  MegamenuItem,
  Megamenu,
];

/**
 * **Nothing is published for a composition root any more**
 * (`specs/110-instance-repository/` T118c).
 *
 * `TargetValidatorDeps` and `StorefrontDeps` were exported here so
 * `backend/src/composition.ts` and `backend/test/helpers/test-server.ts` could
 * write objects that `satisfies` them. Both roots have stopped, both interfaces
 * are deleted rather than relocated, and this module's outward reach is
 * `MegamenuCrossModulePorts` — module-private, and a bundle of five published
 * ports with no closure in it, so there is nothing left for a root to build.
 */
