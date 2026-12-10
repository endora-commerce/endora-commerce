import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadModuleBundles } from './bundle-loader.js';
import { reconcileBundles, type I18nReconcileEntry } from './bundle-reconciler.js';
import type { I18nService } from './i18n-service.js';

/**
 * Spec 206 — an overlay that ships override files and no bundle of its own.
 *
 * `example_overlay` declares `i18n: { bundlesDir: 'i18n', overridesDir:
 * 'i18n/overrides' }` and its `i18n/` holds no `<lang>.json`. The boot gate
 * (`scripts/lib/boot-gate-assert.sh`) requires `installed + skipped + failed`
 * to equal the composed module count, so the reconciler has to account for
 * such a module somewhere. It is `skipped`: it has nothing to install.
 *
 * The rule is deliberately narrow. A module whose bundles vanished from the
 * built tree must still be counted nowhere — that gap is the signal the gate's
 * `drop-platform-bundles` negative case reads.
 */

let root: string;

function serviceOverRealLoader(): I18nService {
  return {
    installBundlesForModule: async (moduleId: string, modulePath: string, bundlesDir: string) => ({
      installed: [...loadModuleBundles(moduleId, modulePath, bundlesDir).byLanguage.keys()],
    }),
  } as unknown as I18nService;
}

const log = { info: (): void => undefined, warn: (): void => undefined };

/** A module directory with a `manifest.ts` path and an `i18n/` holding `files`. */
function writeModule(name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'i18n', 'overrides'), { recursive: true });
  for (const [path, body] of Object.entries(files)) writeFileSync(join(dir, path), body);
  return join(dir, 'manifest.ts');
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'endora-206-overrides-only-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('reconcileBundles accounts for every module it is handed', () => {
  it('counts an overlay that ships only override files as skipped', async () => {
    const filePath = writeModule('overrides_only', {
      'i18n/overrides/example_erp_keys.pl.json': JSON.stringify({ 'labels.sku': 'Indeks' }),
    });
    const entry: I18nReconcileEntry = {
      manifest: {
        id: 'overrides_only',
        i18n: { bundlesDir: 'i18n', overridesDir: 'i18n/overrides' },
      },
      filePath,
      origin: 'overlay',
    };

    const result = await reconcileBundles([entry], serviceOverRealLoader(), log);

    expect(result).toMatchObject({ installed: 0, skipped: 1, failed: 0 });
    expect(result.installed + result.skipped + result.failed).toBe(1);
  });

  it('still counts a module whose bundles are missing nowhere, so the boot gate reports it', async () => {
    const filePath = writeModule('bundles_dropped', {});
    const entry: I18nReconcileEntry = {
      manifest: { id: 'bundles_dropped', i18n: { bundlesDir: 'i18n' } },
      filePath,
      origin: 'package',
    };

    const result = await reconcileBundles([entry], serviceOverRealLoader(), log);

    expect(result).toMatchObject({ installed: 0, skipped: 0, failed: 0 });
  });

  it('counts an overlay that ships bundles as well as overrides as installed', async () => {
    const filePath = writeModule('overlay_with_bundles', {
      'i18n/en.json': JSON.stringify({ 'labels.title': 'Title' }),
      'i18n/overrides/catalog.pl.json': JSON.stringify({ 'labels.sku': 'Indeks' }),
    });
    const entry: I18nReconcileEntry = {
      manifest: {
        id: 'overlay_with_bundles',
        i18n: { bundlesDir: 'i18n', overridesDir: 'i18n/overrides' },
      },
      filePath,
      origin: 'overlay',
    };

    const result = await reconcileBundles([entry], serviceOverRealLoader(), log);

    expect(result).toMatchObject({ installed: 1, skipped: 0, failed: 0 });
  });
});
