import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LEDGER_SHARD_FIXTURE_PREFIX } from '../../helpers/temp-fixture-dirs.js';
import {
  adminHostFilesWalked,
  adminRegistryLayersWalked,
  adminSurfacesOf,
  analyzeSource,
  CANONICAL_SHARD_ENTRY_TYPE,
  checkModuleBoundary,
  collectAdminHostFiles,
  collectModuleFiles,
  declaredEntryType,
  findCrossModuleSql,
  findMigrationSql,
  generatedExemptionIssues,
  isPermanent,
  keyOf,
  ledgerDirectory,
  migrationKeyOf,
  loadLedgerShards,
  modulePackageDirectories,
  permanentEntryIssue,
  reasonOf,
  recordedSites,
  scanModuleBoundaryTree,
  shardShapeIssue,
  vacuousReason,
  type AdminBoundarySurfaces,
  type LedgerEntry,
  type LedgerShard,
  type MigrationLedgers,
  type MigrationSqlFinding,
} from '../../../scripts/check-module-boundary.js';
import {
  dependencyClosures,
  loadManifestDependencies,
} from '../../../scripts/lib/manifest-dependencies.js';
import { ADMIN_HOST_OWNER } from '../../../scripts/lib/admin-surfaces.js';
import { resolveModuleLayout } from '../../../scripts/lib/module-roots.js';
import {
  runtimeExportsOfEmittedModule,
  type SourceReader,
} from '../../../scripts/lib/emitted-exports.js';
import {
  modulePackageSurfaces,
  UnreadableSubpathError,
  type ModulePackageSurfaces,
} from '../../../scripts/lib/module-package-subpaths.js';

/**
 * The module-boundary rule's own test (feature 075, FR-001…FR-005, FR-020…FR-028).
 *
 * `check-module-boundary` is the ratchet under a 674-site sweep, so what it must
 * prove is not that it agrees with today's tree — it agrees with today's tree by
 * construction, because today's tree is fully ledgered — but that it goes **red**
 * on each specifier shape, on both nesting depths, and on each of the five ways
 * a ledger can lie.
 *
 * Sources are synthetic and keyed by their path under `src/`, because that path
 * is what decides the owning module, the target module and whether the file is
 * scanned at all. The tests that read the real tree derive their root from
 * `import.meta.url`: an absolute path baked into a test passes on the machine it
 * was written on and fails in CI.
 */

const ORDER_SERVICE = 'modules/orders/services/order-service.ts';
const PRODUCT = 'catalog/entities/product.entity';

function tree(source: string, file: string = ORDER_SERVICE): Map<string, string> {
  return new Map([
    ['modules/orders/backend.ts', 'export function registerModule(ctx) {}'],
    ['modules/catalog/backend.ts', 'export function registerModule(ctx) {}'],
    [file, source],
  ]);
}

function shard(moduleId: string, entries: Record<string, LedgerEntry>): LedgerShard {
  return { moduleId, entries };
}

describe('analyzeSource — the specifier shapes it has to see', () => {
  it('sees a value import of another module', () => {
    const found = analyzeSource(
      "import { Product } from '../../catalog/entities/product.entity.js';",
      ORDER_SERVICE,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      moduleId: 'orders',
      target: 'catalog',
      targetPath: 'entities/product.entity',
      kind: 'value-import',
      surface: 'entity',
      overlay: false,
      line: 1,
    });
  });

  it('sees a type-only import — FR-003, on the same terms as a value import', () => {
    const found = analyzeSource(
      "import type { CartService } from '../../carts/services/cart-service.js';",
      ORDER_SERVICE,
    );
    expect(found.map((f) => f.kind)).toEqual(['type-only-import']);
    expect(found[0]?.surface).toBe('service');
  });

  it('reads `import { type A, B }` as its own kind, not as a type-only import', () => {
    // A classifier that reads the first specifier and stops calls this
    // type-only; one that requires every specifier to be typed calls it a value
    // import. Both are violations, and the kind records which reading was taken.
    const found = analyzeSource(
      "import { type ProductId, Product } from '../../catalog/entities/product.entity.js';",
      ORDER_SERVICE,
    );
    expect(found.map((f) => f.kind)).toEqual(['mixed-type-specifier']);
  });

  it('sees a re-export', () => {
    const found = analyzeSource(
      "export { Product } from '../../catalog/entities/product.entity.js';",
      ORDER_SERVICE,
    );
    expect(found.map((f) => f.kind)).toEqual(['re-export']);
  });

  it('sees a bare side-effect import', () => {
    const found = analyzeSource("import '../../catalog/register.js';", ORDER_SERVICE);
    expect(found.map((f) => f.kind)).toEqual(['side-effect-import']);
  });

  it('sees a dynamic import inside a method body', () => {
    // Two of the tree's 674 are exactly this: invisible to a reviewer scanning
    // the import block, and to a bundler.
    const found = analyzeSource(
      'async reserve() { const m = await import("../../inventory/services/reservation.js"); }',
      ORDER_SERVICE,
    );
    expect(found.map((f) => f.kind)).toEqual(['dynamic-import']);
    expect(found[0]?.target).toBe('inventory');
  });

  it('sees a require call', () => {
    const found = analyzeSource(
      "const { Product } = require('../../catalog/entities/product.entity.js');",
      ORDER_SERVICE,
    );
    expect(found.map((f) => f.kind)).toEqual(['require-call']);
  });

  it('sees an inline `import("…").Type` annotation', () => {
    const found = analyzeSource(
      "let p: import('../../catalog/entities/product.entity.js').Product;",
      ORDER_SERVICE,
    );
    expect(found.map((f) => f.kind)).toEqual(['import-type-node']);
  });

  it('does not read a specifier out of a comment or a string literal', () => {
    const found = analyzeSource(
      [
        "// import { Product } from '../../catalog/entities/product.entity.js';",
        "const path = '../../catalog/entities/product.entity.js';",
      ].join('\n'),
      ORDER_SERVICE,
    );
    expect(found).toEqual([]);
  });
});

describe('analyzeSource — resolution, at both nesting depths', () => {
  // The documented 2.2× undercount came from a prefix match that saw one
  // nesting depth. The specifier is normalised against the importing file's
  // directory before the target module is decided, so both depths land on the
  // same target and produce the same ledger key.
  it('resolves a sibling-depth specifier from a module root file', () => {
    const found = analyzeSource(
      "import { Product } from '../catalog/entities/product.entity.js';",
      'modules/blog/plugin.ts',
    );
    expect(found.map((f) => f.target)).toEqual(['catalog']);
  });

  it('resolves a nested-depth specifier from a service file', () => {
    const found = analyzeSource(
      "import { Product } from '../../catalog/entities/product.entity.js';",
      'modules/blog/services/blog-service.ts',
    );
    expect(found.map((f) => f.target)).toEqual(['catalog']);
  });

  it('gives both depths the same target path, so one key describes one edge', () => {
    const sibling = analyzeSource(
      "import { Product } from '../catalog/entities/product.entity.js';",
      'modules/blog/plugin.ts',
    );
    const nested = analyzeSource(
      "import { Product } from '../../catalog/entities/product.entity.js';",
      'modules/blog/services/blog-service.ts',
    );
    expect(sibling[0]?.targetPath).toBe(nested[0]?.targetPath);
    expect(sibling[0]?.targetPath).toBe('entities/product.entity');
  });

  it('applies the rule to overlay modules too — they are lifecycle participants', () => {
    const found = analyzeSource(
      "import { Loyalty } from '../../loyalty/services/loyalty-service.js';",
      'apps/example/modules/rewards/services/rewards-service.ts',
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ moduleId: 'rewards', target: 'loyalty', overlay: true });
  });

  it('lets an overlay module reach the core module of the same name — different directories', () => {
    // The identity of a module here is its directory, not its name: an overlay
    // `catalog` reaching core `catalog` is a cross-tree edge, and a rule keyed
    // on the bare id would call it internal.
    const found = analyzeSource(
      "import { Product } from '../../../../../modules/catalog/entities/product.entity.js';",
      'apps/example/modules/catalog/services/x.ts',
    );
    expect(found.map((f) => f.target)).toEqual(['catalog']);
  });
});

/**
 * The module packages this repository would have to know about for a bare
 * specifier to reach a module — npm name to manifest id, which is the direction
 * D-142 makes meaningful: the npm name is npm's namespace and the manifest id is
 * identity of record, so nothing here may be derived from the name's spelling.
 *
 * `@endora-commerce/mod-blog-extra` is in the fixture for the reason both
 * nesting depths are: the documented 2.2× undercount came from a prefix match,
 * and `startsWith` over a package name repeats it one namespace up.
 */
const MODULE_PACKAGES: ReadonlyMap<string, string> = new Map([
  ['@endora-commerce/mod-blog', 'blog'],
  ['@endora-commerce/mod-blog-extra', 'loyalty'],
  ['@vendor/quotes', 'quote_requests'],
]);

describe('analyzeSource — a module package is still a module (feature 080)', () => {
  // !910 moved `blog` out of `backend/src/modules` and this check's header still
  // said "there is no `@endora-commerce/mod-*` package yet, so a bare specifier
  // cannot reach a module". Measured on that tree: `organizations` importing the
  // `BlogPost` entity as `@endora-commerce/mod-blog/backend` left
  // `reaches=25 violations=0`, byte-identical to the run without it. A ledgered
  // edge rewritten into a package specifier does not become legal — it becomes
  // invisible, and the two-way ledger then reports the entry that described it
  // as stale, which asks the author to delete the record of a debt nobody paid.
  it('sees a module package specifier as a reach into the module it declares', () => {
    const found = analyzeSource(
      "import { BlogPost } from '@endora-commerce/mod-blog/backend';",
      'modules/organizations/routes.sales-reps.ts',
      MODULE_PACKAGES,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      moduleId: 'organizations',
      target: 'blog',
      targetPath: 'backend',
      kind: 'value-import',
      overlay: false,
    });
  });

  it('keys the target by the declared module id, not by the npm name', () => {
    // D-142: the manifest id is identity of record. A ledger key spelled with
    // the npm name would not be the key the same edge had as a relative import,
    // so the shard entry would not survive the move it is meant to outlive.
    const found = analyzeSource(
      "import { QuoteRequest } from '@vendor/quotes/backend';",
      'modules/organizations/routes.sales-reps.ts',
      MODULE_PACKAGES,
    );
    expect(found.map((f) => f.target)).toEqual(['quote_requests']);
  });

  it('gives the package root specifier the same empty target path a directory reach gets', () => {
    const found = analyzeSource(
      "import manifest from '@endora-commerce/mod-blog';",
      'modules/orders/services/order-service.ts',
      MODULE_PACKAGES,
    );
    expect(found.map((f) => f.targetPath)).toEqual(['']);
  });

  it('reads every specifier shape, not only the static import', () => {
    const found = analyzeSource(
      'async load() { await import("@endora-commerce/mod-blog/backend"); }',
      'modules/orders/services/order-service.ts',
      MODULE_PACKAGES,
    );
    expect(found.map((f) => f.kind)).toEqual(['dynamic-import']);
  });

  it('does not flag a packaged module importing itself by its own npm name', () => {
    // A package's own sources are keyed repo-relative and attributed by the
    // `modules/<id>/` segment (D-141), so this is the self-import case the
    // directory comparison already answers for the application tree.
    expect(
      analyzeSource(
        "import { BlogPost } from '@endora-commerce/mod-blog/backend';",
        'packages/modules/blog/src/backend/routes.admin.ts',
        MODULE_PACKAGES,
      ),
    ).toEqual([]);
  });

  it('does not match a package whose name merely prefixes another package name', () => {
    const found = analyzeSource(
      "import { Reward } from '@endora-commerce/mod-blog-extra/backend';",
      'modules/orders/services/order-service.ts',
      MODULE_PACKAGES,
    );
    // `loyalty`, the module `-extra` actually declares — never `blog`, which a
    // `startsWith` over the shorter name would answer.
    expect(found.map((f) => f.target)).toEqual(['loyalty']);
  });

  it('ignores a module package specifier when no package declares that module', () => {
    // The default is today's tree with no module package installed, and it must
    // stay the behaviour that shipped: the map is the only authority.
    expect(
      analyzeSource(
        "import { BlogPost } from '@endora-commerce/mod-blog/backend';",
        'modules/orders/services/order-service.ts',
      ),
    ).toEqual([]);
  });
});

/**
 * D-171 — contract surface is not a reach.
 *
 * T050 (!928) gave a module package a type-only `./ports` subpath so that an
 * `EntityManager`-taking port interface has a home, and this check went on
 * counting a reach into it exactly as it counts one into `./backend`. So
 * publishing the interface gave it a supported name and did **not** retire the
 * consumer's ledger entry, which is what D-169 says the conversion removes.
 *
 * The rule is one sentence — *a subpath is contract surface iff the module it
 * resolves to exports no runtime binding* — and every fixture below enters as a
 * **real `package.json` and a real emitted module** (issue #130). A proof that
 * handed the analysis a ready-made verdict would prove the `continue` and leave
 * the two parts that decide it — the `exports` resolution and the emitted-module
 * read — unexercised, and those are the whole of the mechanism.
 */
const PACKAGE_DIR = '/w/packages/modules/quotes';

/** A reader over an in-memory file map, so a fixture enters at the top. */
function mapReader(files: Readonly<Record<string, string>>): SourceReader {
  return {
    exists: (path) => Object.prototype.hasOwnProperty.call(files, path),
    read: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`[d171-fixture] no such file: ${path}`);
      return text;
    },
  };
}

/**
 * The real module-package manifest shape, in a fixture.
 *
 * The subpath set is the one `packages/modules/quote_requests/package.json`
 * ships — root, `./backend`, `./migrations`, `./package.json` — plus the
 * `./ports` T050 added and two shapes that have to fail differently:
 * `./unbuilt`, whose target does not exist, and `./types-only`, which declares a
 * `types` condition and no runtime one.
 */
const PACKAGE_MANIFEST = JSON.stringify({
  name: '@vendor/quotes',
  private: true,
  type: 'module',
  endora: { type: 'module', id: 'quote_requests' },
  exports: {
    '.': { types: './dist/manifest.d.ts', default: './dist/manifest.js' },
    './backend': { types: './dist/backend/index.d.ts', default: './dist/backend/index.js' },
    './migrations': {
      types: './dist/migrations/index.d.ts',
      default: './dist/migrations/index.js',
    },
    './ports': { types: './dist/ports/index.d.ts', default: './dist/ports/index.js' },
    './unbuilt': { types: './dist/unbuilt/index.d.ts', default: './dist/unbuilt/index.js' },
    './types-only': { types: './dist/types-only/index.d.ts' },
    './i18n/*': './i18n/*',
    './package.json': './package.json',
  },
});

