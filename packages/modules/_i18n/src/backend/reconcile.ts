import { dirname, join } from 'node:path';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleLifecycleRegistryEntry, ModulePresenceProbe } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { enterSystemScope, type ModuleContext } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import {
  collectOverlayOverrides,
  reconcileBundles,
  type I18nReconcileEntry,
  type I18nReconcileResult,
} from './services/bundle-reconciler.js';
import { I18nService } from './services/i18n-service.js';
import { KeyRenamer, type KeyRenameSource } from './services/key-renames.js';
import { OverrideStatusDeriver } from './services/override-status.js';
import { renameTranslationOverride } from './services/translation-override-commands.js';
import {
  TranslationSnapshotStore,
  STOREFRONT_NAMESPACE,
  type TranslationChangePublisher,
} from './services/translation-snapshot.js';
import { StorefrontCatalogue, catalogueSnapshotTable } from './services/storefront-catalogue.js';
import type { OverlayOverrideSource } from './services/overlay-override-loader.js';

/**
 * The one bundle reload of this module (spec 206 FR-041, FR-071).
 *
 * Every trigger that re-reads the on-disk bundles runs this — the reconcile at
 * plugin attach, `POST /api/v1/admin/i18n/reload` and the `_i18n reload` CLI
 * command (`i18n:reload`). The triggers differ only in where the module list
 * comes from: the composed module reads `_lifecycle`'s registry accessor, the
 * CLI the composition's `resolvedModuleRegistry`. What follows the bundles is
 * the same for all of them, which is why it lives here and not in any one of
 * them: a reload that refreshes the bundles alone leaves an override whose
 * base moved marked `current`, leaves `renames.json` unapplied, and leaves
 * every running process serving its old snapshot.
 */

/** The names a reload reads off this module's cradle. */
interface ReconcileCradle {
  readonly adminI18nService: I18nService;
  readonly translationSnapshotStore: TranslationSnapshotStore;
  readonly overrideStatusDeriver: OverrideStatusDeriver;
  readonly keyRenamer: KeyRenamer;
}

/** A plain message logger, as `reconcileBundles` takes it. */
export interface ReconcileLog {
  info(msg: string): void;
  warn(msg: string): void;
}

/**
 * Re-derive override statuses (FR-041). Per-override compatibility failures are
 * reported by the deriver and leave that row unchanged; systemic failures
 * propagate so a lifecycle operation cannot report success with stale status.
 */
export async function deriveStatuses(ctx: ModuleContext, scope: { namespace?: string }): Promise<void> {
  await ctx.cradle<ReconcileCradle>().overrideStatusDeriver.run(scope);
}

