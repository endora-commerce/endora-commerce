import { dirname } from 'node:path';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  collectOverlayOverrides,
  reconcileBundles,
  type I18nReconcileEntry,
  type I18nReconcileResult,
} from './services/bundle-reconciler.js';
import type { I18nService } from './services/i18n-service.js';
import type { KeyRenameSource, KeyRenamer } from './services/key-renames.js';
import type { OverrideStatusDeriver } from './services/override-status.js';
import type { TranslationSnapshotStore } from './services/translation-snapshot.js';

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
