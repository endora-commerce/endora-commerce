#!/usr/bin/env tsx
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Generates the four files that name every module by hand today:
 *
 *   - `backend/src/composition.generated.ts` — the list a composition root
 *     walks: one `{ id, version, registerModule }` entry per converted **core**
 *     module, in the order it must be composed.
 *   - `backend/src/manifest-index.generated.ts` — the one
 *     manifest registry: every core module's manifest, plus the install hooks
 *     it exports.
 *   - `backend/src/db/entities-registry.generated.ts` — the explicit entity
 *     class list MikroORM discovers through.
 *   - `backend/src/db/migrations-registry.generated.ts` — every migration in
 *     the repository, with the module that owns it.
 *   - `admin/src/modules.generated.ts` — the admin contribution registry: the
 *     `./admin` layer of every module package that ships one (feature 091,
 *     Phase 2). The fifth artefact, and the one that converts the last two
 *     hand-written registries a module author had to edit, `admin/src/App.tsx`
 *     and `admin/src/components/AppShell.tsx`.
 *
 * Why generate them (feature 072, FR-030..FR-040): adding a module was three
 * edits in files it does not own, and removing one was an archaeology exercise.
 * When the list is a filesystem walk, adding a module is adding a folder and
 * removing one is deleting it — which is the property US4 tests.
 *
 * Why *one* manifest registry (feature 071, F2): there were two generated files
 * importing the same manifest of the same module, refreshed by two different
 * commands, and only a full build ran both — so deleting a module directory
 * regenerated one and left the other importing a path that no longer existed.
 * Everything the second file added is derivable from the first: a core module's
 * `filePath` is its id under the modules root, and its hooks are exports of the
 * manifest already imported. So `registered-manifests.ts` is now ordinary source
 * that derives `REGISTERED_MANIFESTS` from the index, and this is the only
 * generator that names a manifest.
 *
 * Why the two `db/` registries joined it (feature 071, F2): they were the last
 * two hand-maintained lists, 219 imports and 130 entries, and both fail
 * silently. An entity nobody added surfaces as an ORM error somewhere
 * unrelated; a migration nobody registered simply does not run, so
 * `migration:pending` reports nothing pending and the first symptom is a query
 * against a table that was never created. They are emitted from the same tree
 * walk, by the same command, so the drift that produced this consolidation
 * cannot come back through a fourth file.
 *
 * Usage:
 *   pnpm --filter backend run composer:generate
 *
 * Every output is committed so a build needs no filesystem walk and so a
 * reviewer sees the composition change in the diff. `check-overlay-determinism`
 * re-renders them in-process and byte-compares to disk, which is why the render
 * functions below are pure and exported (and why nothing here shells out to
 * git — the CI slim image has no git).
 */

import {
  absolutePathInPackage,
  declaredExports,
  discoverModulePackages,
  installedModulePackages,
  isDeclaredEntryPoint,
  ModulePackageError,
  packageRelativePathOf,
  packageSpecifierFor,
  publishedManifestEntryOf,
  readEmitLayout,
  type ModulePackage,
} from './lib/module-packages.js';
import {
  platformPackageNameOf,
  platformSourceRootAt,
  platformSubpathsAt,
  PlatformRootUnresolvableError,
} from './lib/platform-root.js';
import { barrelKeyOf, parseBarrel, type BarrelParse } from './lib/platform-surface.js';
import { entityDeclarations, entityDecoratorMentionLine } from './lib/entity-declarations.js';
import {
  analyzeSource as entityDecoratorFindings,
  findingMessage as entityDecoratorFindingMessage,
} from '@endora-commerce/cli/rules/entity-decorators.js';
import {
  analyzeSource as tenantClassificationFindings,
  classifyFindings,
  remedyFor as tenantClassificationRemedy,
} from '@endora-commerce/cli/rules/entity-tenant-classification.js';
import {
  runtimeRelativeSpecifiers,
  schemaExtensionDeclarationSites,
} from './lib/schema-extension-declarations.js';
import { firstPartyBridges, firstPartyDerivedDowns } from './lib/first-party-bridges.js';
import { declaresRegisterModule } from './lib/module-roots.js';
import { BASELINE_THROUGH } from '@endora-commerce/platform/db';
import { BASELINE_MIGRATION_INVENTORY } from '@endora-commerce/platform/migrations';
import {
  adminRegistryOutputPathIn,
  adminSourceRootIn,
  collectAdminContributions,
  collectBlockStylesheets,
  collectOverlayAdminSources,
  orphanDeploymentRegistries,
  collectTailwindSources,
  emitAdminRegistry,
  emitTailwindRegistry,
  renderDeploymentAdminRegistriesInto,
  tailwindRegistryOutputPathIn,
} from './lib/admin-artefacts.js';
// The entity index's renderer, shared with `endora generate` for the same reason
// — see the wrapper block below and `contracts/instance-repository.md` R3.5.
import {
  collectEntityIndexEntries,
  emitEntityIndex,
  entityIndexOutputPathIn,
} from './lib/entity-index-artefact.js';
import { nodeWorkspaceFs, workspaceMembers } from './lib/workspace-packages.js';
// `specs/189-command-middleware/contracts/module-origin.md` §2 — the release's
// first-party module packages are the release index's rule, imported rather
// than restated.
import { publishablePackages } from '@endora-commerce/cli/lib/release-index.js';
import {
  DOCS_SIDEBAR_ARTEFACT,
  docsDeclarationIn,
  MODULE_MAP_ARTEFACT,
  resolveDocsLayout,
} from './lib/module-docs.js';
// The documentation artefacts' renderer, shared with `endora generate` — see the
// wrapper block below and `contracts/instance-repository.md` R3.5.
import {
  collectDocsIntoSiteFrom,
  docsRegistryOf,
  docsRootOf,
  referencePagePaths,
  renderDocsSidebarFrom,
  renderModuleMapFrom,
  renderModuleReferencesFrom,
  type DocsCollection,
  type DocsRegistry,
} from './lib/docs-artefacts.js';
// Re-exported at this path because feature 100's tests name them here and the
// move changed where they live, not what they are.
export {
  collectDocsRegistry,
  emitDocsSidebar,
  emitModuleMap,
  emitModuleReference,
  referenceOf,
  referencePagePaths,
  strayReferencePages,
  StrayReferencePageError,
  type DocsCollection,
  type ModuleReference,
} from './lib/docs-artefacts.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, '../src');
const modulesRoot = join(srcRoot, 'modules');
/** The repository root — the workspace declaration is one level above `backend/`. */
const repoRoot = resolve(here, '../..');

/**
 * Every module package this repository declares, resolved once per process.
 *
 * Memoised because all four artefacts need it and it is a filesystem read of
 * the workspace globs; the generator is a short-lived CLI, so "once per
 * process" and "once per run" are the same thing. `renderAll` passes the list
 * down explicitly so a test can drive the renderers over a synthetic set.
 */
let modulePackagesCache: readonly ModulePackage[] | null = null;
export function modulePackages(): readonly ModulePackage[] {
  modulePackagesCache ??= discoverModulePackages(repoRoot);
  return modulePackagesCache;
}

const composerOutputPath = join(srcRoot, 'composition.generated.ts');
const manifestIndexOutputPath = join(srcRoot, 'manifest-index.generated.ts');
const entitiesRegistryOutputPath = join(srcRoot, 'db', 'entities-registry.generated.ts');
const migrationsRegistryOutputPath = join(srcRoot, 'db', 'migrations-registry.generated.ts');

/**
 * How the emitted manifest index reaches {@link resolveManifestPath}.
 *
 * Computed from the two paths rather than written as `'./manifest-locations.js'`,
 * so that moving either file — the index becomes host-owned under `backend/src/`
 * per D-160.3 — changes this specifier in the next regeneration instead of
 * leaving an artefact that imports a path no longer there (D-100).
 */
const manifestLocationsPath = join(srcRoot, 'manifest-locations.ts');
const manifestLocationsSpecifier = ((): string => {
  const relativePath = relative(dirname(manifestIndexOutputPath), manifestLocationsPath)
    .split('\\')
    .join('/')
    .replace(/\.ts$/, '.js');
  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`;
})();

/**
 * Where every committed artefact lands. Exported so `overlay:check` can state
 * what it covers without rendering anything, and so a test can compare that
 * against the `*.generated.ts` files actually on disk — a generated file no
 * determinism gate looks at is a file that drifts unnoticed, which is the
 * defect this generator was consolidated to end.
 *
 * A **function** rather than a constant since feature 091's fifth artefact:
 * the admin registry's location is derived from the workspace member declaring
 * the `"@/*"` alias, which is filesystem work, and a module-level constant
 * would do it at *import* time — so a tree with no such member would throw
 * before any caller had a chance to say what it was doing.
 */
export function generatedArtifactPaths(): readonly string[] {
  return [
    composerOutputPath,
    manifestIndexOutputPath,
    entitiesRegistryOutputPath,
    migrationsRegistryOutputPath,
    baselineListOutputPath(),
    foreignWriteExemptionsOutputPath(),
    firstPartyModulesOutputPath(),
    adminRegistryOutputPathIn(repoRoot),
    tailwindRegistryOutputPathIn(repoRoot),
    // One per deployment on disk, plus bare core's (`specs/190-overlay-full-modules/`
    // FR-080). A function of the tree, not of `DEPLOYMENT`, like every path here.
    ...renderDeploymentAdminRegistriesInto(adminSourceRootIn(repoRoot), join(srcRoot, 'apps')).map(
      (rendered) => rendered.outputPath,
    ),
    // The entity index (`specs/109-backend-test-kit/` T065). It belongs here for
    // the same reason the two registries above do and for **no** reason peculiar
    // to itself: `endora generate` writes all three into a client's tree as
    // `.gitignore`d facts about that install, and this repository commits all
    // three because its module set is its own tree rather than an install. That
    // it lands under `backend/test` rather than a `src` root is where the
    // artefact is consumed, not what kind of artefact it is.
    //
    // It was missing for one merge — T065 added the renderer entry in
    // `renderAll` and not the path here, which is the shape this list exists to
    // make loud: the count these two enumerations agree on is asserted in
    // `test/overlay/us3-artifact-env-independence.test.ts`, and their **paths**
    // are compared against the tree in `test/unit/scripts/check-overlay-determinism.test.ts`.
    entityIndexOutputPathIn(repoRoot),
    ...docsArtefactPaths(),
  ];
}

/**
 * The two documentation artefacts, at the site the workspace declares.
 *
 * A function for the same reason `adminRegistryOutputPathIn` is: the site's
 * location is filesystem work over the workspace globs, and a module-level
 * constant would do it at *import* time — so a tree with no Docusaurus site
 * would throw before any caller had a chance to say what it was doing.
 */
function docsArtefactPaths(): readonly string[] {
  const layout = resolveDocsLayout(repoRoot);
  return [
    join(layout.member.dir, DOCS_SIDEBAR_ARTEFACT),
    join(layout.modulesRoot, MODULE_MAP_ARTEFACT),
    // One reference page per module (Phase 3). They are *many* artefacts rather
    // than one for FR-024's reason — `overlay:check` renders a whole artefact
    // twice and byte-compares, so a file holding 66 modules' tables would be
    // one verdict over the lot and a diff nobody can read. Which pages exist is
    // a manifest declaration read from source text, so this stays synchronous.
    ...referencePagePaths(layout, discoverManifests()).values(),
  ];
}

/**
 * The one ordering constraint that is a **construction** dependency rather than
 * a manifest one, and therefore cannot be derived: `integrationsModule`
 * (`api_keys`) is constructed first so its API-key authenticator can be handed
 * to the auth plugin — `composition.ts` builds it at the top of its module
 * composition and reads `integrations.handle.apiKeyService.authenticate` as the
 * plugin's `apiKeyResolver`. `api_keys`' manifest declares nothing about
 * `auth`, so nothing derivable orders the two: it is one of the
 * imported-but-undeclared edges F3 is scoped to fix. Until it does, the
 * ordering is pinned here, in the open, instead of being an accident of the
 * order a hand-written file happened to call factories in.
 *
 * The pin is a priority, not an override: if `api_keys` ever declares a real
 * dependency, that dependency still composes before it.
 */
const PINNED_FIRST: readonly string[] = ['api_keys'];

/** One module, as the generator sees it. */
export interface ComposerNode {
  readonly id: string;
  /** `manifest.dependencies`, verbatim. Edges to unconverted modules are ignored. */
  readonly dependencies: readonly string[];
  readonly backendImportPath: string;
  readonly manifestImportPath: string;
}

/**
 * A module is *converted* when it ships a `backend.ts` exporting
 * `registerModule`. A `backend.ts` that exports no such thing is a mistake, not
 * a module that opted out — and it is reported rather than skipped, because a
 * skipped module composes nothing and the first symptom is a 404 in a suite
 * nobody connects to this file.
 */
function exposesRegisterModule(filePath: string): boolean {
  const source = readFileSync(filePath, 'utf8');
  if (declaresRegisterModule(source)) {
    return true;
  }
  throw new Error(
    `[composer] ${filePath} exports no 'registerModule'. A module's backend.ts is its entry ` +
      `point (see modules/blog/backend.ts); rename or remove the file if it is not one.`,
  );
}

function directoriesIn(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .filter((name) => !name.startsWith('.') && statSync(join(root, name)).isDirectory());
}

/**
 * A module whose sources the **host application** owns, rather than a modules
 * root or a package (feature 080, T040b).
 *
 * There is one, `_lifecycle`, and it is one because of D-160.11: the lifecycle
 * subsystem is the platform's operator half, so it never became
 * `@endora-commerce/mod-lifecycle` the way the other 66 modules did. It is
 * still a registered module — it carries a manifest, permissions, an activation
 * declaration, a palette action and two i18n bundles, and every other module's
 * installation is recorded against it — so all three walks below have to find
 * it, and its directory is not under `modulesRoot` any more.
 *
 * Two things are deliberately derived rather than written down (D-100). The
 * directory is found by walking the source root's own children for a
 * lifecycle-shape `manifest.ts`, the same marker core discovery uses one level
 * down, so a second host-resident module needs no edit here. And the **id comes
 * out of the manifest**, never off the directory name: `_lifecycle` lives in
 * `src/lifecycle/` precisely because the two must differ —
 * `scripts/lib/module-roots.ts` reads a directory *named* after a registered id
 * as a module directory, so `src/_lifecycle/` would make `backend/src` itself a
 * module root and every kernel file a module's source.
 */
interface HostResidentModule {
  readonly id: string;
  readonly directory: string;
  readonly manifestPath: string;
  /**
   * How a generated artefact at the source root names a file in this module's
   * directory — `./lifecycle/manifest.js` for a module the application's own
   * tree holds, `@endora-commerce/platform/lifecycle` for one inside the
   * platform package. See {@link residentModules}.
   */
  readonly specifierFor: (absolutePath: string) => string;
}

const MANIFEST_ID_RE = /defineModuleManifest\(\{[\s\S]*?\bid:\s*'([^']+)'/;