/** After bundles moved: statuses, then every process's snapshots. */
export async function afterBundleChange(ctx: ModuleContext, scope: { namespace?: string }): Promise<void> {
  await deriveStatuses(ctx, scope);
  await ctx.cradle<ReconcileCradle>().translationSnapshotStore.publishReset();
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

/**
 * Reload every given module's bundles, then what follows them: layer 3 is
 * re-read with the bundles, the overrides follow the declared key renames
 * (WP-9), the statuses follow both, and every process drops its snapshots.
 */
export async function reloadBundles(
  ctx: ModuleContext,
  entries: readonly I18nReconcileEntry[],
  log: ReconcileLog,
): Promise<I18nReconcileResult> {
  const { adminI18nService, translationSnapshotStore, keyRenamer } = ctx.cradle<ReconcileCradle>();
  const result = await reconcileBundles(entries, adminI18nService, log);
  translationSnapshotStore.setOverlaySources(collectOverlayOverrides(entries, log));
  await keyRenamer.apply(renameSourcesOf(entries));
  await afterBundleChange(ctx, {});
  return result;
}

export interface InstallReconcileInput {
  readonly moduleId: string;
  readonly modulePath: string;
  readonly bundlesDir: string;
  readonly em: EntityManager;
  readonly log: ReconcileLog;
  readonly redis?: TranslationChangePublisher | null | undefined;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly salesChannelResolutionPort: Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly moduleEntries: readonly ModuleLifecycleRegistryEntry[];
  readonly modulePresenceProbe: ModulePresenceProbe;
}

export interface RemoveReconcileInput {
  readonly moduleId: string;
  readonly em: EntityManager;
  readonly log: ReconcileLog;
  readonly redis?: TranslationChangePublisher | null | undefined;
  readonly salesChannelResolutionPort: Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly moduleEntries: readonly ModuleLifecycleRegistryEntry[];
  readonly modulePresenceProbe: ModulePresenceProbe;
  readonly removedModuleEntry?: ModuleLifecycleRegistryEntry;
}

/**
 * Resolve which sales-channel ids still exist through the kernel capability
 * supplied by the lifecycle orchestrator. Resolver failures are allowed to
 * propagate: treating an unavailable channel read as an empty set would mark
 * valid channel-scoped overrides as orphaned.
 */
async function existingChannelIds(
  resolution: Pick<SalesChannelResolutionPort, 'listAll'>,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const channels = await resolution.listAll();
  const known = new Set(channels.map((channel) => channel.id));
  return new Set(ids.filter((id) => known.has(id)));
}

async function deriveInstalledModuleStatuses(
  em: EntityManager,
  log: ReconcileLog,
  resolution: Pick<SalesChannelResolutionPort, 'listAll'>,
  snapshotStore: TranslationSnapshotStore,
  namespaces: ReadonlySet<string>,
  storefrontCatalogue: StorefrontCatalogue,
): Promise<void> {
  const deriver = new OverrideStatusDeriver({
    em: () => em,
    channelExists: (ids) => existingChannelIds(resolution, ids),
    overlay: (language, namespace) => snapshotStore.overlayFor(language, namespace),
    storefrontCatalogue: async () => (await storefrontCatalogue.current())?.languages ?? null,
    onOverrideFailed: (override, err) => {
      log.warn(
        `[i18n] override status not derived for ${override.namespace}.${override.key} ` +
          `in "${override.language}" (${override.salesChannelId === null ? 'instance' : `channel ${override.salesChannelId}`}, ` +
          `override ${override.id}): ${err instanceof Error ? err.message : String(err)}`,
      );
    },
  });
  for (const namespace of namespaces) {
    await deriver.run(
      namespace === STOREFRONT_NAMESPACE
        ? { surface: 'storefront', namespace: STOREFRONT_NAMESPACE }
        : { surface: 'platform', namespace },
    );
  }
}

function i18nEntriesOf(entries: readonly ModuleLifecycleRegistryEntry[]): I18nReconcileEntry[] {
  return entries.map((entry) => ({
    manifest: entry.manifest,
    filePath: join(entry.modulePath, 'manifest.ts'),
    ...(entry.origin === undefined ? {} : { origin: entry.origin }),
  }));
}

function snapshotStoreFor(
  em: EntityManager,
  redis: TranslationChangePublisher | null | undefined,
  entries: readonly ModuleLifecycleRegistryEntry[],
  log: ReconcileLog,
  presence: ModulePresenceProbe,
): TranslationSnapshotStore {
  const snapshotStore = new TranslationSnapshotStore({
    em: () => em,
    ...(redis === undefined ? {} : { publisher: redis }),
    isPresent: (moduleId) =>
      moduleId === '_i18n' || (presence.isPlatformAvailable(moduleId) && presence.isActivated(moduleId)),
  });
  snapshotStore.setOverlaySources(collectOverlayOverrides(i18nEntriesOf(entries), log));
  return snapshotStore;
}

function overlayNamespacesOf(sources: readonly OverlayOverrideSource[]): Set<string> {
  const namespaces = new Set<string>();
  for (const source of sources) {
    for (const namespace of source.files.keys()) namespaces.add(namespace);
  }
  return namespaces;
}

/**
 * Full single-module reconcile for `lifecycleParticipant.onModuleInstalled`
 * (issue #2483, spec 206 FR-041 / FR-071): install bundles, apply `renames.json`
 * through an audited Command, re-derive the installed module plus every
 * namespace named by overlay sources (including `storefront`), and publish the
 * snapshot reset so running backends drop stale snapshots.
 */
export async function reconcileInstalledModule(input: InstallReconcileInput): Promise<void> {
  const {
    moduleId,
    modulePath,
    bundlesDir,
    em,
    log,
    redis,
    commandBus,
    salesChannelResolutionPort,
    moduleEntries,
    modulePresenceProbe,
  } = input;
  await new I18nService({ em: () => em }).installBundlesForModule(moduleId, modulePath, bundlesDir, em);

  const renamer = new KeyRenamer({
    em: () => em,
    rename: async (move) => {
      return enterSystemScope(
        'i18n: key rename',
        () => renameTranslationOverride(commandBus, move),
        { entryPoint: 'boot' },
      );
    },
    log,
  });
  await renamer.apply([{ moduleId, modulePath, bundlesDir }]);
  const snapshotStore = snapshotStoreFor(em, redis, moduleEntries, log, modulePresenceProbe);
  const sources = collectOverlayOverrides(i18nEntriesOf(moduleEntries), log);
  const namespaces = overlayNamespacesOf(sources);
  namespaces.add(moduleId);
  await deriveInstalledModuleStatuses(
    em,
    log,
    salesChannelResolutionPort,
    snapshotStore,
    namespaces,
    new StorefrontCatalogue({ storage: catalogueSnapshotTable(() => em), baseUrl: () => undefined }),
  );
  await snapshotStore.publishReset();
}

/**
 * Full single-module cleanup for `lifecycleParticipant.onModuleHardUninstalled`:
 * remove bundles, remove the deleted overlay from the effective layer, re-derive
 * every affected platform/storefront namespace, and publish reset.
 */
export async function reconcileRemovedModule(input: RemoveReconcileInput): Promise<void> {
  const {
    moduleId,
    em,
    log,
    redis,
    salesChannelResolutionPort,
    moduleEntries,
    modulePresenceProbe,
    removedModuleEntry,
  } = input;
  await new I18nService({ em: () => em }).removeBundlesForModule(moduleId, em);
  const sourceEntries = removedModuleEntry === undefined ? moduleEntries : [...moduleEntries, removedModuleEntry];
  const snapshotStore = snapshotStoreFor(em, redis, sourceEntries, log, modulePresenceProbe);
  const sources = collectOverlayOverrides(i18nEntriesOf(sourceEntries), log);
  const namespaces = overlayNamespacesOf(sources);
  namespaces.add(moduleId);
  await deriveInstalledModuleStatuses(
    em,
    log,
    salesChannelResolutionPort,
    snapshotStore,
    namespaces,
    new StorefrontCatalogue({ storage: catalogueSnapshotTable(() => em), baseUrl: () => undefined }),
  );
  await snapshotStore.publishReset();
}