/** What `tsc` emits for a module that declares nothing but types. */
const TYPE_ONLY_EMIT = 'export {};\n';

function packageFiles(portsEmit: string = TYPE_ONLY_EMIT): Record<string, string> {
  return {
    [`${PACKAGE_DIR}/package.json`]: PACKAGE_MANIFEST,
    // What the real barrels compile to: the root exports the manifest,
    // `./backend` its composition entry point and its entities array, and
    // `./migrations` the array plus every migration class by name.
    [`${PACKAGE_DIR}/dist/manifest.js`]: 'export const manifest = { id: "quote_requests" };\n',
    [`${PACKAGE_DIR}/dist/backend/index.js`]:
      'export function registerModule(ctx) {}\nexport const entities = [];\n',
    [`${PACKAGE_DIR}/dist/migrations/index.js`]:
      'export const migrations = [];\nexport { Migration20260810T101010QuoteRequestsInit } from "./20260810T101010_quote_requests_init.js";\n',
    [`${PACKAGE_DIR}/dist/ports/index.js`]: portsEmit,
  };
}

function surfacesOver(files: Readonly<Record<string, string>>): ModulePackageSurfaces {
  return modulePackageSurfaces(new Map([['@vendor/quotes', PACKAGE_DIR]]), mapReader(files));
}

/** One consumer file, judged with a real surfaces reader over the fixture package. */
function reaches(
  specifier: string,
  files: Readonly<Record<string, string>> = packageFiles(),
): ReturnType<typeof analyzeSource> {
  return analyzeSource(
    `import type { X } from '${specifier}';`,
    ORDER_SERVICE,
    MODULE_PACKAGES,
    surfacesOver(files),
  );
}

describe('analyzeSource — contract surface is not a reach (D-171)', () => {
  it('does not count a reach into a subpath whose emitted module exports nothing', () => {
    // The whole point: `./ports` emits `export {};`, so the specifier names a
    // key the owner declared rather than a file in the owner's private tree.
    expect(reaches('@vendor/quotes/ports')).toEqual([]);
  });

  it('counts it again the moment a runtime binding appears on that subpath', () => {
    // Fails closed, and in the same run T050's guard goes red — the fixture is
    // the emitted text, so the exemption evaporates because the measurement
    // changed and not because anything was edited here.
    const withAConst = packageFiles("export const QUOTE_PORT_NAME = 'quoteApplyPort';\n");
    const found = reaches('@vendor/quotes/ports', withAConst);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ target: 'quote_requests', targetPath: 'ports' });
    // The discrimination, in one assertion: the same specifier, the same
    // consumer, one byte of emitted JavaScript apart.
    expect(reaches('@vendor/quotes/ports', packageFiles())).toEqual([]);
  });

  it('still counts `./backend`, `./migrations` and the package root', () => {
    for (const [specifier, targetPath] of [
      ['@vendor/quotes/backend', 'backend'],
      ['@vendor/quotes/migrations', 'migrations'],
      ['@vendor/quotes', ''],
    ] as const) {
      expect(
        reaches(specifier).map((f) => f.targetPath),
        specifier,
      ).toEqual([targetPath]);
    }
  });

  it('counts a subpath the package does not declare', () => {
    // Fail-closed in the other direction: an exemption is granted by a
    // measurement of a declared subpath, never by the absence of one.
    expect(reaches('@vendor/quotes/services/quote-service.js')).toHaveLength(1);
  });

  it('counts a wildcard subpath, which names no single emitted module', () => {
    expect(reaches('@vendor/quotes/i18n/en.json')).toHaveLength(1);
  });

  it('counts `./package.json`, rather than reading JSON as a module that exports nothing', () => {
    // A declared subpath whose target is not JavaScript. Parsed as a module it
    // holds no export, which would make it contract surface by a wrong reading.
    expect(reaches('@vendor/quotes/package.json')).toHaveLength(1);
  });

  it('refuses a declared subpath whose emitted module is not there', () => {
    // Issue #113's shape: a file the check cannot read must never become an
    // exemption. `./unbuilt` is declared and its target does not exist, which is
    // what an unbuilt `dist` looks like from here.
    expect(() => reaches('@vendor/quotes/unbuilt')).toThrow(UnreadableSubpathError);
    expect(() => reaches('@vendor/quotes/unbuilt')).toThrow(/does not exist/);
  });

  it('refuses a subpath that declares `types` and no runtime condition', () => {
    // The broken shape D-169's own test names: it type-checks and then answers
    // `ERR_PACKAGE_PATH_NOT_EXPORTED` to every consumer whose toolchain emits
    // the import. There is no emitted module to measure, so it is not a subpath
    // that publishes nothing.
    expect(() => reaches('@vendor/quotes/types-only')).toThrow(UnreadableSubpathError);
    expect(() => reaches('@vendor/quotes/types-only')).toThrow(/no runtime condition/);
  });

  it('refuses a package directory holding no readable manifest', () => {
    const files = packageFiles();
    delete files[`${PACKAGE_DIR}/package.json`];
    expect(() => reaches('@vendor/quotes/ports', files)).toThrow(UnreadableSubpathError);
  });

  it('still counts a relative reach into another module — there is no subpath to exempt', () => {
    // "Retire by reclassification" is structurally unavailable:
    // `resolveModulePackage` answers `null` for any specifier starting with `.`,
    // so an unconverted reach has nothing for the exemption to apply to.
    // Reaching the exempt state takes three separable edits, each in the diff:
    // package the owner, publish the interface, rewrite the specifier.
    const found = analyzeSource(
      "import type { CreditLimitPort } from '../../credit_limits/services/credit-limit-port.js';",
      ORDER_SERVICE,
      MODULE_PACKAGES,
      surfacesOver(packageFiles()),
    );
    expect(found.map((f) => f.target)).toEqual(['credit_limits']);
  });

  it('still counts a relative `services/ports/` file — `surfaceOf` is not the exemption', () => {
    // `surfaceOf` answers `'port'` for any path holding a `ports` segment, a
    // private file included. It is right for choosing a remedy sentence and
    // wrong as a boundary decision, so the exemption must not run through it.
    const found = analyzeSource(
      "import type { Thing } from '../../catalog/services/ports/catalog-port.js';",
      ORDER_SERVICE,
      MODULE_PACKAGES,
      surfacesOver(packageFiles()),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ target: 'catalog', surface: 'port' });
  });

  it('is the same fact T050 guard measures, off the same emitted module', () => {
    // Not two derivations of one population: the check and the guard both read
    // `runtimeExportsOfEmittedModule`, so a subpath that has stopped being
    // type-only is a reach here and a `runtime-export` finding there, from one
    // measurement of one file.
    const emitted = `${PACKAGE_DIR}/dist/ports/index.js`;
    const withAConst = packageFiles("export const QUOTE_PORT_NAME = 'quoteApplyPort';\n");
    expect(runtimeExportsOfEmittedModule(emitted, mapReader(packageFiles()))).toEqual([]);
    expect(runtimeExportsOfEmittedModule(emitted, mapReader(withAConst))).toEqual([
      'QUOTE_PORT_NAME',
    ]);
  });
});

/**
 * The real packages, classified by the same reader the CLI builds.
 *
 * The fixtures above are what can go red; this is what says the shapes they
 * model are the shapes this repository ships.
 *
 * **This assertion used to read `expect(exempt).toEqual([])`**, and its comment
 * said why: when D-171 landed no module package published a `./ports`, so
 * nothing on the tree was exempt and a run that started exempting something was
 * a run whose summary line had moved. That premise expired with the first
 * package to publish one (`@endora-commerce/mod-credit-limits`, feature 080
 * T040b). What replaces it is not a bigger expected set — that would be a
 * derived fact written down (D-100), one line per package forever. It is the
 * two things an empty-set assertion was buying and can no longer buy:
 *
 *  * the population is real and **both verdicts occur on it**, so neither
 *    branch of the classifier is being asserted over nothing; and
 *  * the one package this repository knows publishes a port interface that
 *    cannot live in `packages/contracts` lands on the exempt side, while its
 *    `./backend` and `./migrations` — which export `registerModule`,
 *    `entities` and `migrations` — do not.
 *
 * The *predicate* itself is asserted next door, over a fixture whose emitted
 * module the test writes: `is the same fact T050 guard measures`. That is where
 * a `const` on a `./ports` has to flip the answer, because here it could only
 * be compared against the same reader that produced it.
 */
describe('D-171 over the module packages this checkout really has', () => {
  it('exempts a declared subpath exactly when its emitted module exports no runtime binding', async () => {
    const layout = await resolveModuleLayout();
    const directories = modulePackageDirectories(layout);
    expect(directories.size).toBeGreaterThan(0);
    const surfaces = modulePackageSurfaces(directories);

    const exempt: string[] = [];
    const counted: string[] = [];
    for (const [name, directory] of directories) {
      const manifest: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      const entries = (manifest as { exports?: Record<string, unknown> }).exports ?? {};
      const subpaths = Object.keys(entries).map((key) => (key === '.' ? '' : key.slice(2)));
      expect(subpaths.length, name).toBeGreaterThan(0);
      for (const subpath of subpaths) {
        // A throw is the refusal, and it must not happen over a built tree.
        const surface = surfaces.surfaceOfSubpath(name, subpath);
        (surface.kind === 'contract' ? exempt : counted).push(`${name}/${subpath}`);
      }
    }

    // The population is not empty, and the exemption is not vacuous.
    expect(counted.length).toBeGreaterThan(0);
    expect(exempt.length, 'no subpath on this tree is exempt — the reconciliation below asserts nothing').toBeGreaterThan(0);

    // Named rather than enumerated: this package is the reason the subpath
    // exists, so it is the one case whose verdict is a statement about the
    // design and not about how many packages happen to ship today.
    expect(exempt).toContain('@endora-commerce/mod-credit-limits/ports');
    expect(counted).toContain('@endora-commerce/mod-credit-limits/backend');
    expect(counted).toContain('@endora-commerce/mod-credit-limits/migrations');
  });
});

describe('analyzeSource — what it must not flag', () => {
  it('ignores a specifier resolving inside the importing module', () => {
    expect(
      analyzeSource("import { Order } from '../entities/order.entity.js';", ORDER_SERVICE),
    ).toEqual([]);
  });

  it('ignores the platform roots and the shared infrastructure', () => {
    for (const root of ['kernel', 'http', 'events', 'tenancy', 'commands', 'db', 'overlay']) {
      expect(
        analyzeSource(`import { X } from '../../../${root}/index.js';`, ORDER_SERVICE),
        root,
      ).toEqual([]);
    }
  });

  it('ignores a bare specifier no module package declares — including a sibling workspace package', () => {
    // `@endora-commerce/contracts` and `@endora-commerce/platform` share a
    // namespace with every module package and are not modules, so the
    // discrimination cannot be the scope: it is the `endora` block, read from
    // each member's own manifest.
    const source = [
      "import { z } from 'zod';",
      "import { orderSchema } from '@endora-commerce/contracts';",
      "import { HttpError } from '@endora-commerce/platform/http';",
      "import { EntityManager } from '@mikro-orm/postgresql';",
    ].join('\n');
    expect(analyzeSource(source, ORDER_SERVICE, MODULE_PACKAGES)).toEqual([]);
  });

  it('ignores a file that belongs to no module', () => {
    expect(
      analyzeSource(
        "import { Product } from './modules/catalog/entities/product.entity.js';",
        'composition.ts',
      ),
    ).toEqual([]);
  });

  it('ignores a generated file a named generator owns', () => {
    // Not a `.generated.` filename match: a file is exempt because a generator
    // owns it, and `GENERATED_MODULE_FILES` says which.
    expect(
      analyzeSource(
        "import { manifest } from '../catalog/manifest.js';",
        'manifest-index.generated.ts',
      ),
    ).toEqual([]);
  });
});


/**
 * The admin host population (feature 091, P1).
 *
 * Every fixture below enters at the top of the analysis — source text and a
 * path, or a source map and shards — and never a resolved owner the check
 * normally computes (issue #130). The layout is a literal because the
 * derivation that produces it is `lib/admin-surfaces.ts`' and has its own test;
 * what is proven here is what this check does with the answer.
 */
const ADMIN_LAYOUT: AdminBoundarySurfaces = {
  sourceRoot: 'admin/src',
  // The admin project's root and the shell package's, which is what the
  // layout answers after feature 110's T120 moved `App.tsx` and every host
  // screen out of the alias member. Both are walked and both attribute to
  // `ADMIN_HOST_OWNER`; a tree that has not moved answers `['admin/src']`
  // and every assertion below reads the same.
  hostRoots: ['admin/src', 'packages/admin-shell/src'],
  moduleRoot: 'admin/src/modules',
  aliasPrefix: '@/',
  // `warehouses` is `inventory`'s under another name, which is the derivation
  // this check must not second-guess; `_shared` is claimed by no nav entry and
  // is therefore absent, which is what makes it host-owned.
  moduleOfDirectory: new Map([
    ['settings', 'settings'],
    ['inventory', 'inventory'],
    ['warehouses', 'inventory'],
  ]),
  registryFiles: new Set(['admin/src/App.tsx', 'admin/src/components/AppShell.tsx']),
  generatedRegistryFile: 'admin/src/modules.generated.ts',
};

const IDLE_LOGOUT = 'admin/src/components/IdleLogout.tsx';
const SETTINGS_CLIENT_IMPORT =
  "import { settingsClient } from '@/modules/settings/api/settings-client';";
const IDLE_LOGOUT_KEY = `${IDLE_LOGOUT}:settings/api/settings-client`;

function hostTree(files: Record<string, string>): Map<string, string> {
  return new Map([
    ['modules/orders/backend.ts', 'export function registerModule(ctx) {}'],
    ['admin/src/modules/settings/api/settings-client.ts', 'export const settingsClient = {};'],
    ...Object.entries(files),
  ]);
}

function hostCheck(
  files: Record<string, string>,
  shards: readonly LedgerShard[] = [],
): ReturnType<typeof checkModuleBoundary> {
  return checkModuleBoundary(
    { sources: hostTree(files), adminSurfaces: ADMIN_LAYOUT },
    shards,
  );
}