/**
 * Every module whose sources are neither a modules root's nor a module
 * package's — the application's own, and the platform's.
 *
 * The application half is `srcRoot`'s immediate children; there are none today,
 * and there were for the two commits between !1095 and D-160.11's second half.
 * The platform half is `packages/platform/src`'s, and there is one: `_lifecycle`
 * merged into the host package, which is what D-160.11 rules. Both are found by
 * the **same marker** core discovery uses one level down — a lifecycle-shape
 * `manifest.ts` — and the **id comes out of the manifest**, never off the
 * directory name: `_lifecycle` lives in `lifecycle/` precisely because the two
 * must differ, since `scripts/lib/module-roots.ts` reads a directory *named*
 * after a registered id as a module directory and a `src/_lifecycle/` would make
 * the whole source root one.
 *
 * **The platform half's specifier is the bare one its `exports` map declares**
 * (`specs/115-lifecycle-container-move/`, Phase 6). It was
 * `../../packages/platform/dist/lifecycle/manifest.js` until then — a relative
 * path into a sibling package's build output, which resolves in this checkout
 * and in **no** client instance, so the artefact whose whole job is to register
 * the modules a build ships could not register `_lifecycle` anywhere else. That
 * spelling was not a design: at the time the host published five subpaths and
 * none of them reached the operator half, so there was no bare specifier to
 * emit. D115-4 added `./lifecycle` — declared, host-internal, carried by no
 * published barrel — and this is what it was added for.
 *
 * It still names the **built** file rather than the source, because that is
 * what the `exports` map resolves to: naming the source would evaluate the
 * platform a second time — 59 runtime values, none shared, `instanceof
 * HttpError` false across the boundary (host-package.md §3.5), which is exactly
 * what `check:singleton-identity` refuses. And a bare specifier is correct from
 * `backend/src` under `tsx` and from `backend/dist` in production without being
 * rewritten, which the relative one was only because `src` and `dist` happened
 * to sit at the same depth.
 *
 * **Which** subpath is derived, never written down (D-100): it is the most
 * specific one the platform's own `exports` map declares whose target covers the
 * file, by `packageSpecifierFor` — the same rule that names a module package's
 * files, so a platform directory that gains an address, or renames one, is
 * followed rather than refused. A file no declared subpath covers is a
 * **refusal**, because a committed registry importing it would get
 * `ERR_PACKAGE_PATH_NOT_EXPORTED` and skipping it is how a module drops out of
 * an artefact with no error anywhere.
 */
export function residentModules(): HostResidentModule[] {
  const found: HostResidentModule[] = [];
  const collect = (
    root: string,
    specifierFor: (absolutePath: string) => string,
  ): void => {
    for (const name of directoriesIn(root)) {
      const directory = join(root, name);
      if (directory === modulesRoot) continue;
      const manifestPath = join(directory, 'manifest.ts');
      if (!existsSync(manifestPath)) continue;
      const source = readFileSync(manifestPath, 'utf8');
      const id = MANIFEST_ID_RE.exec(source)?.[1];
      if (id === undefined) continue;
      found.push({ id, directory, manifestPath, specifierFor });
    }
  };
  collect(srcRoot, srcSpecifier);
  const platformRoot = platformSourceRootAt(repoRoot);
  if (platformRoot !== null) collect(platformRoot, platformSubpathSpecifier(platformRoot));
  return found;
}

// ── the population an artefact is rendered over ─────────────────────────────
//
// `specs/110-instance-repository/` FR-005/FR-006 and
// `contracts/instance-repository.md` R3.5. Two of the seven artefacts this
// generator emits — the admin contribution registry and the two documentation
// files — are rendered in a **client's instance** as well as here, because a
// static build has no runtime discovery: Vite bundles a screen and Docusaurus
// copies a page, and neither can be told at boot which modules were installed.
//
// The other five are **not**, and must not be: an installed package is
// discovered at runtime (D-119, D-155), so baking one into a committed registry
// registers it twice. `contracts/instance-repository.md` R3.3 is that rule and
// `overlay:check`'s `foreign` verdict is what enforces it *here*.
//
// So what changes between the two trees is the **population**, and nothing else
// — one generator, one derivation of how an artefact names a file inside a
// package (R3.5). In this repository the modules are workspace members and the
// application's own tree holds `_lifecycle`; in an instance they are the
// packages `node_modules` holds and the application half is empty, because a
// client's tree holds no module source at all (D-207).

/**
 * The modules the host application's own tree holds, rather than a package.
 *
 * `null` is an **instance**: not "none found", but "there is no application
 * tree to look in". The distinction is the difference between a walk that came
 * back empty and one that was never asked.
 */
export interface ApplicationModules {
  /** Where a module directory of the application's own would be. */
  readonly modulesRoot: string;
  /** Modules the host owns outside that root — `_lifecycle` (D-160.11). */
  readonly resident: readonly HostResidentModule[];
}

/** Which modules an artefact is rendered over, and the tree it lands in. */
export interface ArtefactPopulation {
  /** This repository's root, or a client instance's. */
  readonly root: string;
  /** Workspace members here; the packages `node_modules` holds in an instance. */
  readonly packages: readonly ModulePackage[];
  /** `null` in an instance — see {@link ApplicationModules}. */
  readonly application: ApplicationModules | null;
  /**
   * The directory holding every deployment — `backend/src/apps` here, `apps` in an
   * instance. The deployment admin registries and the overlay `@source` lines are
   * rendered over **every** deployment under it (`specs/190-overlay-full-modules/`
   * FR-080, FR-082), so they are `DEPLOYMENT`-independent (#120).
   */
  readonly appsRoot: string;
}

/** This repository: workspace members, plus the modules the host itself owns. */
export function workspacePopulation(
  packages: readonly ModulePackage[] = modulePackages(),
): ArtefactPopulation {
  return {
    root: repoRoot,
    packages,
    application: { modulesRoot, resident: residentModules() },
    appsRoot: join(srcRoot, 'apps'),
  };
}

/**
 * A client's instance: the modules it installed, and no application modules.
 *
 * The walk is `@endora-commerce/cli`'s, shared with the workspace half, so the
 * two populations are named by one `exports`-map derivation and cannot come to
 * disagree about how an artefact spells a package's admin layer or its pages.
 */
export function instancePopulation(instanceRoot: string): ArtefactPopulation {
  return {
    root: instanceRoot,
    packages: installedModulePackages(instanceRoot),
    application: null,
    appsRoot: join(instanceRoot, 'apps'),
  };
}

/**
 * `<platform>/src/lifecycle/manifest.ts` -> `@endora-commerce/platform/lifecycle`.
 *
 * The platform is not a module package — it declares `endora.type: "platform"`
 * and claims no module id — but the question asked of it here is a module
 * package's exactly: *which declared subpath does a committed artefact name this
 * file by?* So it is answered by the same function, over a record built from the
 * platform's own manifest, rather than by a second derivation that could come to
 * disagree with it (D-100). `packageSpecifierFor` maps the source through the
 * package's emit layout and picks the longest covering `exports` target, which
 * for `src/lifecycle/manifest.ts` is `dist/lifecycle/manifest.js` under
 * `./lifecycle`'s barrel.
 *
 * Both files this is asked about — the manifest and `backend.ts` — therefore
 * answer with the **same** specifier, which is right: one subpath for one
 * surface (D115-4), and a consumer that wants one symbol imports one symbol.
 */
function platformSubpathSpecifier(platformRoot: string): (absolutePath: string) => string {
  const packageDir = dirname(platformRoot);
  const fs = nodeWorkspaceFs();
  const member = workspaceMembers(repoRoot, fs).find((candidate) => candidate.dir === packageDir);
  if (member === undefined) {
    throw new PlatformRootUnresolvableError(
      `${packageDir} holds the platform's sources and is not a workspace member. Its ` +
        '`exports` map is what a generated artefact names its files by, and a package no ' +
        'workspace glob reaches has no manifest to read it from.',
    );
  }
  const platformAsPackage: ModulePackage = {
    // Never read on this path: `packageSpecifierFor` and `emittedPathOf` take
    // `name`, `exports` and `emit` only. The platform makes no module claim of
    // its own, and the ids of the modules whose sources it holds come out of
    // their own manifests in `residentModules` above.
    moduleId: `${member.name} (not a module package)`,
    name: member.name,
    dir: member.dir,
    exports: declaredExports(member.manifest),
    emit: readEmitLayout(member.dir, member.name, fs),
  };
  return (absolutePath: string): string =>
    packageSpecifierFor(platformAsPackage, packageRelativePathOf(platformAsPackage, absolutePath));
}

/** How the emitted index, which sits at the source root, names a file under it. */
function srcSpecifier(absolutePath: string): string {
  const relativePath = relative(dirname(manifestIndexOutputPath), absolutePath)
    .split('\\')
    .join('/')
    .replace(/\.ts$/, '.js');
  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`;
}

interface DiscoveredConverted {
  id: string;
  /** Absolute path to the module's `manifest.ts` — read for `manifest.dependencies`. */
  manifestPath: string;
  backendImportPath: string;
  manifestImportPath: string;
}

/**
 * Every converted **core** module.
 *
 * Core only, and `DEPLOYMENT`-independent (D-104). A deployment's overlay
 * modules used to be discovered here and emitted into this shared artefact,
 * which made the committed file correct for exactly one value of an environment
 * variable — so a run with the variable set reported it stale on every
 * invocation, and a run without it never looked at the deployment at all. That
 * is the defect issue #120 ruled on for the override manifests, in the family it
 * was not applied to: an artefact that is always stale for a deployment is one
 * nobody can use to detect a genuinely stale one.
 *
 * A deployment's converted modules are discovered at **runtime** instead, by
 * `loadOverlayModuleEntries` in `src/overlay/overlay-runtime.ts` — the way its
 * manifests already were, and for the same reason: which deployment a build is
 * depends on the process, not on the tree a generator was run against.
 */
function discoverConverted(packages: readonly ModulePackage[] = modulePackages()): DiscoveredConverted[] {
  const byId = new Map<string, DiscoveredConverted>();
  for (const id of directoriesIn(modulesRoot)) {
    const backend = join(modulesRoot, id, 'backend.ts');
    if (!existsSync(backend)) continue;
    exposesRegisterModule(backend);
    byId.set(id, {
      id,
      manifestPath: join(modulesRoot, id, 'manifest.ts'),
      backendImportPath: `./modules/${id}/backend.js`,
      manifestImportPath: `./modules/${id}/manifest.js`,
    });
  }
  for (const host of residentModules()) {
    const backend = join(host.directory, 'backend.ts');
    if (!existsSync(backend)) continue;
    exposesRegisterModule(backend);
    byId.set(host.id, {
      id: host.id,
      manifestPath: host.manifestPath,
      backendImportPath: host.specifierFor(backend),
      manifestImportPath: host.specifierFor(host.manifestPath),
    });
  }
  for (const pkg of packages) {
    const entry = packageEntryPoints(pkg);
    byId.set(pkg.moduleId, {
      id: pkg.moduleId,
      manifestPath: entry.manifestPath,
      backendImportPath: entry.backendSpecifier,
      manifestImportPath: entry.manifestSpecifier,
    });
  }
  return [...byId.values()];
}

/**
 * Where a module package keeps its two entry points, and how a generated
 * artefact names them (feature 080, T041a).
 *
 * Both are located by the **same two markers core discovery uses** — the file
 * declaring `defineModuleManifest(` is the manifest, the file exporting
 * `registerModule` is the composition entry — and then named through the
 * package's own `exports` map. Neither `./backend` nor `.` is written here: a
 * package whose backend barrel merely re-exports `registerModule` from a
 * neighbour still resolves to the subpath covering that neighbour, which is the
 * same subpath, and a package that spells its layers differently is followed
 * rather than refused.
 *
 * Exactly one of each is required. Zero means a package that declares itself a
 * module and composes nothing; two means the artefact would have to choose, and
 * a generator that chooses silently is how a module comes to be registered from
 * a file nobody meant.
 */
function packageEntryPoints(pkg: ModulePackage): {
  manifestPath: string;
  manifestSpecifier: string;
  backendSpecifier: string;
} {
  const sources = readTree(pkg.dir, pkg);
  if (sources.size === 0) {
    const manifest = publishedManifestEntryOf(pkg);
    return { ...manifest, backendSpecifier: publishedBackendSpecifier(pkg) };
  }
  const declaring = (predicate: (text: string) => boolean): string[] =>
    [...sources]
      .filter(([, entry]) => predicate(entry.text))
      .map(([file]) => file)
      .sort();

  const manifests = declaring((text) =>
    /export\s+const\s+manifest\s*=\s*defineModuleManifest\(/.test(text),
  );
  const backends = declaring((text) => declaresRegisterModule(text));
  const one = (files: readonly string[], what: string, marker: string): string => {
    if (files.length === 1) return files[0]!;
    throw new ModulePackageError(
      `[composer] ${pkg.name} declares module '${pkg.moduleId}' and holds ${files.length} ` +
        `file(s) ${what} (${files.join(', ') || 'none'}). Exactly one is required: the ` +
        `generator locates it by ${marker}, the same marker it uses for a module in the ` +
        `application tree, and neither zero nor two can be turned into a registry entry.`,
    );
  };

  const manifestFile = one(manifests, 'exporting a lifecycle-shape manifest', 'defineModuleManifest(');
  const backendFile = one(backends, 'exporting registerModule', 'the registerModule export');
  return {
    manifestPath: absolutePathInPackage(pkg, manifestFile),
    manifestSpecifier: packageSpecifierFor(pkg, manifestFile),
    backendSpecifier: packageSpecifierFor(pkg, backendFile),
  };
}

/**
 * A package's own root export, for a package that ships **no sources**.
 *
 * The two locators above search source text for a marker, because a source tree
 * declares nowhere which of its files is the manifest. A *published* package
 * does declare it: the `.` subpath of its `exports` map is the package's
 * statement about its own entry point, and it is the file `import '<name>'`
 * loads — so the marker search is not merely unavailable here (there is no
 * `.ts` to search), it is the wrong question. A third-party author's published
 * manifest is a plain object literal and names `defineModuleManifest` nowhere,
 * which is what the installed-package fixtures ship.
 *
 * A package declaring no `.` subpath, or one whose target is not on disk, is a
 * **refusal**: the artefact would import a specifier the package refuses with
 * `ERR_PACKAGE_PATH_NOT_EXPORTED`, and skipping it is how a module drops out of
 * a client's admin bundle or documentation with no error anywhere.
 */

/**
 * The published subpath whose target exports `registerModule`, for a package
 * that ships no sources.
 *
 * Every declared subpath is read, in the same discipline as the source walk:
 * the file that carries the marker is the composition entry, whatever the
 * subpath is called. `./backend` is written nowhere.
 */
function publishedBackendSpecifier(pkg: ModulePackage): string {
  const found: string[] = [];
  for (const [subpath, target] of pkg.exports) {
    if (subpath === './package.json') continue;
    const relativePath = target.replace(/^\.\//, '');
    const file = absolutePathInPackage(pkg, relativePath);
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    if (declaresRegisterModule(readFileSync(file, 'utf8'))) found.push(relativePath);
  }
  if (found.length !== 1) {
    throw new ModulePackageError(
      `[composer] ${pkg.name} declares module '${pkg.moduleId}' and ${found.length} of its ` +
        `published subpaths export registerModule (${found.join(', ') || 'none'}). Exactly ` +
        `one is required: it is the file the platform composes, and neither zero nor two can ` +
        `be turned into a registry entry.`,
    );
  }
  return packageSpecifierFor(pkg, found[0]!);
}

/**
 * Reads `dependencies` off the module's real manifest rather than parsing the
 * source: the manifest is the declaration the ordering is supposed to follow,
 * and a regex would answer `[]` for anything it failed to recognise — which is
 * a wrong order that boots and then fails somewhere else.
 */
async function loadManifest(manifestPath: string): Promise<{ id: string; dependencies: string[] }> {
  const mod = (await import(pathToFileURL(manifestPath).href)) as {
    manifest?: { id?: string; dependencies?: readonly string[] };
  };
  const manifest = mod.manifest;
  if (!manifest?.id) {
    throw new Error(`[composer] ${manifestPath} exports no lifecycle-shape manifest`);
  }
  return { id: manifest.id, dependencies: [...(manifest.dependencies ?? [])] };
}

/** One present module, as the dependency-presence check sees it. */
export interface PresentModule {
  readonly id: string;
  readonly dependencies: readonly string[];
}

/**
 * A module names a dependency that is not in the tree (FR-035, US4).
 *
 * This is the failure that makes removal safe. Deleting a module's directory
 * removes it from every generated artefact — but a module that *declared* it
 * keeps declaring it, and nothing downstream reads that declaration until the
 * lifecycle resolves dependencies at runtime and fails closed. The result is a
 * build that succeeds and a platform that answers 503 for a capability the
 * operator never switched off, which is the exact shape of failure this feature
 * exists to prevent. So generation stops, naming the missing module **and** the
 * modules that still want it — because the fix is in the dependents, not in the
 * module that is gone.
 */
export class MissingModuleDependencyError extends Error {
  constructor(readonly missing: ReadonlyMap<string, readonly string[]>) {
    const lines = [...missing]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, dependents]) => `  '${id}' — still declared by: ${[...dependents].sort().join(', ')}`);
    super(
      `[composer] ${missing.size} module dependenc${missing.size === 1 ? 'y is' : 'ies are'} ` +
        `declared but not present in the tree:\n${lines.join('\n')}\n` +
        `  Removing a module is deleting its directory; the modules above still name it in ` +
        `\`manifest.dependencies\`. Drop the declaration from each dependent, or restore the ` +
        `module. A missing dependency that reaches runtime fails closed as a 503 for a ` +
        `capability nobody switched off.`,
    );
    this.name = 'MissingModuleDependencyError';
  }
}

