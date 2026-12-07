import { PERMISSION_CATALOGUE, type ModuleManifest } from '@endora-commerce/contracts';

/**
 * The owning module's permission codes a setting declares for the generic
 * Settings routes (`readPermission` / `writePermission` on its manifest entry).
 * Both absent is the ordinary case: the setting answers to `settings:read` /
 * `settings:write` alone.
 */
export interface SettingPermissionDeclaration {
  readonly readPermission?: string;
  readonly writePermission?: string;
}

/** What the generic routes ask about one setting. */
export interface SettingPermissionLookup {
  forCode(code: string): SettingPermissionDeclaration;
}

/** The narrow view of a module-registry entry this file reads. */
type ManifestSource = { readonly manifest: ModuleManifest };

/**
 * Every declaration, read once from the manifests the deployment composed
 * (`resolvedModuleRegistry`). The manifests are fixed at composition, so there
 * is nothing to refresh.
 *
 * Keyed by setting code alone: a code is unique across the platform, which the
 * reconciler already refuses to let two modules break (`SettingCodeConflict`).
 * A setting's declaration does not depend on whether its owner is present: a
 * switched-off module's settings stay readable (Constitution XVII), and they
 * stay behind the same codes while they are.
 */
export class SettingPermissionDeclarations implements SettingPermissionLookup {
  readonly #byCode = new Map<string, SettingPermissionDeclaration>();

  constructor(registry: ReadonlyArray<ManifestSource>) {
    for (const { manifest } of registry) {
      for (const setting of manifest.settings?.settings ?? []) {
        if (setting.readPermission === undefined && setting.writePermission === undefined) continue;
        this.#byCode.set(setting.code, {
          ...(setting.readPermission !== undefined ? { readPermission: setting.readPermission } : {}),
          ...(setting.writePermission !== undefined ? { writePermission: setting.writePermission } : {}),
        });
      }
    }
  }

  forCode(code: string): SettingPermissionDeclaration {
    return this.#byCode.get(code) ?? {};
  }
}

/** A setting names a permission code nobody declares. */
export class UnknownSettingPermission extends Error {
  override readonly name = 'UnknownSettingPermission';
}

/**
 * The boot check: every `readPermission` / `writePermission` a setting declares
 * must be a code the platform knows.
 *
 * "Knows" is the **vocabulary** — the core `PERMISSION_CATALOGUE` plus every
 * composed module's manifest `permissions`, present or not — the same
 * population `admin_roles`' `PermissionCatalogueService.listKnownCodes()`
 * merges. Not the grantable set: a setting whose owner is switched off keeps
 * its declaration, and a boot must not fail because an operator switched a
 * module off.
 *
 * A code outside it is refused rather than tolerated, because it can never be
 * granted: every role would lose the setting on the generic Settings screen and
 * nothing would say why.
 */
export function assertSettingPermissionsKnown(registry: ReadonlyArray<ManifestSource>): void {
  const known = new Set<string>(PERMISSION_CATALOGUE.map((row) => row.code));
  for (const { manifest } of registry) {
    for (const permission of manifest.permissions ?? []) known.add(permission.code);
  }

  const unknown: string[] = [];
  for (const { manifest } of registry) {
    for (const setting of manifest.settings?.settings ?? []) {
      for (const field of ['readPermission', 'writePermission'] as const) {
        const code = setting[field];
        if (code !== undefined && !known.has(code)) {
          unknown.push(
            `setting "${setting.code}" (module "${manifest.id}") declares ${field} "${code}"`,
          );
        }
      }
    }
  }
  if (unknown.length > 0) {
    throw new UnknownSettingPermission(
      `[settings] ${unknown.join('; ')}, which no permission catalogue entry or module manifest ` +
        'declares. Declare the code in the owning module\'s manifest `permissions`, or correct ' +
        'the setting.',
    );
  }
}