describe('analyzeSource — the admin application is a consumer too (feature 091, P1)', () => {
  it('sees a host file reaching a module, and attributes it to `host`', () => {
    // The red proof for the first finding kind. `IdleLogout.tsx` is the reach
    // `research.md` §6.6 found by looking: no module owns the file, so before
    // P1 it was judged by nobody and was in no ledger at all.
    const found = analyzeSource(
      SETTINGS_CLIENT_IMPORT,
      IDLE_LOGOUT,
      undefined,
      undefined,
      undefined,
      ADMIN_LAYOUT,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      moduleId: 'host',
      target: 'settings',
      targetPath: 'api/settings-client',
      kind: 'value-import',
    });
    expect(keyOf(found[0]!)).toBe(IDLE_LOGOUT_KEY);
  });

  it('sees a type-only host reach, on the same terms as a value one (FR-003)', () => {
    // Four of the nine seeded files reach `organizations` for a type alone. A
    // type edge is a real edge in a `package.json`, and ESLint's
    // `prefer: 'type-imports'` would otherwise launder value imports into it.
    const found = analyzeSource(
      "import type { Filter } from '@/modules/settings/api/settings-client';",
      IDLE_LOGOUT,
      undefined,
      undefined,
      undefined,
      ADMIN_LAYOUT,
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.kind).toBe('type-only-import');
  });

  it('sees a host reach written as a bare module-package specifier', () => {
    // The laundering this whole population exists to refuse, in its final form:
    // once `settings` is a package the host would name it by npm name, and the
    // reach has to survive the rewrite as a finding rather than vanish from the
    // walk.
    const found = analyzeSource(
      "import { settingsClient } from '@endora-commerce/mod-settings/admin';",
      IDLE_LOGOUT,
      new Map([['@endora-commerce/mod-settings', 'settings']]),
      undefined,
      undefined,
      ADMIN_LAYOUT,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ moduleId: 'host', target: 'settings', targetPath: 'admin' });
  });

  it('does not attribute the host at the target position — a module reaching host code is not this rule', () => {
    // The direction is the whole design. Asked at both ends this would turn
    // every module→host reach in `admin/src/modules` into a finding — roughly
    // 1700 of them, into published kit surface, which is
    // `check:admin-surface`'s population.
    expect(
      analyzeSource(
        "import { Button } from '@/components/ui/button';",
        'admin/src/modules/settings/SettingsPage.tsx',
        undefined,
        undefined,
        undefined,
        ADMIN_LAYOUT,
      ),
    ).toEqual([]);
  });

  it('leaves `_shared` alone in both directions', () => {
    // Deliberate, and the reason is the ledger shard's: where `_shared` goes is
    // an open owner decision, and attributing it to a module to make the walk
    // produce findings would put a false owner into an artefact three checks
    // read. Neither direction is a finding until that question is answered.
    expect(
      analyzeSource(
        "import { cmsClient } from '@/modules/cms/api/cms-client';",
        'admin/src/modules/_shared/email-builder/EmailBuilder.tsx',
        undefined,
        undefined,
        undefined,
        ADMIN_LAYOUT,
      ),
      'a reach out of `_shared`',
    ).toEqual([]);
    expect(
      analyzeSource(
        "import { EmailBuilder } from '@/modules/_shared/email-builder/EmailBuilder';",
        'admin/src/modules/settings/SettingsPage.tsx',
        undefined,
        undefined,
        undefined,
        ADMIN_LAYOUT,
      ),
      'a reach into `_shared`',
    ).toEqual([]);
  });

  it('ignores the two hand-written registries and the generated one', () => {
    // All three are named by the layout, never spelled in the check. `App.tsx`
    // imports one component per module screen, so ledgering it would record
    // this feature's own subject as its debt.
    for (const file of [
      'admin/src/App.tsx',
      'admin/src/components/AppShell.tsx',
      'admin/src/modules.generated.ts',
    ]) {
      expect(
        analyzeSource(
          SETTINGS_CLIENT_IMPORT,
          file,
          undefined,
          undefined,
          undefined,
          ADMIN_LAYOUT,
        ),
        file,
      ).toEqual([]);
    }
  });

  it('reads a host file as nobody’s when the workspace declares no admin', () => {
    // The behaviour that shipped, and what every fixture with no frontend means.
    expect(analyzeSource(SETTINGS_CLIENT_IMPORT, IDLE_LOGOUT)).toEqual([]);
  });
});

describe('checkModuleBoundary — the host shard (feature 091, P1)', () => {
  it('reports an unledgered host reach as a violation', () => {
    const result = hostCheck({ [IDLE_LOGOUT]: SETTINGS_CLIENT_IMPORT });
    expect(result.violations.map(keyOf)).toEqual([IDLE_LOGOUT_KEY]);
  });

  it('accepts it once the host shard accounts for it', () => {
    const result = hostCheck({ [IDLE_LOGOUT]: SETTINGS_CLIENT_IMPORT }, [
      shard('host', { [IDLE_LOGOUT_KEY]: 'recorded by P1' }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.ledgered.map(keyOf)).toEqual([IDLE_LOGOUT_KEY]);
    expect(result.orphanShards).toEqual([]);
  });

  it('reports a host entry that no longer describes a reach as stale', () => {
    // The red proof for the second finding kind — and the one that matters
    // most, because it is what fires when a batch rewrites the specifier
    // instead of repairing the reach.
    const result = hostCheck(
      { [IDLE_LOGOUT]: 'export function IdleLogout(): null { return null; }' },
      [shard('host', { [IDLE_LOGOUT_KEY]: 'recorded by P1' })],
    );
    expect(result.stale).toEqual([IDLE_LOGOUT_KEY]);
  });

  it('reports the host shard as an orphan when the walk produced no host file', () => {
    // `host` is a legitimate shard name exactly while the walk produced an
    // admin host file, and never because the name is written down.
    const result = checkModuleBoundary(
      {
        sources: new Map([['modules/orders/backend.ts', '']]),
        adminSurfaces: ADMIN_LAYOUT,
      },
      [shard('host', { [IDLE_LOGOUT_KEY]: 'recorded by P1' })],
    );
    expect(result.orphanShards).toEqual(['host']);
  });

  it('refuses a module’s key filed in the host shard', () => {
    const result = hostCheck({ [IDLE_LOGOUT]: SETTINGS_CLIENT_IMPORT }, [
      shard('host', { 'modules/orders/services/order-service.ts:catalog/x': 'parked here' }),
    ]);
    expect(result.misfiledEntries).toEqual([
      'host: modules/orders/services/order-service.ts:catalog/x',
    ]);
  });
});

/**
 * Issue #88 — a floor over the module packages' admin layers whose author the
 * module walk cannot influence: the generated admin registry.
 *
 * Every module's admin surface lives in `packages/modules/<id>/src/admin` as
 * `.tsx`, and none of the other coverage tokens is derived over those files:
 * with `'.tsx'` taken out of `collectModuleFiles`' extension list the check
 * went on printing `manifest-index:67/67` and exited 1 only because three
 * ledger entries happened to name `.tsx` files and went stale — a ledger anchor,
 * not a floor, and one that disappears with the drain. The registry names each
 * layer by its bare `./admin` specifier; its `src/admin/index.ts` and every file
 * that index imports by relative path (its screens, loaded through
 * `() => import('./pages/…')`) must have been opened by the module walk.
 */
describe('the admin registry floor (issue #88)', () => {
  const REGISTRY = [
    "import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';",
    "import { contributions as contributions0 } from '@endora-commerce/mod-blog/admin';",
    "import { contributions as contributions1 } from '@endora-commerce/mod-cms/admin';",
  ].join('\n');
  const BLOG_INDEX = [
    "import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';",
    "import { blogNav } from './nav.js';",
    'export const contributions: AdminContributions = {',
    "  routes: [{ path: 'blog', component: () => import('./pages/BlogPage.js') }],",
    '  nav: [blogNav],',
    '};',
  ].join('\n');
  const FILES: Record<string, string> = {
    'packages/modules/blog/src/admin/index.ts': BLOG_INDEX,
    'packages/modules/blog/src/admin/nav.ts': 'export const blogNav = {};',
    'packages/modules/blog/src/admin/pages/BlogPage.tsx': 'export default function BlogPage() {}',
    'packages/modules/cms/src/admin/index.ts': 'export const contributions = {};',
  };
  const PACKAGES: Record<string, string> = {
    '@endora-commerce/mod-blog': 'packages/modules/blog',
    '@endora-commerce/mod-cms': 'packages/modules/cms',
  };
  const read = (walked: readonly string[], registry: string | null = REGISTRY) =>
    adminRegistryLayersWalked({
      registry,
      registryKey: 'admin/src/modules.generated.ts',
      packageDirectoryOf: (name) => PACKAGES[name] ?? null,
      readText: (key) => FILES[key] ?? null,
      walked: new Set(walked),
    });

  it('expects each registered index and every file it imports by relative path', () => {
    expect(read(Object.keys(FILES))).toEqual({ expected: 4, covered: 4, missing: [] });
  });

  it('reports a walk that stopped reading `.tsx` — the deliberate-break probe', () => {
    const walked = Object.keys(FILES).filter((key) => !key.endsWith('.tsx'));
    const coverage = read(walked);
    expect(coverage.covered).toBe(3);
    expect(coverage.missing).toEqual(['packages/modules/blog/src/admin/pages/BlogPage.tsx']);
    expect(vacuousReason({ ...REGISTRY_READ, adminRegistryMissing: coverage.missing })).toMatch(
      /admin registry/,
    );
  });

  it('reports a walk that lost a module package directory', () => {
    const walked = Object.keys(FILES).filter((key) => !key.startsWith('packages/modules/cms/'));
    expect(read(walked).missing).toEqual(['packages/modules/cms/src/admin/index.ts']);
  });

  it('reports a registered layer it cannot place, rather than skipping it', () => {
    const coverage = adminRegistryLayersWalked({
      registry: "import { contributions } from '@endora-commerce/mod-gone/admin';",
      registryKey: 'admin/src/modules.generated.ts',
      packageDirectoryOf: () => null,
      readText: () => null,
      walked: new Set(),
    });
    expect(coverage.expected).toBe(1);
    expect(coverage.covered).toBe(0);
    expect(coverage.missing[0]).toContain('@endora-commerce/mod-gone/admin');
  });

  it('reports a registry that is not on disk', () => {
    const coverage = read(Object.keys(FILES), null);
    expect(coverage.covered).toBe(0);
    expect(coverage.missing).toEqual(['admin/src/modules.generated.ts (not on disk)']);
  });

  it('is silent when nothing is missing', () => {
    expect(vacuousReason({ ...REGISTRY_READ, adminRegistryMissing: [] })).toBeNull();
    expect(vacuousReason(REGISTRY_READ)).toBeNull();
  });
});

const REGISTRY_READ = {
  moduleFiles: ['modules/orders/a.ts'],
  registeredModules: ['orders'],
  ledgerDirectoryExists: true,
  entityTables: 220,
  migrationTables: 241,
};

describe('the host population’s floors (issues #113 and #215, over feature 091 P1)', () => {
  const READ_SOMETHING = {
    moduleFiles: ['modules/orders/a.ts', 'modules/catalog/b.ts'],
    registeredModules: ['orders', 'catalog'],
    ledgerDirectoryExists: true,
    entityTables: 220,
    migrationTables: 241,
  };

  it('refuses a resolved admin layout whose host walk opened nothing', () => {
    expect(
      vacuousReason({
        ...READ_SOMETHING,
        adminSurfaces: ADMIN_LAYOUT,
        adminHostFiles: [],
      }),
    ).toMatch(/host walk outside its module root opened no file/);
  });

  it('refuses a workspace with a frontend whose admin layout resolved to nothing', () => {
    // Feature 110's T122. The route table and the nav live inside
    // `@endora-commerce/admin-shell` now, so a checkout whose shell is
    // unbuilt, uninstalled or renamed has a perfectly good alias member and no
    // layout — and every admin population comes back empty with `violations=0`
    // printed beside it. `adminPopulationLost` cannot see it: its anchor is the
    // ledger, and the admin ledger has drained.
    const refusal = vacuousReason({
      ...READ_SOMETHING,
      adminSurfaces: null,
      adminApplicationPresent: true,
      adminSurfacesRefusal: 'no workspace member holds both App.tsx and components/AppShell.tsx',
    });
    expect(refusal).toMatch(/declares the admin source alias/);
    // The layout's own sentence, carried rather than re-worded — inventing one
    // is how a reader is sent to repair a file that is correct.
    expect(refusal).toContain('App.tsx');
  });

  it('is silent for a workspace with no frontend at all', () => {
    // The other side of the same discrimination, and the behaviour that
    // shipped: every fixture in this tree is a backend with no admin, and a
    // refusal there would make the check unspawnable over any of them.
    expect(
      vacuousReason({
        ...READ_SOMETHING,
        adminSurfaces: null,
        adminApplicationPresent: false,
        adminSurfacesRefusal: 'no workspace member declares a `"@/*"` path',
      }),
    ).toBeNull();
  });

  it('is silent for a caller that performs no host walk at all', () => {
    // `undefined` is a fixture handing in source files and no filesystem — the
    // behaviour that shipped. An empty array is a real run saying it looked and
    // found nothing, which is the refusal above.
    expect(vacuousReason({ ...READ_SOMETHING, adminSurfaces: ADMIN_LAYOUT })).toBeNull();
  });

  it('is silent when the host walk produced files', () => {
    expect(
      vacuousReason({
        ...READ_SOMETHING,
        adminSurfaces: ADMIN_LAYOUT,
        adminHostFiles: [IDLE_LOGOUT],
      }),
    ).toBeNull();
  });

  it('expects every ledgered host file and counts the ones the walk opened', () => {
    // The short-walk floor. Its independent author is the ledger — a key is
    // written by the merge request that recorded the reach, not by the
    // derivation being checked — so the expectation moves when a human moves it
    // and the coverage moves when the walk does.
    const keys = [IDLE_LOGOUT_KEY, 'modules/orders/x.ts:catalog/y'];
    expect(
      adminHostFilesWalked(ADMIN_LAYOUT, keys, new Set([IDLE_LOGOUT]), () => true),
    ).toEqual({ expected: 1, covered: 1 });
    expect(
      adminHostFilesWalked(ADMIN_LAYOUT, keys, new Set(), () => true),
      'a walk that lost the file the ledger names',
    ).toEqual({ expected: 1, covered: 0 });
  });

  it('does not expect a ledgered host file that has genuinely gone', () => {
    // An entry describing a file that is no longer there is staleness, which
    // the two-way ledger reports in its own words. Counting it here would turn
    // one defect into an exit 2 for a reason that is not what happened.
    expect(
      adminHostFilesWalked(ADMIN_LAYOUT, [IDLE_LOGOUT_KEY], new Set(), () => false),
    ).toEqual({ expected: 0, covered: 0 });
  });

  it('expects nothing from a key under the module root — that is the other floor', () => {
    expect(
      adminHostFilesWalked(
        ADMIN_LAYOUT,
        ['admin/src/modules/settings/SettingsPage.tsx:inventory/x'],
        new Set(),
        () => true,
      ),
    ).toEqual({ expected: 0, covered: 0 });
  });
});

/**
 * The schema every SQL fixture below resolves against — source text, never a
 * ready-made table→owner map.
 *
 * Handing the analysis a map would leave both owner-map passes unproven, and the
 * migration pass is the one that matters: an entity-only map is blind to every
 * join table and every channel bridge (D-87, F2). So the fixture declares
 * `products`, `blog_posts` and `cms_blocks` through `@Entity({ tableName })`,
 * `assets` through a class name the naming strategy pluralises, `sales_channels`
 * through a **kernel** entity, and `sales_channel_products` through `create
 * table` DDL in the pre-065 core block and nothing else.
 */
const SQL_SCHEMA: ReadonlyMap<string, string> = new Map([
  [
    'modules/catalog/entities/product.entity.ts',
    "@Entity({ tableName: 'products' })\nexport class Product {}",
  ],
  [
    'modules/blog/entities/blog-post.entity.ts',
    "@Entity({ tableName: 'blog_posts' })\nexport class BlogPost {}",
  ],
  // No `tableName`: the owner map has to run the naming strategy to get `assets`.
  ['modules/assets_library/entities/asset.entity.ts', '@Entity()\nexport class Asset {}'],
  [
    'modules/cms/entities/cms-block.entity.ts',
    "@Entity({ tableName: 'cms_blocks' })\nexport class CmsBlock {}",
  ],
  [
    'kernel/sales-channels/sales-channel.entity.ts',
    "@Entity({ tableName: 'sales_channels' })\nexport class SalesChannel {}",
  ],
  [
    'db/migrations/20260424T165847_core_foundation_init.ts',
    'this.addSql(`create table "sales_channel_products" ' +
      '("sales_channel_id" uuid not null, "product_id" uuid not null);`);',
  ],
]);

/** One module source against the fixture schema — source text in, findings out. */
function sqlFindings(source: string, file: string) {
  return findCrossModuleSql({
    sources: new Map([[file, source]]),
    schema: new Map([...SQL_SCHEMA, [file, source]]),
  }).found;
}

describe('the sql predicate — the shapes it has to see (D-87)', () => {
  const BLOG_SERVICE = 'modules/blog/services/blog-service.ts';

  it('sees a select against another module’s table', () => {
    const found = sqlFindings(
      'const rows = await conn.execute(`select id from products where status = ?`, [s]);',
      BLOG_SERVICE,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      predicate: 'sql',
      moduleId: 'blog',
      target: 'catalog',
      table: 'products',
      direction: 'read',
    });
  });

  it('sees the joined table, not the module’s own one', () => {
    const found = sqlFindings(
      'await conn.execute(`select p.id, a.url from blog_posts p join assets a on a.id = p.cover_id`);',
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['assets']);
    expect(found[0]?.target).toBe('assets_library');
  });

  it('records a write as a write', () => {
    // The direction selects the remedy: a bridge read has a port, a bridge write
    // also has an audit row nobody is recording.
    const found = sqlFindings(
      'await conn.execute(`insert into "cms_blocks" ("id", "slug") values (?, ?)`, [id, slug]);',
      'modules/newsletter/services/consent-block-seeder.ts',
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ target: 'cms', table: 'cms_blocks', direction: 'write' });
  });

  it('sees a bridge table whose only declaration is `create table` DDL', () => {
    // The shape an entity-only owner map reports zero of, and the cluster the
    // live defect sits in: `sales_channel_products` is declared by no entity
    // class anywhere in the tree.
    const found = sqlFindings(
      'await conn.execute(`select product_id from sales_channel_products where sales_channel_id = ?`, [id]);',
      'modules/catalog/services/catalog-query.service.ts',
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ moduleId: 'catalog', target: 'kernel', table: 'sales_channel_products' });
  });

  it('reads a template literal whose `in (…)` list is built by a substitution', () => {
    const found = sqlFindings(
      'await conn.execute(`select id from products where id in (${ids.map(() => \'?\').join(\',\')})`, ids);',
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['products']);
  });

  it('names the module’s own table as the module’s own', () => {
    expect(sqlFindings('await conn.execute(`select * from blog_posts`);', BLOG_SERVICE)).toEqual([]);
  });

  it('does not read SQL out of a comment', () => {
    // The regex-over-source spike hallucinated a dozen tables — `every`,
    // `bumps`, `used`, `path` — because an apostrophe in English prose opens a
    // string literal that runs to the next apostrophe. Reading literal *nodes*
    // takes comments out of the population by construction.
    const source = [
      '/* Historically this did `select id from products`, which is why the port exists. */',
      "// It's the same read, and it's the one that couldn't stay: select id from products.",
      'export class BlogService {}',
    ].join('\n');
    expect(sqlFindings(source, BLOG_SERVICE)).toEqual([]);
  });

  it('leaves a migration to R1 and R2 rather than to this predicate', () => {
    // The exclusion is **narrowed**, not deleted (feature 097): what a migration
    // is out of is this predicate's "every reach is debt" rule and its ledger,
    // not the population. `analyzeMigrationSql` judges the same statement under
    // the two migration rules, with two ledgers of its own.
    expect(
      sqlFindings(
        'this.addSql(`select id from products`);',
        'modules/blog/migrations/20260810T101010_blog_thing.ts',
      ),
    ).toEqual([]);
  });

  it('ignores a table nobody owns, and does not throw doing it', () => {
    expect(sqlFindings('await conn.execute(`select 1 from a_table_nobody_owns`);', BLOG_SERVICE)).toEqual(
      [],
    );
  });

  it('does not read English prose as an UPDATE', () => {
    // `'Update products in the catalog'` is an UPDATE against `catalog`'s
    // `products` table to a test that only anchors on the first word.
    expect(
      sqlFindings("const label = 'Update products in the catalog';", BLOG_SERVICE),
    ).toEqual([]);
  });

  it('does not treat a CTE name that shadows a table as that table', () => {
    const found = sqlFindings(
      'await conn.execute(`with products as (select id from blog_posts) select * from products`);',
      BLOG_SERVICE,
    );
    expect(found).toEqual([]);
  });
});