/**
 * Every declared dependency names a module that exists (T056).
 *
 * Scope is the **shared core tree**: this is the guard that a declaration names
 * a module still in the repository, and the repository is the same whichever
 * deployment a build composes. A deployment that ships a *reduced* set is a
 * different question and cannot be answered here — a split is assembled without
 * regenerating anything, so a guard that only fires when a generator runs is one
 * the failure routes around.
 */
export function assertDependenciesPresent(modules: readonly PresentModule[]): void {
  const present = new Set(modules.map((module) => module.id));
  const missing = new Map<string, string[]>();
  for (const module of modules) {
    for (const dependency of module.dependencies) {
      if (present.has(dependency)) continue;
      const dependents = missing.get(dependency) ?? [];
      dependents.push(module.id);
      missing.set(dependency, dependents);
    }
  }
  if (missing.size > 0) throw new MissingModuleDependencyError(missing);
}

/** Every core module that ships a lifecycle-shape manifest (D-104: core only). */
async function discoverPresentModules(
  packages: readonly ModulePackage[] = modulePackages(),
): Promise<PresentModule[]> {
  const byId = new Map<string, PresentModule>();
  for (const id of directoriesIn(modulesRoot)) {
    const manifestPath = join(modulesRoot, id, 'manifest.ts');
    if (!existsSync(manifestPath)) continue;
    if (!/export\s+const\s+manifest\s*=\s*defineModuleManifest\(/.test(readFileSync(manifestPath, 'utf8'))) {
      continue;
    }
    byId.set(id, await loadManifest(manifestPath));
  }
  for (const host of residentModules()) {
    byId.set(host.id, await loadManifest(host.manifestPath));
  }
  for (const pkg of packages) {
    byId.set(pkg.moduleId, await loadManifest(packageEntryPoints(pkg).manifestPath));
  }
  return [...byId.values()];
}

/**
 * Registration order (FR-034): dependencies before dependents, the pinned
 * exception ahead of everything it does not itself depend on, ties broken
 * alphabetically so the emitted file is a function of the tree and nothing else.
 *
 * "Overlay modules last" is no longer a rank in this sort. It is structural
 * (D-104): a composition root appends the deployment's entries to this frozen
 * core list, so a deployment's decoration always wraps a core registration that
 * is already there, whatever this function does.
 *
 * Kahn's algorithm over the subgraph induced by the modules actually in the
 * list: a declared dependency on a module absent from it constrains nothing
 * here, because that module is not in this order at all.
 */
export function orderModules(nodes: readonly ComposerNode[]): ComposerNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pending = new Map<string, Set<string>>(
    nodes.map((n) => [n.id, new Set(n.dependencies.filter((d) => byId.has(d) && d !== n.id))]),
  );

  const rank = (node: ComposerNode): number => (PINNED_FIRST.includes(node.id) ? 0 : 1);
  const readyOrder = (a: ComposerNode, b: ComposerNode): number =>
    rank(a) - rank(b) || a.id.localeCompare(b.id);

  const ordered: ComposerNode[] = [];
  while (pending.size > 0) {
    const ready = [...pending]
      .filter(([, deps]) => deps.size === 0)
      .map(([id]) => byId.get(id))
      .filter((n): n is ComposerNode => n !== undefined)
      .sort(readyOrder);
    if (ready.length === 0) {
      const stuck = [...pending]
        .map(([id, deps]) => `${id} -> ${[...deps].sort().join(', ')}`)
        .sort();
      throw new Error(
        `[composer] dependency cycle between modules; nothing can be composed first:\n  ${stuck.join('\n  ')}`,
      );
    }
    const next = ready[0];
    if (!next) break;
    ordered.push(next);
    pending.delete(next.id);
    for (const deps of pending.values()) deps.delete(next.id);
  }
  return ordered;
}

const HEADER = (script: string): string =>
  `// AUTO-GENERATED by scripts/${script} — DO NOT EDIT.\n` +
  `// Run \`pnpm --filter backend run composer:generate\` (or rebuild the backend)\n` +
  `// to refresh. Editing this file by hand is undone by the next build, and\n` +
  `// \`pnpm --filter backend run overlay:check\` fails on the drift.\n`;

/**
 * Pure render of the composer array.
 *
 * Exported so a test can drive it on synthetic nodes. It emits **no** overlay
 * marker, under any input: since D-104 nothing a deployment ships reaches this
 * file, and `ModuleEntry.overlay` — the flag the kernel's decoration exemption
 * reads — is set by `loadOverlayModuleEntries` from the root the module was
 * discovered under. The proof that the flag is derived from a location and not
 * from a module's own claim moved there with it (issue #203).
 */
export function emitComposer(nodes: readonly ComposerNode[]): string {
  // camelCase aliases: the emitted file is linted like any other source file.
  const imports = nodes
    .map(
      (n, i) =>
        `import * as module${i} from '${n.backendImportPath}';\n` +
        `import { manifest as manifest${i} } from '${n.manifestImportPath}';`,
    )
    .join('\n');

  const entries = nodes
    .map(
      (n, i) =>
        `  { id: '${n.id}', version: manifest${i}.version, registerModule: module${i}.registerModule },`,
    )
    .join('\n');

  return `${HEADER('generate-composer.ts')}//
// Every **core** module that ships a \`backend.ts\` exporting \`registerModule\`,
// in the order a composition root must compose them:
//
//   1. \`${PINNED_FIRST.join('\`, \`')}\` first — a **construction** dependency, not a manifest one:
//      the API-key authenticator is injected into the auth plugin, and
//      \`api_keys\`' manifest declares nothing about \`auth\`. Pinned here, in the
//      open, until F3 fixes the declaration.
//   2. then a topological order over \`manifest.dependencies\`, ties broken
//      alphabetically so this file is a function of the tree and nothing else.
//
// This list is bare core under every value of \`DEPLOYMENT\` (D-104). A
// deployment's overlay modules are discovered at runtime by
// \`loadOverlayModuleEntries\` (\`src/overlay/overlay-runtime.ts\`) and **appended**
// to this list in the one \`composeModules\` call, which is what keeps this
// committed artefact meaning the same thing in every environment.
//
// **Position in this array decides nothing about decoration**, and this header
// used to say it did: it read "overlay last, so a deployment's
// \`di.decorate\` wins". There is no winning — two modules decorating one name
// is refused outright (\`AmbiguousDecorationError\`) — and since D-176 every
// \`ctx.di.decorate\` is queued during registration and drained after the last
// module has registered, so a wrap cannot depend on who composed first. The
// ownership guard is the only policy instrument, which is exactly what D-176
// Q1 ruled the array order is not.
//
// A module missing from this list is a module the tree walk found no
// \`backend.ts\` for. Every core module exports \`registerModule\` today, so an
// absence here means a file was not written or not named \`backend.ts\` — not
// that the module is composed somewhere else.

// \`specs/110-instance-repository/\` T119b — the address, not the shim.
// \`backend/src/kernel/compose.ts\` was a re-export over
// \`packages/platform/dist/kernel/compose.js\`, so this artefact named a path that
// resolves in this checkout and in no client's; \`./composition\` is the
// host-internal subpath that carries \`ModuleEntry\`, and it is host-internal for
// the reason this file is the only thing that needs it — a module that could
// name it could compose its siblings.
import type { ModuleEntry } from '@endora-commerce/platform/composition';

${imports}

export const MODULES: readonly ModuleEntry[] = [
${entries}
];
`;
}

/** Pure render — the target path + expected content of the module composer. */
export async function renderComposer(): Promise<{ outputPath: string; content: string }> {
  // Before anything is emitted: every declared dependency names a module that
  // is still in the tree (T056). A generated composer that quietly drops a
  // removed module and leaves its dependents declaring it produces a build
  // that boots and then fails closed at runtime.
  const packages = modulePackages();
  assertDependenciesPresent(await discoverPresentModules(packages));
  const discovered = discoverConverted(packages);
  const nodes: ComposerNode[] = [];
  for (const entry of discovered) {
    const manifest = await loadManifest(entry.manifestPath);
    if (manifest.id !== entry.id) {
      throw new Error(
        `[composer] ${entry.id}/manifest.ts declares id '${manifest.id}'; a module's folder name is its id`,
      );
    }
    nodes.push({
      id: entry.id,
      dependencies: manifest.dependencies,
      backendImportPath: entry.backendImportPath,
      manifestImportPath: entry.manifestImportPath,
    });
  }
  return { outputPath: composerOutputPath, content: emitComposer(orderModules(nodes)) };
}

interface DiscoveredManifest {
  id: string;
  /** Import specifier from the emitted index to the module's `manifest.ts`. */
  importPath: string;
  /**
   * The module's own documentation layer, as its manifest declares it — the
   * declared directory joined to the module's root (feature 100 Phase 2).
   *
   * `null` when the manifest declares `docs: false` or declares nothing. The
   * root is the anchor the *platform* supplies, exactly as `i18n.bundlesDir`'s
   * is, so nothing in the module names a package or a build directory in order
   * to find its own pages.
   */
  docsRoot: string | null;
  /**
   * The manifest file itself, absolute — what the reference-page renderer
   * imports (FR-022).
   *
   * {@link DiscoveredManifest.importPath} is the specifier the *emitted index*
   * writes and is not a path this process can import: a packaged module's is a
   * bare `@endora-commerce/mod-<id>`, which resolves through the package's
   * `exports` map to its **build output** and would read a manifest that is one
   * `pnpm run build:packages` behind the tree this generator is rendering.
   */
  manifestPath: string;
  /**
   * `true` only for a manifest that declares `docs: false` — never for one that
   * declares nothing.
   *
   * The two are one field apart and are not the same state (`R3.1`), and
   * {@link DiscoveredManifest.docsRoot} deliberately answers `null` for both. A
   * module that has *decided* it documents nothing is owed no generated page
   * either: the platform does not overrule a module's own declaration about its
   * documentation.
   */
  declaresNoDocs: boolean;
  hasInstallHook: boolean;
  hasUninstallHook: boolean;
  hasLifecycleParticipant: boolean;
  hasCliCommands: boolean;
  hasRecentActivity: boolean;
}

/**
 * Does this manifest export `<name>`, and is the export in a shape we can wire?
 *
 * Two spellings are wired: `export const <name> = …` and
 * `export [async] function <name>(…)`. The second used to be invisible — the
 * detector matched only `export const`, so a module that wrote the hook as an
 * async function declaration, which is the spelling a TypeScript author reaches
 * for first, was silently ignored: the generated composer wired nothing, the
 * hook never ran, and nothing anywhere said so.
 *
 * Any *other* export of that name — a re-export, a destructured binding — throws
 * rather than being dropped. Silently accepting one spelling is what produced
 * the defect; a generator that cannot wire a hook must say so, because the
 * manifest is now the **only** install seam (D-46 deleted the container-side one)
 * and a hook that does not run looks exactly like a hook with nothing to do.
 */
