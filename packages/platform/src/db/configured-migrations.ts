import type { MigrationObject } from '@mikro-orm/core';
import {
  discoverPackageSchema,
  type EntityClassLike,
  type PackageSchemaContribution,
} from '../packages/package-runtime.js';
import {
  discoverOverlaySchema,
  type OverlaySchemaContribution,
} from '../overlay/overlay-schema.js';
import { selectedDeployment } from '../overlay/deployment-roots.js';
import type { MigratedDeployment } from '../kernel/schema-extensions/registry.js';
import type { ColumnExtension } from '../kernel/schema-extensions/types.js';
import { BASELINE_MIGRATIONS, FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS } from '../migrations/index.js';
import type { DiscoveredManifestEntry } from '../lifecycle/manifest-registry.js';
import {
  orderMigrations,
  type MigrationOrderDiagnostic,
  type MigrationOrigin,
  type MigrationRegistryEntry,
} from './migration-order.js';
import {
  CORE_MODULE_ID,
  PLATFORM_ENTITIES,
  PLATFORM_MIGRATION_ENTRIES,
  mergeByIdentity,
} from './platform-schema.js';
import {
  declaredColumnsByHost,
  guardExternalMigration,
  type ForeignSchemaGuardContext,
  type ForeignWriteExemption,
  type MigrationClass as GuardedMigrationClass,
} from './foreign-schema-guard.js';
import { resolvedColumnExtension } from '../kernel/schema-extensions/define.js';
import { requiredModulesOf, reverseEdgeClause } from './reverse-edge.js';
import { schemaExtensionEntries } from './schema-extension-migration.js';
import {
  rolledOutExtensibleHosts,
  type ExtensibleHostSet,
} from '../kernel/schema-extensions/extensible-hosts.js';
import { SchemaExtensionInvalidError } from '../kernel/schema-extensions/errors.js';
import {
  resolveEntityExtensions,
  type EntityExtensionManifest,
  type ResolvedEntityExtension,
} from '../kernel/entity-extensions/declarations.js';

/**
 * The migration order this platform runs, as a value — with no database in it.
 *
 * `mikro-orm.config.ts` computed this inline and nothing else could read it,
 * because reading it meant importing that config, and **the config captures
 * `DATABASE_URL` at import**: whichever database that variable names when the
 * first import happens is the one the process migrates for the rest of its
 * life. The test harness needs the order *before* it knows which database this
 * run will migrate — issue #289 keys the migration template on it — so the
 * ordering lives here, where it depends on the registry and the manifests and
 * on nothing about a connection.
 *
 * ## Why it is a function, and an `async` one (feature 080, T033 / D-155.4)
 *
 * An installed extension package may ship migrations (D-106.2), and which
 * packages an instance installed is a fact about *the process*, not about the
 * tree — so the committed registries stay bare core and the package half is
 * discovered at runtime (D-119, confirmed as D-155). Discovery reads
 * `node_modules` and dynamically `import()`s each package's `./migrations`
 * export, so the merged order can only be a promise.
 *
 * It is an **async factory rather than a promise-valued export**, and the
 * difference is the defect this file was extracted to escape, one axis over: a
 * promise created at import starts that `node_modules` scan in *every* process
 * that touches this module — including one that only wanted `RegisteredMigration`
 * as a type — and turns a discovery failure into an unhandled rejection in any
 * process that imports without awaiting. A factory does nothing until somebody
 * asks.
 *
 * The result is memoised for the process, because an instance's `node_modules`
 * does not change while the platform runs and there are fourteen direct
 * importers of the ORM config; fourteen call sites must not mean fourteen
 * scans. {@link configuredMigrationsFrom} is the same merge with no discovery
 * in it, for a caller that brings its own inputs.
 *
 * `orderMigrations` throws on a duplicate name, a duplicate per-module
 * timestamp, an unscoped class name or an unknown module id — a loud,
 * actionable failure by design, now raised on the first call rather than at
 * import. A dependency *cycle* is a diagnostic instead, and reacting to it
 * belongs to the readers: see the comment on the warning loop in
 * `mikro-orm.config.ts`.
 */

