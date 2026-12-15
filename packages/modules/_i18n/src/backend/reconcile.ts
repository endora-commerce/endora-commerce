import { dirname } from 'node:path';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort, type ModuleContext } from '@endora-commerce/platform/kernel';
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
  readonly auditLog?: AuditPort | undefined;
}

export interface RemoveReconcileInput {
  readonly moduleId: string;
  readonly em: EntityManager;
  readonly log: ReconcileLog;
  readonly redis?: TranslationChangePublisher | null | undefined;
}

/**
 * Resolve which sales-channel ids still exist when running outside the DI
 * container (e.g. `module:install` where `salesChannelResolutionPort` is not
 * composed). Returns an empty set if `sales_channels` is not yet migrated.
 */
async function existingChannelIds(em: EntityManager, ids: readonly string[]): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  try {
    const placeholders = ids.map(() => '?').join(', ');
    const rows = (await em.execute(
      `select "id" from "sales_channels" where "id" in (${placeholders})`,
      [...ids],
    )) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  } catch {
    return new Set();
  }
}

async function deriveInstalledModuleStatuses(
  em: EntityManager,
  moduleId: string,
  log: ReconcileLog,
): Promise<void> {
  try {
    const deriver = new OverrideStatusDeriver({
      em: () => em,
      channelExists: (ids) => existingChannelIds(em, ids),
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

async function publishInstallReset(
  em: EntityManager,
  redis: TranslationChangePublisher | null | undefined,
): Promise<void> {
  if (!redis) return;
  await new TranslationSnapshotStore({ em: () => em, publisher: redis }).publishReset();
}

/**
 * Full single-module reconcile for `lifecycleParticipant.onModuleInstalled`
 * (issue #2483, spec 206 FR-041 / FR-071): install bundles, apply `renames.json`
 * through an audited Command, re-derive override statuses, and publish the
 * snapshot reset so running backends drop stale snapshots.
 */
export async function reconcileInstalledModule(input: InstallReconcileInput): Promise<void> {
  const { moduleId, modulePath, bundlesDir, em, log, redis, auditLog } = input;
  await new I18nService({ em: () => em }).installBundlesForModule(moduleId, modulePath, bundlesDir, em);

  const renamer = new KeyRenamer({
    em: () => em,
    rename: async (move) => {
      if (!auditLog) {
        throw new Error('auditLog is required to apply i18n key renames');
      }
      const commandBus = new CommandBus({ em: { fork: () => em.fork() } } as never, auditLog, new EventBus());
      return enterSystemScope(
        'i18n: key rename',
        () => renameTranslationOverride(commandBus, move),
        { entryPoint: 'boot' },
      );
    },
    log,
  });
  await renamer.apply([{ moduleId, modulePath, bundlesDir }]);
  await deriveInstalledModuleStatuses(em, moduleId, log);
  await publishInstallReset(em, redis);
}

/**
 * Full single-module cleanup for `lifecycleParticipant.onModuleHardUninstalled`:
 * remove bundles, re-derive override statuses (`orphaned`), and publish reset.
 */
export async function reconcileRemovedModule(input: RemoveReconcileInput): Promise<void> {
  const { moduleId, em, log, redis } = input;
  await new I18nService({ em: () => em }).removeBundlesForModule(moduleId, em);
  await deriveInstalledModuleStatuses(em, moduleId, log);
  await publishInstallReset(em, redis);
}