export function detectHookExport(name: string, source: string, moduleId: string): boolean {
  const asConst = new RegExp(`export\\s+(?:const|let|var)\\s+${name}\\s*[:=]`).test(source);
  const asFunction = new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\s*[<(]`).test(source);
  if (asConst || asFunction) return true;

  const mentionedInAnExport = new RegExp(`export[^\\n]*\\b${name}\\b`).test(source);
  if (mentionedInAnExport) {
    throw new Error(
      `[composer] ${moduleId}/manifest.ts exports '${name}' in a shape the generator ` +
        `cannot wire. Write it as 'export const ${name} = …' or ` +
        `'export async function ${name}(…)'. It is not wired as written, so the hook ` +
        `would never run.`,
    );
  }
  return false;
}

/**
 * Every **core** module with a lifecycle-shape manifest.
 *
 * Core only, and `DEPLOYMENT`-independent (D-104), for the reason spelled out
 * over {@link discoverConverted}: an artefact whose correctness depends on an
 * environment variable cannot be committed once. A deployment's manifests are
 * discovered at runtime by `discoverOverlayModuleManifests`, which
 * `resolvedManifestEntries()` now merges on top of this index — one
 * implementation of "the deployment-resolved manifest set" rather than two, of
 * which the one under test was not the one that ran.
 */
function discoverManifests(
  packages: readonly ModulePackage[] = modulePackages(),
  // `null` is an instance: there is no application tree to walk, and that is a
  // different statement from "the walk found nothing" (see
  // {@link ApplicationModules}).
  application: ApplicationModules | null = {
    modulesRoot,
    resident: residentModules(),
  },
): DiscoveredManifest[] {
  const byId = new Map<string, DiscoveredManifest>();
  const entryFrom = (
    id: string,
    source: string,
    importPath: string,
    // The module's own root — where a manifest-declared asset directory hangs
    // off. It is the package directory for a packaged module and the manifest
    // file's own directory for one in the application tree, which is the same
    // anchor `dirname(manifestPath)` gives the running platform.
    moduleRoot: string,
    // The manifest file itself — what the reference-page renderer imports, and
    // deliberately not `importPath`; see {@link DiscoveredManifest.manifestPath}.
    manifestPath: string,
  ): DiscoveredManifest => ({
    id,
    importPath,
    docsRoot: docsRootOf(id, source, moduleRoot),
    manifestPath,
    declaresNoDocs: docsDeclarationIn(source) === false,
    hasInstallHook: detectHookExport('installHook', source, id),
    hasUninstallHook: detectHookExport('uninstallHook', source, id),
    // Feature 080, T036a / D-159 — a module's interest in *every other*
    // module's install, wired by the same walk and the same detector.
    hasLifecycleParticipant: detectHookExport('lifecycleParticipant', source, id),
    // Feature 080, T042b / D-160.9 — the operator commands a module declares
    // and the host runs, wired by the same walk and the same detector.
    hasCliCommands: detectHookExport('cliCommands', source, id),
    // Feature 080, T042j / D-163.1 — the module's declaration that its activity
    // is eligible for the dashboard's recent-activity card. Same walk, same
    // detector, so a packaged module declares one on core's terms.
    hasRecentActivity: detectHookExport('recentActivity', source, id),
  });
  // The index sits at the source root (D-160.3), so every specifier it emits
  // for a file of this application is computed from the two paths rather than
  // written as a shape — the same reason `manifestLocationsSpecifier` is.
  const applicationModulesRoot = application === null ? null : application.modulesRoot;
  for (const id of applicationModulesRoot === null ? [] : directoriesIn(applicationModulesRoot)) {
    const manifestPath = join(applicationModulesRoot!, id, 'manifest.ts');
    if (!existsSync(manifestPath)) continue;
    const source = readFileSync(manifestPath, 'utf8');
    if (!/export\s+const\s+manifest\s*=\s*defineModuleManifest\(/.test(source)) continue;
    byId.set(
      id,
      entryFrom(
        id,
        source,
        srcSpecifier(manifestPath),
        join(applicationModulesRoot!, id),
        manifestPath,
      ),
    );
  }
  for (const host of application?.resident ?? []) {
    byId.set(
      host.id,
      entryFrom(
        host.id,
        readFileSync(host.manifestPath, 'utf8'),
        host.specifierFor(host.manifestPath),
        dirname(host.manifestPath),
        host.manifestPath,
      ),
    );
  }
  // A packaged module's manifest is imported by the **bare** specifier its own
  // exports map publishes (D-149), so this artefact does not change on the day
  // the package stops being a workspace member and starts being installed.
  for (const pkg of packages) {
    const entry = packageEntryPoints(pkg);
    byId.set(
      pkg.moduleId,
      entryFrom(
        pkg.moduleId,
        readFileSync(entry.manifestPath, 'utf8'),
        entry.manifestSpecifier,
        // The **package** directory, not the manifest file's: a module
        // package's `docs/` sits at the package root beside `i18n/`, outside
        // `src/`, and travels in the `files` list
        // (`module-documentation-layer.md` R1.2, R1.3).
        pkg.dir,
        entry.manifestPath,
      ),
    );
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function emitManifestIndex(manifests: readonly DiscoveredManifest[]): string {
  const imports = manifests
    .map((m, i) => {
      const named = [`manifest as manifest${i}`];
      if (m.hasInstallHook) named.push(`installHook as installHook${i}`);
      if (m.hasUninstallHook) named.push(`uninstallHook as uninstallHook${i}`);
      if (m.hasLifecycleParticipant) {
        named.push(`lifecycleParticipant as lifecycleParticipant${i}`);
      }
      if (m.hasCliCommands) named.push(`cliCommands as cliCommands${i}`);
      if (m.hasRecentActivity) named.push(`recentActivity as recentActivity${i}`);
      return `import { ${named.join(', ')} } from '${m.importPath}';`;
    })
    .join('\n');

  const entries = manifests
    .map((m, i) => {
      const fields = [
        `id: '${m.id}'`,
        `manifest: manifest${i}`,
        `manifestPath: resolveManifestPath(import.meta.url, '${m.importPath}')`,
      ];
      if (m.hasInstallHook) fields.push(`installHook: installHook${i}`);
      if (m.hasUninstallHook) fields.push(`uninstallHook: uninstallHook${i}`);
      if (m.hasLifecycleParticipant) {
        fields.push(`lifecycleParticipant: lifecycleParticipant${i}`);
      }
      if (m.hasCliCommands) fields.push(`cliCommands: cliCommands${i}`);
      if (m.hasRecentActivity) fields.push(`recentActivity: recentActivity${i}`);
      return `  { ${fields.join(', ')} },`;
    })
    .join('\n');

  return `${HEADER('generate-composer.ts')}//
// The manifest registry — the **only** file that imports a **core** module's
// manifest. Every core module that ships a lifecycle-shape \`manifest.ts\` is
// here, with the lifecycle exports it declares — its install hooks and its
// lifecycle participant.
//
// Each entry also carries \`manifestPath\`: the **real** location of the file
// this entry imported its manifest from, resolved against this file's own
// \`import.meta.url\` at load time (feature 080, T041a). It is emitted data
// because the generator walked the tree and knows where each module is, while
// its one consumer — \`registered-manifests.ts\` — used to compute it from a
// convention (\`<modules root>/<id>/manifest.ts\`) that a packaged module breaks
// silently: every reader takes \`dirname\` of it to find the module's \`i18n/\`
// bundles, and the reconciler logs and skips a directory that is not there.
//
// Bare core under every value of \`DEPLOYMENT\` (D-104). A deployment's overlay
// manifests are discovered at runtime and merged on top of this index by
// \`resolvedManifestEntries()\`, because which deployment a build is depends on
// the process rather than on the tree this file was generated from.
//
// It used to have a twin (\`registered-manifests.ts\`) importing the same
// manifests behind a second command, which is a drift waiting to happen; that
// file now derives its entries from this array instead.
//
// Order is alphabetical and no consumer depends on it:
// \`collectRegisteredSettingsManifests()\` re-imposes its own (settings first,
// because every other module's settings fall back to its \`general\` group), and
// everything else topo-sorts or set-ifies.

import type { ModuleManifest, ModuleManifestExports } from '@endora-commerce/contracts';
import { resolveManifestPath } from '${manifestLocationsSpecifier}';

${imports}

export interface DiscoveredManifestEntry {
  id: string;
  manifest: ModuleManifest;
  /**
   * The real path of the file this entry's manifest was imported from —
   * \`<module>/manifest.ts\` in the application tree, \`<package>/package.json\`
   * for a packaged module. Every consumer takes \`dirname\` of it.
   */
  manifestPath: string;
  installHook?: ModuleManifestExports['installHook'];
  uninstallHook?: ModuleManifestExports['uninstallHook'];
  lifecycleParticipant?: ModuleManifestExports['lifecycleParticipant'];
  cliCommands?: ModuleManifestExports['cliCommands'];
  recentActivity?: ModuleManifestExports['recentActivity'];
}

export const DISCOVERED_MANIFESTS: ReadonlyArray<DiscoveredManifestEntry> = [
${entries}
];
`;
}

/** Pure render — the target path + expected content of the manifest registry. */
export function renderManifestIndex(
  packages: readonly ModulePackage[] = modulePackages(),
): { outputPath: string; content: string } {
  return {
    outputPath: manifestIndexOutputPath,
    content: emitManifestIndex(discoverManifests(packages)),
  };
}

// ── the two db/ registries ──────────────────────────────────────────────────
//
// Both are derived from one input: every `.ts` under `src/`, keyed by its
// `src`-relative path. The collectors take that map rather than reading the
// disk so each way the tree can be wrong is drivable on synthetic input
// (`test/unit/scripts/generate-registries.test.ts`) — a generator whose walk
// silently narrows emits a shorter list, and a shorter list of migrations is a
// table that is never created.

/**
 * One source file the generator read, and where it came from.
 *
 * The origin is carried on the **value** rather than encoded in the key
 * (feature 080, T041a). A key alone cannot answer it: `src/packages/…` and
 * `packages/modules/…/…` are both plausible strings, the second has to be
 * attributed to a module id that is not in its path, and a specifier for it is
 * derived from a manifest the key knows nothing about. A discriminated value
 * makes every one of those a field lookup instead of a parse.
 */
export interface SourceFile {
  readonly text: string;
  /** The module package that owns it, or `null` for the application's own tree. */
  readonly owner: ModulePackage | null;
}

/**
 * Every hand-written `.ts` source the generator read.
 *
 * Keyed by `src`-relative path for the application's tree, and by
 * package-relative path for a module package's — the two are only ever compared
 * with an origin in hand, so they do not share a namespace.
 */
export type SourceTree = ReadonlyMap<string, SourceFile>;

/** A `SourceTree` of application sources, for a test that only needs those. */
export function coreSources(files: Readonly<Record<string, string>>): SourceTree {
  return new Map(Object.entries(files).map(([file, text]) => [file, { text, owner: null }]));
}

/** A `SourceTree` of one module package's sources. */
export function packageSources(
  pkg: ModulePackage,
  files: Readonly<Record<string, string>>,
): SourceTree {
  return new Map(Object.entries(files).map(([file, text]) => [file, { text, owner: pkg }]));
}

/** Two trees, in one map. Later entries win, as `Map` does. */
export function mergeSources(...trees: readonly SourceTree[]): SourceTree {
  const merged = new Map<string, SourceFile>();
  for (const tree of trees) for (const [file, entry] of tree) merged.set(file, entry);
  return merged;
}

/**
 * A generated artefact is **output, not input**. Excluding `*.generated.ts` is
 * not tidiness: the emitted registries quote the decorators and paths they
 * scanned for, so reading them back made the second run of the generator
 * disagree with the first — which is the one property a committed artefact must
 * never lack.
 */
function readTree(
  root: string,
  owner: ModulePackage | null,
  prefix = '',
  out = new Map<string, SourceFile>(),
  skipTopLevel: ReadonlySet<string> = new Set(),
): Map<string, SourceFile> {
  for (const name of readdirSync(root).sort()) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    if (prefix === '' && skipTopLevel.has(name)) continue;
    const full = join(root, name);
    const relativePath = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(full).isDirectory()) {
      readTree(full, owner, relativePath, out, skipTopLevel);
    } else if (
      name.endsWith('.ts') &&
      !name.endsWith('.d.ts') &&
      !name.endsWith('.test.ts') &&
      !name.endsWith('.generated.ts')
    ) {
      out.set(relativePath, { text: readFileSync(full, 'utf8'), owner });
    }
  }
  return out;
}

/**
 * The application's own sources — the platform's read where they now live —
 * plus every module package's.
 *
 * The package half is what makes the two `db/` registries survive the layout
 * move: an entity or a migration that has become a package's is read here, is
 * attributed to its package's declared module id, and is emitted with a bare
 * specifier. Without it the walk narrows silently and a migration stops running
 * — which is the exact failure the registries were consolidated to prevent.
 *
 * **The platform is the one tree read from outside `src/` and keyed inside it**
 * (the relocation, D-160/D-164/D-165). Its five directories moved into
 * `@endora-commerce/platform` and left re-export shims at their old paths, so a
 * plain walk of `src/` would find six `*.entity.ts` files carrying no decorator
 * — the generator's own "either the decorator is missing or the file is
 * misnamed" refusal, raised on files that are neither — and would drop
 * `sales_channels`, `settings`, `audit_logs` and `module_registrations` from the
 * entity registry. Reading the package's `src` under the same five keys keeps
 * the tree exactly what it was, which is why the committed artefacts do not move
 * a byte.
 *
 * The **owner** stays `null` and the emitted specifier therefore stays relative,
 * naming the shim rather than a bare subpath. That is deliberate and it is not
 * the D-149 case: a module package's entity is named bare because the artefact
 * must survive that package ceasing to be a workspace member, while the host is
 * a peer every instance already has one of, two of its six entity classes are
 * off the published barrels by ruling (`ModuleRegistration` is **A** in
 * host-package.md §1.3), and a deep bare specifier is exactly what D-160.7's
 * enumerated `exports` map refuses. The shim forwards to the package's build
 * output, so the class in the registry is the class the package exports.
 */
function readSourceTree(packages: readonly ModulePackage[] = modulePackages()): SourceTree {
  const platformRoot = platformSourceRootAt(repoRoot);
  if (platformRoot === null) {
    throw new PlatformRootUnresolvableError(
      'no workspace member declares `endora.type: "platform"`. Six persisted entity classes ' +
        'live there — a walk without it emits an entity registry missing `sales_channels`, ' +
        '`settings`, `audit_logs` and `module_registrations`, and the schema it produces is ' +
        'wrong rather than absent.',
    );
  }
  const out = readTree(
    srcRoot,
    null,
    '',
    new Map<string, SourceFile>(),
    new Set(platformSubpathsAt(repoRoot)),
  );
  readTree(platformRoot, null, '', out);
  for (const pkg of packages) readTree(pkg.dir, pkg, '', out);
  return out;
}

/**
 * Import specifier from a file in `src/db/` to a source file (D-149).
 *
 * Relative for the application's own tree — `./entities-registry.generated.js`
 * for a sibling under `db/`, `../modules/blog/…` for anything else — and **bare** for
 * a module package, which is what keeps the artefact unchanged on the day that
 * package stops being a workspace member and starts being installed. The bare
 * form is derived from the package's own `exports` map rather than assembled
 * from a subpath written here; see `lib/module-packages.ts`.
 *
 * **And bare for the platform's own files too** (`specs/110-instance-repository/`
 * T119c), which is the case this paragraph used to except. The registry named
 * all six platform entity classes by relative path *on purpose*: five were on
 * `./kernel` and `ModuleRegistration` was on nothing, so an address existed for
 * five of six and a generator cannot emit five of six imports. T119c gave the
 * sixth one — `./composition`, which is **A**'s classification applied and not
 * revised — and the conditional this function needed turns out to be one
 * question asked uniformly: *which declared subpath publishes this symbol out of
 * this file?* See {@link platformSubpathPublishing}.
 *
 * A migration is the one platform file this is **not** asked of, and the reason
 * is its own: a migration class is a name `mikro_orm_migrations` persists rather
 * than a symbol somebody rules on, `./migrations` carries all twelve, and the
 * question above would make the specifier of a migration depend on a barrel this
 * same command regenerates.
 */
function specifierFor(file: string, owner: ModulePackage | null, symbol?: string): string {
  if (owner !== null) return packageSpecifierFor(owner, file);
  if (CORE_MIGRATION_RE.test(file)) return platformSpecifier(PLATFORM_MIGRATION_SUBPATH);
  const platformRoot = platformSourceRootAt(repoRoot);
  if (platformRoot !== null && existsSync(join(platformRoot, file))) {
    return platformSpecifier(platformSubpathOfSymbol(platformRoot, file, symbol));
  }
  const asJs = file.replace(/\.ts$/, '.js');
  return asJs.startsWith('db/') ? `./${asJs.slice('db/'.length)}` : `../${asJs}`;
}

/**
 * Every declared subpath's barrel, parsed — read once per process.
 *
 * The subpaths come off the platform's own `exports` map and the contents off
 * its own barrels, so a sixth published directory, a renamed one and a symbol
 * that moves between two of them all arrive here without an edit (D-100). A
 * subpath whose barrel is absent contributes nothing: `./env` and `./migrations`
 * are files rather than directories with an `index.ts`, and a missing barrel is
 * *"this subpath publishes no symbol by name"*, which is true of both.
 *
 * A barrel this parse cannot read **in full** is a refusal and never a shorter
 * answer: a narrowed published set turns a correct address into "no subpath
 * publishes it", which is a refusal about the parse dressed as one about the
 * tree (issue #113).
 */
let platformBarrelCache: ReadonlyMap<string, BarrelParse> | null = null;
function platformBarrels(platformRoot: string): ReadonlyMap<string, BarrelParse> {
  if (platformBarrelCache !== null) return platformBarrelCache;
  const parsed = new Map<string, BarrelParse>();
  for (const subpath of platformSubpathsAt(repoRoot)) {
    const key = barrelKeyOf(subpath);
    const barrel = join(platformRoot, key);
    if (!existsSync(barrel)) continue;
    const parse = parseBarrel(readFileSync(barrel, 'utf8'), key);
    if (parse.unreadable.length > 0) {
      throw new Error(
        `[composer] ${key} holds a re-export this parse cannot enumerate ` +
          `(${parse.unreadable.map((entry) => entry.reason).join('; ')}). The published set ` +
          'would come back short, and a class the barrel really carries would be reported as ' +
          'having no address at all.',
      );
    }
    parsed.set(subpath, parse);
  }
  platformBarrelCache = parsed;
  return parsed;
}

/**
 * The declared subpath that publishes `symbol` out of `file`, or `null`.
 *
 * Pure over parsed barrels so a fixture enters where a real run enters. It is a
 * question about a **symbol**, not about a file, and that is the whole of why
 * T119 could not do this in a drain: `packageSpecifierFor` answers *which
 * subpath's `exports` target covers this file's emitted path*, and for every
 * file under `kernel/` that answer is `./kernel` — including
 * `module-registration.entity.ts`, whose class the `./kernel` barrel does not
 * carry. A specifier derived that way resolves to a module with no such export,
 * which is a build that fails at the first import rather than a wrong address a
 * reader can see.
 *
 * Two subpaths carrying one symbol out of one file is a refusal rather than a
 * choice: `published-surface.test.ts` R3.1a says a symbol is on one barrel and
 * never two, and a generator that picked one would be the second answer to a
 * question that already has one.
 */
export function platformSubpathPublishing(
  barrels: ReadonlyMap<string, BarrelParse>,
  symbol: string,
  file: string,
): string | null {
  const carrying = [...barrels]
    .filter(([, parse]) =>
      parse.published.some((published) => published.name === symbol && published.target === file),
    )
    .map(([subpath]) => subpath)
    .sort();
  if (carrying.length > 1) {
    throw new Error(
      `[composer] '${symbol}' is published out of ${file} by more than one declared subpath ` +
        `(${carrying.join(', ')}). R3.1a makes a symbol's subpath the whole of its ` +
        'reachability, so a generated artefact has no basis to pick one.',
    );
  }
  return carrying[0] ?? null;
}