/**
 * The knex query builder — the `sql` predicate's third recognition path
 * (issue #187).
 *
 * A builder names its table as an **argument to a call**, not inside a statement
 * literal, so the statement path is blind to it and the import path is blind to
 * it too (a builder names no specifier). Seven cross-module accesses in five
 * files stood invisible to both while `sql=111` read as the whole coupling.
 *
 * Every fixture below enters as source text against the same fixture schema, so
 * the owner map's two passes run rather than being handed their answer, and each
 * positive asserts `syntax: 'builder'` — a proof that only checked the table
 * would go green off the statement path it is not testing.
 */
describe('the sql predicate — knex query builders (issue #187)', () => {
  const BLOG_SERVICE = 'modules/blog/services/blog-service.ts';
  /** The shape 34 of the tree's ~40 builder queries start with. */
  const BOUND_KNEX = 'const knex = em.getKnex();';

  it('sees a table named as the knex callable’s argument', () => {
    const found = sqlFindings(
      `${BOUND_KNEX}\nconst rows = await knex('products').where('status', s).select('id');`,
      BLOG_SERVICE,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      predicate: 'sql',
      syntax: 'builder',
      moduleId: 'blog',
      target: 'catalog',
      table: 'products',
      direction: 'read',
    });
  });

  it('sees a table named by `from`', () => {
    const found = sqlFindings(
      "const rows = await em.getKnex().from('products').where('status', s);",
      BLOG_SERVICE,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ syntax: 'builder', table: 'products', target: 'catalog' });
  });

  it('sees a table named by `join`, and reads the join condition as columns', () => {
    // `order-service.ts:1199` in full: the joined table is the finding, and the
    // two column arguments that follow it are not tables however they are
    // spelled.
    const found = sqlFindings(
      `${BOUND_KNEX}\n` +
        "const rows = await knex('blog_posts as b')\n" +
        "  .join('assets as a', 'a.id', 'b.cover_id')\n" +
        "  .select('a.url');",
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['assets']);
    expect(found[0]).toMatchObject({ syntax: 'builder', target: 'assets_library' });
  });

  it('sees each join variant, not only the one the tree happens to call today', () => {
    for (const method of [
      'innerJoin',
      'leftJoin',
      'leftOuterJoin',
      'rightJoin',
      'rightOuterJoin',
      'fullOuterJoin',
      'crossJoin',
    ]) {
      const found = sqlFindings(
        `${BOUND_KNEX}\nawait knex('blog_posts').${method}('products', 'products.id', 'blog_posts.product_id');`,
        BLOG_SERVICE,
      );
      expect(found.map((f) => f.table), method).toEqual(['products']);
    }
  });

  it('sees a table named by `into` and by `table`', () => {
    for (const method of ['into', 'table']) {
      const found = sqlFindings(
        `${BOUND_KNEX}\nawait knex.insert(rows).${method}('cms_blocks');`,
        BLOG_SERVICE,
      );
      expect(found.map((f) => f.table), method).toEqual(['cms_blocks']);
    }
  });

  it('strips an alias and a schema qualifier from the table it reads', () => {
    const found = sqlFindings(
      `${BOUND_KNEX}\nawait knex('public.products as p').where('p.status', s);`,
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['products']);
  });

  it('reads the aliasing object form `knex({ p: "products" })`', () => {
    // `stock-level-service.ts:190` — the alias is the key and the table is the
    // value, so a first-argument-must-be-a-string rule reports nothing here.
    const found = sqlFindings(
      `${BOUND_KNEX}\nconst q = knex({ p: 'products' }).where('p.status', s);`,
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['products']);
  });

  it('sees a bridge table whose only declaration is `create table` DDL', () => {
    const found = sqlFindings(
      `${BOUND_KNEX}\nawait knex('sales_channel_products').where('sales_channel_id', id);`,
      'modules/catalog/services/catalog-query.service.ts',
    );
    expect(found[0]).toMatchObject({
      syntax: 'builder',
      table: 'sales_channel_products',
      target: 'kernel',
    });
  });

  it('records a builder write as a write', () => {
    const found = sqlFindings(
      `${BOUND_KNEX}\nawait knex('cms_blocks').insert({ id, slug });`,
      'modules/newsletter/services/consent-block-seeder.ts',
    );
    expect(found[0]).toMatchObject({ syntax: 'builder', table: 'cms_blocks', direction: 'write' });
  });

  it('records an update through a builder as a write', () => {
    const found = sqlFindings(
      `${BOUND_KNEX}\nawait knex('cms_blocks').where('id', id).update({ slug });`,
      'modules/newsletter/services/consent-block-seeder.ts',
    );
    expect(found[0]).toMatchObject({ direction: 'write' });
  });

  it('names the module’s own table as the module’s own', () => {
    expect(
      sqlFindings(`${BOUND_KNEX}\nawait knex('blog_posts').select('id');`, BLOG_SERVICE),
    ).toEqual([]);
  });

  it('does not read a column argument as a table, however it is spelled', () => {
    // The reason the method list is enumerated rather than "any string literal
    // on any builder method": `where`, `select` and `orderBy` take columns, and
    // a column spelled like another module's table is not a reach into it. The
    // control is in the same fixture, so this cannot pass by seeing nothing.
    const found = sqlFindings(
      `${BOUND_KNEX}\n` +
        "await knex('products').where('status', s);\n" +
        "await knex('blog_posts').select('cms_blocks').where('assets', true).orderBy('products');",
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['products']);
    expect(found[0]).toMatchObject({ syntax: 'builder' });
  });

  it('does not read a table-shaped literal on a call that is not a builder', () => {
    // The flooding shape, measured: `isPresent('inventory')`,
    // `defineModuleManifest('catalog')` and `@Entity({ tableName: 'products' })`
    // put a table-shaped literal in 270 argument positions the builder never
    // reaches. The control is in the same fixture.
    const found = sqlFindings(
      `${BOUND_KNEX}\n` +
        "await knex('products').where('status', s);\n" +
        "if (!effectiveState.isPresent('assets')) return;\n" +
        "this.log('cms_blocks', 'seeded');",
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['products']);
  });

  it('does not read a builder call on an identifier no `getKnex()` bound', () => {
    // The knex callable has no method name to key on, so the callee has to be
    // known to hold a knex instance. Nothing else may open the door: a bare
    // `translate('products')` is not a query.
    const found = sqlFindings(
      `${BOUND_KNEX}\nawait knex('products').select('id');\nconst label = translate('assets');`,
      BLOG_SERVICE,
    );
    expect(found.map((f) => f.table)).toEqual(['products']);
  });

  it('ignores a builder in a migration — the execution order owns that question', () => {
    expect(
      sqlFindings(
        `${BOUND_KNEX}\nawait knex('products').select('id');`,
        'modules/blog/migrations/20260810T101010_blog_thing.ts',
      ),
    ).toEqual([]);
  });

  it('ignores a builder over a table nobody owns', () => {
    expect(
      sqlFindings(`${BOUND_KNEX}\nawait knex('a_table_nobody_owns').select('id');`, BLOG_SERVICE),
    ).toEqual([]);
  });

  it('gives a statement and a builder over one table in one file a single key', () => {
    // The ledger key is `<file>:sql:<owner>/<table>` for both paths, so the two
    // syntaxes over one table are one entry that retires when the last of them
    // goes — the same property FR-026 gives the import predicate.
    const found = sqlFindings(
      `${BOUND_KNEX}\n` +
        "await knex('products').select('id');\n" +
        'await conn.execute(`select id from products`);',
      BLOG_SERVICE,
    );
    expect(found).toHaveLength(2);
    expect(found.map((f) => f.syntax).sort()).toEqual(['builder', 'statement']);
    expect(new Set(found.map(keyOf)).size).toBe(1);
  });
});