/** A migration this platform runs, and which producer contributed it. */
export interface RegisteredMigration {
  /** The class name — what `mikro_orm_migrations` records. */
  readonly name: string;
  readonly origin: MigrationOrigin;
}

/**
 * Re-exported, declared in `@endora-commerce/platform`.
 *
 * The orchestrator is the one caller that *asks* the question, and it lives in
 * the platform, which may not name a file this application owns (D-52/D-53).
 * So the shape is declared there and the **answer** — the merge of the
 * committed core registry with whatever packages this instance installed — is
 * built here, where the discovery is. One name for it either way.
 */
export type { MigrationOwnership } from '../lifecycle/services/migration-ownership.js';
import type { MigrationOwnership } from '../lifecycle/services/migration-ownership.js';

/** The result of merging every producer's migrations into one execution order. */
export interface ConfiguredMigrations {
  /** Assigned verbatim to `migrations.migrationsList`. */
  readonly migrations: MigrationObject[];
  /** The ordered set with each entry's origin. */
  readonly registered: readonly RegisteredMigration[];
  /** The class names, in execution order — what a migrated database records. */
  readonly names: readonly string[];
  readonly diagnostics: readonly MigrationOrderDiagnostic[];
  /** Who owns what, for the lifecycle orchestrator's uninstall-revert. */
  readonly ownership: MigrationOwnership;
  /** The installed packages this order was merged from. Empty for bare core. */
  readonly packages: readonly PackageSchemaContribution[];
  /**
   * The active deployment's overlay modules this order was merged from
   * (`specs/190-overlay-full-modules/` FR-033). Empty with no deployment root or
   * `DEPLOYMENT` unset.
   */
  readonly overlays: readonly OverlaySchemaContribution[];
  /**
   * The side tables every composed module declares, resolved over the composed
   * dependency graph (`specs/187-side-table-extensions/` E1 – E5) — what the ORM
   * configuration verifies by default. Absent on an order built by hand, which
   * declares none.
   */
  readonly entityExtensions?: readonly ResolvedEntityExtension[];
  /**
   * The deployment this order was computed for, so `migrate` can name another one
   * whose extension columns it is about to orphan (issue #1947). Absent with no
   * deployment root.
   */
  readonly migrated?: MigratedDeployment;
}

/**
 * One producer outside the committed registry — an installed package or an overlay
 * module — as the merge reads it. The two are merged by one code path and differ in
 * the label a diagnostic prints and in the exemption list the guard is handed.
 */
interface SchemaProducer {
  readonly id: string;
  /** The package's npm name, or the overlay's `overlay apps/<deployment>/modules/<id>`. */
  readonly label: string;
  readonly version: string;
  readonly migrations: readonly MigrationRegistryEntry[];
  readonly entities: readonly EntityClassLike[];
  readonly dependencies: readonly string[];
  readonly nonDeactivatable: boolean;
  readonly schemaExtensions: readonly ColumnExtension[];
  /** Whether R2's first-party ledger may exempt a write of this producer's — never an overlay's (OR-4). */
  readonly exemptible: boolean;
  /** The manifest's `extends`, unvalidated (`specs/187-side-table-extensions/`). */
  readonly entityExtensions: readonly unknown[];
  readonly origin: 'package' | 'overlay';
}

