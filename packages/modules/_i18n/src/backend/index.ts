import { dirname } from 'node:path';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import {
  LANGUAGE_CHANGED_EVENT,
  type AdminUserPreferencePort,
  type LanguageReadPort,
  type TranslationScopeChannel,
} from '@endora-commerce/contracts';
import {
  inProcessCaches,
  enterSystemScope,
  lazyPort,
  registerTranslationLanguageProvider,
  type ModuleContext,
  type SalesChannelResolutionPort,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerI18nAdminRoutes } from './routes.admin.js';
import { registerTranslationEditorRoutes } from './routes.translations.js';
import { registerTranslationCsvRoutes } from './routes.translations-csv.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import type { TranslationSurface } from '@endora-commerce/contracts';
import { registerStorefrontDeliveryRoutes } from './routes.storefront.js';
import { StorefrontCatalogue, catalogueSnapshotTable } from './services/storefront-catalogue.js';
import { storefrontRevalidationTags } from './services/storefront-delta.js';
import { TranslationCatalogue, type CatalogueOverrideRow } from './services/translation-catalogue.js';
import { TranslationOverrideCommands } from './services/translation-override-commands.js';
import { TranslationCsv } from './services/translation-csv.js';
import { KeyRenamer, type KeyRenameSource } from './services/key-renames.js';
import { I18nService } from './services/i18n-service.js';
import {
  collectOverlayOverrides,
  reconcileBundles,
  type I18nReconcileEntry,
  type I18nReconcileResult,
} from './services/bundle-reconciler.js';
import { OverrideStatusDeriver } from './services/override-status.js';
import { TranslationLanguages } from './services/translation-languages.js';
import {
  STOREFRONT_NAMESPACE,
  TRANSLATIONS_CHANGED_EVENT,
  TranslationSnapshotStore,
  type TranslationChangePublisher,
  type TranslationChangeSubscriber,
} from './services/translation-snapshot.js';
import { TranslationBundle } from './entities/translation-bundle.entity.js';
import { TranslationOverride } from './entities/translation-override.entity.js';
import { TranslationOverrideRevision } from './entities/translation-override-revision.entity.js';
import { TranslationCatalogueSnapshot } from './entities/translation-catalogue-snapshot.entity.js';

/**
 * `_i18n` — the module whose boot-time work does not run in `ctx.onBoot`
 * (feature 072, wave 1, T089).
 *
 * Seventeen conversions before this one put their boot-time work in
 * `ctx.onBoot`. This one does not, and the reason is worth stating because the
 * natural move is to make it uniform with the other seventeen.
 *
 * This module walks the lifecycle manifest registry to refresh every module's
 * `translation_bundles` rows from disk. It reaches that registry through a lazy
 * accessor, because `_lifecycle`'s orchestrator is constructed *after* it — the
 * chicken-and-egg the original `registry?: T | (() => T | undefined)` option
 * shape exists to break. The reconcile therefore runs from the `ctx.routes`
 * callback, at **plugin attach**, which is the point at which every root has
 * finished composing and the accessor is guaranteed to answer.
 *
 * D-45 made the boot phase the last thing a root does before it builds the
 * server, so `ctx.onBoot` would find the registry today too. The reconcile stays
 * where it is all the same: the two placements are not equivalent in general (a
 * root that composes without building a server runs one and not the other), and
 * the failure mode if the accessor ever answered `undefined` again is silent —
 * the reconciler's documented behaviour for an absent registry is to return
 * `{installed: 0, skipped: 0, failed: 0}`, i.e. success. Every module's
 * translation bundles would quietly stop being refreshed, with no exception and
 * no warning, and the first symptom would be screens rendering raw i18n keys
 * some time after somebody edits a JSON bundle. Moving it therefore needs
 * evidence, not tidiness. `test/unit/_i18n/reconcile-timing.test.ts` pins the
 * placement, because the harness cannot: since issue #158 `setupBackendServer`
 * does pass the resolved registry and this reconcile does run there, but a
 * composed server can only observe that it happened — never that it happened at
 * plugin attach rather than during registration or boot.
 *
 * **The third `AdminUserService` goes away.** `composition.ts` built one
 * specially for this module — `new AdminUserService(em)`, with no audit writer
 * — while `admin_users` built its own with one, and the harness a third.
 * Nothing was being lost: the only method reached from here is
 * `setPreferredLanguage`, which is explicitly marked `command-coverage-ignore`
 * as a personal UI setting rather than an audited mutation. But it is the same
 * shape this wave has now removed six times — an optional constructor argument,
 * silently omitted, defaulting the unsafe way — and resolving the service from
 * the container means there is one of it, and it is the audited one.
 *
 * `deps.orm` was in the option interface and read nowhere in the factory body.
 * It does not reappear here.
 */