describe('the table→owner map — two sources, and the entity wins', () => {
  it('resolves a table from an entity’s `tableName`', () => {
    const found = sqlFindings(
      'await conn.execute(`select id from products`);',
      'modules/blog/services/blog-service.ts',
    );
    expect(found[0]?.target).toBe('catalog');
  });

  it('resolves a table from the naming strategy when the entity sets no `tableName`', () => {
    const found = sqlFindings(
      'await conn.execute(`select id from assets`);',
      'modules/blog/services/blog-service.ts',
    );
    expect(found[0]?.target).toBe('assets_library');
  });

  it('attributes a core-block join table to the module that owns its leading table', () => {
    // `sales_channel_products` is declared in `src/db/migrations`, which is no
    // module. The judgement is derived from the map rather than listed in it:
    // the table its name begins with is `sales_channels`, and the kernel owns
    // that.
    const found = sqlFindings(
      'await conn.execute(`select product_id from sales_channel_products`);',
      'modules/search/services/search-indexer.ts',
    );
    expect(found[0]?.target).toBe('kernel');
  });

  it('counts both passes separately, so a blind one cannot hide behind the other', () => {
    const { report } = findCrossModuleSql({ sources: new Map(), schema: SQL_SCHEMA });
    expect(report.entityTables).toBe(5);
    expect(report.migrationTables).toBe(1);
    expect(report.migrationOnlyTables).toBe(1);
    expect(report.unattributed).toEqual([]);
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * A migration's cross-module SQL (feature 097,
 * `specs/097-migration-sql-boundary/contracts/migration-cross-module-sql.md`)
 *
 * The `sql` predicate excluded `migrations/` outright and delegated to
 * `test/unit/db/fk-dependency-drift.test.ts`, which reads `create table`,
 * `alter table` and `references "…"` and no DML statement at all — so 76
 * cross-module DML accesses in 28 migration files were judged by nothing in the
 * repository.
 *
 * Two rules replace the blanket exclusion, and they are two findings rather than
 * one because they have different remedies: R1 is repaired by a manifest line
 * **or** by moving the statement, R2 only by moving it. Merged, R2 would go
 * blind behind R1's red for every module that happens to declare its target —
 * 21 of the 37 module-targeting writes standing today (issue #130's shape).
 *
 * Every fixture below enters at the **top** of the analysis: source text, a
 * schema the owner map is built from, and the **declared** manifest graph, so
 * the closure traversal that decides R1 runs rather than being handed its
 * answer.
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * The schema the migration fixtures resolve against — source text, like every
 * other SQL fixture in this file, so both owner-map passes run.
 */
const MIGRATION_SCHEMA: ReadonlyMap<string, string> = new Map([
  [
    'modules/a/entities/a-thing.entity.ts',
    "@Entity({ tableName: 'a_table' })\nexport class AThing {}",
  ],
  [
    'modules/b/entities/b-thing.entity.ts',
    "@Entity({ tableName: 'b_table' })\nexport class BThing {}",
  ],
  [
    'kernel/sales-channels/sales-channel.entity.ts',
    "@Entity({ tableName: 'sales_channels' })\nexport class SalesChannel {}",
  ],
  [
    'db/migrations/20260424T165847_core_foundation_init.ts',
    'this.addSql(`create table "sales_channel_products" ' +
      '("sales_channel_id" uuid not null, "product_id" uuid not null);`);',
  ],
]);

const A_MIGRATION = 'modules/a/migrations/20260901T101010_a_widen.ts';

/**
 * One migration source against the fixture schema and a **declared** graph.
 *
 * The graph is the manifests' own `dependencies` arrays, never a ready-made
 * closure: `transitive-declaration` is a proof about the traversal, and a
 * fixture handing in the closure would leave it unexercised (issue #130).
 */
function migrationFindings(
  source: string,
  declared: Readonly<Record<string, readonly string[]>>,
  file: string = A_MIGRATION,
): readonly MigrationSqlFinding[] {
  return findMigrationSql({
    sources: new Map([[file, source]]),
    schema: new Map([...MIGRATION_SCHEMA, [file, source]]),
    dependencyClosures: dependencyClosures(new Map(Object.entries(declared))),
  }).found;
}

const rulesOf = (found: readonly MigrationSqlFinding[]): readonly string[] =>
  found.map((finding) => finding.rule);

describe('a migration\u2019s cross-module SQL \u2014 R1, the declaration rule', () => {
  it('reports an undeclared write under both rules', () => {
    const found = migrationFindings(
      'this.addSql(`update "b_table" set "flag" = true where "id" is not null;`);',
      { a: [], b: [] },
    );
    expect(rulesOf(found)).toEqual([
      'undeclared-migration-table-reference',
      'migration-writes-a-foreign-table',
    ]);
    expect(found[0]).toMatchObject({
      file: A_MIGRATION,
      moduleId: 'a',
      target: 'b',
      table: 'b_table',
      direction: 'write',
    });
  });

  it('reports an undeclared read under R1 alone', () => {
    const found = migrationFindings(
      'this.addSql(`select "id" from "b_table";`);',
      { a: [], b: [] },
    );
    expect(rulesOf(found)).toEqual(['undeclared-migration-table-reference']);
    expect(found[0]?.direction).toBe('read');
  });

  it('clears a declared read', () => {
    expect(
      migrationFindings('this.addSql(`select "id" from "b_table";`);', { a: ['b'], b: [] }),
    ).toEqual([]);
  });

  it('clears a read declared transitively', () => {
    // The closure is transitive (ordering-algorithm.md Step 3): `a` declares
    // `c`, `c` declares `b`, so `a` inherits `b` exactly as the migration
    // ordering does. A direct-list rule would refuse an edge the platform's own
    // execution order already guarantees.
    expect(
      migrationFindings('this.addSql(`select "id" from "b_table";`);', {
        a: ['c'],
        b: [],
        c: ['b'],
      }),
    ).toEqual([]);
  });
});

describe('a migration\u2019s cross-module SQL \u2014 R2, the ownership rule', () => {
  it('reports a declared write, which is the clause R1 alone cannot state', () => {
    // The case that produced the feature cannot be repaired by declaring:
    // `transactional_emails` is `nonDeactivatable` and `newsletter` is
    // switchable, so the manifest line R1 would ask for makes `newsletter`'s
    // activation control a dead switch. If this proof goes green on R1's
    // implementation, R2 was folded into R1 and the design was lost.
    const found = migrationFindings(
      'this.addSql(`update "b_table" set "flag" = true where "id" is not null;`);',
      { a: ['b'], b: [] },
    );
    expect(rulesOf(found)).toEqual(['migration-writes-a-foreign-table']);
    expect(found[0]).toMatchObject({ moduleId: 'a', target: 'b', table: 'b_table' });
  });

  it('sees a write named by a knex builder', () => {
    // The builder names its table as a call argument, so a statement-only
    // implementation goes green here while the coupling stands (issue #187's
    // shape at this population). The assertion is on `syntax`, or the proof
    // would be satisfied by the path it is not testing.
    const found = migrationFindings(
      ['const knex = em.getKnex();', "await knex('b_table').insert({ id });"].join('\n'),
      { a: ['b'], b: [] },
    );
    expect(rulesOf(found)).toEqual(['migration-writes-a-foreign-table']);
    expect(found[0]).toMatchObject({ syntax: 'builder', direction: 'write', table: 'b_table' });
  });

  it('clears a write into the module\u2019s own table', () => {
    expect(
      migrationFindings('this.addSql(`update "a_table" set "flag" = true;`);', { a: [], b: [] }),
    ).toEqual([]);
  });
});

describe('a migration’s cross-module SQL — DDL against an existing table (issue #108)', () => {
  it('reports an index on another module’s table under both rules, as DDL', () => {
    // The one real instance was an index on `cms_pages` created by another
    // module's migration, repaired by hand while the rule stayed blind. The
    // assertion is on `syntax`, or a DML implementation would satisfy it.
    const found = migrationFindings(
      'this.addSql(`create index "b_table_flag_idx" on "b_table" ("flag");`);',
      { a: [], b: [] },
    );
    expect(rulesOf(found)).toEqual([
      'undeclared-migration-table-reference',
      'migration-writes-a-foreign-table',
    ]);
    expect(found[0]).toMatchObject({
      moduleId: 'a',
      target: 'b',
      table: 'b_table',
      syntax: 'ddl',
      direction: 'write',
    });
  });

  it('reports a declared `alter table` under R2 — a declaration orders, it does not own', () => {
    const found = migrationFindings(
      'this.addSql(`alter table "public"."b_table" add column "x" text null;`);',
      { a: ['b'], b: [] },
    );
    expect(rulesOf(found)).toEqual(['migration-writes-a-foreign-table']);
    expect(found[0]).toMatchObject({ syntax: 'ddl', table: 'b_table' });
  });

  it('attributes a `drop index` through the migration that created the index', () => {
    // The drop names an index, and the create is in another file: the map has
    // to be built from the whole migration population, not from one source.
    const created = 'modules/b/migrations/20260901T090000_b_init.ts';
    const dropping = 'this.addSql(`drop index if exists "b_table_flag_idx";`);';
    const sources = new Map([
      [created, 'this.addSql(`create index "b_table_flag_idx" on "b_table" ("flag");`);'],
      [A_MIGRATION, dropping],
    ]);
    const found = findMigrationSql({
      sources,
      schema: new Map([...MIGRATION_SCHEMA, ...sources]),
      dependencyClosures: dependencyClosures(new Map(Object.entries({ a: ['b'], b: [] }))),
    }).found;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      file: A_MIGRATION,
      rule: 'migration-writes-a-foreign-table',
      table: 'b_table',
      syntax: 'ddl',
    });
  });

  it('clears DDL against the module’s own and the kernel’s tables', () => {
    expect(
      migrationFindings(
        [
          'this.addSql(`create unique index "a_uq" on "a_table" ("id");`);',
          'this.addSql(`alter table "sales_channels" add column "x" text;`);',
        ].join('\n'),
        { a: [], b: [] },
      ),
    ).toEqual([]);
  });

  it('does not widen the host predicate: DDL outside `migrations/` is not read', () => {
    const file = 'modules/a/services/a-service.ts';
    const source = 'const sql = `create index "x" on "b_table" ("flag");`;';
    expect(
      findCrossModuleSql({ sources: new Map([[file, source]]), schema: MIGRATION_SCHEMA }).found,
    ).toEqual([]);
  });
});

describe('a migration\u2019s cross-module SQL \u2014 what neither rule reaches', () => {
  it('clears a kernel-owned table under both rules', () => {
    // Decided from the owner map's own answer, never from a table-name list: the
    // kernel is composed unconditionally and cannot appear in a `dependencies`
    // array, so R1 would demand a declaration `defineModuleManifest` has no
    // vocabulary for. A written list would go stale the first time the platform
    // relocates a table, and that failure is fail-**open**.
    expect(
      migrationFindings(
        'this.addSql(`insert into "sales_channels" ("id") values (?);`);',
        { a: [], b: [] },
      ),
    ).toEqual([]);
  });

  it('clears `create table` — it is the owner map\u2019s declaration, not an access (issue #108)', () => {
    expect(
      migrationFindings(
        'this.addSql(`create table "b_table" ("id" uuid not null);`);',
        { a: [], b: [] },
      ),
    ).toEqual([]);
  });

  it('does not read SQL out of a comment', () => {
    // The AST reader's property, re-asserted at the new population: a regex over
    // source text hallucinated a dozen tables off apostrophes in English prose.
    expect(
      migrationFindings(
        [
          '/* This used to `update "b_table" set "flag" = true where id is not null`. */',
          "// It's gone, and it's b's own migration that does it now.",
          'export class Migration20260901T101010AWiden {}',
        ].join('\n'),
        { a: [], b: [] },
      ),
    ).toEqual([]);
  });
});

describe('a migration\u2019s cross-module SQL \u2014 the ledgers are two-way', () => {
  const UNDECLARED_WRITE = 'this.addSql(`update "b_table" set "flag" = true where "id" is not null;`);';
  const MIGRATION_KEY = `${A_MIGRATION}:b_table`;

  function check(source: string, ledgers: MigrationLedgers) {
    return checkModuleBoundary(
      {
        sources: new Map([
          ['modules/a/backend.ts', 'export function registerModule(ctx) {}'],
          ['modules/b/backend.ts', 'export function registerModule(ctx) {}'],
          [A_MIGRATION, source],
        ]),
        schema: new Map([...MIGRATION_SCHEMA, [A_MIGRATION, source]]),
        dependencyClosures: dependencyClosures(new Map([['a', ['b']], ['b', []]])),
      },
      [],
      ledgers,
    );
  }

  const shardOf = (entries: Readonly<Record<string, LedgerEntry>>): LedgerShard => ({
    moduleId: 'a',
    entries,
  });

  it('fails on an unledgered foreign write', () => {
    const result = check(UNDECLARED_WRITE, { undeclaredReferences: [], foreignWrites: [] });
    expect(result.foreignWrites.violations.map((f) => f.table)).toEqual(['b_table']);
  });

  it('fails on an R1 entry the walk no longer finds', () => {
    const result = check('export class Migration20260901T101010AWiden {}', {
      undeclaredReferences: [shardOf({ [MIGRATION_KEY]: 'the cycle no declaration can express' })],
      foreignWrites: [],
    });
    expect(result.undeclaredReferences.stale).toEqual([MIGRATION_KEY]);
  });

  it('fails on an R2 count the walk disagrees with', () => {
    const result = check(UNDECLARED_WRITE, {
      undeclaredReferences: [],
      foreignWrites: [shardOf({ [MIGRATION_KEY]: { sites: 2, reason: 'moves to b_init' } })],
    });
    expect(result.foreignWrites.countIssues).toHaveLength(1);
  });

  it('fails on an entry filed under another module\u2019s shard', () => {
    const result = check(UNDECLARED_WRITE, {
      undeclaredReferences: [],
      foreignWrites: [{ moduleId: 'b', entries: { [MIGRATION_KEY]: 'moves to b_init' } }],
    });
    expect(result.foreignWrites.misfiledEntries).toEqual([`b: ${MIGRATION_KEY}`]);
  });

  it('keeps the two ledgers apart — an R2 entry does not account for an R1 finding', () => {
    // Contract §2.1 and §4.3: one merged finding would let the R2 population go
    // blind behind R1's red, and one shard holding two predicates with different
    // verdicts is how `ledger-size` stops meaning anything.
    const result = checkModuleBoundary(
      {
        sources: new Map([
          ['modules/a/backend.ts', 'export function registerModule(ctx) {}'],
          ['modules/b/backend.ts', 'export function registerModule(ctx) {}'],
          [A_MIGRATION, UNDECLARED_WRITE],
        ]),
        schema: new Map([...MIGRATION_SCHEMA, [A_MIGRATION, UNDECLARED_WRITE]]),
        dependencyClosures: dependencyClosures(new Map([['a', []], ['b', []]])),
      },
      [],
      {
        undeclaredReferences: [],
        foreignWrites: [shardOf({ [MIGRATION_KEY]: 'moves to b_init' })],
      },
    );
    expect(result.foreignWrites.violations).toEqual([]);
    expect(result.undeclaredReferences.violations.map((f) => f.table)).toEqual(['b_table']);
  });
});

/**
 * `specs/190-overlay-full-modules/` FR-034 (T078) — an overlay module's
 * migrations under `src/apps/<deployment>/modules/<id>/migrations/` are read by
 * R1 and R2 exactly as a core module's are, and run under the platform's
 * foreign-schema guard with **no** exemption (OR-4). So an R2 entry cannot
 * excuse an overlay's foreign write: the guard would refuse it at `migrate`
 * whatever the ledger said, and an entry that let this check go green over it
 * would be a pass over a migration no database can apply.
 */
describe('a migration\u2019s cross-module SQL \u2014 an overlay module\u2019s', () => {
  const OVERLAY_MIGRATION = 'apps/shop/modules/notes/migrations/20261125T120000_notes_init.ts';
  const WRITE = 'this.addSql(`update "b_table" set "flag" = true where "id" is not null;`);';
  const KEY = `${OVERLAY_MIGRATION}:b_table`;

  function check(source: string, ledgers: MigrationLedgers) {
    return checkModuleBoundary(
      {
        sources: new Map([
          ['apps/shop/modules/notes/backend.ts', 'export function registerModule(ctx) {}'],
          ['modules/b/backend.ts', 'export function registerModule(ctx) {}'],
          [OVERLAY_MIGRATION, source],
        ]),
        schema: new Map([...MIGRATION_SCHEMA, [OVERLAY_MIGRATION, source]]),
        dependencyClosures: dependencyClosures(new Map([['notes', ['b']], ['b', []]])),
      },
      [],
      ledgers,
    );
  }

  it('is read: a foreign write is an R2 finding, and an undeclared one an R1 finding too', () => {
    const declared = check(WRITE, { undeclaredReferences: [], foreignWrites: [] });
    expect(declared.foreignWrites.violations.map((f) => [f.file, f.table])).toEqual([[OVERLAY_MIGRATION, 'b_table']]);
    const undeclared = checkModuleBoundary(
      {
        sources: new Map([
          ['apps/shop/modules/notes/backend.ts', 'export function registerModule(ctx) {}'],
          ['modules/b/backend.ts', 'export function registerModule(ctx) {}'],
          [OVERLAY_MIGRATION, WRITE],
        ]),
        schema: new Map([...MIGRATION_SCHEMA, [OVERLAY_MIGRATION, WRITE]]),
        dependencyClosures: dependencyClosures(new Map([['notes', []], ['b', []]])),
      },
      [],
    );
    expect(undeclared.undeclaredReferences.violations.map((f) => f.table)).toEqual(['b_table']);
  });

  it('cannot be ledgered: the write stays a violation and the entry is reported stale (OR-4)', () => {
    const result = check(WRITE, {
      undeclaredReferences: [],
      foreignWrites: [{ moduleId: 'notes', entries: { [KEY]: 'a deployment exemption' } }],
    });
    expect(result.foreignWrites.violations.map((f) => f.table)).toEqual(['b_table']);
    expect(result.foreignWrites.ledgered).toEqual([]);
    expect(result.foreignWrites.stale).toEqual([KEY]);
  });
});

/**
 * An import between two overlay modules (`specs/190-overlay-full-modules/` FR-071, T032).
 *
 * The verdict is the shared analysis' (`@endora-commerce/cli/lib/overlay-boundary.js`),
 * not this check's ledger: the sanctioned shape — `import type` of the sibling's
 * `ports.ts`, same deployment, declared dependency — is no reach at all, and any
 * other is a violation an entry cannot excuse, since `endora generate` refuses the
 * same edge in an instance where no ledger exists. An entry naming it is stale.
 */
describe('checkModuleBoundary — an edge between two overlay modules is the overlay analysis\u2019', () => {
  const OWNER = 'apps/acme/modules/acme_loyalty';
  const CONSUMER = 'apps/acme/modules/acme_reports';
  const CONSUMER_FILE = `${CONSUMER}/backend.ts`;

  function check(
    source: string,
    declared: readonly string[],
    shards: LedgerShard[] = [],
    written: (list: string) => string = (list) => list,
  ) {
    return checkModuleBoundary(
      {
        sources: new Map([
          [`${OWNER}/manifest.ts`, "export const manifest = defineModuleManifest({ id: 'acme_loyalty', dependencies: [] });"],
          [`${OWNER}/ports.ts`, 'export interface LoyaltyReadPort { points(): number }'],
          [`${OWNER}/services/points.ts`, 'export const points = 1;'],
          [
            `${CONSUMER}/manifest.ts`,
            `export const manifest = defineModuleManifest({ id: 'acme_reports', dependencies: ${written(`[${declared.map((d) => `'${d}'`).join(', ')}]`)} });`,
          ],
          [CONSUMER_FILE, source],
        ]),
      },
      shards,
    );
  }

  it('the sanctioned import is no reach at all', () => {
    const result = check("import type { LoyaltyReadPort } from '../acme_loyalty/ports.js';", [
      'acme_loyalty',
    ]);
    expect(result.total).toBe(0);
    expect(result.violations).toEqual([]);
  });

  // Issue #1953: `as const` / `satisfies` on the list is still the literal.
  it.each([
    ['`as const`', (list: string) => `${list} as const`],
    ['`satisfies`', (list: string) => `${list} satisfies readonly string[]`],
  ])('the sanctioned import is no reach when `dependencies` is written with %s', (_form, written) => {
    const result = check(
      "import type { LoyaltyReadPort } from '../acme_loyalty/ports.js';",
      ['acme_loyalty'],
      [],
      written,
    );
    expect(result.total).toBe(0);
    expect(result.violations).toEqual([]);
  });

  it('a type import of ports.ts with no declared dependency is a violation naming the clause', () => {
    const result = check("import type { LoyaltyReadPort } from '../acme_loyalty/ports.js';", []);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      moduleId: 'acme_reports',
      target: 'acme_loyalty',
      overlayClauses: ['declared-dependency'],
    });
  });

  it('a value import of another file cannot be ledgered: still a violation, the entry stale', () => {
    const key = `${CONSUMER_FILE}:acme_loyalty/services/points`;
    const result = check("import { points } from '../acme_loyalty/services/points.js';", ['acme_loyalty'], [
      shard('acme_reports', { [key]: 'a deployment exemption' }),
    ]);
    expect(result.violations.map((finding) => keyOf(finding))).toEqual([key]);
    expect(result.violations[0]).toMatchObject({ overlayClauses: ['type-only', 'ports-file'] });
    expect(result.ledgered).toEqual([]);
    expect(result.stale).toEqual([key]);
  });

  it('an overlay reaching a core module is still the ledgered rule', () => {
    const source = "import { Product } from '../../../../modules/catalog/entities/product.entity.js';";
    const key = `${CONSUMER_FILE}:catalog/entities/product.entity`;
    const result = check(source, [], [shard('acme_reports', { [key]: 'reason' })]);
    expect(result.violations).toEqual([]);
    expect(result.ledgered.map((finding) => keyOf(finding))).toEqual([key]);
  });
});

