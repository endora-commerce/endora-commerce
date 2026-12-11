import { describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@endora-commerce/contracts';
import {
  resolveManifestEntries,
  type ManifestSources,
  type OverlayModuleFound,
  type PackageModuleFound,
  type RegisteredManifestEntry,
} from './manifest-registry.js';

/**
 * Spec 206, T014 (FR-005, research R3.2, `contracts/ports-and-manifest.md`) —
 * only an **overlay** module may declare `manifest.i18n.overridesDir`.
 *
 * Rewording another module's keys from a data file is the per-deployment
 * customisation Principle XV asks for. A core workspace module or an installed
 * package doing it would be one module rewording another with nothing
 * declaring the coupling — the same ownership line `ctx.di.decorate` draws
 * across owners (D-156.4 as narrowed by D-296). So the declaration is refused
 * where the resolved manifest set is assembled, which is the one place every
 * composition root, the boot and every `module:*` command pass through, with
 * the refusal named after the decoration one: `I18N_OVERRIDES_NOT_OFFERED`.
 *
 * Every offending module is named in one refusal, on the precedent of the
 * module-id collision check above it: an operator with two bad packages should
 * have to run this once.
 */

const manifestOf = (id: string, i18n?: ModuleManifest['i18n']): ModuleManifest => ({
  id,
  name: id,
  version: '1.0.0',
  dependencies: [],
  ...(i18n ? { i18n } : {}),
});

const WITH_OVERRIDES = { bundlesDir: 'i18n', overridesDir: 'i18n/overrides' } as ModuleManifest['i18n'];

const coreEntry = (id: string, i18n?: ModuleManifest['i18n']): RegisteredManifestEntry => ({
  manifest: manifestOf(id, i18n),
  filePath: `/repo/packages/modules/${id}/src/manifest.ts`,
  origin: 'core',
});

const overlayFound = (id: string, i18n?: ModuleManifest['i18n']): OverlayModuleFound => ({
  id,
  manifest: manifestOf(id, i18n),
  filePath: `/deploy/backend/src/apps/acme/modules/${id}/manifest.ts`,
});

const packageFound = (id: string, i18n?: ModuleManifest['i18n']): PackageModuleFound => ({
  id,
  manifest: manifestOf(id, i18n),
  filePath: `/instance/node_modules/@vendor/${id}/package.json`,
  packageName: `@vendor/${id}`,
});

const sourcesOf = (over: Partial<ManifestSources> = {}): ManifestSources => ({
  core: [],
  overlay: async () => [],
  packages: async () => [],
  ...over,
});

describe('i18n.overridesDir — offered to overlay modules only', () => {
  it('accepts an overlay module declaring it', async () => {
    const resolved = await resolveManifestEntries(
      sourcesOf({ overlay: async () => [overlayFound('acme_wording', WITH_OVERRIDES)] }),
    );
    const entry = resolved.find((e) => e.manifest.id === 'acme_wording');
    expect(entry?.origin).toBe('overlay');
    expect((entry?.manifest.i18n as { overridesDir?: string } | undefined)?.overridesDir).toBe('i18n/overrides');
  });

  it('refuses a core module declaring it', async () => {
    await expect(
      resolveManifestEntries(sourcesOf({ core: [coreEntry('orders', WITH_OVERRIDES)] })),
    ).rejects.toMatchObject({ code: 'I18N_OVERRIDES_NOT_OFFERED', message: expect.stringContaining('orders') });
  });

  it('refuses an installed package declaring it', async () => {
    await expect(
      resolveManifestEntries(sourcesOf({ packages: async () => [packageFound('vendor_wording', WITH_OVERRIDES)] })),
    ).rejects.toMatchObject({
      code: 'I18N_OVERRIDES_NOT_OFFERED',
      message: expect.stringContaining('vendor_wording'),
    });
  });

  it('names every offender in one refusal', async () => {
    const refusal = resolveManifestEntries(
      sourcesOf({
        core: [coreEntry('orders', WITH_OVERRIDES)],
        packages: async () => [packageFound('vendor_wording', WITH_OVERRIDES)],
      }),
    );
    await expect(refusal).rejects.toMatchObject({ code: 'I18N_OVERRIDES_NOT_OFFERED' });
    const message = await refusal.catch((err: Error) => err.message);
    expect(message).toContain('orders');
    expect(message).toContain('vendor_wording');
  });

  it('leaves a module that declares only bundlesDir alone, whatever its origin', async () => {
    const plain = { bundlesDir: 'i18n' } as ModuleManifest['i18n'];
    await expect(
      resolveManifestEntries(
        sourcesOf({
          core: [coreEntry('orders', plain)],
          overlay: async () => [overlayFound('acme_notes', plain)],
          packages: async () => [packageFound('vendor_blog', plain)],
        }),
      ),
    ).resolves.toHaveLength(3 + (await resolveManifestEntries(sourcesOf())).length);
  });
});