/**
 * The slice of the lifecycle registry this module reads: every registered
 * module's manifest and the path it was loaded from, which is all
 * `reconcileBundles` needs to find `<module>/<bundlesDir>/<lang>.json`.
 *
 * Declared here rather than imported from `_lifecycle` (feature 075, Phase C).
 * `lifecycleManifestRegistry` is a name a **composition root** supplies —
 * which modules a deployment ships is a root's input, and `_lifecycle`'s own
 * `LoadedManifestRegistry` additionally carries a dependency graph and each
 * module's install hooks, none of which a bundle reconcile has any business
 * seeing. Stating the demand is what keeps the two apart.
 */
export interface I18nManifestRegistryView {
  readonly modules: { values(): Iterable<I18nReconcileEntry> };
}

/** Reads the lifecycle registry lazily; `undefined` until `_lifecycle` exists. */
export type LifecycleManifestRegistryAccessor = () =>
  | I18nManifestRegistryView
  | undefined;

export interface AdminI18nCradle {
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string };
  readonly lifecycleManifestRegistry: LifecycleManifestRegistryAccessor;
  readonly adminI18nService: I18nService;
  readonly adminI18nReconciler: AdminI18nReconciler;
  /** The publisher connection; a change is announced on it after a commit. */
  readonly redis: TranslationChangePublisher;
  /** The shared subscriber connection of the composition. */
  readonly redisSubscriber: TranslationChangeSubscriber;
  readonly eventBus: { emit(eventName: string, payload: never): void };
  /** The two presence axes, as both roots build them. */
  readonly modulePresenceProbe: {
    isPlatformAvailable(moduleId: string): boolean;
    isActivated(moduleId: string): boolean;
  };
  /** Spec 206 — the per-process instance snapshots and channel deltas (internal). */
  readonly translationSnapshotStore: TranslationSnapshotStore;
  /** Spec 206 — the enabled translation languages (internal). */
  readonly translationLanguages: TranslationLanguages;
  /** Spec 206 — re-derives override statuses after a bundle change (internal). */
  readonly overrideStatusDeriver: OverrideStatusDeriver;
  /** Spec 206 WP-3 — the editor's reads (internal). */
  readonly translationCatalogue: TranslationCatalogue;
  /** Spec 206 WP-7 — the editor's reads of the storefront surface (internal). */
  readonly storefrontTranslationCatalogue: TranslationCatalogue;
  /** Spec 206 WP-7 — the storefront key catalogue's pull and stored copy (internal). */
  readonly storefrontCatalogue: StorefrontCatalogue;
  /** Spec 206 WP-7 — posts the storefront's cache tags after a storefront change (internal). */
  readonly i18nStorefrontRevalidator: StorefrontRevalidator;
  /** Spec 206 WP-3 — the override Commands (internal). */
  readonly translationOverrideCommands: TranslationOverrideCommands;
  /** Spec 206 WP-9 — the CSV export and import (internal). */
  readonly translationCsv: TranslationCsv;
  /** Spec 206 WP-9 — declared key renames, applied on reconcile (internal). */
  readonly keyRenamer: KeyRenamer;
  readonly commandBus: CommandBus;
}

/** The in-process cache namespace of the translation snapshots (`inProcessCaches`). */
export const I18N_TRANSLATIONS_CACHE_NAMESPACE = 'i18n_translations';

/** The stored id of this module's bundle; its keys are served whatever presence says. */
const SELF = '_i18n';

/** The lifecycle-orchestrator-shaped hook surface (feature 019 FR-016). */
export interface AdminI18nReconciler {
  install(args: {
    moduleId: string;
    modulePath: string;
    bundlesDir: string;
  }): Promise<{ installed: string[] }>;
  remove(moduleId: string): Promise<{ removed: number }>;
  /** Re-read every module's on-disk bundles without a restart (`i18n:reload`). */
  reloadAll(): Promise<I18nReconcileResult>;
}