describe('a migration\u2019s cross-module SQL \u2014 the refusals (contract §6)', () => {
  const READ = {
    moduleFiles: ['modules/orders/a.ts'],
    registeredModules: ['orders'],
    ledgerDirectoryExists: true,
    entityTables: 220,
    migrationTables: 241,
    migrationFiles: 225,
    migrationRegistryMissing: [] as readonly string[],
    declaresNoDependency: false,
    migrationLedgerDirectoriesExist: true,
  };

  it('refuses a run that opened no migration file at all', () => {
    // The refusal that matters most here: the `manifest-index` floor is
    // satisfied by any file a registered module contributes, and a module's
    // backend sources are plentiful — so a `migrations/` walk that stopped
    // resolving leaves the check reporting clean over an unjudged population.
    expect(vacuousReason({ ...READ, migrationFiles: 0 })).not.toBeNull();
    expect(vacuousReason(READ)).toBeNull();
  });

  it('refuses a migration walk that came back short of the registry', () => {
    expect(
      vacuousReason({ ...READ, migrationRegistryMissing: ['Migration20260901T101010AWiden'] }),
    ).not.toBeNull();
  });

  it('refuses a manifest graph in which nothing declares anything', () => {
    // An empty closure makes R1 fire on every cross-module access in the tree.
    // The failure is loud rather than silent, and it is still a broken read:
    // reporting 59 findings that are all artefacts of it is worse than stopping.
    expect(vacuousReason({ ...READ, declaresNoDependency: true })).not.toBeNull();
  });

  it('refuses a missing migration ledger directory', () => {
    // Distinct from an empty one: an empty directory after the sweep drains is
    // legal and green, and treating the two alike turns a two-way ratchet into a
    // one-way one.
    expect(vacuousReason({ ...READ, migrationLedgerDirectoriesExist: false })).not.toBeNull();
  });
});

// Six of the eight. The count (issue #267) has its own block below, because its
// fixtures need a file that reaches its target more than once; the eighth — a
// shard declaring an entry type of its own (issue #217) — needs a file rather
// than a record, so it has its own block at the end of this file.
describe('checkModuleBoundary — the six ways the ledger fails', () => {
  const CROSS = "import { Product } from '../../catalog/entities/product.entity.js';";
  const key = `${ORDER_SERVICE}:${PRODUCT}`;

  it('fails on an unledgered import', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, []);
    expect(result.violations.map(keyOf)).toEqual([key]);
    expect(result.total).toBe(1);
  });

  it('passes when the edge is ledgered in its own module shard', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: 'F3 Phase C — orders.' }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.ledgered.map(keyOf)).toEqual([key]);
    expect(result.stale).toEqual([]);
  });

  it('fails on a stale entry — the edge it describes is gone', () => {
    const clean = 'export class OrderService {}';
    const result = checkModuleBoundary({ sources: tree(clean) }, [
      shard('orders', { [key]: 'F3 Phase C — orders.' }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([key]);
  });

  it('fails on an empty shard — delete the file instead', () => {
    const clean = 'export class OrderService {}';
    const result = checkModuleBoundary({ sources: tree(clean) }, [shard('orders', {})]);
    expect(result.emptyShards).toEqual(['orders']);
  });

  it('fails on an orphan shard — a shard for a module that does not exist', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: 'F3 Phase C — orders.' }),
      shard('there_is_no_such_module', { 'modules/there_is_no_such_module/x.ts:catalog/y': 'why' }),
    ]);
    expect(result.orphanShards).toEqual(['there_is_no_such_module']);
  });

  it('fails on a misfiled entry — one shard cannot absorb another module’s violation', () => {
    // Without this, an engineer blocked on `catalog` could park an `orders`
    // finding in `catalog.ts` and both merge requests would read green.
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('catalog', { [key]: 'parked here so orders reads clean' }),
    ]);
    expect(result.misfiledEntries).toEqual([`catalog: ${key}`]);
    expect(result.violations.map(keyOf)).toEqual([key]);
  });

  it('fails on a key that does not parse as `<file>:<target>/<path>`', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { 'modules/orders/services/order-service.ts': 'no target half' }),
    ]);
    expect(result.misfiledEntries).toEqual([
      'orders: modules/orders/services/order-service.ts',
    ]);
  });

  // --- permanent entries (D-77) --------------------------------------------
  //
  // The flag says "this edge is not debt": it rests on something in the tree,
  // and no cut merge request will remove it. Both halves of that claim are
  // checked — it leaves `ledger-size`, and it has to name what would retire it,
  // because an entry nobody can argue with later is exactly what the flag must
  // not be allowed to create.

  const PERMANENT = {
    permanent: true,
    reason:
      'The coupling is `fk_product_attributes_custom_field_definition`, `on delete restrict`: ' +
      'a child insert must see its parent inside one transaction.',
    retiredBy:
      'F4 gives `custom_fields` a package entry point that exports this seam, or the foreign key is dropped.',
  } as const;

  it('accepts a permanent entry and keeps it out of ledger-size', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: PERMANENT }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.ledgered.map(keyOf)).toEqual([key]);
    expect(result.permanentKeys).toEqual([key]);
    expect(result.permanentIssues).toEqual([]);
  });

  it('fails a permanent entry that names no retiring condition', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: { ...PERMANENT, retiredBy: '  ' } }),
    ]);
    expect(result.permanentIssues).toEqual([`${key} is permanent but names no retiring condition`]);
  });

  it('fails a permanent entry whose retiring condition is the sweep itself', () => {
    // "Retired by the cut merge request" is the reason every drainable entry
    // carries. An entry claiming both permanence and that exit is claiming
    // nothing, and it is the most likely way the flag gets misused.
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: { ...PERMANENT, retiredBy: 'The import_export cut merge request.' } }),
    ]);
    expect(result.permanentIssues).toHaveLength(1);
    expect(result.permanentIssues[0]).toContain('names the sweep as its retiring condition');
  });

  it('fails a permanent entry that states no reason', () => {
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: { ...PERMANENT, reason: '' } }),
    ]);
    expect(result.permanentIssues).toEqual([`${key} is permanent but states no reason`]);
  });

  it('goes stale on a permanent entry exactly as on a draining one', () => {
    // Permanence is a claim about *why* the edge stands, not a licence to
    // describe an import that is gone.
    const clean = 'export class OrderService {}';
    const result = checkModuleBoundary({ sources: tree(clean) }, [
      shard('orders', { [key]: PERMANENT }),
    ]);
    expect(result.stale).toEqual([key]);
  });

  it('refuses a shard value that is neither a reason nor a permanent entry', () => {
    // A shard is loaded through a dynamic import, so `tsc` never sees it: a
    // typo in the flag would otherwise be read as an object with no reason and
    // silently accepted as debt.
    const result = checkModuleBoundary({ sources: tree(CROSS) }, [
      shard('orders', { [key]: { permanently: true, reason: 'typo' } as never }),
    ]);
    expect(result.permanentIssues).toHaveLength(1);
    expect(result.permanentIssues[0]).toContain('neither a reason nor a permanent entry');
  });

  it('keys the edge by file and target, so moving the import inside the file keeps it', () => {
    const moved = ['', '', 'export class OrderService {}', CROSS].join('\n');
    const result = checkModuleBoundary({ sources: tree(moved) }, [
      shard('orders', { [key]: 'F3 Phase C — orders.' }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.ledgered[0]?.line).toBe(4);
  });
});