function producersOf(
  packages: readonly PackageSchemaContribution[],
  overlays: readonly OverlaySchemaContribution[],
): SchemaProducer[] {
  return [
    // `?? []`: a contribution built by hand before the field existed — a test
    // harness, an older host's shim — declares nothing, and must keep merging.
    ...packages.map((contribution) => ({
      id: contribution.id,
      label: contribution.packageName,
      version: contribution.version,
      migrations: contribution.migrations,
      entities: contribution.entities,
      dependencies: contribution.dependencies,
      nonDeactivatable: contribution.nonDeactivatable === true,
      schemaExtensions: contribution.schemaExtensions ?? [],
      exemptible: true,
      entityExtensions: contribution.entityExtensions ?? [],
      origin: 'package' as const,
    })),
    ...overlays.map((contribution) => ({
      id: contribution.id,
      label: contribution.source,
      version: contribution.version,
      migrations: contribution.migrations,
      entities: contribution.entities,
      dependencies: contribution.dependencies,
      nonDeactivatable: contribution.nonDeactivatable,
      schemaExtensions: contribution.schemaExtensions,
      exemptible: false,
      entityExtensions: contribution.entityExtensions ?? [],
      origin: 'overlay' as const,
    })),
  ];
}

/** The origins the foreign-schema guard wraps: every one that is neither `core` nor `generated` (R-7). */
const GUARDED_ORIGINS: ReadonlySet<MigrationOrigin> = new Set(['external', 'overlay']);

/**
 * The cross-cutting pseudo-module owning the platform's own migrations.
 *
 * Declared in `./platform-schema.ts`, beside the migrations it owns, and
 * re-exported here because five programs outside that file need the same
 * literal — the scaffolder, the registry round-trip, the instance-order guard
 * and the two merges below — and a second spelling of a module id is a second
 * answer waiting to disagree. It moved when this file learned to read that one:
 * a constant declared here and read back from there is an import cycle
 * evaluated in whichever order a consumer happened to enter it.
 */
export { CORE_MODULE_ID } from './platform-schema.js';

/**
 * The committed core artefacts, **received** rather than imported
 * (`specs/110-instance-repository/` R7.4, FR-014).
 *
 * `migrations-registry.generated.ts` and `manifest-index.generated.ts` are
 * facts about *one repository's tree*, are host-owned (D-160.3, D-104) and stay
 * bare core under every value of `DEPLOYMENT` — so the platform may not name
 * either (D-52/D-53). `backend/src/db/configured-migrations.ts` is the binding
 * that supplies them, and an instance writes the same two lines against its own
 * artefacts.
 */
export interface CoreMigrationSources {
  /** The committed migration registry — `MIGRATION_REGISTRY` in this tree. */
  readonly coreEntries: readonly MigrationRegistryEntry[];
  /**
   * The generated manifest index this build ships — `DISCOVERED_MANIFESTS`.
   *
   * Declared structurally in `../lifecycle/manifest-registry.ts` for the reason
   * given there: `tsc` holds the generated shape and this one together at the
   * binding's call site.
   */
  readonly manifests: readonly DiscoveredManifestEntry[];
}

/**
 * Build an ownership answer over an explicit registry and an explicit set of
 * modules that registry is authoritative for.
 *
 * The covered set is **not** derived from the entries: a module that ships no
 * migration is covered and owns none, and those are the two answers that must
 * not be confused. It comes from the manifests the registry was built
 * alongside, which is the only thing that knows a module exists at all.
 */
export function migrationOwnershipOf(
  entries: readonly MigrationRegistryEntry[],
  coveredModuleIds: Iterable<string>,
): MigrationOwnership {
  const covered = new Set(coveredModuleIds);
  const byModule = new Map<string, string[]>();
  for (const entry of entries) {
    const names = byModule.get(entry.moduleId);
    if (names) names.push(entry.cls.name);
    else byModule.set(entry.moduleId, [entry.cls.name]);
  }
  for (const names of byModule.values()) names.sort();
  return {
    coveredModuleIds: covered,
    migrationNamesFor(moduleId: string): readonly string[] | null {
      if (!covered.has(moduleId)) return null;
      return byModule.get(moduleId) ?? [];
    },
  };
}