export function registerModule(ctx: ModuleContext): void {
  // Spec 206 — internal names. The store, the language set and the deriver
  // are how this module's service, routes and reconcile agree; nothing outside
  // resolves them.
  ctx.di.register({
    translationSnapshotStore: ctx
      .asFunction(
        ({ emFactory, redis }: AdminI18nCradle) =>
          new TranslationSnapshotStore({
            em: emFactory,
            publisher: redis,
            // FR-055 — the caches derived from translated text (the palette)
            // drop theirs on this announcement. Resolved per emit.
            emit: (event) =>
              ctx.cradle<AdminI18nCradle>().eventBus.emit(TRANSLATIONS_CHANGED_EVENT, event as never),
            // FR-062 — a module that is off keeps its overrides and does not
            // serve them; an overlay that is off loses its layer 3. Read per
            // snapshot fill; a module-state change drops the snapshots.
            isPresent: (moduleId) => {
              if (moduleId === SELF) return true;
              const probe = ctx.cradle<AdminI18nCradle>().modulePresenceProbe;
              return probe.isPlatformAvailable(moduleId) && probe.isActivated(moduleId);
            },
            isLanguageEnabled: (language) => ctx.cradle<AdminI18nCradle>().translationLanguages.isEnabled(language),
            // Another process saw `languages.changed`; this one re-reads its set.
            onLanguagesChanged: () => {
              void ctx.cradle<AdminI18nCradle>().translationLanguages.refresh();
            },
          }),
      )
      .singleton(),
    translationLanguages: ctx
      .asFunction(
        () =>
          new TranslationLanguages({
            // A gated port, resolved per call (D-70).
            languageReadPort: () => lazyPort<LanguageReadPort>(ctx, 'languageReadPort'),
            // The TTL re-read starts inside whichever request read the set;
            // it runs in a scope of its own, so it outlives that request.
            schedule: (refresh) => {
              void enterSystemScope('i18n: translation languages re-read', refresh, { entryPoint: 'interval' }).catch(
                () => undefined,
              );
            },
          }),
      )
      .singleton(),
    overrideStatusDeriver: ctx
      .asFunction(
        ({ emFactory, translationSnapshotStore }: AdminI18nCradle) =>
          new OverrideStatusDeriver({
            em: emFactory,
            // FR-040 — a channel override whose channel is gone is orphaned.
            // One read of the (cached) channel list, not one lookup per id.
            channelExists: async (ids) => {
              const channels = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
              const known = new Set((await channels.listAll()).map((channel) => channel.id));
              return new Set(ids.filter((id) => known.has(id)));
            },
            overlay: (language, namespace) => translationSnapshotStore.overlayFor(language, namespace),
            // WP-7 — the storefront rows' references; `null` until the
            // storefront was read, and then those rows are left as stored.
            storefrontCatalogue: async () =>
              (await ctx.cradle<AdminI18nCradle>().storefrontCatalogue.current())?.languages ?? null,
            onOverrideFailed: (override, err) => {
              ctx.log.warn(
                { err, override },
                `[i18n] override status not derived for ${override.namespace}.${override.key} ` +
                  `in "${override.language}" (${override.salesChannelId === null ? 'instance' : `channel ${override.salesChannelId}`}, ` +
                  `override ${override.id}); its stored status is kept`,
              );
            },
          }),
      )
      .singleton(),
    translationCatalogue: ctx
      .asFunction(
        ({ emFactory, translationSnapshotStore, translationLanguages }: AdminI18nCradle) =>
          new TranslationCatalogue({
            snapshot: (language) => translationSnapshotStore.get(language),
            isPresent: (namespace) => translationSnapshotStore.isNamespacePresent(namespace),
            enabledLanguages: () => translationLanguages.list().map((language) => language.code),
            readOverrides: (filter) => readOverrideRows(emFactory(), 'platform', filter),
          }),
      )
      .singleton(),
    // Spec 206 WP-7 — the storefront surface: one namespace, its keys the
    // stored copy of the storefront catalogue, its layer 3 the overlay files'
    // `storefront.<language>.json`.
    storefrontTranslationCatalogue: ctx
      .asFunction(
        ({ emFactory, translationSnapshotStore, translationLanguages, storefrontCatalogue }: AdminI18nCradle) =>
          new TranslationCatalogue({
            surface: 'storefront',
            snapshot: async (language) => {
              const entries = await storefrontCatalogue.entriesFor(language);
              const overlay = translationSnapshotStore.overlayFor(language, STOREFRONT_NAMESPACE);
              return {
                bundles: new Map(entries === undefined ? [] : [[STOREFRONT_NAMESPACE, entries]]),
                overlay: new Map(overlay === undefined ? [] : [[STOREFRONT_NAMESPACE, overlay]]),
              };
            },
            isPresent: (namespace) => namespace === STOREFRONT_NAMESPACE,
            enabledLanguages: () => translationLanguages.list().map((language) => language.code),
            readOverrides: (filter) => readOverrideRows(emFactory(), 'storefront', filter),
          }),
      )
      .singleton(),
    storefrontCatalogue: ctx
      .asFunction(
        ({ emFactory }: AdminI18nCradle) =>
          new StorefrontCatalogue({
            storage: catalogueSnapshotTable(emFactory),
            // The URL `StorefrontRevalidator` posts to — no new setting.
            baseUrl: () => process.env['STOREFRONT_BASE_URL'],
            // FR-041 — the references moved: re-derive the storefront rows.
            onChanged: () => afterStorefrontCatalogueChange(ctx),
            onStoreFailed: (err) => {
              ctx.log.warn({ err }, '[i18n] the pulled storefront catalogue was not stored; the table keeps its copy');
            },
          }),
      )
      .singleton(),
    // FR-052 — a no-op unless `STOREFRONT_BASE_URL` and `REVALIDATE_SECRET`
    // are configured; best effort, a refusal is logged and never fails a write.
    i18nStorefrontRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),
    translationOverrideCommands: ctx
      .asFunction(
        ({
          emFactory,
          translationCatalogue,
          storefrontTranslationCatalogue,
          translationLanguages,
          translationSnapshotStore,
        }: AdminI18nCradle) =>
          new TranslationOverrideCommands({
            // Resolved per write: a composition that never writes an override
            // (the module's own harnesses) builds no Command Bus.
            commandBus: { run: (command) => ctx.cradle<AdminI18nCradle>().commandBus.run(command) },
            em: emFactory,
            catalogueFor: (surface: TranslationSurface) =>
              surface === 'storefront' ? storefrontTranslationCatalogue : translationCatalogue,
            isLanguageEnabled: (language) => translationLanguages.isEnabled(language),
            isChannelActive: (id) => isChannelActive(ctx, id),
            publishChange: (change) => translationSnapshotStore.publishChange(change),
            deriveStatuses: (scope) => ctx.cradle<AdminI18nCradle>().overrideStatusDeriver.run(scope),
            revalidateStorefront: (change) => revalidateStorefront(ctx, change),
            onAfterCommitFailed: (err, override) => {
              ctx.log.warn(
                { err, override },
                `[i18n] override ${override.namespace}.${override.key} in "${override.language}" was saved; ` +
                  'the work after its commit (announcement or status re-derivation) did not finish',
              );
            },
          }),
      )
      .singleton(),
    translationCsv: ctx
      .asFunction(
        ({
          emFactory,
          translationCatalogue,
          storefrontTranslationCatalogue,
          translationLanguages,
          translationOverrideCommands,
        }: AdminI18nCradle) =>
          new TranslationCsv({
            catalogueFor: (surface) => (surface === 'storefront' ? storefrontTranslationCatalogue : translationCatalogue),
            readOverrides: (surface, filter) => readOverrideRows(emFactory(), surface, filter),
            isLanguageEnabled: (language) => translationLanguages.isEnabled(language),
            isChannelActive: (id) => isChannelActive(ctx, id),
            apply: (changes, actorId) => translationOverrideCommands.importBatch(changes, actorId),
          }),
      )
      .singleton(),
    keyRenamer: ctx
      .asFunction(
        ({ emFactory }: AdminI18nCradle) =>
          new KeyRenamer({
            em: emFactory,
            // A system write (FR-071): the reconcile runs at boot, from the
            // CLI and from an operator's reload alike, and the move is the
            // module's declaration, not that operator's. The Commands are
            // resolved only when something is to move.
            rename: (move) =>
              enterSystemScope('i18n: key rename', () => ctx.cradle<AdminI18nCradle>().translationOverrideCommands.rename(move), {
                entryPoint: 'boot',
              }),
            log: {
              info: (msg) => ctx.log.info({}, msg),
              warn: (msg) => ctx.log.warn({}, msg),
            },
          }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'adminI18nService',
    ctx
      .asFunction(
        ({ emFactory, translationSnapshotStore, translationLanguages }: AdminI18nCradle) =>
          new I18nService({
            em: emFactory,
            snapshot: translationSnapshotStore,
            channelDeltas: {
              get: (language, salesChannelId) => translationSnapshotStore.getChannelDelta(language, salesChannelId),
            },
            translationLanguages,
          }),
      )
      .singleton(),
  );

  ctx.di.providePort(
    'adminI18nReconciler',
    ctx
      .asFunction((): AdminI18nReconciler => {
        // Feature 072 (D-38b) — `adminI18nService` is resolved per call, not
        // captured in this factory. It is a `providePort` name, so it is a
        // transient gate; awilix strict mode refuses a **singleton** that
        // captures one, and it refuses it unconditionally — warm registry cache
        // or cold. Destructuring it here therefore threw
        // `AwilixResolutionError: … has a shorter lifetime than its ancestor:
        // 'adminI18nReconciler$ungated$'` at every boot, which is the second
        // half of why the backend would not start.
        const i18n = lazyPort<I18nService>(ctx, 'adminI18nService');
        return {
          install: async ({ moduleId, modulePath, bundlesDir }) => {
            const result = await i18n.installBundlesForModule(
              moduleId,
              modulePath,
              bundlesDir,
            );
            // FR-071 — overrides follow the module's declared renames first,
            await ctx.cradle<AdminI18nCradle>().keyRenamer.apply([{ moduleId, modulePath, bundlesDir }]);
            // FR-041 — then the module's bundles moved: re-derive its overrides.
            await afterBundleChange(ctx, { namespace: moduleId });
            return { installed: result.installed };
          },
          remove: async (moduleId) => {
            const result = await i18n.removeBundlesForModule(moduleId);
            await afterBundleChange(ctx, { namespace: moduleId });
            return result;
          },
          // Resolved per call for a second reason as well: `reloadAll` is
          // reachable from the admin endpoint and the CLI at any time after
          // boot, and the registry accessor answers `undefined` until
          // `_lifecycle` is built.
          reloadAll: async () => runReconcile(ctx),
        };
      })
      .singleton(),
  );

  ctx.onBoot(async () => {
    const { translationSnapshotStore, translationLanguages, redisSubscriber } = ctx.cradle<AdminI18nCradle>();
    // D-174 — a module-state change drops every snapshot, so presence is read
    // afresh (FR-062). A second composition in one process replaces the entry.
    inProcessCaches.register(
      I18N_TRANSLATIONS_CACHE_NAMESPACE,
      {
        invalidateAll: async (): Promise<number> => {
          translationSnapshotStore.invalidateAll();
          // No shared layer: nothing in Redis was deleted.
          return 0;
        },
      },
      { invalidateOnModuleStateChange: true },
    );
    // FR-014 — the request-language ladder answers in an enabled language.
    registerTranslationLanguageProvider(() => translationLanguages.enabled());
    await translationLanguages.refresh();
    // FR-050 — every process drops what another process's commit names. The
    // subscriber is the composition's shared connection; `start` only adds a
    // listener for this module's channel.
    await translationSnapshotStore.start(redisSubscriber);
  });

  // `languages.changed` reaches only this process's EventBus: re-read here,
  // then tell the other processes over the translations channel.
  //
  // Not awaited. The EventBus runs a name's handlers one after another, each
  // awaited, so a handler that waits on a port read and a Redis round trip
  // holds back every subscriber registered after it — `dictionaries`' validator
  // drop among them, which must take effect at once
  // (`test/integration/languages/dictionary-invalidation.test.ts`).
  ctx.subscribe(LANGUAGE_CHANGED_EVENT, () => {
    const { translationLanguages, translationSnapshotStore } = ctx.cradle<AdminI18nCradle>();
    void translationLanguages
      .refresh()
      .then(() => translationSnapshotStore.publishLanguagesChanged())
      .catch((err: unknown) => ctx.log.warn({ err }, '[i18n] translation languages not re-read after languages.changed'));
  });

  // A channel move or delete changes which channel deltas can be asked for and
  // whether a channel override is orphaned. EventBus announcements, as
  // `dictionaries` reads them — `sales_channels` must not know who caches.
  for (const event of ['sales_channels.identity_changed', 'sales_channels.lifecycle_changed']) {
    ctx.subscribe(event, async () => {
      const { translationSnapshotStore } = ctx.cradle<AdminI18nCradle>();
      translationSnapshotStore.channelDeltas.invalidate();
      await deriveStatuses(ctx, {});
    });
  }

  ctx.routes(async (app) => {
    // Plugin attach, not `onBoot` — see the note at the top of this file. This
    // is the point in a composition where the lifecycle registry exists.
    await runReconcile(ctx);

    const { adminI18nService, requireAdmin, adminContextResolver, translationLanguages } =
      ctx.cradle<AdminI18nCradle>();
    await registerI18nAdminRoutes(app, {
      i18nService: adminI18nService,
      translationLanguages,
      // Feature 075, Phase C — one method of `admin_users`, resolved per call.
      // The class this replaced brought creation, roles, deletion and
      // impersonation across the boundary for a single language write.
      adminUserPreference: lazyPort<AdminUserPreferencePort>(ctx, 'adminUserPreferencePort'),
      requireAdmin,
      resolveAdminContext: adminContextResolver,
      reload: () => runReconcile(ctx),
    });
    // Spec 206 WP-3 — the translations editor.
    const {
      translationCatalogue,
      storefrontTranslationCatalogue,
      storefrontCatalogue,
      translationOverrideCommands,
      translationCsv,
      translationSnapshotStore,
      i18nStorefrontRevalidator,
    } = ctx.cradle<AdminI18nCradle>();
    i18nStorefrontRevalidator.setLogger(app.log);
    await registerTranslationEditorRoutes(app, {
      catalogues: { platform: translationCatalogue, storefront: storefrontTranslationCatalogue },
      storefrontCatalogue,
      commands: translationOverrideCommands,
      requireAdmin,
      resolveAdminContext: adminContextResolver,
      isLanguageEnabled: (language) => translationLanguages.isEnabled(language),
      isChannelActive: (id) => isChannelActive(ctx, id),
      listScopeChannels: () => listScopeChannels(ctx),
    });
    // Spec 206 WP-9 — its CSV export and import.
    await registerTranslationCsvRoutes(app, {
      csv: translationCsv,
      catalogues: { platform: translationCatalogue, storefront: storefrontTranslationCatalogue },
      requireAdmin,
      resolveAdminContext: adminContextResolver,
      isLanguageEnabled: (language) => translationLanguages.isEnabled(language),
      isChannelActive: (id) => isChannelActive(ctx, id),
    });
    // Spec 206 WP-7 — the storefront's operator wording, public.
    await registerStorefrontDeliveryRoutes(app, {
      delta: (language, salesChannelId) => translationSnapshotStore.storefrontDeltas.get(language, salesChannelId),
    });
  });
}

/**
 * FR-052 — post the storefront's cache tags after a storefront change: the
 * language's on an instance change, the channel's on a channel change. A
 * channel that no longer exists has no tag to post; its entries age out.
 */
async function revalidateStorefront(
  ctx: ModuleContext,
  change: { language: string; salesChannelId: string | null },
): Promise<void> {
  // After the commit: a failure here is logged and never turns a saved write
  // into an error; the storefront's entries age out within its window.
  try {
    let code: string | null = null;
    if (change.salesChannelId !== null) {
      const channel = await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getById(
        change.salesChannelId,
      );
      if (channel === null) return;
      code = channel.code;
    }
    await ctx
      .cradle<AdminI18nCradle>()
      .i18nStorefrontRevalidator.revalidate(storefrontRevalidationTags(change.language, code));
  } catch (err) {
    ctx.log.warn({ err, change }, '[i18n] storefront revalidation after a translation change did not run');
  }
}

/**
 * After a pull stored a different storefront catalogue: re-derive the
 * storefront rows, then drop every process's delta and post the tags of
 * whatever moved in or out of being applied.
 */
async function afterStorefrontCatalogueChange(ctx: ModuleContext): Promise<void> {
  const { overrideStatusDeriver, translationSnapshotStore } = ctx.cradle<AdminI18nCradle>();
  let touched: Awaited<ReturnType<OverrideStatusDeriver['run']>>['touched'] = [];
  try {
    touched = (await overrideStatusDeriver.run({ surface: 'storefront' })).touched;
  } catch (err) {
    ctx.log.warn({ err }, '[i18n] storefront override status derivation did not complete');
    return;
  }
  const seen = new Set<string>();
  for (const row of touched) {
    const key = `${row.language}\u0000${row.salesChannelId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await translationSnapshotStore.publishChange({
      surface: 'storefront',
      namespace: STOREFRONT_NAMESPACE,
      language: row.language,
      salesChannelId: row.salesChannelId,
      revision: 0,
    });
    await revalidateStorefront(ctx, { language: row.language, salesChannelId: row.salesChannelId });
  }
}

/**
 * FR-022 — every sales channel as the editor's Scope picker shows it, read
 * through the kernel's resolution port: its id, code, names and whether it is
 * active, and nothing else of its settings. Resolved per call, like the check
 * below.
 */
async function listScopeChannels(ctx: ModuleContext): Promise<TranslationScopeChannel[]> {
  const channels = await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').listAll();
  return channels.map(({ id, code, name, active }) => ({ id, code, name, active }));
}

/** Whether a sales channel exists and is active — the gated port, resolved per call (D-70). */
async function isChannelActive(ctx: ModuleContext, salesChannelId: string): Promise<boolean> {
  const channel = await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getById(salesChannelId);
  return channel !== null && channel.active;
}

/** The editor's override rows (WP-3), read per request so a revision is current. */
async function readOverrideRows(
  em: EntityManager,
  surface: TranslationSurface,
  filter: { namespace?: string; key?: string; channel: null | 'all' | string },
): Promise<CatalogueOverrideRow[]> {
  const where: string[] = [`"surface" = ?`];
  const params: unknown[] = [surface];
  if (filter.namespace !== undefined) {
    where.push(`"namespace" = ?`);
    params.push(filter.namespace);
  }
  if (filter.key !== undefined) {
    where.push(`"key" = ?`);
    params.push(filter.key);
  }
  if (filter.channel === null) where.push(`"sales_channel_id" is null`);
  else if (filter.channel !== 'all') {
    where.push(`("sales_channel_id" is null or "sales_channel_id" = ?)`);
    params.push(filter.channel);
  }
  const rows = (await em.execute(
    `select "id", "namespace", "key", "language", "sales_channel_id", "shape", "forms", "status", "revision", ` +
      `"base_forms_at_save" from "translation_overrides" where ${where.join(' and ')}`,
    params,
  )) as Array<{
    id: string;
    namespace: string;
    key: string;
    language: string;
    sales_channel_id: string | null;
    shape: CatalogueOverrideRow['shape'];
    forms: Record<string, string>;
    status: CatalogueOverrideRow['status'];
    revision: number;
    base_forms_at_save: Record<string, string> | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    namespace: row.namespace,
    key: row.key,
    language: row.language,
    salesChannelId: row.sales_channel_id,
    shape: row.shape,
    forms: row.forms,
    status: row.status,
    revision: row.revision,
    baseFormsAtSave: row.base_forms_at_save,
  }));
}

/**
 * Re-derive override statuses (FR-041). A derivation that cannot finish — the
 * compatibility check needs spec 206 WP-1's parser for a moved default — is
 * logged and leaves the statuses it did not write as they were: a bundle
 * refresh must not fail over a status column.
 */
async function deriveStatuses(
  ctx: ModuleContext,
  scope: { namespace?: string },
): Promise<void> {
  try {
    await ctx.cradle<AdminI18nCradle>().overrideStatusDeriver.run(scope);
  } catch (err) {
    ctx.log.warn(
      { err, scope },
      `[i18n] override status derivation did not complete for ${scope.namespace === undefined ? 'every namespace' : `namespace "${scope.namespace}"`}`,
    );
  }
}

/** After bundles moved: statuses, then every process's snapshots. */
async function afterBundleChange(ctx: ModuleContext, scope: { namespace?: string }): Promise<void> {
  await deriveStatuses(ctx, scope);
  await ctx.cradle<AdminI18nCradle>().translationSnapshotStore.publishReset();
}

/** Where each reconciled module's `renames.json` would be. */
function renameSourcesOf(entries: readonly I18nReconcileEntry[]): KeyRenameSource[] {
  const sources: KeyRenameSource[] = [];
  for (const entry of entries) {
    const bundlesDir = entry.manifest.i18n?.bundlesDir;
    if (bundlesDir === undefined) continue;
    sources.push({ moduleId: entry.manifest.id, modulePath: dirname(entry.filePath), bundlesDir });
  }
  return sources;
}

async function runReconcile(ctx: ModuleContext): Promise<I18nReconcileResult> {
  const { lifecycleManifestRegistry, adminI18nService } = ctx.cradle<AdminI18nCradle>();
  const registry = lifecycleManifestRegistry();
  // Absent registry is a real state, not an error: a composition that never
  // builds `_lifecycle` (several unit tests) still serves the read API, which
  // reads `translation_bundles` directly.
  if (!registry) return { installed: 0, skipped: 0, failed: 0, failures: [] };
  // `reconcileBundles` takes a plain message logger; the kernel's is
  // pino-shaped, so the message goes in the second position.
  const log = {
    info: (msg: string) => ctx.log.info({}, msg),
    warn: (msg: string) => ctx.log.warn({}, msg),
  };
  const entries = [...registry.modules.values()];
  const result = await reconcileBundles(entries, adminI18nService, log);
  // Spec 206 — layer 3 is re-read with the bundles, the overrides follow the
  // declared key renames (WP-9), and the statuses follow both.
  ctx.cradle<AdminI18nCradle>().translationSnapshotStore.setOverlaySources(collectOverlayOverrides(entries, log));
  await ctx.cradle<AdminI18nCradle>().keyRenamer.apply(renameSourcesOf(entries));
  await afterBundleChange(ctx, {});
  return result;
}

/**
 * The module's own entity classes, as one array — D-168.
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 *
 * The class is **not** exported by name beside it (D-168): the ORM registers
 * whichever copy this array carries, and a second, source-reached copy of a
 * MikroORM entity is a lookup miss rather than a type error. A test that needs
 * the runtime class takes it out of this array by name
 * (`backend/test/helpers/package-entities.ts`).
 */
export const entities = [
  TranslationBundle,
  TranslationOverride,
  TranslationOverrideRevision,
  TranslationCatalogueSnapshot,
];

/**
 * The rest of this module's published surface, and why each name is on it.
 *
 * Every one of these was reached relatively from `backend/` before the move,
 * and a relative reach into a package's `src` is the defect
 * `check:singleton-identity` refuses: the composed platform loads this
 * package's `dist`, so a second evaluation of the same file is a second copy of
 * everything module-scoped in it. Publishing the names is what gives those
 * callers a spelling that lands on the copy the platform holds.
 *
 *   * `buildErrorTranslationTargets` and its shapes **stood here and are gone**
 *     (`specs/117-instance-bring-up/` FR-030). The routing map is now
 *     `@endora-commerce/platform`'s, at `kernel/i18n/error-translation.ts`,
 *     beside `request-language.ts` — the producer of the other
 *     `ErrorEnvelopeOptions` member a composition root injects.
 *
 *     The line it moved across is worth stating here as well as there, because
 *     this is where a reader looks for it: *the routing is derived from
 *     manifests, the translation is a service*. `I18nService.translate` — what
 *     the envelope's `translateErrorMessage` closure calls — resolves a key
 *     against a bundle and is `_i18n`'s. The derivation translated nothing; it
 *     read `manifest.errorCodes` off the **resolved manifest set**, which is a
 *     composition-root input, and it had no consumer inside this package at
 *     all: this barrel re-exported it and nothing here called it. That is
 *     T040b's criterion 8, the test `absolutizePublicUrl` moved out of `email`
 *     under, met exactly.
 *
 *     `ERROR_TRANSLATION_KEYS` and `composeErrorTranslationTargets` stood here
 *     too and were **deleted** in feature 090 Phase 4: the first was the prefix
 *     chain's static table, the second the transitional composition that laid
 *     the declarations over it so the migration could be delivered one module
 *     per merge request. All eighteen owners have declared, so there is nothing
 *     left to lay over.
 *   * `I18nService` — the resolver the reconciler, the CLI commands and the
 *     acceptance probe construct over an `EntityManager` of their own.
 *   * `MissingKeyLogger` — the resolver's collaborator, constructed the same way.
 *   * `loadModuleBundles` / `BundleLoadError` and their shapes — the filesystem
 *     reader every module's bundles arrive through.
 *   * `reconcileBundles` and its shapes — the boot pass itself, which the
 *     acceptance probe runs against a live instance.
 *   * `registerI18nAdminRoutes` / `I18nAdminDeps` — the HTTP surface, registered
 *     against a bare Fastify instance by its own contract test.
 */
export {
  I18nService,
  ambientTranslationReader,
  type MergedBundle,
  type TranslateOptions,
  type TranslationLanguageListing,
} from './services/i18n-service.js';
export { MissingKeyLogger } from './services/missing-key-logger.js';
// Spec 206 (WP-2) — the override core. `OverrideStatusDeriver` is what WP-3's
// Commands call after commit and what the integration tests build directly;
// the overlay loader is what the deployment-scoped overlay test reads files
// through; the snapshot store's change shape is what a Command publishes.
export {
  OverrideStatusDeriver,
  baseHashOf,
  compatibilityOf,
  deriveOverrideStatus,
  keyReferenceOf,
  type OverrideStatusScope,
  type StatusSubject,
} from './services/override-status.js';
export {
  OverlayOverrideLoadError,
  loadOverlayOverrides,
  mergeOverlayOverrides,
  type OverlayOverrideCollision,
  type OverlayOverrideSource,
} from './services/overlay-override-loader.js';
export {
  TRANSLATIONS_CHANGED_CHANNEL,
  TRANSLATIONS_CHANGED_EVENT,
  TranslationSnapshotStore,
  type TranslationChange,
  type TranslationsChangedEvent,
} from './services/translation-snapshot.js';
export { TranslationLanguages } from './services/translation-languages.js';
export {
  BundleLoadError,
  loadModuleBundles,
  type BundleLoaderOptions,
  type LoadedBundles,
} from './services/bundle-loader.js';
export {
  reconcileBundles,
  type I18nReconcileFailure,
} from './services/bundle-reconciler.js';
export { registerI18nAdminRoutes, type I18nAdminDeps } from './routes.admin.js';
export type { I18nReconcileEntry, I18nReconcileResult };