/** {@link platformSubpathPublishing}, refusing rather than falling back. */
function platformSubpathOfSymbol(
  platformRoot: string,
  file: string,
  symbol: string | undefined,
): string {
  if (symbol === undefined) {
    throw new Error(
      `[composer] ${file} is the platform's and this artefact names it without naming a ` +
        'symbol, so the subpath that publishes it cannot be derived. A relative specifier ' +
        "into the platform resolves in this checkout and in no client's.",
    );
  }
  const subpath = platformSubpathPublishing(platformBarrels(platformRoot), symbol, file);
  if (subpath === null) {
    throw new Error(
      `[composer] no subpath the platform declares publishes '${symbol}' out of ${file}, so ` +
        'this artefact has no address for it. Export it from the barrel of the subpath it ' +
        'belongs on — and that is a ruling about who may name it, not a formality: ' +
        '`host-package.md` §1.3 puts a symbol a module may not name on `./composition` and ' +
        'never on a published barrel.',
    );
  }
  return subpath;
}

/**
 * `<the platform's package name>/<subpath>`, read off the workspace rather than
 * spelled: one member declares `endora.type: "platform"` and its name is what a
 * consumer's bare specifier has to be (D-100).
 */
function platformSpecifier(subpath: string): string {
  const name = platformPackageNameOf(workspaceMembers(repoRoot, nodeWorkspaceFs()));
  if (name === null) {
    throw new PlatformRootUnresolvableError(
      'no workspace member declares `endora.type: "platform"`, so the twelve core ' +
        'migrations have no specifier. A registry that omitted them would leave a fresh ' +
        'database with no `settings`, no `module_registrations` and no `sales_channels`.',
    );
  }
  return `${name}/${subpath}`;
}

/** One `@Entity`-decorated class, as the generator sees it. */
export interface DiscoveredEntity {
  readonly className: string;
  /** Path of the file declaring it, relative to its own root. */
  readonly file: string;
  /** The module package that owns it, or `null` for the application's tree. */
  readonly owner: ModulePackage | null;
}

/**
 * Every persisted entity in the core tree.
 *
 * Detection is by the **decorator**, not by the `.entity.ts` suffix. Nothing
 * enforces that suffix, so a suffix-scoped walk reports a complete registry for
 * an entity declared in a file next door — the same narrowing
 * `check-entity-tenant-classification.ts` was widened away from. The suffix is
 * still checked, in the other direction: a `.entity.ts` file with no decorator
 * is either a dropped decorator or a misnamed file, and both are worth saying.
 *
 * And by the decorator as a **syntax node**, not as its spelling
 * (`lib/entity-declarations.ts`): a comment or a string that quotes it declares
 * nothing, and a decorator written with unusual spacing or through a namespace
 * is still one.
 */
export function collectEntities(sources: SourceTree): DiscoveredEntity[] {
  const found: DiscoveredEntity[] = [];
  const byClassName = new Map<string, string>();
  for (const [file, { text: source, owner }] of [...sources].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const declarations = entityDeclarations(source, file);
    if (declarations.length === 0) {
      if (file.endsWith('.entity.ts')) {
        const mention = entityDecoratorMentionLine(source);
        throw new Error(
          `[composer] ${file} declares no @Entity() class. Either the decorator is missing ` +
            `or the file is misnamed; an entity the registry does not carry is absent from ` +
            `the ORM metadata and fails at the first query.` +
            (mention === null
              ? ''
              : ` The decorator is spelled on line ${String(mention)}, but in a comment or a ` +
                `string, which declares nothing.`),
        );
      }
      continue;
    }
    // `specs/190-overlay-full-modules/` FR-038 (research R-4): an overlay module's
    // entity is read at runtime from the deployment root and never emitted here, so
    // the committed registry stays bare core under every `DEPLOYMENT` (D-104). What
    // the generator owes it is validation, before a boot is the first to say.
    const overlay = owner === null && file.startsWith('apps/');
    if (overlay) assertOverlayEntityFile(source, file);
    for (const declaration of declarations) {
      if (declaration.kind === 'unreadable') {
        throw new Error(
          `[composer] ${file}:${String(declaration.line)} declares @Entity() but the class it ` +
            `decorates could not be read: ${declaration.reason}. ` +
            `Write it as 'export class <Name>' directly below the decorator.`,
        );
      }
      const { className } = declaration;
      const previous = byClassName.get(className);
      if (previous !== undefined) {
        throw new Error(
          `[composer] two entities are called '${className}' (${previous} and ${file}). ` +
            `The registry is a flat list of classes, so the second would shadow the first.`,
        );
      }
      byClassName.set(className, file);
      if (!overlay) found.push({ className, file, owner });
    }
  }
  return found;
}

/**
 * An overlay module's entity file, held to the two rules a core module's is held
 * to by its own checks and an instance's boot would otherwise be first to meet:
 * exactly one tenancy classification per entity (Principle XI;
 * `check:entity-tenant-classification`'s predicate) and every MikroORM decorator
 * from `@mikro-orm/decorators/legacy` (OR-7; `check:entity-decorators`').
 */
function assertOverlayEntityFile(source: string, file: string): void {
  const { unclassified, multiple } = classifyFindings(tenantClassificationFindings(source, file));
  const misclassified = [...unclassified, ...multiple];
  if (misclassified.length > 0) {
    throw new Error(
      `[composer] ${file} is an overlay module's entity file, and ` +
        `${misclassified.map(tenantClassificationRemedy).join(' ')} The platform refuses the ` +
        `same entity at boot (\`UnclassifiedEntityError\`); this says it first.`,
    );
  }
  const imports = entityDecoratorFindings(source, file);
  if (imports.length > 0) {
    throw new Error(
      `[composer] ${file} is an overlay module's entity file. ` +
        `${imports.map(entityDecoratorFindingMessage).join(' ')}`,
    );
  }
}

/**
 * Refuses a declared extension column anywhere the composer walks
 * (`specs/178-extensible-columns/` FR-008, FR-064; tasks.md T011).
 *
 * Declared columns on another module's table are an **installed** package's
 * mechanism (research R-7): the platform reads them at runtime from the
 * package's `./backend` export, exactly as it reads that package's entities.
 * A **workspace module package** may not declare one: it owns its own tables, so
 * it adds a column to a table it owns with a migration, or keeps its data on a
 * side table of its own. The application tree is refused on the same terms. An
 * **overlay module** is the exception since D-297 (OR-3): it declares them as an
 * installed package does, read and validated at runtime from the deployment root —
 * and only through its `backend.ts`, which must export `schemaExtensions` and
 * evaluate the file each declaration sits in (issue #1946).
 */
/** One overlay module's directory, `apps/<deployment>/modules/<id>`, off a file under it. */
const OVERLAY_MODULE_DIR = /^(apps\/[^/]+\/modules\/[^/]+)\//;

/** The application-tree file a relative specifier names, as the overlay build resolves it. */
function resolveRelativeSource(
  sources: SourceTree,
  fromFile: string,
  specifier: string,
): string | null {
  const target = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const stem = target.replace(/\.(?:[cm]?js|[cm]?ts)$/, '');
  for (const candidate of [target, `${stem}.ts`, `${stem}/index.ts`]) {
    if (sources.get(candidate)?.owner === null) return candidate;
  }
  return null;
}

/** Every application-tree file `entry` evaluates, itself included (issue #1946). */
function filesReachedFrom(sources: SourceTree, entry: string): ReadonlySet<string> {
  const reached = new Set<string>([entry]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const text = sources.get(file)?.text ?? '';
    for (const specifier of runtimeRelativeSpecifiers(text, file)) {
      const target = resolveRelativeSource(sources, file, specifier);
      if (target === null || reached.has(target)) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return reached;
}

/**
 * Why an overlay module's declaration would declare nothing, or `null` when the
 * platform will read it (issue #1946). The platform takes `schemaExtensions` off
 * the module's `backend` export (`overlay/overlay-schema.ts`) and nothing else, so
 * a declaration counts only when the entry exports that name and evaluates the
 * file the declaration sits in — the entry itself, or a file it imports at runtime.
 */
function overlayDeclarationGap(
  sources: SourceTree,
  moduleDir: string,
  file: string,
  reachCache: Map<string, ReadonlySet<string>>,
): string | null {
  const entry = `${moduleDir}/backend.ts`;
  const entrySource = sources.get(entry);
  if (entrySource === undefined || entrySource.owner !== null) {
    return `the overlay module ${moduleDir} has no backend.ts, which is the only file the platform reads it from`;
  }
  const exportsName = schemaExtensionDeclarationSites(entrySource.text, entry).some(
    (site) => site.kind === 'export',
  );
  if (!exportsName) return `${entry} exports no 'schemaExtensions'`;
  let reached = reachCache.get(entry);
  if (reached === undefined) {
    reached = filesReachedFrom(sources, entry);
    reachCache.set(entry, reached);
  }
  if (!reached.has(file)) return `${entry} does not reach this file through a runtime import`;
  return null;
}

export function assertNoSchemaExtensionDeclarations(sources: SourceTree): void {
  const reachCache = new Map<string, ReadonlySet<string>>();
  for (const [file, { text, owner }] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    const sites = schemaExtensionDeclarationSites(text, file);
    if (sites.length === 0) continue;
    const site = sites[0]!;
    const what =
      site.kind === 'call' ? 'calls defineColumnExtension' : "exports 'schemaExtensions'";
    // An overlay module declares extension columns as an installed package does
    // (`specs/190-overlay-full-modules/` OR-3, contract §5): the platform reads and
    // validates them at runtime, and nothing here emits them. Only through the
    // module's backend entry: the platform reads that export and nothing else, so a
    // declaration elsewhere under a deployment, or in a module file the entry never
    // evaluates, would pass here and declare nothing (FR-065, issue #1946).
    const moduleDir = owner === null ? OVERLAY_MODULE_DIR.exec(file)?.[1] : undefined;
    if (moduleDir !== undefined) {
      const gap = overlayDeclarationGap(sources, moduleDir, file, reachCache);
      if (gap === null) continue;
      const entry = `${moduleDir}/backend.ts`;
      throw new Error(
        `[composer] ${file}:${String(site.line)} ${what} in an overlay module, but ${gap}. ` +
          `The platform reads an overlay module's extension columns only from its backend ` +
          `entry's 'schemaExtensions' export, so this declaration would declare nothing. ` +
          `Import the declaration into ${entry} and export it as 'schemaExtensions' from ${entry}.`,
      );
    }
    const where =
      owner !== null
        ? `the workspace module package ${owner.name} (module "${owner.moduleId}")`
        : "the application's own tree";
    const remedy =
      owner !== null
        ? 'A first-party module owns its tables: add the column to a table it owns with a ' +
          'migration, or keep the data on a side table of its own.'
        : 'Ship the extension from an installed module package or a deployment overlay module.';
    throw new Error(
      `[composer] ${file}:${String(site.line)} ${what} in ${where}. Declared extension columns ` +
        `are an installed package's mechanism, read at runtime from its ./backend export ` +
        `(specs/178-extensible-columns/ FR-008, FR-064). ${remedy}`,
    );
  }
}

function emitEntitiesHeader(): string {
  return `${HEADER('generate-composer.ts')}//
// The entity registry \`mikro-orm.config.ts\` discovers through.
//
// Explicit classes rather than a glob: glob discovery needs a runtime dynamic
// \`import()\` of a \`.ts\` file, which Node's ESM loader cannot transform and which
// breaks under Vitest. Listing them side-steps that — and since feature 071's F2
// the list is a filesystem walk rather than 219 imports someone kept in sync by
// hand, so adding an entity is adding a file and removing a module is deleting
// its directory.
//
// Every class carrying the MikroORM entity decorator anywhere under \`src/\` is
// here, in path order. Detection is by that decorator, not by the
// \`.entity.ts\` suffix, because nothing enforces the suffix — and the decorator
// is deliberately not spelled out in this comment, so that a walk looking for
// it does not find its own output. A per-deployment overlay module's entities
// are not here either: they are read at runtime from the deployment root, so this
// list is bare core under every value of \`DEPLOYMENT\` (D-104,
// \`specs/190-overlay-full-modules/\` FR-038). A **module package** is
// the opposite case and is here: its entities are named by a bare specifier
// derived from that package's own \`exports\` map (D-149), and they arrive as
// **one \`entities\` array** rather than as a class per name (D-168) — the same
// export \`src/packages/package-runtime.ts\` reads when that package is
// installed rather than linked, so the committed registry and the runtime
// loader now read one declaration instead of two.
//
// The **platform's** own entity classes are named by a bare specifier too
// (\`specs/110-instance-repository/\` T119c), and by the subpath that publishes
// each **class** rather than by the one whose \`exports\` target covers its file:
// \`./kernel\` carries five of them and \`./composition\` carries
// \`ModuleRegistration\`, which \`host-package.md\` §1.3 classifies **A** — not
// public API, so not on a public barrel. That is why one subpath is named on
// more than one line below. Do not merge them by hand: the list is one import
// per class in path order, and a merge is undone by the next
// \`composer:generate\`.
`;
}

/**
 * A module id as an identifier — `quote_requests` → `quoteRequests`.
 *
 * The binding a package's `entities` array is imported under. Derived rather
 * than spelled, because the id is the package's own (D-142) and nothing here
 * may assume its shape beyond `check:naming`'s snake_case rule.
 */
function bindingBaseFor(moduleId: string): string {
  const segments = moduleId.split(/[^A-Za-z0-9]+/).filter((segment) => segment.length > 0);
  const [head, ...tail] = segments;
  if (head === undefined) {
    throw new Error(
      `[composer] module id '${moduleId}' yields no identifier, so its entities array cannot ` +
        `be imported under a name.`,
    );
  }
  return (
    (/^\d/.test(head) ? `module${head}` : head) +
    tail.map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1)).join('')
  );
}