/** Every module id the committed core artefacts answer for, plus `core` itself. */
function coreModuleIds(manifests: readonly DiscoveredManifestEntry[]): string[] {
  return [CORE_MODULE_ID, ...manifests.map((entry) => entry.id)];
}

/**
 * Ownership over the **committed core registry alone** — no discovery, no
 * `node_modules`, nothing async.
 *
 * This is what a caller that never merged a package gets, and it is a
 * declaration rather than a fallback: it says *"I was given the core registry,
 * so I answer for core modules and for nothing else"*. Handed a package's
 * module id it returns `null`, which the orchestrator refuses on — the right
 * answer, because a core-only registry genuinely cannot enumerate a package's
 * chain and reverting nothing would leave the package's table behind.
 */
export function committedMigrationOwnership(sources: CoreMigrationSources): MigrationOwnership {
  return migrationOwnershipOf(sources.coreEntries, coreModuleIds(sources.manifests));
}

/**
 * Merge one producer set into an execution order — the whole computation, with
 * no discovery in it.
 *
 * Exported so a test can drive the merge over inputs it built itself, and so
 * the discovery path below has nothing of its own to get wrong.
 */
export function configuredMigrationsFrom(inputs: {
  readonly coreEntries: readonly MigrationRegistryEntry[];
  readonly coreModuleDependencies: ReadonlyMap<string, readonly string[]>;
  readonly packages: readonly PackageSchemaContribution[];
  /**
   * The active deployment's overlay modules (`specs/190-overlay-full-modules/`
   * FR-033 – FR-036). Merged as the packages are, after them, with origin
   * `overlay` and **no** exemption (OR-4). Absent is none.
   */
  readonly overlays?: readonly OverlaySchemaContribution[];
  /**
   * The frozen historical prefix, by identity. Defaults to the list
   * `@endora-commerce/platform` publishes, which is what every real composition
   * uses.
   *
   * It is a parameter for the reason the two inputs above are: so a guard can
   * drive the real merge over a baseline it built itself.
   * `test/unit/db/instance-migration-order.test.ts` computes the *unrepaired*
   * membership predicate as a list and orders the same corpus with it, which is
   * how the defect this feature closed stays measurable after the repair
   * instead of becoming a sentence in a doc block.
   */
  readonly baseline?: readonly string[];
  /**
   * The extensible hosts in force for the generated schema-extension steps.
   * Defaults to the rolled-out list (`specs/178-extensible-columns/` FR-011); a
   * test passes a throwaway host here.
   */
  readonly extensibleHosts?: ExtensibleHostSet;
  /**
   * The first-party writes the foreign-schema guard lets through
   * (`specs/178-extensible-columns/` FR-071). Defaults to the list
   * `composer:generate` renders from R2's ledger; a test passes its own.
   */
  readonly foreignWriteExemptions?: readonly ForeignWriteExemption[];
  /**
   * The required set (`activation.nonDeactivatable`) of the committed manifests,
   * for D-291 R-A7's clause (c); the packages' own flags are added to it.
   */
  readonly requiredModules?: ReadonlySet<string>;
  /**
   * The committed modules' side-table declarations
   * (`specs/187-side-table-extensions/` FR-005: a core module declares on the
   * terms a package does). The packages' and overlays' come with them.
   */
  readonly coreEntityExtensions?: readonly EntityExtensionManifest[];
}): ConfiguredMigrations {
  // `specs/178-extensible-columns/` FR-020 — one generated step per installed
  // module that declares extension columns, at the head of that module's block.
  // V2 is asked here, before any DDL can be generated for a host that is not
  // rolled out; the ORM configuration asks it again of the same packages.
  const hosts = inputs.extensibleHosts ?? rolledOutExtensibleHosts();
  const overlays = inputs.overlays ?? [];
  const producers = producersOf(inputs.packages, overlays);
  for (const contribution of producers) {
    for (const declaration of contribution.schemaExtensions) {
      if (!hosts.has(declaration.host)) {
        throw new SchemaExtensionInvalidError(
          'host-not-extensible',
          declaration.module,
          null,
          `"${declaration.host}" is not extensible on this platform; extensible hosts: ` +
            `${[...hosts.keys()].sort().join(', ') || '(none)'} (declared in ${contribution.label})`,
        );
      }
    }
  }
  // Review finding 4 — `x_<module>_<snake(key)>` can resolve to one name for
  // two modules; refuse before any DDL rather than meet a raw unique violation
  // (or a silent adoption) in the reconcile. Index names are schema-wide.
  const columnOwners = new Map<string, string>();
  const indexOwners = new Map<string, string>();
  for (const contribution of producers) {
    for (const declaration of contribution.schemaExtensions) {
      const resolved = resolvedColumnExtension(declaration);
      for (const column of resolved.columns) {
        const claims: Array<[Map<string, string>, string, string]> = [
          [columnOwners, `${resolved.host}.${column.physicalName}`, `column "${resolved.host}"."${column.physicalName}"`],
        ];
        if (column.indexName !== null) claims.push([indexOwners, column.indexName, `index "${column.indexName}"`]);
        for (const [owners, name, what] of claims) {
          const other = owners.get(name);
          if (other !== undefined && other !== resolved.module) {
            throw new SchemaExtensionInvalidError(
              'physical-name-collision',
              resolved.module,
              column.key,
              `${what} is declared by both "${other}" and "${resolved.module}" (declared in ` +
                `${contribution.label}). Physical names are x_<module>_<snake_case(key)>, which two ` +
                `module ids can share; rename the key in one of the declarations.`,
            );
          }
          owners.set(name, resolved.module);
        }
      }
    }
  }
  const generated = schemaExtensionEntries(
    producers.map((contribution) => ({
      moduleId: contribution.id,
      version: contribution.version,
      declarations: contribution.schemaExtensions,
    })),
  );
  // `specs/178-extensible-columns/` FR-070 (OR-5) — every installed package's
  // migration runs through the foreign-schema guard: a statement writing a table
  // the package's module does not own is refused and the run rolls back. The
  // wrapper keeps the class name, so ordering and history see the package's own.
  // An overlay module's migrations take the same guard with **no** exemption
  // (`specs/190-overlay-full-modules/` OR-4): R2's ledger is first-party, and being
  // the deployment's own buys nothing.
  const exemptions = inputs.foreignWriteExemptions ?? FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS;
  // D-291 R-A7 — who owns which table at run time (each package's entities) and
  // the merged dependency graph and required set the clause reads. Evaluated
  // lazily, at migrate, so the graph below is complete by then.
  const entitiesByModule = new Map(producers.map((contribution) => [contribution.id, contribution.entities] as const));
  const required = new Set<string>([
    ...(inputs.requiredModules ?? []),
    ...producers.filter((contribution) => contribution.nonDeactivatable).map((c) => c.id),
  ]);
  const guarded = producers.flatMap((contribution) => {
    const context: ForeignSchemaGuardContext = {
      moduleId: contribution.id,
      packageName: contribution.label,
      entities: contribution.entities,
      platformEntities: PLATFORM_ENTITIES,
      declaredHosts: declaredColumnsByHost(contribution.schemaExtensions),
      exemptions: contribution.exemptible
        ? exemptions.filter((exemption) => exemption.moduleId === contribution.id)
        : [],
      moduleMigrations: () => contribution.migrations.map((entry) => entry.cls as unknown as GuardedMigrationClass),
      reverseEdges: {
        entitiesByModule,
        clause: (owner) =>
          reverseEdgeClause({ writer: contribution.id, owner, dependencies: moduleDependencies, required }),
      },
    };
    // Only a real class can be subclassed; a stand-in a test registers to drive
    // the ordering alone is not a migration anything runs.
    return contribution.migrations.map((entry) =>
      GUARDED_ORIGINS.has(entry.origin ?? 'core') && typeof entry.cls === 'function'
        ? { ...entry, cls: guardExternalMigration(entry.cls as unknown as GuardedMigrationClass, context) as never }
        : entry,
    );
  });
  const entries: MigrationRegistryEntry[] = [...inputs.coreEntries, ...guarded, ...generated];
  const moduleDependencies = new Map(inputs.coreModuleDependencies);
  // A package's own module is a node in the graph like any other, so its chain
  // lands at its topological position. Its `dependencies` are read from the
  // manifest the package published; an id already in the map is a collision
  // `assertNoPackageModuleIdCollisions` refused before anything got here.
  //
  // Until `specs/110-instance-repository/` T141 that first clause was a comment
  // and not a fact: the fallback was `[]`, and it was unreachable in this
  // repository because the committed index carries every module package. An
  // instance has no index, so every module was a graph root and feature 081's
  // per-module order became whichever order the tie-break produced.
  for (const contribution of producers) {
    if (!moduleDependencies.has(contribution.id)) {
      moduleDependencies.set(contribution.id, contribution.dependencies);
    }
  }

  const ordered = orderMigrations({
    entries,
    moduleDependencies,
    baseline: inputs.baseline ?? BASELINE_MIGRATIONS,
  });

  // `specs/187-side-table-extensions/` E1 – E5 over the composed graph — the one
  // every origin is ordered by, so a host owner reached through a module of
  // another origin is in the closure. Refused here, before any migration runs.
  const entityExtensions = resolveEntityExtensions(
    [
      ...(inputs.coreEntityExtensions ?? []),
      ...producers.map((contribution) => ({
        moduleId: contribution.id,
        origin: contribution.origin,
        dependencies: contribution.dependencies,
        extends: contribution.entityExtensions,
      })),
    ],
    { dependencies: moduleDependencies },
  );

  const registryByName = new Map(entries.map((entry) => [entry.cls.name, entry] as const));
  const registered: RegisteredMigration[] = ordered.migrations.map((migration) => {
    const entry = registryByName.get(migration.name);
    if (entry === undefined) {
      throw new Error(
        `[configured-migrations] "${migration.name}" is in the migration order but not in the ` +
          `registry that order was computed from, so nothing here can say which producer it ` +
          `came from. Whoever merges a second producer's migrations into this order must merge ` +
          `their registry entries too — the test harness floors its template digest per origin.`,
      );
    }
    return { name: migration.name, origin: entry.origin ?? 'core' };
  });

  return {
    migrations: ordered.migrations,
    registered,
    names: registered.map((migration) => migration.name),
    diagnostics: ordered.diagnostics,
    ownership: migrationOwnershipOf(entries, [
      ...inputs.coreModuleDependencies.keys(),
      ...producers.map((contribution) => contribution.id),
    ]),
    packages: inputs.packages,
    overlays,
    entityExtensions,
  };
}

