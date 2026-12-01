import { SchemaExtensionInvalidError } from '../schema-extensions/errors.js';
import { ENTITY_EXTENSION_HOSTS } from '../schema-extensions/extensible-hosts.js';
import type { ColumnExtension } from '../schema-extensions/types.js';
import { dependencyClosureOf } from '../schema-extensions/validate.js';
import { EntityExtensionInvalidError } from './errors.js';
import type { EntityExtensionLoaderEntry, RegisteredEntityExtensionLoader } from './loaders.js';

/**
 * The composition's side-table loaders (`specs/187-side-table-extensions/`
 * FR-053, `contracts/extension-attributes-read-ports.md` §2), beside the
 * command-hook registry and for the same reasons: every module context
 * registers into one instance, `composeModules` seals it once the last module
 * has registered, and the platform — not the host — knows who extends what.
 *
 * Registration resolves nothing and reads no presence state. The refusals are
 * the registry's, raised at the call:
 *
 * | Rule | Refused when |
 * | --- | --- |
 * | L1 `loader-without-extension` | the module's manifest has no `extends` entry on the host |
 * | L2 `duplicate-loader` | a second loader for the same (module, host) |
 * | L3 `registration-after-seal` | the composition has already sealed the registry |
 * | L4 `loader-and-columns-on-one-host` | the loader opts into admin reads and the module also serves `adminReads` D2 columns on the host's table (`specs/193-admin-form-extensions/` FR-015) |
 * | L5 `read-permission-without-admin-reads` | the loader names a `readPermission` and does not opt into admin reads (issue #2078) |
 *
 * One refusal is the seal's, because it needs every manifest's permission
 * vocabulary and, for D2 columns, the ORM's declarations:
 *
 * | Rule | Refused when |
 * | --- | --- |
 * | L6 `undeclared-read-permission` | an `adminReads` loader or D2 column declaration names a `readPermission` that neither its module nor a module it depends on (transitively) declares in its manifest's `permissions` (issue #2078) |
 */

/** One manifest `extends` entry, attributed to the module whose manifest carries it. */
export interface DeclaredEntityExtension {
  readonly moduleId: string;
  readonly entity: string;
  readonly table: string;
}

/**
 * What L6 judges a `readPermission` against: each module's own permission
 * codes and its transitive dependencies — {@link entityExtensionPermissionsFrom}.
 */
export interface EntityExtensionPermissions {
  readonly permissionsByModule: Readonly<Record<string, readonly string[]>>;
  readonly moduleDependencies: Readonly<Record<string, readonly string[]>>;
}

/** The part of a manifest {@link entityExtensionPermissionsFrom} reads. */
export interface EntityExtensionPermissionManifest {
  readonly id: string;
  readonly dependencies?: readonly string[] | undefined;
  readonly permissions?: readonly { readonly code: string }[] | undefined;
}

/** Every manifest's permission codes and dependency closure — what L6 is judged against. */
export function entityExtensionPermissionsFrom(
  manifests: readonly EntityExtensionPermissionManifest[],
): EntityExtensionPermissions {
  const direct = new Map(manifests.map((manifest) => [manifest.id, manifest.dependencies ?? []]));
  return {
    permissionsByModule: Object.fromEntries(
      manifests.map((manifest) => [manifest.id, (manifest.permissions ?? []).map((permission) => permission.code)]),
    ),
    moduleDependencies: Object.fromEntries(
      manifests.map((manifest) => [manifest.id, [...dependencyClosureOf(manifest.id, direct)].sort()]),
    ),
  };
}

/** The part of a manifest {@link entityExtensionDeclarationsFrom} reads. */
export interface EntityExtensionDeclaringManifest {
  readonly id: string;
  readonly extends?: readonly { readonly entity: string; readonly table: string }[] | undefined;
}

/**
 * Every manifest's `extends`, attributed — what L1 is judged against. The
 * declarations themselves are judged (E1 – E5) by the manifest-registry
 * derivation before any module registers; this only reads them.
 */
