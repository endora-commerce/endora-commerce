/**
 * `_i18n reload` — hot-reload translations (feature 080, T042b / D-160.9).
 *
 * Re-reads every module's on-disk i18n JSON bundles into the
 * `translation_bundles` table, bumping each row's version, and then runs what
 * every bundle reload runs (`../reconcile.ts`, spec 206 FR-041 / FR-071): the
 * overrides follow each module's `renames.json`, the override statuses are
 * re-derived — an override whose English base moved becomes `base_changed` —
 * and a reset is published on the translations channel, so every running
 * backend drops its translation snapshots and serves the new strings on its
 * next read. No restart is needed; the Admin UI "Reload translations" button
 * runs the same path.
 *
 * Note: the storefront ships its UI strings compiled in-tree
 * (`storefront/lib/i18n/messages.ts`); those are not DB-backed and require a
 * storefront rebuild/redeploy. This command covers the admin bundles.
 *
 * ## What composing bought here
 *
 * This was `scripts/reload.ts`, and it imported `resolvedManifestEntries` from
 * `_lifecycle` to get the module list — the single entry in this module's
 * `check:module-boundary` shard, escalated rather than cut because *"a
 * module-owned CLI entry point has no container and no `ModuleContext` … and
 * what it needs is the deployment's module registry, which is a
 * composition-root input by nature"*. Both halves of that sentence are answered
 * by the host running the command: `resolvedModuleRegistry` is a
 * `PLATFORM_OWNED_NAMES` entry any module may read off its cradle, and the
 * `I18nService` is this module's own registration rather than a second instance
 * built here.
 *
 * It is deliberately the **composition's** registry rather than a fresh
 * `resolvedManifestEntries()` call, which is what makes the command's answer
 * the same as the running platform's: core, this deployment's overlay modules
 * and every installed package (feature 080, T032).
 */
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type { I18nReconcileEntry } from '../services/bundle-reconciler.js';
import { reloadBundles } from '../reconcile.js';

/** The one root-supplied name this command reads. */
interface I18nReloadCradle {
  readonly resolvedModuleRegistry: readonly I18nReconcileEntry[];
}

export async function reload({
  ctx,
  out,
  err,
}: ModuleCliCommandContext<ModuleContext>): Promise<number> {
  const entries = ctx.cradle<I18nReloadCradle>().resolvedModuleRegistry;

  const result = await reloadBundles(ctx, entries, {
    info: (msg) => out(msg),
    warn: (msg) => err(msg),
  });
  out(
    `[i18n reload] done — installed=${result.installed} skipped=${result.skipped} ` +
      `failed=${result.failed}`,
  );
  for (const failure of result.failures) {
    err(`[i18n reload] "${failure.moduleId}" (${failure.reason}) at ${failure.modulePath}`);
  }
  return result.failed > 0 ? 1 : 0;
}