/**
 * The committed core dependency map: `core`, plus every manifest the index
 * holds.
 *
 * This is **the** derivation of the migration ordering graph — the one
 * expression in this platform that turns manifests into the edges
 * `orderMigrations` walks. D-44 §8 singles it out as the site most likely to be
 * broken by a well-meaning later edit, because unioning `nonBindingDependencies`
 * or `acknowledgedDependencies` into it is a two-word change that no type would
 * catch and that buys a cross-module foreign key whose ordering claim lives in
 * an array `fk-dependency-drift.test.ts` does not read.
 *
 * It is exported for the same reason {@link configuredMigrationsFrom} is: so a
 * guard can drive the real derivation instead of reading its source text.
 * `test/contract/_lifecycle/non-binding-dependencies.contract.test.ts` calls it
 * over the live manifests and holds every entry to `manifest.dependencies`
 * exactly, and traces the one `orderMigrations` call back to it through
 * {@link discoverConfiguredMigrations}.
 *
 * That trace, and not a rule about callers, is what refuses a second ordering
 * graph. This sentence used to read *"nothing in `src` calls it but
 * {@link discoverConfiguredMigrations} — a second caller would be a second
 * ordering graph"*, and it was already false when it was written: the host binds
 * this function a second time so that its own tests can drive it over the
 * generated index, and a second **caller** is neither necessary nor sufficient
 * for a second **graph**. What the guard counts is calls of `orderMigrations`;
 * what it follows is the input of the one call there may be.
 */