export function entityExtensionDeclarationsFrom(
  manifests: readonly EntityExtensionDeclaringManifest[],
): DeclaredEntityExtension[] {
  return manifests.flatMap((manifest) =>
    (manifest.extends ?? []).map((entry) => ({ moduleId: manifest.id, entity: entry.entity, table: entry.table })),
  );
}

export interface EntityExtensionLoaderRegistryOptions {
  /** Every composed manifest's `extends` — {@link entityExtensionDeclarationsFrom}. Absent: nothing is declared. */
  readonly declarations?: readonly DeclaredEntityExtension[];
  /**
   * The D2 column declarations this platform's ORM registered — what L4 is
   * judged against, read at the registration of an `adminReads` loader only
   * (the ORM is configured before any module registers; the composition roots
   * pass a reader that refuses otherwise, D-300.23). Absent: no module serves
   * columns.
   */
  readonly columnExtensions?: () => readonly Pick<ColumnExtension, 'module' | 'host' | 'adminReads'>[];
  /**
   * The D2 column declarations whose `readPermission` L6 judges at seal (issue
   * #2078). A reader of its own, not {@link columnExtensions}: `composeApp`
   * passes the same refusing reader, while `composeTestServer`, handed an ORM
   * that is already open, answers an empty list when that ORM recorded nothing
   * (D-300.69). Absent: no column names a `readPermission`.
   */
  readonly columnReadPermissions?: () => readonly Pick<ColumnExtension, 'module' | 'host' | 'readPermission'>[];
  /**
   * Every composed manifest's permission codes and dependency closure —
   * {@link entityExtensionPermissionsFrom} — what L6 judges a `readPermission`
   * against at seal. Absent: no module declares any permission, so every
   * `readPermission` is refused.
   */
  readonly permissions?: EntityExtensionPermissions;
}

const key = (moduleId: string, host: string): string => `${moduleId}\u0000${host}`;

export class EntityExtensionLoaderRegistry {
  readonly #declared = new Map<string, DeclaredEntityExtension>();
  readonly #loaders = new Map<string, RegisteredEntityExtensionLoader>();
  readonly #columnExtensions: EntityExtensionLoaderRegistryOptions['columnExtensions'];
  readonly #columnReadPermissions: EntityExtensionLoaderRegistryOptions['columnReadPermissions'];
  readonly #permissions: EntityExtensionPermissions;
  #sealed = false;

  constructor(options: EntityExtensionLoaderRegistryOptions = {}) {
    this.#columnExtensions = options.columnExtensions;
    this.#columnReadPermissions = options.columnReadPermissions;
    this.#permissions = options.permissions ?? { permissionsByModule: {}, moduleDependencies: {} };
    for (const declaration of options.declarations ?? []) {
      this.#declared.set(key(declaration.moduleId, declaration.entity), declaration);
    }
  }

  get isSealed(): boolean {
    return this.#sealed;
  }

