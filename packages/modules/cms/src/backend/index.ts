import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { ChannelMemberEntityType, PermissionReadPort, SeoSitemapSourceRegistry, UrlAddressSourceRegistryPort } from '@endora-commerce/contracts';
import {
  ASSET_CHANGED_EVENT,
  CMS_CONTENT_CHANGED_EVENT,
  cmsColorPaletteSchema,
  type AssetChangedEvent,
  type AssetReferenceRegistryPort,
  type AssetReadPort,
  type CmsBlockSeedPort,
  type CmsColorPalette,
  type CmsContentChange,
  type DictionaryReferenceRegistryPort,
  type ModuleManifest,
} from '@endora-commerce/contracts';
import { CMS_PAGE_BUILDER_SETTING_CODES, CMS_SETTING_CODES } from '../manifest.js';
import type {
  AdminI18nTranslatePort,
  CmsBlockReadPort,
  CmsPageReadPort,
  CredentialsPort,
  EmailMailerPort,
  SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type { FetchLike } from '@endora-commerce/llm-client';
import { resolveTranslationConfig } from './services/translation/capability.js';
import { createMaxSourceCharactersValidator } from './services/translation/max-source-characters-validator.js';
import { createDefaultShareImageValidator } from './services/default-share-image-validator.js';
import { ContactFormService } from './services/contact-form/contact-form.service.js';
import { createContactFormRecipientsValidator } from './services/contact-form/recipients-validator.js';
import { registerCmsContactFormRoute } from './routes.storefront.js';
import { CmsBlockReadService } from './services/cms-block-read-port.js';
import { CmsBlockSeedService } from './services/cms-block-seed-port.js';
import { storefrontTagsFor } from './services/cms-content-invalidator.js';
import { CmsPageReadService } from './services/cms-page-read-port.js';
import {
  lazyPort,
  type ModuleContext,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import { CmsReservedSegmentRegistry } from './services/reserved-segment-registry.js';
import { effectiveState } from '@endora-commerce/platform/kernel';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory, SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';
import { channelLanguagePrefixes } from './services/channel-language-prefixes.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import { randomUUID } from 'crypto';
import { cmsModule } from './plugin.js';
import type { CmsAssetResolver } from './services/storefront-resolver.js';
import { createAssetEmbedResolver } from './services/asset-embed-resolver.js';
import { registerCmsAssetReferences } from './services/asset-references.js';
import { createCmsSitemapChanges } from './services/cms-sitemap-changes.js';
import { createCmsSitemapSource, type CmsSitemapSource } from './services/cms-sitemap-source.js';
import { createCmsPageAddressSource } from './services/url-address-source.js';
import { registerCmsLanguageReferences } from './services/cms-language-reference.js';
import { CmsBlock } from './entities/cms-block.entity.js';
import { CmsBrandTokens } from './entities/cms-brand-tokens.entity.js';
import { CmsFooterPages } from './entities/cms-footer-pages.entity.js';
import { CmsHookBlockAttachment } from './entities/cms-hook-block-attachment.entity.js';
import { CmsHook } from './entities/cms-hook.entity.js';
import { CmsPage } from './entities/cms-page.entity.js';
import { CmsTemplate } from './entities/cms-template.entity.js';

/**
 * `cms` — the endpoint that only worked in production (feature 072, wave 1,
 * T093).
 *
 * The module exposed four late-bound setters — page-builder breakpoints, the
 * colour-palette reader, the colour-palette writer, the asset resolver — and
 * `composition.ts` called all four after constructing it. `test-server.ts`
 * called **none** of them. So `PUT /api/v1/admin/cms/page-builder/color-palette`,
 * whose handler is
 *
 *     const writer = deps.getColorPaletteWriter?.();
 *     if (!writer) throw new Error('Color palette writer is not configured.');
 *
 * answered 500 under every test run since it shipped, and nothing noticed
 * because nothing called it. The two read resolvers were worse than that,
 * because they do not throw: breakpoints fell back to the env defaults and the
 * palette to `[]`, so the harness saw a plausible answer rather than a wrong
 * one.
 *
 * **The setters are gone rather than moved.** The three settings-backed ones
 * read `settingsReadPort` / `settingsAdminService` / `settingsChannelResolver`,
 * all of which are registrations any composition has, and the setting codes are
 * this module's own — so there was never a reason for a root to own that
 * wiring. Resolving them here means there is no setter left for a composition
 * to forget. `test/contract/cms/page-builder-color-palette.contract.test.ts`
 * covers the endpoint that could not previously be covered.
 *
 * **The channel the settings are read from changes, deliberately.** The root
 * read `process.env['ORGANIZATIONS_SETTINGS_CHANNEL_ID'] ?? 'default'` directly
 * for these three, while four other sites had already been consolidated onto
 * `settingsChannelResolver` — the system-default sales channel, falling back to
 * that same env value. Constitution XII says channel-scoped reads go through
 * the sanctioned accessor rather than a hand-rolled one, and the raw env read
 * is exactly the hand-rolled form. The palette is the exception: it is written
 * with `setValueForAllChannels`, so it is read platform-wide (issue #3849).
 *
 * **The asset resolver stayed a contribution, and no longer does**
 * (`specs/110-instance-repository/` T118c). The reasoning written here was that
 * it reaches into `assets_library`'s service and which modules a deployment
 * ships is a root's business — true of the *decision* and not of the *wiring*.
 * `assets_library` publishes `assetsLibraryPort`, so the reach is a declared
 * edge this module can hold itself, and holding it removes the thing the
 * argument never accounted for: the root's closure was a raw hold on another
 * module's service, and only **one** of the two roots ever contributed it. The
 * registration is still read through the cradle *per call*, so a deployment
 * that decorates the name is honoured wherever it does so.
 *
 * `requireAdmin` becomes required. It was optional here and the routes
 * defaulted it to `?? (async () => {})` — a permission gate whose absent form
 * is open. Both roots passed one, so nothing was open; this is the seventh time
 * in this wave that shape has been removed rather than the seventh outage.
 *
 * `cacheOptions` was an option no caller ever passed. It does not reappear.
 */

type CmsResult = ReturnType<typeof cmsModule>;

export interface CmsCradle {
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
  /**
   * The host's Command Bus — the audited path every Page, Block, Template and
   * Hook write runs on (Constitution XIII).
   */
  readonly commandBus: CommandBus;
  /** The host's in-process bus — where a committed content change is published. */
  readonly eventBus: EventBus;
  /** Posts cache tags at the storefront's revalidate endpoint; see its registration. */
  readonly cmsStorefrontRevalidator: StorefrontRevalidator;
  /** Spec 217 — this module's pages in every channel's sitemap. */
  readonly cmsSitemapSource: CmsSitemapSource;
  readonly redis: Redis;
  readonly requireAdmin: RequireAdminFactory;
  readonly settingsReadPort: {
    /**
     * `channelId` is `null` for a platform-wide read — `SettingsReadPort`'s own
     * spelling (D-41), which the reserved-segments resolver below uses because
     * the deployment's route table is not a per-channel fact.
     */
    get<T>(code: string, channelId: string | null, schema: z.ZodType<T>): Promise<T>;
  };
  readonly settingsAdminService: {
    setValueForAllChannels(
      code: string,
      value: unknown,
      expectedVersion: string | null,
      actor: unknown,
    ): Promise<unknown>;
  };
  readonly settingsChannelResolver: () => Promise<string>;
  /**
   * How an embedded asset id becomes the detail a storefront response carries.
   * This module's own registration over `assetsLibraryPort` since T118c — see
   * the note on the registration itself.
   */
  readonly cmsAssetResolver: CmsAssetResolver;
  /**
   * Owned by `assets_library`: the registry that refuses to delete an asset a
   * page, block or template embeds. Typed by the contract shape rather than by
   * the owner's class (feature 075, Phase C) — this module contributes a
   * descriptor and never touches anything else the class has.
   */
  readonly assetReferenceRegistry: AssetReferenceRegistryPort;
  /**
   * Core manifests + this deployment's overlay modules (feature 057), from
   * which the Page Builder registry takes every block and category declaration
   * (feature 096, T209).
   *
   * Typed by what this module reads rather than by `_lifecycle`'s
   * `RegisteredManifestEntry`, in the idiom `admin_roles` established for the
   * permission catalogue: the entries a root contributes carry a `filePath` and
   * the install hooks too, and none of that is this module's business.
   */
  readonly resolvedModuleRegistry: ReadonlyArray<{ manifest: ModuleManifest }>;
  readonly cms: CmsResult;
  readonly cmsReferenceRegistry: CmsResult['handle']['referenceRegistry'];
  /** Feature 171 — first segments other modules serve, per channel. */
  readonly cmsReservedSegmentRegistry: CmsReservedSegmentRegistry;
  /**
   * Feature 151 — the `fetch` the Page Builder translation calls its model
   * provider with. `undefined` (the platform's `fetch`) everywhere but a test
   * root, which contributes a fake so no contract or integration test reaches a
   * real provider (research R19, the `promptActionsLlmFetch` pattern).
   */
  readonly cmsTranslationLlmFetch: FetchLike | undefined;
  /** Feature 169 — the contact form's submission, behind `POST /api/v1/storefront/cms/contact-form`. */
  readonly cmsContactFormService: ContactFormService;
}

const breakpointSchema = z.number().int().positive();

/** `cms.default_share_image_asset_id` — an asset id, or `''` while unset. */
const shareImageSettingSchema = z.string();

/**
 * The reserved-segments Setting as it comes off the store.
 *
 * Deliberately loose — `unknown[]`, not `string[]`. The value is free-form
 * JSON an operator edits, `settingsReadPort.get` **throws**
 * `SettingValueShapeMismatch` on a schema failure, and a stray non-string entry
 * in the list would then take every CMS page save down rather than reserving
 * one fewer segment. `normalizeReservedSegments` is where an entry is judged,
 * one entry at a time, in the module that reads it.
 */
const reservedSegmentsSchema = z.array(z.unknown());

/** `cms.contact_form_recipients` — the write validator keeps it a list of addresses. */
const contactFormRecipientsSchema = z.array(z.string());

/** The translation settings are judged by `resolveTranslationConfig`, value by value. */
const anySettingSchema = z.unknown();

/** Which page a channel shows at `/`: a setting `settings` declares, naming one of this module's pages. */
const HOMEPAGE_CMS_PAGE_SETTING_CODE = 'homepage_cms_page_slug';

export function registerModule(ctx: ModuleContext): void {
  /**
   * Feature 120 (FR-015) — the sales-channel membership bridge this module owns.
   *
   * The platform used to hold a map **total** over
   * `ChannelMemberEntityTypeSchema`, naming this module's bridge table from
   * inside the kernel. That is D-52/D-53's prohibition expressed in a contract
   * instead of an import, and it meant a membership call for 'cms-page' on an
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
    const { salesChannelBridgeRegistry } = ctx.cradle<CmsCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  ctx.di.register({
    /**
     * `specs/110-instance-repository/` T118c — this module's own registration
     * over `assets_library`' published port, drained out of a composition root
     * (`specs/075-cross-module-decoupling-sweep/` Phase C).
     *
     * It was a contribution point defaulted to `undefined`, and `composition.ts`
     * built the closure below out of `assetsLibrary.handle.service`. Two things
     * that cost: the reach was a root's raw hold on another module's service
     * rather than a declared edge, and **`test-server.ts` contributed nothing**,
     * so every CMS storefront response under test resolved its asset embeds to
     * `{}` — one seam on from the four late-bound setters this barrel's own
     * header calls "the endpoint that only worked in production", and quieter,
     * because an empty asset map is a plausible answer rather than a wrong one.
     *
     * The port is resolved per call through the `lazyPort` proxy, never captured
     * (composition checklist item 3), and the edge is `assets_library` in this
     * module's manifest `dependencies` — already there for the reference
     * registry below, and now load-bearing for a second reason.
     *
     * The mapping itself is `services/asset-embed-resolver.ts`, a function of the
     * port rather than of the context, so it is unit-tested over a stub with no
     * container composed.
     */
    cmsAssetResolver: ctx
      .asFunction((): CmsAssetResolver =>
        createAssetEmbedResolver(lazyPort<AssetReadPort>(ctx, 'assetReadPort')),
      )
      .singleton(),

    /**
     * The storefront keeps every CMS read in its Data Cache for 60 s, tagged
     * with the names in `CMS_STOREFRONT_CACHE_TAGS`. This is what tells it a
     * write made some of them stale, so a saved page is the next request's
     * page rather than the next minute's. A no-op unless STOREFRONT_BASE_URL
     * and REVALIDATE_SECRET are configured, and best-effort when they are: an
     * unreachable storefront is logged and never fails the save.
     *
     * Registered here, like `catalog`'s, because the subscription that drives
     * it belongs in this file (issue #107).
     */
    cmsStorefrontRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),

    cmsTranslationLlmFetch: ctx.asFunction((): FetchLike | undefined => undefined).singleton(),

    /**
     * Feature 169 (research R-6, R-8) — the contact form. The mailer and the translator are
     * `email`'s and `_i18n`'s registrations, both in this module's `dependencies` and both
     * non-deactivatable, reached through `lazyPort` proxies that resolve per call. The
     * recipients are read per request for the request's channel (Principle XII); the manifest
     * declares `[]`, so an unset value answers without an error.
     */
    cmsContactFormService: ctx
      .asFunction(
        () =>
          new ContactFormService({
            mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            translator: lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService'),
            readRecipients: (salesChannelId) =>
              ctx
                .cradle<CmsCradle>()
                .settingsReadPort.get(
                  CMS_SETTING_CODES.CONTACT_FORM_RECIPIENTS,
                  salesChannelId,
                  contactFormRecipientsSchema,
                ),
          }),
      )
      .singleton(),

    cms: ctx
      .asFunction(({ emFactory, commandBus, redis, resolvedModuleRegistry }: CmsCradle) => {
        const result = cmsModule({
          emFactory,
          commandBus,
          redis,
          // Issue #544 — resolved per call: a save that newly stores an asset id
          // asks whether the caller may see it in the library.
          assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
          // Published on the bus rather than answered here, because this module
          // is not the only one caching CMS content: `megamenu` inlines a
          // block's tree into a menu payload and can learn that the block moved
          // from nowhere else. The bus is read per change, never captured.
          //
          // R19C (T271): dispatched in a bus scope, so the write awaits its
          // handlers — the storefront revalidation below among them — and the
          // request after a save or a publish reads the new content.
          publishContentChange: async (change) => {
            const bus = ctx.cradle<CmsCradle>().eventBus;
            await bus.run(async () => {
              bus.emit(CMS_CONTENT_CHANGED_EVENT, {
                eventId: randomUUID(),
                occurredAt: new Date().toISOString(),
                ...change,
              });
            });
          },
          // Feature 096, T209/T210. The declarations are fixed at composition;
          // presence is read per `describe()` call, so an operator switching a
          // block owner off changes the next response with no restart and no
          // re-composition (`contracts/block-definition.md` §4.1).
          manifests: [...resolvedModuleRegistry],
          isModulePresent: (moduleId) => effectiveState.isPresent(moduleId),
          // Resolved per check rather than captured: Awilix's strict mode
          // refuses a singleton holding the transient `requireAdmin` port, and
          // a captured guard would keep admitting requests after `auth` goes.
          requireAdmin: deferRequireAdmin(() => ctx.cradle<CmsCradle>().requireAdmin),
          // Issue #1809 — the seeded hooks' names in the reader's language,
          // from this module's bundle. Resolved per call, so the gate stays live.
          hookText: (key, language) =>
            lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('cms', key, language),
          // Feature 163 — a committed brand-token write drops the storefront's
          // `cms:brand` entries. Read per call, like the bus above.
          revalidateStorefront: (tags) => ctx.cradle<CmsCradle>().cmsStorefrontRevalidator.revalidate(tags),
          // Feature 151 (research R11). Everything is read per request: the
          // three settings through the store (platform-wide, D-41's `null`),
          // presence of `credentials` before its port is touched, and the port
          // itself through its gate — never captured — so an operator's change
          // applies to the next click.
          translationConfig: () => {
            const { settingsReadPort, cmsTranslationLlmFetch } = ctx.cradle<CmsCradle>();
            return resolveTranslationConfig({
              readSetting: async (code) => {
                try {
                  return await settingsReadPort.get(code, null, anySettingSchema);
                } catch (err) {
                  // Unset is the normal state on a fresh platform and reads as
                  // the default; a settings store the platform refuses to serve
                  // is not that, and goes through.
                  rethrowIfModuleDisabled(err);
                  return undefined;
                }
              },
              isCredentialsPresent: () => effectiveState.isPresent('credentials'),
              resolveCredential: (code) => lazyPort<CredentialsPort>(ctx, 'credentialsService').resolve(code),
              fetchImpl: cmsTranslationLlmFetch,
            });
          },
        });

        // Wired here, once, instead of by each composition root. Every closure
        // reads the cradle at call time, so none of them depends on where in a
        // root's ordering the settings store or the asset library appears.
        result.handle.setPageBuilderBreakpointsResolver(async () => {
          const { settingsReadPort, settingsChannelResolver } = ctx.cradle<CmsCradle>();
          try {
            const channelId = await settingsChannelResolver();
            const [tabletMin, desktopMin] = await Promise.all([
              settingsReadPort.get(
                CMS_PAGE_BUILDER_SETTING_CODES.BREAKPOINT_TABLET_MIN,
                channelId,
                breakpointSchema,
              ),
              settingsReadPort.get(
                CMS_PAGE_BUILDER_SETTING_CODES.BREAKPOINT_DESKTOP_MIN,
                channelId,
                breakpointSchema,
              ),
            ]);
            return { tabletMin, desktopMin };
          } catch (err) {
            // Unset settings are the normal state on a fresh platform; the
            // registry's env-derived defaults are the answer, not an error.
            // A settings store the platform is refusing to serve is not that:
            // the builder would render the defaults as though they were the
            // operator's breakpoints, and a save would then write over them.
            rethrowIfModuleDisabled(err);
            return result.handle.pageBuilderRegistry.getBreakpoints();
          }
        });

        result.handle.setColorPaletteResolver(async (): Promise<CmsColorPalette> => {
          const { settingsReadPort } = ctx.cradle<CmsCradle>();
          try {
            // Platform-wide, as the writer below stores it (issue #3849): read through a channel,
            // that channel's own list would be offered and then saved for all of them.
            return await settingsReadPort.get(
              CMS_PAGE_BUILDER_SETTING_CODES.COLOR_PALETTE,
              null,
              cmsColorPaletteSchema,
            );
          } catch (err) {
            // Same rule as the breakpoints above: an unset palette is empty, an
            // absent settings store is not — an empty palette the builder then
            // saves is data loss dressed as a default.
            rethrowIfModuleDisabled(err);
            return [];
          }
        });

        result.handle.setColorPaletteWriter(async (entries, expectedVersion, actor) => {
          const { settingsAdminService } = ctx.cradle<CmsCradle>();
          await settingsAdminService.setValueForAllChannels(
            CMS_PAGE_BUILDER_SETTING_CODES.COLOR_PALETTE,
            entries,
            expectedVersion,
            actor,
          );
          return entries;
        });

        /**
         * Feature 105, FR-032 — the deployment's reserved first path segments.
         *
         * Read **platform-wide** (`null`), which is what D-41 gives that tier a
         * spelling for: the value is a fact about this deployment's storefront
         * route table, not about one channel's content, and a page is published
         * to *n* channels while its first segment can only collide once.
         *
         * A failing read **propagates**, unlike the two resolvers above, and
         * the difference is the direction each one fails in. An unset palette is
         * legitimately empty and rendering `[]` costs nothing; an unreadable
         * reserved set rendered as `[]` would let through exactly the save this
         * refusal exists to stop, which is a fail-open. The unset case is not
         * that state anyway: the manifest declares `defaultValue: []`, so the
         * store answers the empty list without an error.
         */
        // Feature 167 (FR-040) — every channel's language prefixes and split aliases,
        // asked per save through the kernel's channel port, so a language added to a
        // channel reserves its prefix at once.
        // Feature 171 — segments another module serves in the page's channels.
        result.handle.setClaimedSegmentsResolver((salesChannelIds) =>
          ctx.cradle<CmsCradle>().cmsReservedSegmentRegistry.claimedIn(salesChannelIds),
        );
        result.handle.setLanguagePrefixesResolver(async () =>
          channelLanguagePrefixes(
            await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').listAll(),
          ),
        );
        result.handle.setReservedSlugSegmentsResolver(async () => {
          const { settingsReadPort } = ctx.cradle<CmsCradle>();
          return settingsReadPort.get(
            CMS_SETTING_CODES.RESERVED_SLUG_SEGMENTS,
            null,
            reservedSegmentsSchema,
          );
        });

        // Installed once but *reading* the registration per call, so a
        // deployment that decorates the name is honoured without this module
        // caring where in a composition that happens. The `undefined` branch
        // that used to stand here went with the contribution point (T118c):
        // there is no composition in which the name is unset any more.
        result.handle.setAssetResolver(async (assetIds) =>
          ctx.cradle<CmsCradle>().cmsAssetResolver(assetIds),
        );

        /**
         * Feature 163 (FR-033) — the default sharing image, read for the
         * **request's** channel the storefront route resolved (Constitution
         * XII), so a channel may carry its own. The manifest declares `''`, so
         * an unset value answers without an error; a settings store the
         * platform refuses to serve is not that and goes through, while any
         * other failure costs the page its image rather than the page.
         */
        result.handle.setDefaultShareImageResolver(async (salesChannelId) => {
          const { settingsReadPort } = ctx.cradle<CmsCradle>();
          try {
            const assetId = await settingsReadPort.get(
              CMS_SETTING_CODES.DEFAULT_SHARE_IMAGE_ASSET_ID,
              salesChannelId,
              shareImageSettingSchema,
            );
            return assetId.trim().length > 0 ? assetId.trim() : null;
          } catch (err) {
            rethrowIfModuleDisabled(err);
            return null;
          }
        });

        return result;
      })
      .singleton(),
  });

  /**
   * The contribution seam, deliberately **ungated** (feature 072, D-39).
   *
   * `megamenu` pushes its scanner in from `ctx.onBoot`, and boot hooks run
   * regardless of effective state. As a `providePort` this was a transient gate,
   * so an operator switching `cms` off on `/platform/modules` made `megamenu`'s
   * hook throw `MODULE_DISABLED` during composition and the backend stopped
   * starting — the exact inversion Constitution XVII forbids, since off is meant
   * to be reversible and the screen that reverses it needs the API up.
   *
   * A scanner is inert until a delete asks it something; every behavioural seam
   * this module publishes is still a port.
   */
  ctx.di.register({
    cmsReferenceRegistry: ctx
      .asFunction(({ cms }: CmsCradle) => cms.handle.referenceRegistry)
      .singleton(),
    /**
     * Feature 171 (research R5) — first segments other modules serve on the
     * storefront, per channel (the blog's prefixes). An ungated contribution
     * registry like the one above: a module pushes a contributor from a boot
     * hook, and a switched-off contributor claims nothing.
     */
    cmsReservedSegmentRegistry: ctx.asFunction(() => new CmsReservedSegmentRegistry()).singleton(),
  });

  /**
   * Feature 075, Phase P — the page read model.
   *
   * `seo` reads pages twice: to resolve one page's meta tags, and to enumerate
   * the published ones for the sitemap. It reaches the `CmsPage` entity for
   * both today. The record drops `body` and `content` — a sitemap has no use
   * for a rendered tree, and shipping it would make every sitemap build carry
   * the whole CMS through memory.
   *
   * A port, unlike `cmsReferenceRegistry` above: a scanner is inert until a
   * delete asks it something, and a read is not.
   */
  ctx.di.providePort<CmsPageReadPort>(
    'cmsPageReadPort',
    ctx.asFunction(({ emFactory }: CmsCradle) => new CmsPageReadService(emFactory)).singleton(),
  );

  /**
   * `specs/110-instance-repository/` T118c — the block read model.
   *
   * `megamenu` asks two questions about a block and read `cms_blocks` in raw SQL
   * from a composition root for both: whether one exists, for the admin-side
   * target validator, and what it renders as in a language, for the storefront
   * resolver that inlines it into a menu payload. Two methods and not one wide
   * read — a validator that took the localized record would fetch a content tree
   * per menu item to test a row for existence.
   *
   * A port and not an ungated registration, on `cmsPageReadPort`'s reasoning one
   * declaration up: a scanner is inert until a delete asks it something, and a
   * read is not. An operator who has switched the CMS off has switched off the
   * thing that owns the block, and a menu that quietly dropped the embed would
   * report the content as gone rather than as unavailable.
   */
  ctx.di.providePort<CmsBlockReadPort>(
    'cmsBlockReadPort',
    ctx.asFunction(({ emFactory }: CmsCradle) => new CmsBlockReadService(emFactory)).singleton(),
  );

  /**
   * Feature 075 / D-87 — the predefined-block seeding seam.
   *
   * `newsletter` and `google_analytics` each ship a block whose *text* is
   * theirs and whose *storage* is this module's, and both used to write these
   * two tables in raw SQL. A port rather than an ungated contribution seam,
   * because a seed is a write into this module's schema: an operator who has
   * switched the CMS off has switched off the thing that owns those rows, and
   * the gate is what says so. The callers decide presence in front of it — the
   * seed runs at route registration, where a gate's "no" would stop the next
   * start rather than one request — which is the shape the port's own doc block
   * in `packages/contracts` states.
   */
  ctx.di.providePort<CmsBlockSeedPort>(
    'cmsBlockSeedPort',
    ctx.asFunction(({ emFactory }: CmsCradle) => new CmsBlockSeedService(emFactory)).singleton(),
  );

  /**
   * Feature 151 (T073) — the size-limit setting's write rule, pushed into
   * `settings`' validator registry so the generic Settings screen and API refuse
   * a value outside 1 000–200 000. A **contribution** hook and unprobed, in the
   * `admin_search` / `seo` shape: the registry itself skips a validator whose
   * contributor is absent.
   */
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createMaxSourceCharactersValidator(),
    );
    // Feature 169 (T097) — the contact form's recipients are 0–10 addresses, in the same
    // unprobed contribution hook.
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createContactFormRecipientsValidator(),
    );
    // Issue #544 — a newly set default sharing image the administrator may not
    // see in the asset library is refused as a missing one.
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createDefaultShareImageValidator(lazyPort<AssetReadPort>(ctx, 'assetReadPort')),
    );
  });

  ctx.onBoot(async () => {
    // Presence is decided here — first, and outside anything that could catch it
    // (issue #146, D-68). The reconcile writes rows, and a switched-off module
    // writing at every boot is "behaves as if never installed" failing. A boot
    // hook has no caller to answer, so the question is asked rather than thrown:
    // `runBootHooks` re-throws as `ModuleCompositionError` and `index.ts` turns
    // that into `process.exit(1)`, so an operator's flip would have taken the
    // next start down.
    if (!effectiveState.isPresent('cms')) return;
    // Idempotent seeded-Hook reconciliation. Unlike `_i18n`'s, this one reads
    // nothing but its own tables, so it is safe in a boot hook wherever the
    // pass places it.
    await ctx.cradle<CmsCradle>().cms.handle.reconcile();
  });

  /**
   * R12 — the edge that blocks deleting an asset embedded in a page, a block or
   * a template (T143a). Both roots used to push this descriptor into
   * `assets_library`' registry: the scan belongs to whoever owns the columns it
   * reads, and a root's registration survives this module being switched off,
   * which is the Constitution XVII hole the cluster closes.
   *
   * A second hook, and deliberately **unprobed** (D-68). It used to share the
   * reconcile's hook, so probing that one would have stopped the scanner too —
   * and a deactivated page still embeds its assets. The Library asks this
   * registry before every soft-delete; with the scanner gone an operator could
   * delete an asset the switched-off CMS still references, and the loss would
   * only surface as a broken page at reactivation. The registry's enumeration
   * policy says the same thing from the other side: contributions here are
   * `honoured` while their owner is absent, because a scanner is integrity
   * rather than a surface.
   */
  ctx.onBoot(() => {
    const { assetReferenceRegistry, emFactory } = ctx.cradle<CmsCradle>();
    registerCmsAssetReferences(assetReferenceRegistry, emFactory);
  });

  /**
   * `specs/213-url-redirects/` T042 — the `cms_page` address source for `url_redirects`' entity
   * targets. A **contribution** hook: it pushes an inert source into the ungated registry and
   * does nothing else, so it carries no presence probe; the registry enumerates only sources whose
   * contributor is present, so with this module off a CMS page target is unknown, never missing.
   */
  ctx.onBoot(() => {
    lazyPort<UrlAddressSourceRegistryPort>(ctx, 'urlAddressSourceRegistry').register(
      createCmsPageAddressSource({
        emFactory: () => ctx.cradle<CmsCradle>().emFactory(),
        channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
        permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
      }),
      'cms',
    );
  });

  ctx.di.register({
    cmsSitemapSource: ctx
      .asFunction(({ emFactory }: CmsCradle) =>
        createCmsSitemapSource({
          emFactory,
          settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          homePageSetting: HOMEPAGE_CMS_PAGE_SETTING_CODE,
        }),
      )
      .singleton(),
  });

  /**
   * `specs/217-sitemap-index/` — the `cms` source of every channel's sitemap. A **contribution**
   * hook, like the one above: it pushes an inert source and carries no presence probe.
   */
  ctx.onBoot(() => {
    lazyPort<SeoSitemapSourceRegistry>(ctx, 'seoSitemapSourceRegistry').register(ctx.cradle<CmsCradle>().cmsSitemapSource);
  });

  /** `specs/217-sitemap-index/` (research R-4) — what changes those pages, reported by their owner. */
  const sitemapChanges = createCmsSitemapChanges({
    source: () => ctx.cradle<CmsCradle>().cmsSitemapSource,
    homePageSetting: HOMEPAGE_CMS_PAGE_SETTING_CODE,
  });
  ctx.subscribe(CMS_CONTENT_CHANGED_EVENT, sitemapChanges.contentChanged);
  ctx.subscribe('settings.value_changed', sitemapChanges.settingChanged);
  ctx.subscribe('sales_channels.membership_changed', sitemapChanges.membershipChanged);

  /**
   * A committed content change reaches the storefront's Data Cache.
   *
   * By the time the event is dispatched the write has committed and this
   * module's Redis entries are gone (`CmsContentInvalidator` orders it), so the
   * refetch this provokes reads the new content. `ctx.subscribe` stops it with
   * the module — a switched-off `cms` has no write route to publish from, and
   * no storefront surface left to refresh.
   *
   * Handed back to the bus (R19C, T271): the write dispatches the change in a
   * bus scope and awaits it, so a save or a publish answers once the storefront
   * has dropped the tags and the next storefront request reads the new
   * content — before, the first request after a publish could still be served
   * the previous render. The revalidator never throws and gives up on a slow
   * storefront after its timeout, so an absent storefront delays a save by at
   * most that and never fails it.
   */
  ctx.subscribe(CMS_CONTENT_CHANGED_EVENT, (payload) => {
    const change = payload as EventBase & CmsContentChange;
    return ctx.cradle<CmsCradle>().cmsStorefrontRevalidator.revalidate(storefrontTagsFor(change));
  });

  /**
   * Issue #363 — an asset was written that a cached page, block or hook may
   * embed. Every resolved answer carries its assets' URLs, and since feature 156
   * each URL carries `?v=<contentVersion>`, cached as immutable: a page left in
   * the cache after a replace kept serving the previous marker for up to five
   * minutes, and a browser or CDN holding the old response kept the old image.
   *
   * An event and not a call, so this module holds nothing of `assets_library`
   * for it: an absent or switched-off library announces nothing and nothing
   * here waits for it. `ctx.subscribe` stops the handler with this module — a
   * switched-off `cms` serves no page to refresh. The library dispatches the
   * event in a bus scope and awaits it, so the asset write answers once both
   * caches are dropped.
   */
  ctx.subscribe(ASSET_CHANGED_EVENT, (payload) => {
    const event = payload as EventBase & AssetChangedEvent;
    return ctx.cradle<CmsCradle>().cms.handle.assetsChanged(event.assetIds);
  });

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CmsCradle>();
    // The route registrar is where `app.log` exists, so the revalidator picks
    // it up here; until then a failed revalidation has nowhere to be logged.
    cradle.cmsStorefrontRevalidator.setLogger(app.log);
    await cradle.cms.plugin(app);
    // Feature 169 — the contact form's public endpoint, gated with the rest of this module's
    // routes (`cms` off → 503 `MODULE_DISABLED`).
    await registerCmsContactFormRoute(app, { contactForm: () => ctx.cradle<CmsCradle>().cmsContactFormService });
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
    registerCmsLanguageReferences(
      lazyPort<DictionaryReferenceRegistryPort>(ctx, 'languageReferenceRegistry'),
      ctx.cradle<CmsCradle>().emFactory,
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
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  CmsBlock,
  CmsBrandTokens,
  CmsFooterPages,
  CmsHookBlockAttachment,
  CmsHook,
  CmsPage,
  CmsTemplate,
];

/**
 * The sales-channel membership bridge this module owns (feature 120, FR-015).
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
  { entityType: 'cms-page', table: 'sales_channel_cms_pages', entityIdColumn: 'cms_page_id' },
];
