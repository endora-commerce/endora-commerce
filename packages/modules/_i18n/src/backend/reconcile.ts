import { dirname, join } from 'node:path';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleLifecycleRegistryEntry } from '@endora-commerce/contracts';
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
  type TranslationChangePublisher,
} from './services/translation-snapshot.js';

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
 * Re-derive override statuses (FR-041). A derivation that cannot finish — the
 * compatibility check needs spec 206 WP-1's parser for a moved default — is
 * logged and leaves the statuses it did not write as they were: a bundle
 * refresh must not fail over a status column.
 */
export async function deriveStatuses(ctx: ModuleContext, scope: { namespace?: string }): Promise<void> {
  try {
    await ctx.cradle<ReconcileCradle>().overrideStatusDeriver.run(scope);
  } catch (err) {
    ctx.log.warn(
      { err, scope },
      `[i18n] override status derivation did not complete for ${scope.namespace === undefined ? 'every namespace' : `namespace "${scope.namespace}"`}`,
    );
  }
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
}

export interface RemoveReconcileInput {
  readonly moduleId: string;
  readonly em: EntityManager;
  readonly log: ReconcileLog;
  readonly redis?: TranslationChangePublisher | null | undefined;
  readonly salesChannelResolutionPort: Pick<SalesChannelResolutionPort, 'listAll'>;
  readonly moduleEntries: readonly ModuleLifecycleRegistryEntry[];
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
  moduleId: string,
  log: ReconcileLog,
  resolution: Pick<SalesChannelResolutionPort, 'listAll'>,
  snapshotStore: TranslationSnapshotStore,
): Promise<void> {
  try {
    const deriver = new OverrideStatusDeriver({
      em: () => em,
      channelExists: (ids) => existingChannelIds(resolution, ids),
      overlay: (language, namespace) => snapshotStore.overlayFor(language, namespace),
      onOverrideFailed: (override, err) => {
        log.warn(
          `[i18n] override status not derived for ${override.namespace}.${override.key} ` +
            `in "${override.language}" (${override.salesChannelId === null ? 'instance' : `channel ${override.salesChannelId}`}, ` +
            `override ${override.id}): ${err instanceof Error ? err.message : String(err)}`,
        );
      },
    });
    await deriver.run({ surface: 'platform', namespace: moduleId });
  } catch (err) {
    log.warn(
      `[i18n] override status derivation did not complete for namespace "${moduleId}": ${
        err instanceof Error ? err.message : String(err)
      }`,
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
): TranslationSnapshotStore {
  const snapshotStore = new TranslationSnapshotStore({
    em: () => em,
    ...(redis === undefined ? {} : { publisher: redis }),
  });
  snapshotStore.setOverlaySources(collectOverlayOverrides(i18nEntriesOf(entries), log));
  return snapshotStore;
}

/**
 * Full single-module reconcile for `lifecycleParticipant.onModuleInstalled`
 * (issue #2483, spec 206 FR-041 / FR-071): install bundles, apply `renames.json`
 * through an audited Command, re-derive override statuses, and publish the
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
  const snapshotStore = snapshotStoreFor(em, redis, moduleEntries, log);
  await deriveInstalledModuleStatuses(em, moduleId, log, salesChannelResolutionPort, snapshotStore);
  await snapshotStore.publishReset();
}

/**
 * Full single-module cleanup for `lifecycleParticipant.onModuleHardUninstalled`:
 * remove bundles, re-derive override statuses (`orphaned`), and publish reset.
 */
export async function reconcileRemovedModule(input: RemoveReconcileInput): Promise<void> {
  const { moduleId, em, log, redis, salesChannelResolutionPort, moduleEntries } = input;
  await new I18nService({ em: () => em }).removeBundlesForModule(moduleId, em);
  const snapshotStore = snapshotStoreFor(em, redis, moduleEntries, log);
  await deriveInstalledModuleStatuses(em, moduleId, log, salesChannelResolutionPort, snapshotStore);
  await snapshotStore.publishReset();
}