/**
 * The count on an entry (issue #267).
 *
 * The ledger key is `(file, target)`, which answers "is this file already known
 * to reach that target" and not "how much" — so the **Nth** reach of a shape a
 * file already carries lands against an unchanged ledger. MR !793 added two
 * `product_categories` statements to two files that each already had an entry
 * for that table: `sql` rose 52 -> 54, `stale` and `violations` stayed 0, and
 * nothing asked anybody why.
 *
 * So the fixtures here are **files that reach one target twice**, entering as
 * source text like every other proof in this file: a fixture handing the
 * comparison a ready-made count would prove the arithmetic and nothing above it
 * — the walk that produces the number is the part that has to be exercised.
 */
describe('checkModuleBoundary — the count on an entry (issue #267)', () => {
  const key = `${ORDER_SERVICE}:${PRODUCT}`;
  const REASON = 'F3 Phase C — orders reads the product entity directly.';

  /** One file, one target, two reaches: a type import and a dynamic one. */
  const TWICE = [
    "import type { Product } from '../../catalog/entities/product.entity.js';",
    'export class OrderService {',
    "  async load() { return import('../../catalog/entities/product.entity.js'); }",
    '}',
  ].join('\n');

  const ONCE = "import { Product } from '../../catalog/entities/product.entity.js';";

  it('reads an omitted count as one, so the 60 single-reach entries stay sentences', () => {
    const result = checkModuleBoundary({ sources: tree(ONCE) }, [shard('orders', { [key]: REASON })]);
    expect(result.countIssues).toEqual([]);
    expect(result.violations).toEqual([]);
  });

  it('fails an entry recording fewer reaches than the walk found', () => {
    // The gap itself: the file grew a second reach and the entry did not move.
    const result = checkModuleBoundary({ sources: tree(TWICE) }, [
      shard('orders', { [key]: REASON }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.countIssues).toHaveLength(1);
    expect(result.countIssues[0]).toContain('records 1, the walk found 2 (+1)');
  });

  it('fails an entry recording more reaches than the walk found', () => {
    // The stale direction, one granularity down: a number left standing after
    // the reaches under it went. Every other ledger in this tree ratchets both
    // ways, and a count that only ever rose would licence exactly that.
    const result = checkModuleBoundary({ sources: tree(TWICE) }, [
      shard('orders', { [key]: { sites: 3, reason: REASON } }),
    ]);
    expect(result.countIssues).toHaveLength(1);
    expect(result.countIssues[0]).toContain('records 3, the walk found 2 (-1)');
  });

  it('passes when the recorded count is what the walk found', () => {
    const result = checkModuleBoundary({ sources: tree(TWICE) }, [
      shard('orders', { [key]: { sites: 2, reason: REASON } }),
    ]);
    expect(result.countIssues).toEqual([]);
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.ledgered).toHaveLength(2);
  });

  it('refuses a count that is not a positive integer', () => {
    // A shard is loaded through a dynamic import, so `tsc` never sees it — the
    // same reason the permanence flag is checked structurally. A count that
    // cannot be compared with the walk is worse than none: it reads as a
    // recorded number and answers nothing.
    for (const sites of [0, -1, 1.5, 'two' as unknown as number]) {
      const result = checkModuleBoundary({ sources: tree(TWICE) }, [
        shard('orders', { [key]: { sites, reason: REASON } }),
      ]);
      expect(result.countIssues, `sites: ${String(sites)}`).toHaveLength(1);
      expect(result.countIssues[0]).toContain('a site count is a positive integer');
    }
  });

  it('leaves an entry that describes no reach at all to the stale rule', () => {
    // Reporting it twice would name one defect two ways, and the name it
    // already has is the one the shards' own headers use.
    const result = checkModuleBoundary({ sources: tree('export class OrderService {}') }, [
      shard('orders', { [key]: { sites: 2, reason: REASON } }),
    ]);
    expect(result.stale).toEqual([key]);
    expect(result.countIssues).toEqual([]);
  });

  it('holds a permanent entry to the count on the same terms', () => {
    // Permanence answers "why does this edge stand", never "why does it stand
    // twice": a co-transactional seam that grows a second statement is worth
    // the question a draining one's growth gets.
    const permanent = {
      permanent: true,
      reason: 'A foreign key makes the seam co-transactional.',
      retiredBy: 'F4 gives `catalog` a package entry point that exports this seam.',
    } as const;
    const grown = checkModuleBoundary({ sources: tree(TWICE) }, [
      shard('orders', { [key]: permanent }),
    ]);
    expect(grown.permanentIssues).toEqual([]);
    expect(grown.countIssues).toHaveLength(1);
    expect(grown.countIssues[0]).toContain('records 1, the walk found 2 (+1)');

    const recorded = checkModuleBoundary({ sources: tree(TWICE) }, [
      shard('orders', { [key]: { ...permanent, sites: 2 } }),
    ]);
    expect(recorded.countIssues).toEqual([]);
    expect(recorded.permanentKeys).toEqual([key]);
  });

  it('counts the two predicates under one key, as the key already merged them', () => {
    // A statement and a builder over one table in one file are one entry
    // (issue #187) — and therefore two sites, which is the number the entry has
    // to record.
    const source = [
      "await em.getConnection().execute(`select id from products where id = ?`, [id]);",
      "await em.getKnex()('products').where('id', id);",
    ].join('\n');
    const sources = new Map([
      ['modules/orders/backend.ts', 'export function registerModule(ctx) {}'],
      ['modules/catalog/entities/product.entity.ts', "@Entity({ tableName: 'products' })\nexport class Product {}"],
      ['modules/orders/services/order-service.ts', source],
      ['db/migrations/20260101T000000_core_init.ts', 'this.addSql(`create table "order_items" ()`);'],
    ]);
    const sqlKey = `${ORDER_SERVICE}:sql:catalog/products`;
    const result = checkModuleBoundary({ sources, schema: sources }, [
      shard('orders', { [sqlKey]: { sites: 2, reason: REASON } }),
    ]);
    expect(result.violations).toEqual([]);
    expect(result.countIssues).toEqual([]);
    expect(result.ledgered).toHaveLength(2);
  });
});

describe('checkModuleBoundary — refusing a vacuous pass (FR-021)', () => {
  const READ_SOMETHING = {
    moduleFiles: ['modules/orders/a.ts', 'modules/catalog/b.ts'],
    registeredModules: ['orders', 'catalog'],
    ledgerDirectoryExists: true,
    entityTables: 220,
    migrationTables: 241,
  };

  it('reports a reason when the module walk returned nothing', () => {
    expect(vacuousReason({ ...READ_SOMETHING, moduleFiles: [] })).toMatch(
      /no module sources under src\/ — refusing to report a vacuous pass/,
    );
  });

  it('reports a reason when the walk returned a residue of the module tree', () => {
    // Issue #215. `src/apps` is the walk's second root, so a moved module tree
    // leaves this check reading five overlay files — non-empty, and every shard
    // an orphan. The orphan red is what hid it: the ledger is *meant* to drain,
    // and the day it does this reports `violations=0` over a tree it never
    // opened.
    expect(
      vacuousReason({
        ...READ_SOMETHING,
        moduleFiles: ['apps/example/modules/example_overlay/backend.ts'],
        registeredModules: ['orders', 'catalog'],
      }),
    ).toMatch(/produced none for 2 of the 2 registered modules \(catalog, orders\)/);
  });

  it('reports a reason when the ledger directory is missing', () => {
    expect(vacuousReason({ ...READ_SOMETHING, ledgerDirectoryExists: false })).toMatch(
      /ledger directory missing — refusing to report a vacuous pass/,
    );
  });

  it('reports a reason when the entity pass resolved no table', () => {
    expect(vacuousReason({ ...READ_SOMETHING, entityTables: 0 })).toMatch(
      /resolved no @Entity\(\) table/,
    );
  });

  it('reports a reason when the migration pass resolved no table', () => {
    // The pass that is *supposed* to be empty on a tree with no join tables is
    // exactly the pass whose silence means "entity-only, and blind to every
    // channel bridge". Each pass proves it looked, separately (issue #113).
    expect(vacuousReason({ ...READ_SOMETHING, migrationTables: 0 })).toMatch(
      /resolved no `create table` DDL/,
    );
  });

  it('reports no reason when it read all four', () => {
    expect(vacuousReason(READ_SOMETHING)).toBeNull();
  });

  it('refuses to load a ledger directory that is not there', async () => {
    await expect(loadLedgerShards(join(ledgerDirectory(), 'no-such-directory'))).rejects.toThrow(
      /refusing to report a vacuous pass/,
    );
  });
});

describe('the generated-file exemption is checked both ways', () => {
  it('reports an entry naming a file that is not there', () => {
    expect(generatedExemptionIssues(() => false)).not.toEqual([]);
  });

  it('reports an entry whose named generator is not there', () => {
    expect(generatedExemptionIssues((path) => !path.includes('scripts/'))).not.toEqual([]);
  });

  it('is silent when both ends exist in the real tree', () => {
    expect(generatedExemptionIssues()).toEqual([]);
  });
});

describe('the tree itself', () => {
  // **A budget sized for the work, not for a unit case** (issue #250). This
  // case is the CLI's whole run, once: the walk, every shard, and
  // `checkModuleBoundary` over the real tree, which parses every module source
  // and every migration with the TypeScript parser. Measured on 2026-11-07, on
  // a 16-thread machine at load average ~3.5: 24 s for the case (21.5 s of it
  // in `checkModuleBoundary`, most of that `ts.createSourceFile`), against
  // 21 s for `check:module-boundary` itself. The 30 s default left it red in
  // the complete suite at six workers while the check was right, and pinned to
  // one core shared with one busy process it takes 36 s. Nothing in it repeats,
  // so there is no repeated work to take out; what would make it cheaper is
  // parsing each source once across the check's passes, which is the check's
  // change and not this test's. 120 s is five times the idle measurement, the
  // same budget `module-package-manifest.test.ts` gives its one render of the
  // tree — it stays a bound, so a walk that stopped terminating still fails.
  const TREE_CHECK_BUDGET_MS = 120_000;

  it('has every cross-module reach ledgered, in its own shard', async () => {
    const layout = await resolveModuleLayout();
    const shards = await loadLedgerShards(ledgerDirectory());
    // **The whole input, from the function the CLI calls.** This block used to
    // walk through the shared collectors and then assemble its own
    // `ModuleBoundaryInput` from three of the seven fields, with a comment
    // saying the two "cannot come to disagree about the scan scope". They came
    // to disagree about the *record* instead: `modulePackages` absent means no
    // **bare** specifier resolves to a module, so feature 091's batch 10 added
    // the first bare-specifier ledger key
    // (`…/mod-credentials/admin-ui`), the CLI read `stale=0` over it, and this
    // assertion — blind to the reach that justifies the entry — called the entry
    // stale and took `master` red. Sharing the walk while re-deriving the record
    // is the same defect one layer in, so the record is shared too, and a field
    // added to `ModuleBoundaryInput` reaches this assertion by construction.
    //
    // The floors below stay, and stay this test's own: they are what says the
    // scan was not vacuous, which is the one thing a shared builder cannot
    // assert about itself.
    const scan = await scanModuleBoundaryTree(layout);
    const { adminSurfaces: admin, adminFiles, adminHostFiles, moduleFiles } = scan;
    const { sources, schema } = scan.input;
    expect(admin, 'no admin surfaces resolved — a vacuous pass').not.toBeNull();
    // **The admin *module* half is empty, and that is SC-007.** Every module's
    // admin screens now live in that module's package, so `admin.moduleRoot` is
    // `null` (feature 091, R16) and this walk has nothing to open; it read
    // `> 100` until batch 16 moved the last two directories. What says the scan
    // was not vacuous over `admin/src` is the **host** floor below — the half
    // that outlives the drain, which is the same move `check:admin-surface`'s
    // R18 makes with its own floors.
    //
    // Asserted as an exact zero rather than deleted, because that is two-way: a
    // surface directory reappearing under `admin/src` fails here, which is the
    // moment somebody has to decide whether it is the admin application's own
    // or a module's.
    expect(adminFiles.length, 'the admin module population is drained (SC-007)').toBe(0);
    // The host half joins on the same terms (feature 091, P1): `admin/src`
    // outside the module root, walked through the function the CLI calls rather
    // than through a second list of roots written here. A test that derived its
    // own population would be the defect !1182 measured in `i18n:hardcoded` —
    // script and companion disagreeing in opposite directions in one run.
    expect(
      adminHostFiles.length,
      'no admin host sources found — the host shard would read entirely stale',
    ).toBeGreaterThan(50);
    expect(sources.size, 'no module sources found — a vacuous pass').toBeGreaterThan(1000);
    // The module packages are in the record, and a run in which they are not is
    // exactly the blindness above: it reports every bare-specifier ledger entry
    // as stale, which reads as a repository defect and is a defect in the run.
    expect(
      scan.input.modulePackages?.size ?? 0,
      'no module package resolved — every bare specifier would read as third-party',
    ).toBeGreaterThan(0);
    // The schema walk is the wider of the two over the **backend**, which is
    // what this floor has always said: five of the tables it resolves are the
    // kernel's and 21 more are declared only by DDL under `src/db/migrations`,
    // which no module walk reaches. It is compared with the module half rather
    // than with `sources.size`, because the admin half joined the second and
    // the schema walk does not read `admin/` at all.
    //
    // **Compared over `.ts` on both sides** (feature 091, P7a/P7c). The schema
    // walk is `.ts`-only by construction — an entity and a `create table` are
    // never in a `.tsx` — while the module walk takes both extensions since P1,
    // so as module packages ship admin layers the module half overtakes a walk
    // that is genuinely wider over the population they share. Measured on this
    // tree: 1865 module files of which 162 are `.tsx`, against 1836 schema
    // files. The floor had already inverted before this merge request and was
    // red on `master`; P7a and P7c add eight `.tsx` and would have deepened it.
    // Comparing like with like restores what the sentence above says, and the
    // headroom that remains is exactly the backend the module walk cannot see.
    expect(schema.size, 'no schema sources found — a vacuous pass').toBeGreaterThan(
      moduleFiles.filter((file) => file.endsWith('.ts')).length,
    );

    // The two walks are complements within one source root, so no admin file
    // falls between them and none is read twice.
    expect(new Set([...adminFiles, ...adminHostFiles]).size).toBe(
      adminFiles.length + adminHostFiles.length,
    );

    // The migration rules run over the real tree on the CLI's own terms
    // (feature 097): the same closure, from the same generated index, and both
    // ledger directories loaded through the same shard loader. Without them this
    // assertion would report `violations=0` over a population it never analysed
    // — the input field's "absent means do not run" is a fixture's answer, not a
    // tree assertion's.
    const migrationLedgers = {
      undeclaredReferences: await loadLedgerShards(
        join(ledgerDirectory(), '..', 'migration-undeclared-references'),
      ),
      foreignWrites: await loadLedgerShards(
        join(ledgerDirectory(), '..', 'migration-foreign-writes'),
      ),
    };
    const result = checkModuleBoundary(
      {
        ...scan.input,
        dependencyClosures: dependencyClosures(
          await loadManifestDependencies(layout.manifestIndexPath),
        ),
      },
      shards,
      migrationLedgers,
    );
    // Issue #215 over the migration population: the module floor above is
    // satisfied by any file a registered module contributes, so a `migrations/`
    // walk that stopped resolving leaves every other number here intact.
    expect(result.migrationFiles, 'the walk opened no migration file').toBeGreaterThan(100);
    expect(
      result.migrationFindings.length,
      'no cross-module DML found in any migration — the rules judged nothing',
    ).toBeGreaterThan(0);
    for (const verdict of [result.undeclaredReferences, result.foreignWrites]) {
      expect(verdict.violations.map(migrationKeyOf)).toEqual([]);
      expect(verdict.stale).toEqual([]);
      expect(verdict.emptyShards).toEqual([]);
      expect(verdict.orphanShards).toEqual([]);
      expect(verdict.misfiledEntries).toEqual([]);
      expect(verdict.permanentIssues).toEqual([]);
      expect(verdict.countIssues).toEqual([]);
      expect(verdict.shardShapeIssues).toEqual([]);
    }
    expect(result.tableOwners.entityTables, 'entity pass resolved nothing').toBeGreaterThan(100);
    expect(result.tableOwners.migrationOnlyTables, 'migration pass added nothing').toBeGreaterThan(
      0,
    );
    expect(result.violations.map(keyOf)).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.emptyShards).toEqual([]);
    expect(result.orphanShards).toEqual([]);
    expect(result.misfiledEntries).toEqual([]);
    expect(result.permanentIssues).toEqual([]);
    expect(result.countIssues).toEqual([]);
    expect(result.shardShapeIssues).toEqual([]);
  }, TREE_CHECK_BUDGET_MS);

  it('scans the same files the CLI scans, and the walk is the shared one', async () => {
    // Both callers agree on the scan scope by construction rather than by two
    // similar walks — `check-container-imports.ts`' precedent. Since feature
    // 080's T040a the roots are resolved rather than spelled, so the count is
    // taken over the roots the layout answered with and a module that has left
    // `src/modules` is in both halves or in neither.
    //
    // `.tsx` counts since feature 091's Phase 4: a module's admin screen is one,
    // and Story 3 moves it into a module walk root. An independent counter that
    // stopped at `.ts` would have agreed with a walk that stopped there too,
    // which is the laundering the widening exists to refuse — so the second
    // author has to have learned the same thing.
    const layout = await resolveModuleLayout();
    const files = collectModuleFiles(layout.moduleWalkRoots);
    expect(layout.moduleWalkRoots.length).toBeGreaterThan(0);
    expect(files.length).toBe(
      layout.moduleWalkRoots.reduce((total, root) => total + countTypeScriptFiles(root), 0),
    );
  });
});