export function committedModuleDependencies(
  manifests: readonly DiscoveredManifestEntry[],
): Map<string, readonly string[]> {
  return new Map<string, readonly string[]>([
    [CORE_MODULE_ID, []],
    ...manifests.map((entry) => [entry.id, entry.manifest.dependencies ?? []] as const),
  ]);
}

/**
 * This platform's migration order: the committed core registry the host
 * supplies, merged with every installed package's `./migrations` export and,
 * given `deploymentRoot` — the directory holding `apps/` — the active
 * deployment's overlay modules (`specs/190-overlay-full-modules/` FR-035).
 *
 * `env` selects the `node_modules` roots (`ENDORA_INSTANCE_ROOT`) and the
 * deployment (`DEPLOYMENT`); with no root or no deployment the order is exactly
 * what it was before an overlay could ship a migration. Memoisation
 * is the binding's, not this file's: how many times one process may ask is a
 * fact about that process, and a memo here would answer a second host's
 * registry with the first one's order.
 */
export async function discoverConfiguredMigrations(
  sources: CoreMigrationSources,
  env: NodeJS.ProcessEnv = process.env,
  deploymentRoot?: string,
): Promise<ConfiguredMigrations> {
  const coreModuleDependencies = committedModuleDependencies(sources.manifests);
  const packages = await discoverPackageSchema(env);
  // V10 for an overlay's `schemaExtensions` walks the composed graph
  // (`specs/190-overlay-full-modules/` FR-065): core's edges and the packages'
  // beside the overlays', so a host owner reached through a module outside the
  // overlay root is in the closure, as it is in the order computed below.
  const composedDependencies = new Map<string, readonly string[]>(coreModuleDependencies);
  for (const contribution of packages) {
    if (!composedDependencies.has(contribution.id)) {
      composedDependencies.set(contribution.id, contribution.dependencies);
    }
  }
  const order = configuredMigrationsFrom({
    // The platform's own migrations are merged in here rather than asked of the
    // host (`specs/110-instance-repository/` T141). They are this package's
    // schema, a client receives them by installing it, and an instance supplies
    // `coreEntries: []` — which used to mean it ran none of them and died on
    // the first module migration to touch a table `core_foundation_init`
    // creates. Where a host does name them, as this repository's generated
    // registry does by bare specifier, the merge is an identity de-duplication
    // over the same objects and changes nothing; two objects of one name mean
    // two copies of this package in one process (D-160.6), which survives as a
    // duplicate name and is refused by `orderMigrations`' own rule.
    coreEntries: mergeByIdentity(
      sources.coreEntries,
      PLATFORM_MIGRATION_ENTRIES,
      (entry) => entry.cls,
    ),
    coreModuleDependencies,
    packages,
    overlays: await discoverOverlaySchema(deploymentRoot, env, { composedDependencies }),
    requiredModules: requiredModulesOf(sources.manifests),
    coreEntityExtensions: sources.manifests.map((entry) => ({
      moduleId: entry.id,
      origin: 'core' as const,
      dependencies: entry.manifest.dependencies ?? [],
      extends: entry.manifest.extends,
    })),
  });
  return deploymentRoot === undefined
    ? order
    : { ...order, migrated: { deploymentRoot, deployment: selectedDeployment(env) } };
}