/**
 * Pure emit — the entity registry's content for a given set of entities.
 *
 * Two shapes, and the split is D-168. The application's own tree is named class
 * by class, because there is no `exports` map between the registry and the file.
 * A **module package** publishes one `entities` array on its `./backend`
 * subpath and no entity class by name, so it is imported once and spread —
 * eleven lines become one for `blog`. The spread lands at the position the
 * package's first entity held, which keeps the rest of the list byte-identical
 * and keeps the order a path-ordered walk produced.
 */
export function emitEntitiesRegistry(entities: readonly DiscoveredEntity[]): string {
  const importLines: string[] = [];
  const listed: string[] = [];
  const specifierByModule = new Map<
    string,
    { readonly specifier: string; readonly className: string; readonly file: string }
  >();
  const emitted = new Set<string>();
  // `specs/187-side-table-extensions/` R-4 — which module contributes each
  // package's entities, for the side-table rules' ownership question (M2, U1).
  const owners: string[] = [];
  let needsEntityClassLike = false;

  for (const entity of entities) {
    if (entity.owner === null) {
      importLines.push(
        `import { ${entity.className} } from '${specifierFor(entity.file, null, entity.className)}';`,
      );
      listed.push(`  ${entity.className},`);
      continue;
    }
    const specifier = specifierFor(entity.file, entity.owner);
    const previous = specifierByModule.get(entity.owner.moduleId);
    if (previous !== undefined && previous.specifier !== specifier) {
      throw new Error(
        `[composer] ${entity.owner.name} publishes entities behind two subpaths ` +
          `('${previous.specifier}', for ${previous.className} in ${previous.file}, and ` +
          `'${specifier}', for ${entity.className} in ${entity.file}). D-168 makes a module ` +
          `package's entities one \`entities\` array on one declared subpath: a second one is ` +
          `a second array, and the registry cannot import a class by name from either. Move ` +
          `the class that is in the wrong directory; the \`exports\` map is not what is wrong.`,
      );
    }
    if (previous === undefined) {
      specifierByModule.set(entity.owner.moduleId, {
        specifier,
        className: entity.className,
        file: entity.file,
      });
    }
    if (emitted.has(entity.owner.moduleId)) continue;
    emitted.add(entity.owner.moduleId);
    needsEntityClassLike = true;
    const binding = `${bindingBaseFor(entity.owner.moduleId)}Entities`;
    importLines.push(`import { entities as ${binding} } from '${specifier}';`);
    // The cast is D-168 arriving in the type system, and it is load-bearing
    // rather than cosmetic. `as const` infers a tuple, and the package's element
    // types are its entity classes — which it deliberately no longer exports by
    // name, so `tsc` cannot write them into this file's `.d.ts` and raises
    // TS2742 ("cannot be named without a reference to
    // <package>/dist/backend/entities/…"). Widening the spread to the shape the
    // *runtime* loader produces is the honest answer: the committed registry and
    // `package-runtime.ts` then agree on one type for a package's entities, and
    // the application's own classes keep their precise ones.
    listed.push(`  ...(${binding} as readonly EntityClassLike[]),`);
    owners.push(`  ['${entity.owner.moduleId}', ${binding} as readonly EntityClassLike[]],`);
  }

  const typeImport = needsEntityClassLike
    ? `import type { EntityClassLike } from '../packages/package-runtime.js';\n`
    : '';

  return `${emitEntitiesHeader()}
${typeImport}${importLines.join('\n')}

export const ALL_ENTITIES = [
${listed.join('\n')}
] as const;

/**
 * Which module contributes each module package's entities — the owner of the
 * tables they map (\`specs/187-side-table-extensions/\` M2, U1). The classes the
 * application tree names one by one are the platform's and belong to no module.
 */
export const ENTITY_OWNERS: ReadonlyArray<readonly [moduleId: string, entities: readonly (new (...args: never[]) => object)[]]> = [
${owners.join('\n')}
];
`;
}

/** Pure render — the target path + expected content of the entity registry. */
export function renderEntitiesRegistry(sources: SourceTree = readSourceTree()): {
  outputPath: string;
  content: string;
} {
  assertNoSchemaExtensionDeclarations(sources);
  return {
    outputPath: entitiesRegistryOutputPath,
    content: emitEntitiesRegistry(collectEntities(sources)),
  };
}

/**
 * contracts/naming-convention.md §1 — the only recognizer any tool may use.
 * `test/unit/db/migrations-registry.test.ts` deliberately keeps its own copy:
 * the round trip is worth something only when the two implementations are
 * independent.
 */
const MIGRATION_FILE_RE = /^(\d{8}T\d{6})_([a-z0-9_]+)\.ts$/;

/**
 * contracts/naming-convention.md §4 — non-migration helpers in a migrations/ dir.
 *
 * Keyed `<package name>:<package-relative path>` for a module package's file and
 * by the bare `src`-relative path for the application's own tree, because
 * {@link SourceTree}'s two key namespaces are only ever compared with an origin
 * in hand and `src/migrations/status-mapping.ts` is the same string in every
 * package.
 *
 * **This is not the exemption `isDeclaredEntryPoint` refused to be** (D-100).
 * That one is the `./migrations` **barrel**, which every package has by
 * construction, so listing it would be one entry per package — a derived fact
 * written down, and it is derived from the package's own `exports` map instead.
 * §4's helper is the opposite shape: the whole tree has exactly one, it is not
 * implied by anything, and no package acquires one by existing. A list of the
 * things that are genuinely exceptional is what an allow-list is for.
 *
 * The refusal it steps around is unchanged in force: a `.ts` in a migrations
 * directory that is named like nothing is still refused, packaged or not,
 * because skipping one is how a migration goes missing without a word.
 */
const MIGRATION_HELPER_ALLOW_LIST = new Set([
  '@endora-commerce/mod-quote-requests:src/migrations/status-mapping.ts',
]);

/** How {@link MIGRATION_HELPER_ALLOW_LIST} is keyed for a file of either origin. */
function migrationHelperKey(owner: ModulePackage | null, file: string): string {
  return owner === null ? file : `${owner.name}:${file}`;
}

/** contracts/naming-convention.md §2 — the name `mikro_orm_migrations` persists. */
function classNameFromMigrationFile(filename: string): string {
  const match = MIGRATION_FILE_RE.exec(filename);
  if (!match) throw new Error(`[composer] unexpected migration filename: ${filename}`);
  const tail = match[2]!
    .split('_')
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join('');
  return `Migration${match[1]}${tail}`;
}

/** One migration file, as the generator sees it. */
export interface DiscoveredMigration {
  /** Owning module id — `core` for the platform's own `migrations/`. */
  readonly moduleId: string;
  readonly className: string;
  /** Path of the migration file, relative to its own root. */
  readonly file: string;
  /** The module package that owns it, or `null` for the application's tree. */
  readonly owner: ModulePackage | null;
}

/**
 * The platform's own migrations and the application's module-owned ones.
 *
 * `CORE_MIGRATION_RE` reads `migrations/<file>` at the **top level of a source
 * root**, which since `specs/110-instance-repository/` T116 can only be the
 * platform's tree: the twelve cross-cutting migrations moved to
 * `packages/platform/src/migrations/` beside the `./migrations` barrel that
 * publishes them, and `backend/src/` has no top-level `migrations/` directory
 * (`./migrations` is a declared platform subpath, so the application walk would
 * skip one). They keep the module id `core`, keep their filenames and keep their
 * class names — R7.5: `mikro_orm_migrations` persists the class name, so a
 * rename makes every existing database see the migration as pending.
 */
const PLATFORM_MIGRATION_SUBPATH = 'migrations';
const CORE_MIGRATION_RE = new RegExp(`^${PLATFORM_MIGRATION_SUBPATH}/([^/]+\\.ts)$`);
const MODULE_MIGRATION_RE = /^modules\/([^/]+)\/migrations\/([^/]+\.ts)$/;
const OVERLAY_MIGRATION_RE = /^apps\/[^/]+\/modules\/([^/]+)\/migrations\/([^/]+\.ts)$/;

/**
 * A migration inside a module package — `<anything>/migrations/<file>`.
 *
 * Deliberately **not** anchored on a `modules/<id>/` segment the way its
 * application twin is, and the module id is **not** read out of it: a package's
 * layout is its own (`src/migrations/`, per `module-package-layout.md` §1) and
 * its id comes off its `endora` block, which is the declaration D-142 makes
 * authoritative. Keying on the path would work for one layout and stop working
 * for the next, which is the failure `lib/module-roots.ts` exists to end rather
 * than relocate.
 */
const PACKAGE_MIGRATION_RE = /(?:^|\/)migrations\/([^/]+\.ts)$/;

/**
 * Every migration in the core tree, with the module that owns it.
 *
 * The class name is **derived from the filename** and is the name
 * `mikro_orm_migrations` persists, so the generator asserts the file actually
 * exports it rather than guessing: a name that drifted would make every
 * database that already ran the migration see it as pending and re-apply it.
 *
 * An unrecognized `.ts` in a migrations directory is refused rather than
 * skipped. Skipping is how a migration goes missing without a word — the exact
 * failure the registry exists to prevent.
 */
export function collectMigrations(
  sources: SourceTree,
  helperAllowList: ReadonlySet<string> = MIGRATION_HELPER_ALLOW_LIST,
): DiscoveredMigration[] {
  const found: DiscoveredMigration[] = [];
  const byClassName = new Map<string, string>();
  for (const [file, { text: source, owner }] of [...sources].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    // `specs/190-overlay-full-modules/` FR-038 (research R-4): an overlay module's
    // migrations run from the deployment root at runtime and are never emitted here.
    // They are validated as a core module's are, and their class names join the
    // collision check, since a database records both sets under one name space.
    const overlayMigration = owner === null ? OVERLAY_MIGRATION_RE.exec(file) : null;
    if (overlayMigration) {
      const className = overlayMigrationClassName(overlayMigration[1]!, overlayMigration[2]!, file, source);
      const previous = byClassName.get(className);
      if (previous !== undefined) {
        throw new Error(
          `[composer] two migrations resolve to '${className}' (${previous} and ${file}). ` +
            `The persisted name would collide, so one of the two would never run.`,
        );
      }
      byClassName.set(className, file);
      continue;
    }
    const packaged = owner !== null ? PACKAGE_MIGRATION_RE.exec(file) : null;
    const core = owner === null ? CORE_MIGRATION_RE.exec(file) : null;
    const owned = owner === null ? MODULE_MIGRATION_RE.exec(file) : null;
    if (!core && !owned && !packaged) continue;
    // The id of a packaged migration is its package's declared `endora.id`, not
    // a path segment (D-142); of an application one, the directory it sits in.
    const moduleId = packaged ? owner!.moduleId : core ? 'core' : owned![1]!;
    const filename = packaged ? packaged[1]! : core ? core[1]! : owned![2]!;
    if (!MIGRATION_FILE_RE.test(filename)) {
      if (helperAllowList.has(migrationHelperKey(owner, file))) continue;
      // The platform's `./migrations` barrel, on `isDeclaredEntryPoint`'s own
      // reasoning one tree over: the subpath has to name a file, that file is
      // the barrel re-exporting the classes, and the name comes off
      // `barrelKeyOf` rather than being spelled here (D-100).
      if (owner === null && core && file === barrelKeyOf(PLATFORM_MIGRATION_SUBPATH)) continue;
      // A package's `./migrations` subpath has to name a file, and that file is
      // the barrel re-exporting the classes — declared, not merely present, so
      // the exemption is derived from the package's own `exports` map instead of
      // growing §4's allow-list by one entry per package (D-100).
      if (owner !== null && isDeclaredEntryPoint(owner, file)) continue;
      throw new Error(
        `[composer] ${file} sits in a migrations directory but is not named like a ` +
          `migration (<YYYYMMDDTHHmmss>_<module-segment>_<slug>.ts). Rename it per ` +
          `specs/065-manifest-aware-migrations/contracts/naming-convention.md §1, or add it ` +
          `to the helper allow-list in this generator. It is not registered as written, and ` +
          `an unregistered migration does not run.`,
      );
    }
    const className = classNameFromMigrationFile(filename);
    if (!new RegExp(`export\\s+class\\s+${className}\\b`).test(source)) {
      throw new Error(
        `[composer] ${file} must export 'class ${className}' — the class name is derived ` +
          `from the filename and is what \`mikro_orm_migrations\` persists. Rename the class ` +
          `to match the file, not the other way round.`,
      );
    }
    const previous = byClassName.get(className);
    if (previous !== undefined) {
      throw new Error(
        `[composer] two migrations resolve to '${className}' (${previous} and ${file}). ` +
          `The persisted name would collide, so one of the two would never run.`,
      );
    }
    byClassName.set(className, file);
    found.push({ moduleId, className, file, owner });
  }
  return found;
}

/**
 * The class an overlay module's migration file must export, or a refusal: the
 * filename is a migration's (§1), the file exports the class its filename
 * derives (§2), and that name is scoped by the module id — the rule
 * `orderMigrations` applies at runtime (`unscoped-name`), said here first.
 */
function overlayMigrationClassName(
  moduleId: string,
  filename: string,
  file: string,
  source: string,
): string {
  if (!MIGRATION_FILE_RE.test(filename)) {
    throw new Error(
      `[composer] ${file} is in an overlay module's migrations directory but is not named like a ` +
        `migration (<YYYYMMDDTHHmmss>_<module-segment>_<slug>.ts). The platform reads that ` +
        `directory file by file and refuses it at boot (\`migration-file-shape\`).`,
    );
  }
  const className = classNameFromMigrationFile(filename);
  if (!new RegExp(`export\\s+class\\s+${className}\\b`).test(source)) {
    throw new Error(
      `[composer] ${file} must export 'class ${className}' — the class name is derived ` +
        `from the filename and is what \`mikro_orm_migrations\` persists.`,
    );
  }
  const stamp = MIGRATION_FILE_RE.exec(filename)![1]!;
  const prefix = moduleId
    .split('_')
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join('');
  if (!className.startsWith(`Migration${stamp}${prefix}`)) {
    throw new Error(
      `[composer] ${file} is owned by the overlay module "${moduleId}", so its class must be ` +
        `named Migration${stamp}${prefix}…, not ${className}. A class name is scoped by its ` +
        `module, which is what keeps it unique beside every module the platform composes.`,
    );
  }
  return className;
}