function countTypeScriptFiles(dir: string): number {
  let total = 0;
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const full = join(at, name);
      if (statSync(full).isDirectory()) {
        if (name === 'node_modules' || name === 'dist') continue;
        walk(full);
      } else if ((name.endsWith('.ts') || name.endsWith('.tsx')) && !name.endsWith('.d.ts')) {
        total += 1;
      }
    }
  };
  walk(dir);
  return total;
}

describe('the ledger shards on disk', () => {
  it('names a reason and the question that retires it, in every entry', async () => {
    const shards = await loadLedgerShards(ledgerDirectory());
    expect(shards.length).toBeGreaterThan(0);
    for (const loaded of shards) {
      for (const [key, entry] of Object.entries(loaded.entries)) {
        const where = `${loaded.moduleId}: ${key}`;
        if (isPermanent(entry)) {
          // A permanent entry is held to the opposite rule from a draining one
          // (D-77): it is not waiting for a merge request, so it has to name
          // what *would* retire it, and the sweep is not an answer.
          expect(permanentEntryIssue(key, entry), where).toBeNull();
        }
        // Whichever of the three forms it takes, an entry carries a sentence
        // and a count that can be compared with the walk (issue #267).
        expect(reasonOf(entry).length, where).toBeGreaterThan(20);
        expect(recordedSites(entry), where).not.toBeNull();
      }
    }
  });

  it('records a count only where the file reaches its target more than once', async () => {
    // The field is omittable, and the reason it may be is measured: 60 of the
    // 68 keys standing when it landed cover exactly one reach. An entry
    // spelling `sites: 1` says what omitting it says, so the two spellings
    // would drift apart on their own.
    //
    // **The floor is the ledger, not the counted subset**, and that correction
    // was forced by feature 080's T048: converting `orders`' two `inventory`
    // entity reaches into one port interface retired the last two keys in the
    // tree that carried a count, so a `counted.length > 0` floor started
    // failing on a tree in which every remaining reach is single-site — which
    // is the end state this ledger is draining towards, not a defect. What that
    // floor was protecting against is a run that read no shard at all, and that
    // is what is asserted here instead. The field's own two-way rule keeps its
    // red proofs above, over fixtures, where a tree with no multi-site entry
    // cannot make them vacuous.
    const shards = await loadLedgerShards(ledgerDirectory());
    const allEntries = shards.flatMap((loaded) => Object.entries(loaded.entries));
    expect(allEntries.length, 'no ledger entry read — a vacuous pass').toBeGreaterThan(0);
    const counted = allEntries
      .filter(([, entry]) => typeof entry !== 'string' && entry.sites !== undefined)
      .map(([key, entry]) => [key, recordedSites(entry)] as const);
    for (const [key, sites] of counted) expect(sites, key).toBeGreaterThan(1);
  });

  it('is a directory of module-named files, plus the host while it has host code', async () => {
    const layout = await resolveModuleLayout();
    const names = readdirSync(ledgerDirectory());
    expect(names.filter((name) => !name.endsWith('.ts'))).toEqual([]);
    const owners = new Set(
      collectModuleFiles(layout.moduleWalkRoots).map((file) => layout.moduleIdOfPath(file)),
    );
    // The admin application is a consumer too (feature 091, P1), and it earns a
    // shard on the check's own terms: `host` is legitimate exactly while the
    // walk produced an admin host file, which is what makes the shard an orphan
    // the day the drain finishes. Derived here through the same collector and
    // the same shared constant the check uses, never a name written down.
    const admin = await adminSurfacesOf(layout);
    if (collectAdminHostFiles(admin, layout.repoRoot).length > 0) owners.add(ADMIN_HOST_OWNER);
    expect(names.map((name) => name.replace(/\.ts$/, '')).filter((id) => !owners.has(id))).toEqual(
      [],
    );
  });

  it('reads the same text the check reads', () => {
    // A shard is source the check imports; if it stops exporting `entries` the
    // load fails loudly rather than reporting an empty ledger.
    for (const name of readdirSync(ledgerDirectory())) {
      expect(readFileSync(join(ledgerDirectory(), name), 'utf8')).toContain('export const entries');
    }
  });
});

/**
 * The shape a shard declares (issue #217).
 *
 * `payments` was typed `Readonly<Record<string, string>>`, and so were 28 other
 * shards — only the four that had already had to hold a permanent entry declared
 * `Readonly<Record<string, LedgerEntry>>`, so there was no majority to learn the
 * shape from. Both consequences were silent: a permanent entry could not be
 * *written* in such a file, so the one edge `payments_order_fk` holds
 * co-transactional claimed permanence in prose and counted toward `ledger-size`
 * as debt nothing would drain, and `permanentEntryIssue` — the rule that refuses
 * a permanence claim naming no retiring condition — had no field to run on.
 *
 * So the proofs below enter where the shard does, through `loadLedgerShards`
 * over files written to disk: a shard handed in as a record is already past the
 * only place the declared type exists.
 */
describe('a shard declares one entry type, and its permanence rule runs over it', () => {
  const PAYMENTS_SEAM =
    'modules/payments/services/receive-payment-handler.ts:orders/entities/order.entity';
  const ORDERS_SEAM = 'modules/orders/services/order-service.ts:catalog/entities/product.entity';

  /** One crossing file, plus the module markers that make its owner exist. */
  const sources = (crossing: 'payments' | 'orders'): Map<string, string> =>
    new Map([
      ['modules/orders/backend.ts', 'export function registerModule(ctx) {}'],
      ['modules/catalog/backend.ts', 'export function registerModule(ctx) {}'],
      ['modules/payments/backend.ts', 'export function registerModule(ctx) {}'],
      crossing === 'payments'
        ? ([
            'modules/payments/services/receive-payment-handler.ts',
            "import { Order } from '../../orders/entities/order.entity.js';",
          ] as [string, string])
        : ([
            'modules/orders/services/order-service.ts',
            "import { Product } from '../../catalog/entities/product.entity.js';",
          ] as [string, string]),
    ]);

  /**
   * Writes real shard files and loads them through the check's own loader.
   *
   * The directory sits inside the test tree so a shard's `import type` resolves
   * the way every shard in `scripts/ledgers/` does — the fixture is a shard, not
   * a file shaped like one.
   */
  async function loadWritten(files: Record<string, string>): Promise<LedgerShard[]> {
    const here = fileURLToPath(new URL('.', import.meta.url));
    const directory = mkdtempSync(join(here, LEDGER_SHARD_FIXTURE_PREFIX));
    try {
      for (const [name, body] of Object.entries(files)) {
        writeFileSync(join(directory, `${name}.ts`), body);
      }
      return await loadLedgerShards(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  const CANONICAL_SHARD = [
    "import type { LedgerEntry } from '../../../../scripts/check-module-boundary.js';",
    '',
    'export const entries: Readonly<Record<string, LedgerEntry>> = {',
    `  '${PAYMENTS_SEAM}': {`,
    '    permanent: true,',
    "    reason: '`payments_order_fk`, `on delete restrict`: the payment row and the order " +
      "status move in one transaction.',",
    "    retiredBy: '',",
    '  },',
    '};',
    '',
  ].join('\n');

  // The defect's own shape: the file `payments` shipped, with the seam its
  // string type forced into a sentence.
  const STRING_TYPED_SHARD = [
    'export const entries: Readonly<Record<string, string>> = {',
    `  '${PAYMENTS_SEAM}':`,
    "    'PERMANENT. `payments_order_fk` makes this co-transactional, so no cut retires it.',",
    '};',
    '',
  ].join('\n');

  it('runs the permanence rule over a shard loaded from disk', async () => {
    // The half that was unreachable while the file was string-typed: the entry
    // claims permanence, names no retiring condition, and is refused.
    const shards = await loadWritten({ payments: CANONICAL_SHARD });
    const result = checkModuleBoundary({ sources: sources('payments') }, shards);
    expect(result.shardShapeIssues).toEqual([]);
    expect(result.permanentKeys).toEqual([PAYMENTS_SEAM]);
    expect(result.permanentIssues).toEqual([
      `${PAYMENTS_SEAM} is permanent but names no retiring condition`,
    ]);
  });

  it('fails a shard typed `Readonly<Record<string, string>>`, as `payments` was', async () => {
    const shards = await loadWritten({ payments: STRING_TYPED_SHARD });
    const result = checkModuleBoundary({ sources: sources('payments') }, shards);
    expect(result.shardShapeIssues).toHaveLength(1);
    expect(result.shardShapeIssues[0]).toContain(
      'payments declares `Readonly<Record<string, string>>`',
    );
    // And what that typing cost, in the same run: the seam is ledgered as
    // ordinary debt, so it counts toward `ledger-size` and the permanence rule
    // never sees it — a claim spelled in prose is a reason like any other.
    expect(result.violations).toEqual([]);
    expect(result.permanentKeys).toEqual([]);
    expect(result.permanentIssues).toEqual([]);
  });

  it('fails a shard that declares no entry type at all', async () => {
    const shards = await loadWritten({
      orders: ['export const entries = {', `  '${ORDERS_SEAM}': 'F3 Phase C — orders.',`, '};', ''].join(
        '\n',
      ),
    });
    const result = checkModuleBoundary({ sources: sources('orders') }, shards);
    expect(result.shardShapeIssues).toHaveLength(1);
    expect(result.shardShapeIssues[0]).toContain('orders declares no entry type');
  });

  it('accepts the declaration however it is wrapped', () => {
    // Prettier breaks a long declaration across lines, so the comparison is on
    // normalised whitespace rather than on one spelling of it.
    expect(
      declaredEntryType('export const entries:\n  Readonly<Record<string, LedgerEntry>> = {};'),
    ).toBe(CANONICAL_SHARD_ENTRY_TYPE);
    expect(declaredEntryType('export const entries = {};')).toBeNull();
    expect(declaredEntryType('export const entries: Record<string, string> = {};')).toBe(
      'Record<string, string>',
    );
  });

  it('says nothing about a shard built in memory — it has no file to declare a type in', () => {
    // Every other fixture in this file hands in a record, and none of them is a
    // file that got its declaration wrong.
    expect(shardShapeIssue('orders', undefined)).toBeNull();
  });

  it('holds over the shards on disk, and every one of them carries its source', async () => {
    const shards = await loadLedgerShards(ledgerDirectory());
    expect(shards.length).toBeGreaterThan(0);
    expect(shards.filter((loaded) => (loaded.source ?? '') === '')).toEqual([]);
    expect(
      shards
        .map((loaded) => shardShapeIssue(loaded.moduleId, loaded.source))
        .filter((issue) => issue !== null),
    ).toEqual([]);
  });
});