  /** Called by the module context, which supplies `moduleId`; an entry never does. */
  register(moduleId: string, entries: readonly EntityExtensionLoaderEntry<unknown>[]): void {
    for (const entry of entries) {
      const declared = this.#declared.get(key(moduleId, entry.host));
      const refusal = (rule: EntityExtensionInvalidError['rule'], detail: string): EntityExtensionInvalidError =>
        new EntityExtensionInvalidError({
          rule,
          moduleId,
          origin: null,
          table: declared?.table ?? '(none declared)',
          entity: entry.host,
          detail,
        });
      if (this.#sealed) {
        throw refusal(
          'registration-after-seal',
          'the composition has sealed the loader registry; register loaders from registerModule, not later',
        );
      }
      if (declared === undefined) {
        throw refusal(
          'loader-without-extension',
          `the module's manifest has no extends entry on ${entry.host}; declare the side table the loader reads ` +
            `(extends: [{ entity: '${entry.host}', table: '<own table>' }]) or drop the loader`,
        );
      }
      if (this.#loaders.has(key(moduleId, entry.host))) {
        throw refusal(
          'duplicate-loader',
          `a loader for ${entry.host} is already registered by this module; one loader per host reads every ` +
            'side value the module attaches to it',
        );
      }
      const adminReads = entry.adminReads === true;
      if (entry.readPermission !== undefined && !adminReads) {
        throw refusal(
          'read-permission-without-admin-reads',
          'readPermission guards the value on the host\'s admin reads, and the loader does not opt into them; ' +
            'add adminReads: true, or drop readPermission',
        );
      }
      const hostTable = ENTITY_EXTENSION_HOSTS.get(entry.host)?.table;
      if (
        adminReads &&
        hostTable !== undefined &&
        (this.#columnExtensions?.() ?? []).some(
          (columns) => columns.adminReads && columns.module === moduleId && columns.host === hostTable,
        )
      ) {
        throw refusal(
          'loader-and-columns-on-one-host',
          `the module also serves adminReads columns on ${hostTable}, and both would answer ` +
            `extensions.${moduleId} on its admin read; serve one of them there — drop adminReads from the ` +
            'loader or from the column declaration',
        );
      }
      this.#loaders.set(key(moduleId, entry.host), {
        moduleId,
        table: declared.table,
        host: entry.host,
        schema: entry.schema,
        adminReads,
        ...(entry.readPermission === undefined ? {} : { readPermission: entry.readPermission }),
        load: entry.load,
      });
    }
  }

  /**
   * After the last module registered (`composeModules`); every later
   * `register` is L3. Judges L6 first, over every `adminReads` loader and every
   * D2 column declaration that names a `readPermission`, and stays unsealed
   * when it refuses.
   */
  seal(): void {
    for (const loader of this.#loaders.values()) {
      if (loader.readPermission === undefined) continue;
      const reason = this.#unreachable(loader.moduleId, loader.readPermission);
      if (reason === null) continue;
      throw new EntityExtensionInvalidError({
        rule: 'undeclared-read-permission',
        moduleId: loader.moduleId,
        origin: null,
        table: loader.table,
        entity: loader.host,
        detail: `readPermission '${loader.readPermission}' ${reason}`,
      });
    }
    for (const columns of this.#columnReadPermissions?.() ?? []) {
      if (columns.readPermission === undefined) continue;
      const reason = this.#unreachable(columns.module, columns.readPermission);
      if (reason === null) continue;
      throw new SchemaExtensionInvalidError(
        'undeclared-read-permission',
        columns.module,
        null,
        `the columns on ${columns.host}: readPermission '${columns.readPermission}' ${reason}`,
      );
    }
    this.#sealed = true;
  }

  /**
   * Why `moduleId` may not name `code` as a `readPermission`, or `null`: the
   * code must be the module's own or a module's it depends on, so the module
   * that serves the data decides who reads it, and the code is in the
   * vocabulary whenever the module is composed.
   */
  #unreachable(moduleId: string, code: string): string | null {
    const reach = [moduleId, ...(this.#permissions.moduleDependencies[moduleId] ?? [])];
    if (reach.some((id) => (this.#permissions.permissionsByModule[id] ?? []).includes(code))) return null;
    const declarers = Object.entries(this.#permissions.permissionsByModule)
      .filter(([, codes]) => codes.includes(code))
      .map(([id]) => id)
      .sort();
    const remedy = `declare it in this module's manifest (permissions), or name a code of a module it depends on`;
    return declarers.length === 0
      ? `is a permission no composed manifest declares; ${remedy}`
      : `is declared by ${declarers.join(', ')}, which this module does not depend on; ${remedy}`;
  }

  /** The loader `moduleId` registered for `host`, if any. */
  loaderFor(moduleId: string, host: string): RegisteredEntityExtensionLoader | undefined {
    return this.#loaders.get(key(moduleId, host));
  }
}