function emitMigrationsHeader(): string {
  return `${HEADER('generate-composer.ts')}//
// The single registration point for every migration in the repository.
//
// Static imports only — no glob, no dynamic \`import()\`: Node's ESM loader
// cannot transform \`.ts\` at runtime and it breaks under Vitest (the same reason
// ./entities-registry.generated.ts exists). A migration that is not registered
// here does not run; since feature 071's F2 registration is a filesystem walk
// rather than a line someone remembers to paste, and the round-trip guard in
// test/unit/db/migrations-registry.test.ts fails the build on a stale artefact.
//
// **Declaration order has no effect on execution order.** That is computed by
// migration-order.ts: the frozen historical prefix marked by BASELINE_THROUGH,
// then module by module in a topological order of the manifest dependency
// graph, each module's migrations contiguous and ascending by timestamp. A
// timestamp orders a module's own migrations and nothing else. Entries below
// are grouped by owning module purely so the diff reads; never "fix" an
// ordering surprise by moving a line, and there is nothing to move —
// regenerating restores it. Fix the manifest \`dependencies\` instead; a
// timestamp cannot fix a cross-module position.
//
// The \`moduleId\` is load-bearing beyond ordering: a hard uninstall reverts
// exactly the migrations registered under the module being removed
// (\`_lifecycle/services/orchestrator.ts\`). It is the directory the file lives
// in, which for kernel-owned tables is \`core\` —
// test/unit/db/kernel-migration-ownership.test.ts enforces that the tables a
// migration writes to agree with it.
//
// Add one with: pnpm --filter backend run migration:new -- --module <id> --name <slug>
`;
}

/** Pure emit — the migration registry's content for a given set of migrations. */
export function emitMigrationsRegistry(migrations: readonly DiscoveredMigration[]): string {
  const grouped = [...migrations].sort(
    (a, b) => a.moduleId.localeCompare(b.moduleId) || a.file.localeCompare(b.file),
  );
  const sections: string[] = [];
  const imports: string[] = [];
  let currentModule: string | null = null;
  for (const entry of grouped) {
    if (entry.moduleId !== currentModule) {
      currentModule = entry.moduleId;
      const rule = '─'.repeat(Math.max(1, 72 - currentModule.length));
      sections.push(`\n  // ── ${currentModule} ${rule}`);
      imports.push(`\n// ── ${currentModule} ${rule}`);
    }
    imports.push(`import { ${entry.className} } from '${specifierFor(entry.file, entry.owner)}';`);
    sections.push(`  migration('${entry.moduleId}', ${entry.className}),`);
  }

  return `${emitMigrationsHeader()}
import type { MigrationClass, MigrationRegistryEntry } from '@endora-commerce/platform/db';
${imports.join('\n')}

export type { MigrationClass, MigrationRegistryEntry };

/** One-line helper: the migration name is always \`cls.name\`, never hand-written. */
function migration(moduleId: string, cls: MigrationClass): MigrationRegistryEntry {
  return { moduleId, cls };
}

export const MIGRATION_REGISTRY: readonly MigrationRegistryEntry[] = [${sections.join('\n')}
];
`;
}

/** Pure render — the target path + expected content of the migration registry. */
export function renderMigrationsRegistry(sources: SourceTree = readSourceTree()): {
  outputPath: string;
  content: string;
} {
  return {
    outputPath: migrationsRegistryOutputPath,
    content: emitMigrationsRegistry(collectMigrations(sources)),
  };
}


// ── the published baseline list ─────────────────────────────────────────────
//
// The eighth artefact (`specs/110-instance-repository/`, T161). It is the only
// one that does not land under `backend/`: the frozen historical prefix is data
// about *this platform's* history, a client receives it by installing the
// platform, and a client receives a correction to it by `pnpm update` (R1.5).
//
// It exists because membership of that prefix used to be decided on
// `origin === 'core'`, which answers *"came out of this repository's build"* —
// true of every module while the modules are compiled in, false of every module
// the moment one is installed. Measured over the real registry: the prefix falls
// from 112 entries to 11 and 181 of 182 positions move, so an instance
// installing the same modules cannot migrate a fresh database. Membership is now
// by identity, and this is the identity list.

/**
 * Where the published baseline list lands, inside the platform package.
 *
 * The host's source root is derived from the workspace member declaring
 * `endora.type: "platform"` — `platformSourceRootAt`, the same resolution the
 * manifest walk above uses — so `packages/platform` is spelled nowhere (D-100).
 * A workspace with no such member is a **refusal** rather than a skip: an
 * artefact written to a guessed location, or quietly not written at all, is one
 * no determinism gate would ever compare.
 */
function baselineListOutputPath(): string {
  const platformRoot = platformSourceRootAt(repoRoot);
  if (platformRoot === null) {
    throw new PlatformRootUnresolvableError(
      '[composer] no workspace member declares `endora.type: "platform"`, so the published ' +
        'baseline list has no home. It is the host package\'s (R1.5): a client receives the ' +
        'frozen historical prefix by installing the platform, and a correction to it by ' +
        '`pnpm update`.',
    );
  }
  return join(platformRoot, 'migrations', 'baseline-migrations.generated.ts');
}

/**
 * Pure emit — the published baseline list for a given set of migration names.
 *
 * The order is the immutable historical inventory's. Extraction changes the
 * packages a deployment supplies, never the identities databases already
 * applied. R1.4 — the list is closed and cannot grow.
 */
export function emitBaselineList(): string {
  const baseline = BASELINE_MIGRATION_INVENTORY.map((entry) => entry.name);
  return `${HEADER('generate-composer.ts')}//
// The frozen historical prefix, by identity — every migration whose position is
// history rather than a consequence of the manifest graph, in the order history
// applied it.
//
// Normative: specs/110-instance-repository/contracts/instance-migration-order.md.
// The reason it is the platform's, and the reason membership is a name rather
// than an origin, are in ./index.ts. The reason it may not be recomputed from
// the manifest graph is BASELINE_THROUGH's own doc block: that block predates
// feature 065, its modules' \`dependencies\` arrays contradict the order it was
// applied in in 37 places, and re-deriving it produces an order a fresh database
// cannot apply.
//
// **Closed. It never grows or drains** (R1.4): it holds the immutable platform
// history through BASELINE_THROUGH (${BASELINE_THROUGH}). A deployment projects
// this order onto the owners it installed; extraction cannot delete an identity
// an existing database already recorded.

export const BASELINE_MIGRATIONS: readonly string[] = [
${baseline.map((name) => `  '${name}',`).join('\n')}
];
`;
}

/** Pure render — the target path + expected content of the published baseline list. */
export function renderBaselineList(_sources: SourceTree = readSourceTree()): {
  outputPath: string;
  content: string;
} {
  return {
    outputPath: baselineListOutputPath(),
    content: emitBaselineList(),
  };
}


// ── the first-party foreign-write exemptions ────────────────────────────────
//
// `specs/178-extensible-columns/` FR-071, `contracts/foreign-schema-guard.md` §3.
// An installed package's migration that writes another module's table is
// refused at `migrate` (FR-070). This repository's modules are installed as
// packages in an instance, and some of their migrations write a table another
// module owns — each one recorded, with its reason and its retirement, in R2's
// ledger (`scripts/ledgers/migration-foreign-writes/`). The guard lets exactly
// those through, by (module, migration class, table), and this artefact is how
// it knows them: rendered from the ledger, published on the platform's
// `./migrations` subpath, and held fresh by `overlay:check` like the baseline
// list beside it. An entry retired from the ledger leaves this list in the same
// merge request.

/** R2's ledger directory — `check:module-boundary`'s own. */
const FOREIGN_WRITE_LEDGER_ROOT = join(here, 'ledgers', 'migration-foreign-writes');

function foreignWriteExemptionsOutputPath(): string {
  return join(dirname(baselineListOutputPath()), 'foreign-write-exemptions.generated.ts');
}

export interface ForeignWriteExemptionRow {
  readonly moduleId: string;
  readonly migration: string;
  readonly table: string;
  /**
   * Absent for an R2 write; `bridge` for a derived D-226 bridge (D-291 R-A6);
   * `derived-down` for a `down()` destruction R-A7's predicate exempts.
   */
  readonly kind?: 'bridge' | 'derived-down';
  readonly direction?: 'up' | 'down';
  readonly clause?: string;
}

/**
 * The ledger's entries as (module, class, table). The class name is read off
 * the migration file the key names rather than derived from its file name: the
 * file is in this tree, and a derivation would be a second author of the
 * naming convention.
 */
export async function foreignWriteExemptionRows(
  ledgerRoot: string = FOREIGN_WRITE_LEDGER_ROOT,
): Promise<ForeignWriteExemptionRow[]> {
  if (!existsSync(ledgerRoot)) {
    throw new Error(`[composer] R2's ledger directory is missing (${ledgerRoot}); refusing to render no exemptions`);
  }
  const rows: ForeignWriteExemptionRow[] = [];
  for (const name of readdirSync(ledgerRoot).sort()) {
    if (!name.endsWith('.ts')) continue;
    const moduleId = name.replace(/\.ts$/, '');
    const shard = (await import(pathToFileURL(join(ledgerRoot, name)).href)) as {
      entries?: Readonly<Record<string, unknown>>;
    };
    for (const key of Object.keys(shard.entries ?? {})) {
      const split = key.lastIndexOf(':');
      const file = key.slice(0, split);
      const table = key.slice(split + 1);
      const path = join(repoRoot, file);
      const declared = existsSync(path) ? /export class (Migration\w+)/.exec(readFileSync(path, 'utf8')) : null;
      if (declared === null) {
        throw new Error(
          `[composer] R2 ledger entry "${key}" (${moduleId}) names no migration class — the file is gone ` +
            'or declares none. Retire the entry in the same merge request that moved the migration.',
        );
      }
      rows.push({ moduleId, migration: declared[1]!, table });
    }
  }
  return rows.sort(
    (a, b) =>
      a.moduleId.localeCompare(b.moduleId) || a.migration.localeCompare(b.migration) || a.table.localeCompare(b.table),
  );
}

/** Pure emit — the published exemption list. */
export function emitForeignWriteExemptions(rows: readonly ForeignWriteExemptionRow[]): string {
  const line = (row: ForeignWriteExemptionRow): string =>
    `  { moduleId: '${row.moduleId}', migration: '${row.migration}', table: '${row.table}'` +
    (row.kind === undefined ? '' : `, kind: '${row.kind}', direction: '${row.direction}'`) +
    (row.clause === undefined ? '' : `, clause: '${row.clause}'`) +
    ' },';
  return `${HEADER('generate-composer.ts')}//
// The first-party migrations the runtime foreign-schema guard lets write a table
// another module owns (specs/178-extensible-columns/ FR-071), by module,
// migration class and table — rendered from R2's ledger,
// backend/scripts/ledgers/migration-foreign-writes/, where each entry carries its
// reason and its retirement. It shrinks as that ledger drains.
//
// Entries of kind \`bridge\` (D-291 R-A6) are derived, not ledgered: the D-226
// bridges — a table a module's migration creates while another module's entity
// maps it, bridging a table of each — whose migration may destroy that table in
// \`direction\` (backend/scripts/lib/first-party-bridges.ts). Entries of kind
// \`derived-down\` (D-291 R-A7) are the first-party \`down()\` destructions of a
// table another module owns that the shared predicate exempts — the owner
// depends on the writer, the writer is core, or both are non-deactivatable —
// with the clause recorded.

export const FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS: readonly {
  readonly moduleId: string;
  readonly migration: string;
  readonly table: string;
  readonly kind?: 'write' | 'bridge' | 'derived-down';
  readonly direction?: 'up' | 'down';
  readonly clause?: 'owner-depends-on-writer' | 'writer-is-core' | 'both-required';
}[] = [
${rows.map(line).join('\n')}
];
`;
}

/** Pure render — the target path + expected content of the exemption list. */
export async function renderForeignWriteExemptions(): Promise<{ outputPath: string; content: string }> {
  return {
    outputPath: foreignWriteExemptionsOutputPath(),
    content: emitForeignWriteExemptions([
      ...(await foreignWriteExemptionRows()),
      // D-291 R-A6 — derived from `check:module-boundary`'s owner map and the
      // manifests, never hand-listed.
      ...(await firstPartyBridges()),
      // D-291 R-A7 — the shared predicate's verdicts, with their clause.
      ...(await firstPartyDerivedDowns()),
    ]),
  };
}

// ── the first-party module packages ─────────────────────────────────────────
//
// `specs/189-command-middleware/contracts/module-origin.md` §2. In an instance
// core arrives as installed packages, and the package loader gives an installed
// module the trust tier `core` only when its own `package.json` name **and** its
// `endora.id` are one pair of this list — so an npm alias cannot borrow a
// first-party name, and a package outside the release (a paid module, D-296.8)
// is `package` whatever its scope. The population is the CLI release index's
// rule (`publishablePackages`: every non-private, named workspace package),
// narrowed to packages declaring `endora.type: "module"`. Lockstep releases make
// "this release's first-party set" one fact (`release-intent.md`).

function firstPartyModulesOutputPath(): string {
  const platformRoot = platformSourceRootAt(repoRoot);
  if (platformRoot === null) {
    throw new PlatformRootUnresolvableError(
      '[composer] no workspace member declares `endora.type: "platform"`, so the first-party ' +
        'module list has no home. It is the host package\'s: the package loader reads it.',
    );
  }
  return join(platformRoot, 'packages', 'first-party-modules.generated.ts');
}

export interface FirstPartyModulePackage {
  readonly moduleId: string;
  readonly packageName: string;
}

/** Pure emit, sorted by module id so the artefact is byte-stable. */
export function emitFirstPartyModules(rows: readonly FirstPartyModulePackage[]): string {
  const sorted = [...rows].sort((a, b) => a.moduleId.localeCompare(b.moduleId) || a.packageName.localeCompare(b.packageName));
  return `${HEADER('generate-composer.ts')}//
// This release's first-party module packages
// (specs/189-command-middleware/contracts/module-origin.md §2): every non-private,
// named workspace package declaring \`endora.type: "module"\`, by the CLI release
// index's own rule. The package loader stamps an installed module \`origin: 'core'\`
// only when both its package.json \`name\` and its \`endora.id\` are one pair here.

export const FIRST_PARTY_MODULE_PACKAGES: readonly { readonly moduleId: string; readonly packageName: string }[] = [
${sorted.map((row) => `  { moduleId: '${row.moduleId}', packageName: '${row.packageName}' },`).join('\n')}
];
`;
}

export function renderFirstPartyModules(): { outputPath: string; content: string } {
  const rows = publishablePackages(join(repoRoot, 'packages')).flatMap((pkg) =>
    pkg.moduleId === undefined ? [] : [{ moduleId: pkg.moduleId, packageName: pkg.name }],
  );
  return { outputPath: firstPartyModulesOutputPath(), content: emitFirstPartyModules(rows) };
}

// ── the admin contribution registry ─────────────────────────────────────────
//
// The fifth artefact (feature 091, Phase 2). Its three siblings under
// `backend/src` plus the manifest index come out of the same command; this one
// is written into the **admin** application, because that is the program that
// consumes it, and its location is derived from the `"@/*"` alias exactly as
// `check:admin-surface` and `check:admin-zones` derive theirs.
//
// **The renderer moved and the population did not** (`specs/110-instance-repository/`
// T138). `collectAdminContributions`, `emitAdminRegistry` and their two
// stylesheet siblings are `@endora-commerce/cli/lib/admin-artefacts.js`' now,
// because an instance has to render the same two files over the packages it
// installed and cannot reach `backend/scripts` — R3.5's *one generator, two
// populations*, which a second implementation inside the CLI would have made
// two answers to one question. What stays here is the wrapper that supplies
// **this** tree's population and output root.

/**
 * Pure render — the target path + expected content of the admin registry.
 *
 * The population is a parameter and the tree it lands in comes with it
 * (`contracts/instance-repository.md` R3.5): workspace members and this
 * repository's `admin/` by default, an instance's installed packages and its
 * own admin project when a client's generator calls it.
 */
export function renderAdminRegistry(
  population: ArtefactPopulation = workspacePopulation(),
): { outputPath: string; content: string } {
  return {
    outputPath: adminRegistryOutputPathIn(population.root),
    content: emitAdminRegistry(collectAdminContributions(population.packages)),
  };
}

// ── the admin stylesheet composition (artefact eight) ───────────────────────
//
// `specs/110-instance-repository/contracts/admin-stylesheet-composition.md` R2,
// FR-023. The derivation is `@endora-commerce/cli/lib/admin-artefacts.js`' —
// see the note above the admin registry's wrapper — and what stays here is the
// wrapper supplying this tree's population and output root.

/** Pure render — the target path + expected content of the generated stylesheet. */
export function renderTailwindRegistry(
  population: ArtefactPopulation = workspacePopulation(),
): { outputPath: string; content: string } {
  return {
    outputPath: tailwindRegistryOutputPathIn(population.root),
    content: emitTailwindRegistry(
      collectTailwindSources(population.root, population.packages),
      undefined,
      collectBlockStylesheets(population.root),
      collectOverlayAdminSources(adminSourceRootIn(population.root), population.appsRoot),
    ),
  };
}

// ── the deployment admin registries ─────────────────────────────────────────
//
// `specs/190-overlay-full-modules/` FR-080, `contracts/overlay-admin-layer.md` §2.
// One registry per deployment on disk, and bare core's empty `none`, beside the
// admin contribution registry. The renderer is `@endora-commerce/cli`'s, as the
// two above are, because an instance renders the same files with
// `endora generate`. Every deployment is rendered whatever `DEPLOYMENT` says, so
// each is committed and `overlay:check` compares each (#120); the admin build
// selects one.

/** Pure render — bare core's registry, then one per deployment on disk. */
export function renderDeploymentAdminRegistries(
  population: ArtefactPopulation = workspacePopulation(),
): ReadonlyArray<RenderedArtefact & { label: string }> {
  return renderDeploymentAdminRegistriesInto(
    adminSourceRootIn(population.root),
    population.appsRoot,
  ).map((rendered) => ({
    label: `deployment-admin-registry (${rendered.deployment ?? 'none'})`,
    outputPath: rendered.outputPath,
    content: rendered.content,
  }));
}

/**
 * The committed registries of a deployment that is no longer on disk (issue #1959). The
 * renderer above names only the deployments it finds, so nothing else here would see one:
 * a run removes them, and `--check` refuses them.
 */
export function orphanedDeploymentAdminRegistries(
  population: Pick<ArtefactPopulation, 'root' | 'appsRoot'> = workspacePopulation(),
): readonly string[] {
  return orphanDeploymentRegistries(adminSourceRootIn(population.root), population.appsRoot);
}

// ── the test entity index ───────────────────────────────────────────────────
//
// `specs/109-backend-test-kit/` T065. The derivation is
// `@endora-commerce/cli/lib/entity-index-artefact.js`', for the reason the admin
// registry's is, and what stays here is the wrapper supplying this tree's
// population and output root.
//
// **It is the only artefact of this generator whose consumer is a test**, and
// that is deliberate rather than accidental placement. Its population is
// *which modules this host installed* — exactly the population the admin
// registry and the documentation navigation are rendered over — and there is one
// walk of it per run. A second generator for one artefact over the same
// population would be a second answer to the question this one already asked.
//
// Unlike an instance's copy it **is** committed here: this repository's module
// set is its own tree rather than an install (`divergence-report.md` §1's
// predicate), so `composer:check` is what keeps it honest and a stale index is a
// merge request's finding rather than a client's silent defect.

/** Pure render — the target path + expected content of the test entity index. */
export function renderEntityIndex(
  population: ArtefactPopulation = workspacePopulation(),
): { outputPath: string; content: string } {
  return {
    outputPath: entityIndexOutputPathIn(population.root),
    content: emitEntityIndex(collectEntityIndexEntries(population.packages)),
  };
}

// ── the documentation registry ──────────────────────────────────────────────
//
// Artefacts six and onward (feature 100 / roadmap F12, `contracts/docs-registry.md`
// §1). The **derivation** is `@endora-commerce/cli/lib/docs-artefacts.js`', for
// the reason the admin registry's is: `contracts/instance-repository.md` R3.5
// says the population is a parameter and the renderer is one program, and a
// client's instance generates these three artefacts over the packages it
// installed (`instance-tree.md` §2.6). What stays here is the wrapper supplying
// **this** tree's population: the manifest index walk, which is the one
// derivation of "which modules does this platform compose" and which an
// instance does not have.
//
// They join this generator rather than getting one of their own because the
// population is the generated manifest index, which this generator already
// walks, and two derivations of one population are two answers waiting to
// disagree — which is exactly the state they replace. Three hand-maintained
// lists described the modules this platform composes, and all three disagreed
// with the index and with each other: 8 written pages were reachable from no
// navigation and 23 registered modules had no map row.
//
// **Only the navigation is generated.** Hand-written prose stays hand-written
// and stays where it is; nothing here writes a page a human would want to edit.

/** One read of the site's tree, the modules' layers and the index. */
export function docsRegistry(population: ArtefactPopulation): DocsRegistry & {
  /** What the index walk found, so the reference renderer needs no second one. */
  manifests: readonly DiscoveredManifest[];
} {
  const layout = resolveDocsLayout(population.root);
  const manifests = discoverManifests(population.packages, population.application);
  return { ...docsRegistryOf(layout, manifests, population.packages), manifests };
}

/**
 * Pure render — the target path + expected content of the sidebar fragment.
 *
 * The path is derived from the workspace member holding the Docusaurus
 * configuration, never written down (D-100), exactly as the admin registry's is
 * derived from the member declaring the `"@/*"` alias.
 */
export function renderDocsSidebar(
  population: ArtefactPopulation = workspacePopulation(),
): RenderedArtefact {
  return { ...renderDocsSidebarFrom(docsRegistry(population)), entryKind: 'doc-id' };
}

/** Pure render — the target path + expected content of the module map. */
export function renderModuleMap(
  population: ArtefactPopulation = workspacePopulation(),
): RenderedArtefact {
  return { ...renderModuleMapFrom(docsRegistry(population)), entryKind: 'doc-id' };
}

/** Every module's reference page — one committed artefact each (FR-022/FR-024). */
export async function renderModuleReferences(
  population: ArtefactPopulation = workspacePopulation(),
): Promise<ReadonlyArray<RenderedArtefact & { label: string }>> {
  const { pages } = await renderModuleReferencesFrom(docsRegistry(population));
  return pages.map((artefact) => ({ ...artefact, entryKind: 'doc-id' as const }));
}

/**
 * Copy every module-owned page into the site's tree, preserving its address.
 *
 * The copies are **not committed** (`.gitignore`), and the mechanism — including
 * the stamp that lets one run undo the previous one's copies — is the package's.
 */
export function collectDocsIntoSite(
  population: ArtefactPopulation = workspacePopulation(),
): DocsCollection {
  return collectDocsIntoSiteFrom(docsRegistry(population));
}

/**
 * One rendered artefact, and how `overlay:check` reads the entries in it.
 *
 * `entryKind` exists because the two documentation artefacts name **doc ids and
 * relative page links** rather than import specifiers, and the containment
 * verdict has to be re-derived for them (`contracts/docs-registry.md` R2.3). It
 * is carried on the artefact rather than inferred from its extension so that the
 * generator that knows the answer is the one that states it — an inference off
 * `.js` would have classified the sidebar fragment as a source file, whose
 * import specifiers are none.
 */
export interface RenderedArtefact {
  readonly outputPath: string;
  readonly content: string;
  /**
   * Defaults to `'specifier'` — every artefact that came before feature 100.
   *
   * `'none'` is an artefact that names no entry **by construction**: the
   * published baseline list names migration *classes*, which are not files and
   * have no containment question. It is declared rather than omitted, because
   * `overlay:check`'s per-artefact floor otherwise reads an empty population as
   * a walk that came back short (D-155.6).
   *
   * `'css-specifier'` is the eighth artefact (feature 110, T124): a stylesheet
   * naming its entries with CSS's own `@import`. Same containment question,
   * different grammar.
   */
  readonly entryKind?: 'specifier' | 'doc-id' | 'none' | 'css-specifier';
  /** The root a bare `doc-id` entry resolves against. Absent for a specifier. */
  readonly entryRoot?: string;
  /**
   * Copy target -> the module-owned source it is copied from (feature 100
   * Phase 2).
   *
   * `overlay:check` asks *whose file is this*, and for a module-owned page the
   * answer is the module's package — not the site's tree, where the copy is not
   * committed and on a fresh checkout is not there at all.
   */
  readonly entrySources?: ReadonlyMap<string, string>;
}

/** Every committed artefact, rendered from one read of the tree. */
export async function renderAll(): Promise<
  ReadonlyArray<RenderedArtefact & { label: string }>
> {
  const population = workspacePopulation();
  const sources = readSourceTree(population.packages);
  const composer = await renderComposer();
  return [
    { label: 'composition.generated', ...composer },
    { label: 'manifest-index', ...renderManifestIndex(population.packages) },
    { label: 'entities-registry', ...renderEntitiesRegistry(sources) },
    { label: 'migrations-registry', ...renderMigrationsRegistry(sources) },
    // The published baseline list names migration **classes**, not files, so it
    // has no containment population — it is the `kind: 'none'` case D-155.6
    // added for the divergence report's markdown sibling. That the list and the
    // registry agree is R1.7, and it is asserted where it can be: over both
    // committed artefacts, in test/unit/db/instance-migration-order.test.ts.
    { label: 'baseline-migrations', ...renderBaselineList(sources), entryKind: 'none' as const },
    // `specs/178-extensible-columns/` FR-071 — the first-party R2 writes the
    // runtime foreign-schema guard lets through. It names migration classes and
    // tables, not files, so it has no containment population either.
    {
      label: 'foreign-write-exemptions',
      ...(await renderForeignWriteExemptions()),
      entryKind: 'none' as const,
    },
    // `specs/189-command-middleware/` — the release's first-party module
    // packages, which the package loader stamps `core`. Package and module
    // names, not files, so no containment population either.
    { label: 'first-party-modules', ...renderFirstPartyModules(), entryKind: 'none' as const },
    { label: 'admin-registry', ...renderAdminRegistry(population) },
    { label: 'admin-tailwind', ...renderTailwindRegistry(population), entryKind: 'css-specifier' as const },
    ...renderDeploymentAdminRegistries(population),
    { label: 'entity-index', ...renderEntityIndex(population) },
    { label: 'docs-sidebar', ...renderDocsSidebar(population) },
    { label: 'module-map', ...renderModuleMap(population) },
    ...(await renderModuleReferences(population)),
  ];
}

/** What `--check` says of a tree, one entry per artefact that is not as a run would leave it. */
export function staleArtefactReports(
  rendered: ReadonlyArray<Pick<RenderedArtefact, 'outputPath' | 'content'>>,
  orphans: readonly string[],
): readonly string[] {
  const remedy = '  Regenerate and commit: pnpm --filter backend run composer:generate\n';
  const reports: string[] = [];
  for (const { outputPath, content } of rendered) {
    const onDisk = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : null;
    if (onDisk === content) continue;
    reports.push(`[composer] ${onDisk === null ? 'missing' : 'STALE'}: ${outputPath}\n${remedy}`);
  }
  for (const orphan of orphans) {
    reports.push(
      `[composer] ORPHAN: ${orphan}\n  It is the admin registry of a deployment that is no longer on disk.\n${remedy}`,
    );
  }
  return reports;
}

async function main(): Promise<void> {
  const rendered = await renderAll();
  const orphans = orphanedDeploymentAdminRegistries();

  // `--check` never writes: it is the CI form, and a CI job that repairs the
  // tree it is checking reports green on a commit nobody can reproduce.
  if (process.argv.includes('--check')) {
    const reports = staleArtefactReports(rendered, orphans);
    for (const report of reports) process.stderr.write(report);
    if (reports.length > 0) process.exit(1);
    process.stdout.write('[composer] committed artefacts are up to date ✓\n');
    return;
  }

  // Before the writes: where names differ only in case, an orphan and its successor are
  // one file, and removing it afterwards would take the new one away.
  for (const orphan of orphans) {
    rmSync(orphan);
    process.stdout.write(`[composer] removed ${orphan} (its deployment is no longer on disk)\n`);
  }

  for (const { outputPath, content } of rendered) {
    // The reference category is created by this run: it holds nothing but
    // generated pages, so a fresh checkout that has never generated has no
    // directory for the first page to land in.
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, content, 'utf8');
    process.stdout.write(`[composer] wrote ${outputPath}\n`);
  }

  // The module-owned pages, into the site's tree (feature 100 Phase 2, FR-016).
  // After the artefacts, because the sidebar names doc ids and Docusaurus
  // refuses one that names no page: a run that wrote the navigation and then
  // failed to place the pages has produced a site that cannot build, and this
  // ordering makes the failure land before the navigation is on disk rather
  // than after.
  const collected = collectDocsIntoSite();
  process.stdout.write(
    `[composer] collected ${collected.copied.length} module page(s) into ` +
      `${collected.modulesRoot}` +
      (collected.removed.length === 0 ? '' : `, removed ${collected.removed.length} stale copy/copies`) +
      '\n',
  );
}

// Only write when executed directly (not when imported by the determinism check).
//
// `--docs-only` is the documentation site's own entry point: it places the
// module-owned pages and touches no committed artefact. The site's `build` and
// `dev` scripts run it, because the copies are not committed and a site that
// collected nothing would build a navigation whose every entry names a page
// that is not there. It is deliberately *not* the full generator: a docs build
// that rewrote `composition.generated.ts` would repair the tree it is meant to
// be measured against, which is the reason `--check` never writes either.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--docs-only')) {
    const collected = collectDocsIntoSite();
    process.stdout.write(
      `[composer] collected ${collected.copied.length} module page(s) into ` +
        `${collected.modulesRoot}` +
        (collected.removed.length === 0
          ? ''
          : `, removed ${collected.removed.length} stale copy/copies`) +
        '\n',
    );
  } else {
    await main();
  }
}
