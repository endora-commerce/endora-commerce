import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_DIGEST_LENGTH } from '@endora-commerce/test-kit/database';
import {
  MIGRATION_SOURCE_ROOTS,
  TEMPLATE_SEED_SOURCES,
  generatedStepSources,
  migrationSourceRoots,
  relativeImportClosure,
  templateIdentity,
  type MigrationSourceRoot,
} from '../../template-identity.js';
import { templateTaxIdScope } from '../../template-seed.js';
import {
  configuredMigrations,
  type RegisteredMigration,
} from '../../../src/db/configured-migrations.js';

/**
 * The configured set, read once for this file.
 *
 * It is an async factory since feature 080's T033: an installed extension
 * package's migrations are discovered at runtime (D-119/D-155), so the merged
 * order cannot be a module-level constant. `configuredMigrations()` memoises,
 * so asking here and asking inside `templateIdentity()` is one answer.
 */
const configured = await configuredMigrations();
const MIGRATION_NAMES = configured.names;
const REGISTERED_MIGRATIONS = configured.registered;

/**
 * Issue #289 — what makes this run's migration template *this run's*.
 *
 * Two halves, and both are proven over a real tree rather than over a value
 * somebody handed the last function in the chain (issue #130): the digest is
 * computed from files on disk, so the fixtures here are directories, and the
 * refusals are proven by trees that are genuinely short of what they claim.
 *
 * The **origin** half is the same defect one layer out (T030b). The floor used
 * to be one comparison against one total, and the tree carries a file of slack
 * — `quote_requests/migrations/status-mapping.ts`, a helper §4 of the naming
 * convention permits — so a registered migration whose file the walk cannot
 * reach was absorbed by it: two platforms that differ in a package's migration
 * computed one digest and shared one template. Every fixture below that names
 * an origin is about that, and the helper appears in them on purpose.
 *
 * No database and no service — this is the reading half.
 */

const BACKEND_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** A package's migrations, wherever an installed one puts them (D-106.2). */
const PACKAGE_ROOT: MigrationSourceRoot = {
  origin: 'external',
  path: 'packages',
  kind: 'module-tree',
};

const WITH_PACKAGES: readonly MigrationSourceRoot[] = [...MIGRATION_SOURCE_ROOTS, PACKAGE_ROOT];

function core(name: string): RegisteredMigration {
  return { name, origin: 'core' };
}

function external(name: string): RegisteredMigration {
  return { name, origin: 'external' };
}

interface FixtureTree {
  /** Core migration sources, one file each, named `2026010<i>T000000_core_probe.ts`. */
  readonly migrations?: readonly string[];
  /**
   * Non-migration `.ts` files inside a `migrations/` directory — the shape the
   * naming convention's §4 allows and the real tree has exactly one of.
   */
  readonly helpers?: readonly string[];
  /** Package-origin migration sources, under `packages/<name>/migrations/`. */
  readonly packaged?: readonly string[];
  readonly seedSources?: boolean;
}

/**
 * The `core` origin's directory root, relative to the tree the walk is given.
 *
 * Derived rather than spelled, because it moved: it was `src/db/migrations`
 * until `specs/110-instance-repository/` T116 put the twelve in the platform
 * package, so it is now `../packages/platform/src/migrations` — a path that
 * **leaves** the tree it is joined to, which is why the fixture roots itself one
 * directory in (see {@link fixtureTree}). Taking it from
 * `MIGRATION_SOURCE_ROOTS` is what keeps these refusals proving something about
 * the real derivation rather than about a literal that agrees with itself.
 */
const CORE_DIRECTORY_ROOT = ((): string => {
  const root = MIGRATION_SOURCE_ROOTS.find(
    (candidate) => candidate.origin === 'core' && candidate.kind === 'directory',
  );
  if (root === undefined) {
    throw new Error(
      'MIGRATION_SOURCE_ROOTS declares no `core` directory root, so these fixtures have ' +
        'nowhere to write a core migration and every refusal below would fire for the ' +
        'wrong reason.',
    );
  }
  return root.path;
})();

/**
 * A fixture checkout, with the tree the walk is pointed at **one directory in**.
 *
 * The roots are `backend/`-relative and one of them now escapes it, so a fixture
 * rooted at the tmpdir itself would write the `core` directory into `/tmp`,
 * shared between runs. The tmpdir is therefore the checkout and the returned
 * root is its `backend/`, exactly as in the real tree.
 */
const FIXTURE_CHECKOUTS: string[] = [];

async function fixtureTree(options: FixtureTree): Promise<string> {
  const checkout = await mkdtemp(join(tmpdir(), 'b2b-289-'));
  FIXTURE_CHECKOUTS.push(checkout);
  const root = join(checkout, 'backend');
  await mkdir(join(root, CORE_DIRECTORY_ROOT), { recursive: true });
  for (const [index, content] of (options.migrations ?? []).entries()) {
    await writeFile(
      join(root, CORE_DIRECTORY_ROOT, `2026010${index}T000000_core_probe.ts`),
      content,
    );
  }
  const helpers = options.helpers ?? [];
  if (helpers.length > 0)
    await mkdir(join(root, 'src/modules/quotes/migrations'), { recursive: true });
  for (const [index, content] of helpers.entries()) {
    await writeFile(
      join(root, `src/modules/quotes/migrations/status-mapping-${index}.ts`),
      content,
    );
  }
  for (const [index, content] of (options.packaged ?? []).entries()) {
    await mkdir(join(root, 'packages/vendor-loyalty/migrations'), { recursive: true });
    await writeFile(
      join(root, `packages/vendor-loyalty/migrations/2026020${index}T000000_loyalty_probe.ts`),
      content,
    );
  }
  if (options.seedSources !== false) {
    for (const declared of TEMPLATE_SEED_SOURCES) {
      await mkdir(join(root, declared, '..'), { recursive: true });
      await writeFile(join(root, declared), '// a seed source');
    }
  }
  return root;
}

describe('the migration set this run has', () => {
  it('is read from the tree, and says what it read', async () => {
    const identity = await templateIdentity();

    expect(identity.digest).toMatch(new RegExp(`^[0-9a-f]{${TEMPLATE_DIGEST_LENGTH}}$`));
    // The order the ORM config runs, not a second spelling of it.
    expect(identity.migrations).toEqual(MIGRATION_NAMES);
    // Every registered migration has a file, so the walk is never short of the
    // registry — that reconciliation is the refusal proven below.
    expect(identity.migrationFiles).toBeGreaterThanOrEqual(MIGRATION_NAMES.length);
    // `specs/177-tax-id-scope/` R-16: a `per-tree-root` run also records the
    // scope as one `env:` source, proven by the scope case below.
    const envSources = identity.sources.filter((source) => source.path.startsWith('env:')).length;
    expect(envSources).toBe(templateTaxIdScope() === 'global' ? 0 : 1);
    expect(identity.sources.length).toBe(
      identity.migrationFiles + TEMPLATE_SEED_SOURCES.length + envSources,
    );
  });

  it('floors every origin the registry names, on its own', async () => {
    const identity = await templateIdentity();

    // Derived from the registry on every run, never a number written here: the
    // day a package contributes migrations, this expectation grows an origin
    // rather than going quietly stale.
    for (const population of identity.origins) {
      const registered = REGISTERED_MIGRATIONS.filter(
        (migration) => migration.origin === population.origin,
      ).length;
      expect(population.registered).toBe(registered);
      expect(population.migrationFiles).toBeGreaterThanOrEqual(registered);
    }
    expect(identity.origins.map((population) => population.origin)).toEqual([
      ...new Set(REGISTERED_MIGRATIONS.map((migration) => migration.origin)),
    ]);
  });

  it('counts the helper §4 permits as a source and not as a migration', async () => {
    const identity = await templateIdentity();
    // `backend/`-relative, which since feature 080's T040b leaves the repository
    // root: `quote_requests` is a module package and its §4 helper went with it.
    const helper = '../packages/modules/quote_requests/src/migrations/status-mapping.ts';

    // It is read — a migration is free to import it, so its content decides
    // what a template holds — and it is not one, so it settles no floor.
    expect(existsSync(join(BACKEND_ROOT, helper))).toBe(true);
    expect(identity.sources.map((source) => source.path)).toContain(helper);
    const coreOrigin = identity.origins.find((population) => population.origin === 'core');
    expect(coreOrigin?.sourceFiles).toBeGreaterThan(coreOrigin?.migrationFiles ?? 0);
  });

  it('is stable, so two invocations of one tree share a template', async () => {
    const [first, second] = await Promise.all([templateIdentity(), templateIdentity()]);
    expect(second.digest).toBe(first.digest);
  });

  it('folds in every file that seeds a template, and every one of them exists', async () => {
    // A declared seed source that has been renamed away must fail loudly, not
    // silently drop out of the identity — see the refusal below. This half is
    // the ledger's other direction: the paths are real today.
    for (const declared of TEMPLATE_SEED_SOURCES) {
      expect(existsSync(join(BACKEND_ROOT, declared))).toBe(true);
    }
    const identity = await templateIdentity();
    for (const declared of TEMPLATE_SEED_SOURCES) {
      expect(identity.sources.map((source) => source.path)).toContain(declared);
    }
  });

  /**
   * `specs/177-tax-id-scope/` R-16 — `ORGANIZATIONS_TAX_ID_SCOPE=per-tree-root`
   * builds a template in that scope, so it must be a template of its own: a
   * clone of the `global` one would run the per-tree-root job in `global`.
   */
  it('moves with the tax-ID scope the template is built in, and refuses an unknown one', async () => {
    const previous = process.env['ORGANIZATIONS_TAX_ID_SCOPE'];
    try {
      delete process.env['ORGANIZATIONS_TAX_ID_SCOPE'];
      const unset = await templateIdentity();
      process.env['ORGANIZATIONS_TAX_ID_SCOPE'] = 'global';
      expect((await templateIdentity()).digest).toBe(unset.digest);
      process.env['ORGANIZATIONS_TAX_ID_SCOPE'] = 'per-tree-root';
      const perTreeRoot = await templateIdentity();
      expect(perTreeRoot.digest).not.toBe(unset.digest);
      expect(perTreeRoot.sources.map((source) => source.path)).toContain('env:ORGANIZATIONS_TAX_ID_SCOPE');
      process.env['ORGANIZATIONS_TAX_ID_SCOPE'] = 'per-branch';
      await expect(templateIdentity()).rejects.toThrow(/not a tax-ID scope/);
    } finally {
      if (previous === undefined) delete process.env['ORGANIZATIONS_TAX_ID_SCOPE'];
      else process.env['ORGANIZATIONS_TAX_ID_SCOPE'] = previous;
    }
  });
});

describe('a template is never identified from less than it holds', () => {
  const trees: string[] = [];

  afterAll(async () => {
    // Both lists: the `core` directory root escapes the tree the walk is given,
    // so a fixture's files are not all under the path it returns, and the
    // checkout that holds them is registered by `fixtureTree` itself rather
    // than inferred from a path shape here.
    for (const tree of [...trees, ...FIXTURE_CHECKOUTS]) {
      await rm(tree, { recursive: true, force: true });
    }
  });

  it('refuses a walk that came back short of the registry, naming the origin', async () => {
    // The shape that would reintroduce the defect: a digest over a partial read
    // names a template that holds more than the digest accounts for, which is
    // how two different platforms come to share one database.
    const root = await fixtureTree({ migrations: ['create table a ();'] });
    trees.push(root);
    await expect(
      templateIdentity({
        root,
        migrations: [core('MigrationOne'), core('MigrationTwo'), core('MigrationThree')],
      }),
    ).rejects.toThrow(/'core' migration origin came up short by 2/);
  });

  it('refuses an origin whose sources it cannot see, and says which', async () => {
    // T030b, the live shape: the walk reaches the core tree and nothing else,
    // so a package's migration is registered, ordered, applied — and invisible
    // to the digest. One file of slack (the helper) is all it took to absorb
    // it, because the floor was one comparison against one total.
    const root = await fixtureTree({
      migrations: ['create table a ();'],
      helpers: ['export const map = {};'],
    });
    trees.push(root);
    await expect(
      templateIdentity({ root, migrations: [core('MigrationOne'), external('MigrationLoyalty')] }),
    ).rejects.toThrow(/'external' migration origin came up short by 1/);
  });

  it("does not let one origin's surplus cover another origin's shortfall", async () => {
    // Three core files against one core registration is a surplus of two — and
    // it settles nothing for the origin that is short, which is the whole
    // reason the floor is per origin rather than one bigger number.
    const root = await fixtureTree({
      migrations: ['create table a ();', 'create table b ();', 'create table c ();'],
      helpers: ['export const map = {};'],
    });
    trees.push(root);
    await expect(
      templateIdentity({
        root,
        migrations: [
          core('MigrationOne'),
          external('MigrationLoyaltyOne'),
          external('MigrationLoyaltyTwo'),
        ],
      }),
    ).rejects.toThrow(/'external' migration origin came up short by 2/);
  });

  it('never lets a helper settle a floor, however many of them there are', async () => {
    // The exclusion is about what the file *is* — the naming convention's §1
    // recognizer says it is not a migration — and not about the count working
    // out. Three helpers against one missing migration still refuses.
    const root = await fixtureTree({
      migrations: ['create table a ();'],
      helpers: ['export const a = 1;', 'export const b = 2;', 'export const c = 3;'],
    });
    trees.push(root);
    await expect(
      templateIdentity({ root, migrations: [core('MigrationOne'), core('MigrationTwo')] }),
    ).rejects.toThrow(/'core' migration origin came up short by 1/);
  });

  it('reads a helper into the digest even though it counts toward no floor', async () => {
    const root = await fixtureTree({
      migrations: ['create table a ();'],
      helpers: ['export const map = {};'],
    });
    trees.push(root);
    const identity = await templateIdentity({ root, migrations: [core('MigrationOne')] });

    expect(identity.sources.map((source) => source.path)).toContain(
      'src/modules/quotes/migrations/status-mapping-0.ts',
    );
    expect(identity.origins).toEqual([
      { origin: 'core', registered: 1, migrationFiles: 1, sourceFiles: 2 },
    ]);
  });

  it('refuses a declared seed source it cannot read', async () => {
    const root = await fixtureTree({ migrations: ['create table a ();'], seedSources: false });
    trees.push(root);
    await expect(templateIdentity({ root, migrations: [core('MigrationOne')] })).rejects.toThrow(
      /template seed source/,
    );
  });

  it('moves when a migration changes under an unchanged name', async () => {
    // The defect, at the level the digest sees it: same name, same position,
    // different SQL. Names alone cannot tell these two trees apart.
    const before = await fixtureTree({ migrations: ["insert into x values ('a');"] });
    const after = await fixtureTree({ migrations: ["insert into x values ('b');"] });
    trees.push(before, after);

    const one = await templateIdentity({ root: before, migrations: [core('MigrationOne')] });
    const other = await templateIdentity({ root: after, migrations: [core('MigrationOne')] });
    expect(other.digest).not.toBe(one.digest);
  });

  it('moves when a *package* migration changes under an unchanged name', async () => {
    // The same sentence with the origin changed, which is the one the total
    // floor could not say: two platforms differing only in what a package's
    // migration does are two platforms, and they may not share a template.
    const set = [core('MigrationOne'), external('MigrationLoyaltyProbe')];
    const before = await fixtureTree({
      migrations: ['create table a ();'],
      helpers: ['export const map = {};'],
      packaged: ["insert into x values ('a');"],
    });
    const after = await fixtureTree({
      migrations: ['create table a ();'],
      helpers: ['export const map = {};'],
      packaged: ["insert into x values ('b');"],
    });
    trees.push(before, after);

    const one = await templateIdentity({
      root: before,
      migrations: set,
      sourceRoots: WITH_PACKAGES,
    });
    const other = await templateIdentity({
      root: after,
      migrations: set,
      sourceRoots: WITH_PACKAGES,
    });
    expect(other.digest).not.toBe(one.digest);
  });

  it('reads a package root the instance holds, and records it by name@version', async () => {
    // T033's half of D-155.5: the `external` root exists now, and it is a
    // directory inside an instance's `node_modules` rather than a path under
    // `backend/`. What the digest records for it is `<name>@<version>/…`,
    // because the on-disk path is a property of the instance — a tmpdir here, a
    // container mount in production — and recording that would give one package
    // a different digest in every instance and disable template reuse.
    const instance = await mkdtemp(join(tmpdir(), 'b2b-t033-instance-'));
    trees.push(instance);
    const packageMigrations = join(instance, 'node_modules/@vendor/mod-loyalty/dist/migrations');
    await mkdir(packageMigrations, { recursive: true });
    await writeFile(
      join(packageMigrations, '20260821T120000_loyalty_init.js'),
      'export class Migration20260821T120000LoyaltyInit {}\n',
    );
    await writeFile(join(packageMigrations, 'index.js'), 'export const migrations = [];\n');

    const root = await fixtureTree({ migrations: ['create table a ();'] });
    trees.push(root);
    const roots = await migrationSourceRoots([
      {
        packageName: '@vendor/mod-loyalty',
        version: '4.2.0',
        migrationsDirectory: packageMigrations,
      },
    ]);
    const identity = await templateIdentity({
      root,
      migrations: [core('MigrationOne'), external('Migration20260821T120000LoyaltyInit')],
      sourceRoots: roots,
    });

    const paths = identity.sources.map((source) => source.path);
    expect(paths).toContain('@vendor/mod-loyalty@4.2.0/20260821T120000_loyalty_init.js');
    // `index.js` is read — a migration may import it — and is not a migration,
    // so it settles no floor. Same rule the core helper follows.
    expect(paths).toContain('@vendor/mod-loyalty@4.2.0/index.js');
    expect(paths.some((path) => path.startsWith(instance))).toBe(false);
    expect(identity.origins).toContainEqual({
      origin: 'external',
      registered: 1,
      migrationFiles: 1,
      sourceFiles: 2,
    });
  });

  it('gives two versions of one package two digests', async () => {
    // The identity half, which the class names alone cannot carry: a package
    // that republishes the same class with a different body is a different
    // platform, and `name@version` is what says so.
    const root = await fixtureTree({ migrations: ['create table a ();'] });
    trees.push(root);
    const set = [core('MigrationOne'), external('Migration20260821T120000LoyaltyInit')];

    const digests: string[] = [];
    for (const version of ['1.0.0', '1.0.1']) {
      const instance = await mkdtemp(join(tmpdir(), 'b2b-t033-version-'));
      trees.push(instance);
      const dir = join(instance, 'migrations');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, '20260821T120000_loyalty_init.js'),
        'export class Migration20260821T120000LoyaltyInit {}\n',
      );
      const roots = await migrationSourceRoots([
        { packageName: '@vendor/mod-loyalty', version, migrationsDirectory: dir },
      ]);
      digests.push(
        (await templateIdentity({ root, migrations: set, sourceRoots: roots })).digest,
      );
    }

    expect(digests[0]).not.toBe(digests[1]);
  });

  it('refuses an external root that says nothing about how to record itself', async () => {
    const root = await fixtureTree({ migrations: ['create table a ();'] });
    trees.push(root);
    // Absolute, no `recordAs`: every instance would compute a different digest
    // for the same package and no two runs would ever share a template.
    await expect(
      templateIdentity({
        root,
        migrations: [core('MigrationOne')],
        sourceRoots: [
          ...MIGRATION_SOURCE_ROOTS,
          { origin: 'external', path: tmpdir(), kind: 'directory', sourceExtension: '.js' },
        ],
      }),
    ).rejects.toThrow(/declares no 'recordAs'/);
  });

  it('does not move because the tree sits somewhere else on disk', async () => {
    // Every agent runs from a worktree of their own. Two checkouts of one
    // commit must share a template, so the paths that go into the digest are
    // relative to `backend/` and never absolute. Proven with a package origin
    // in the set as well: a floor that made every run unique would disable
    // template reuse and make every invocation pay a full migration pass.
    const set = [core('MigrationOne'), external('MigrationLoyaltyProbe')];
    const contents = {
      migrations: ['create table a ();'],
      helpers: ['export const map = {};'],
      packaged: ['create table loyalty ();'],
    };
    const here = await fixtureTree(contents);
    const there = await fixtureTree(contents);
    trees.push(here, there);

    expect(
      (await templateIdentity({ root: there, migrations: set, sourceRoots: WITH_PACKAGES })).digest,
    ).toBe(
      (await templateIdentity({ root: here, migrations: set, sourceRoots: WITH_PACKAGES })).digest,
    );
  });
});

describe('the harness reads the order the platform runs', () => {
  it('takes it from the module the ORM config assigns, not from a copy', async () => {
    // `src/db/configured-migrations.ts` exists so that reading the order does
    // not mean importing the ORM config, which captures `DATABASE_URL` at
    // import — the parent process reads this before it knows which database
    // this run will migrate.
    // The config is a factory since T033 — it merges an installed package's
    // migrations, which cannot be known at import — so this awaits it. What the
    // assertion says is unchanged and is the check that matters: a config that
    // stopped merging, or that grew a merge of its own, goes red here.
    const { default: config } = await import('../../../src/db/mikro-orm.config.js');
    const options = await config();
    expect((options.migrations?.migrationsList ?? []).map((entry) => entry.name)).toEqual(
      MIGRATION_NAMES,
    );
    // Importing the config imports every module's composition, cold: about 17 s alone on a
    // developer machine, and past the suite's 30 s under `test:unit:fast`'s parallel load once
    // spec 213 PR-7 added the reconcile. The assertion is unchanged; only the wait is longer.
  }, 90_000);

  it('reads the origin each registered migration declared, in that order', async () => {
    // The floor is per origin, so the order alone is not enough input: the
    // registry's own `origin` is what says which floor a migration counts
    // toward, and the committed core registry declares none, meaning 'core'.
    const { MIGRATION_REGISTRY } = await import('../../../src/db/migrations-registry.generated.js');
    expect(REGISTERED_MIGRATIONS.map((migration) => migration.name)).toEqual(MIGRATION_NAMES);
    expect(new Set(REGISTERED_MIGRATIONS.map((migration) => migration.origin))).toEqual(
      new Set(MIGRATION_REGISTRY.map((entry) => entry.origin ?? 'core')),
    );
  });
});

/**
 * `specs/190-overlay-full-modules/` FR-039 – FR-040 (T077) — a deployment whose
 * overlay modules ship migrations is a different platform, so a test that
 * selects it in-process gets a template of its own, and a bare-core test in the
 * same process keeps the bare-core one. No suite leg runs with the deployment
 * selected (OR-13); the few tests that need overlay tables ask for it here.
 *
 * `example` ships `overlay_notes_fixture`, the reference overlay module that owns
 * a table, so its identity holds one origin more than bare core's.
 */
describe('a deployment selected in-process is identified as its own platform', () => {
  const EXAMPLE: NodeJS.ProcessEnv = { ...process.env, DEPLOYMENT: 'example' };
  const BARE: NodeJS.ProcessEnv = { ...process.env, DEPLOYMENT: '' };

  it('`DEPLOYMENT=example` digests differently from bare core, and bare core keeps its digest', async () => {
    const bare = await templateIdentity({ env: BARE });
    const example = await templateIdentity({ env: EXAMPLE });
    const bareAgain = await templateIdentity({ env: BARE });

    expect(example.digest).not.toBe(bare.digest);
    expect(bareAgain.digest).toBe(bare.digest);
    expect(bare.origins.map((population) => population.origin)).not.toContain('overlay');
  });

  it('floors the overlay migrations as their own origin, read from the overlay module itself', async () => {
    const example = await templateIdentity({ env: EXAMPLE });
    const overlay = example.origins.find((population) => population.origin === 'overlay');
    expect(overlay).toBeDefined();
    expect(overlay!.registered).toBeGreaterThan(0);
    expect(overlay!.migrationFiles).toBe(overlay!.registered);
    expect(example.sources.map((source) => source.path)).toContainEqual(
      expect.stringMatching(/^src\/apps\/example\/modules\/overlay_notes_fixture\/migrations\/\d{8}T\d{6}_overlay_notes_fixture_[a-z0-9_]+\.ts$/),
    );
    expect(example.migrations).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Migration\d{8}T\d{6}OverlayNotesFixture/)]),
    );
  });

  it('identifies a generated schema-extension step by its name and the generator, not by a file (FR-065)', async () => {
    // `overlay_notes_fixture` declares an `x_*` column, so `example` registers a
    // step no file holds: its class is synthesised from the declarations, whose
    // hash its name carries. It is floored at zero, and what turns those
    // declarations into DDL is read into the digest instead.
    const example = await templateIdentity({ env: EXAMPLE });
    const generated = example.origins.find((population) => population.origin === 'generated');
    expect(generated).toEqual({ origin: 'generated', registered: 1, migrationFiles: 0, sourceFiles: 0 });
    expect(example.migrations).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Migration10000101T000000OverlayNotesFixtureSchemaExtensions[0-9a-f]{12}$/)]),
    );
    expect(example.sources.map((source) => source.path)).toEqual(
      expect.arrayContaining([expect.stringMatching(/schema-extension-migration\.ts$/)]),
    );
    const bare = await templateIdentity({ env: BARE });
    expect(bare.origins.map((population) => population.origin)).not.toContain('generated');
    expect(bare.sources.map((source) => source.path)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/schema-extension-migration\.ts$/)]),
    );
  });

  it('digests every file the generated step imports, transitively, so a naming change is a new template (issue #1945)', async () => {
    const example = await templateIdentity({ env: EXAMPLE });
    const digested = new Set(example.sources.map((source) => source.path));
    for (const source of await generatedStepSources()) expect(digested).toContain(source.recorded);
    // The two the hand-kept list missed: the physical column naming the DDL is
    // written under lives here, not in the step.
    expect(digested).toContain('../packages/platform/src/kernel/schema-extensions/naming.ts');
    expect(digested).toContain('../packages/platform/src/kernel/schema-extensions/define.ts');
  });
});

/**
 * Issue #1945 — the generated step's sources were a hand-kept list of two, and
 * the column naming it depends on (`define.ts`, `naming.ts`) was never on it, so
 * a naming change reused a stale template.
 *
 * The closure property is checked here with a parser of the test's own, not the
 * one the harness uses: a file the digest holds that imports a file it does not
 * hold is the defect, whichever way the list came to be short.
 */
describe("the generated step's digested sources are its whole import closure within the package", () => {
  /** `./x.js` → the `.ts` beside it, the way the platform's sources spell their imports. */
  function resolveRelative(from: string, specifier: string): string {
    const target = resolve(dirname(from), specifier);
    for (const candidate of [
      target.replace(/\.js$/, '.ts'),
      target.replace(/\.js$/, '.tsx'),
      target,
      `${target}.ts`,
      join(target, 'index.ts'),
    ]) {
      if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
    }
    throw new Error(`${from} imports ${specifier}, which resolves to no source file`);
  }

  const RELATIVE_SPECIFIER =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;

  it('is closed: every relative import of a digested step source is digested as well', async () => {
    const sources = await generatedStepSources();
    const digested = new Set(sources.map((source) => source.absolute));
    expect(digested.size).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const file of digested) {
      for (const match of readFileSync(file, 'utf8').matchAll(RELATIVE_SPECIFIER)) {
        const imported = resolveRelative(file, match[1]!);
        if (!digested.has(imported)) missing.push(`${file} → ${imported}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('follows import type, re-exports and dynamic imports, and ignores bare specifiers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'b2b-1945-'));
    try {
      await mkdir(join(root, 'db'), { recursive: true });
      await mkdir(join(root, 'kernel/naming'), { recursive: true });
      await writeFile(
        join(root, 'db/step.ts'),
        "import { z } from 'zod';\nimport type { T } from '../kernel/types.js';\n" +
          "import {\n  a,\n} from './sql.js';\nexport const x = () => import('../kernel/naming/index.js');\n",
      );
      await writeFile(join(root, 'db/sql.ts'), "export * from '../kernel/define.js';\n");
      await writeFile(join(root, 'kernel/types.ts'), 'export type T = string;\n');
      await writeFile(join(root, 'kernel/define.ts'), "import './side-effect.js';\nexport const a = 1;\n");
      await writeFile(join(root, 'kernel/side-effect.ts'), 'export {};\n');
      await writeFile(join(root, 'kernel/naming/index.ts'), 'export const n = 1;\n');
      await writeFile(join(root, 'kernel/unrelated.ts'), 'export const u = 1;\n');

      expect(await relativeImportClosure(root, ['db/step.ts'])).toEqual([
        'db/sql.ts',
        'db/step.ts',
        'kernel/define.ts',
        'kernel/naming/index.ts',
        'kernel/side-effect.ts',
        'kernel/types.ts',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a relative import it cannot resolve, and one that leaves the package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'b2b-1945-'));
    try {
      await writeFile(join(root, 'step.ts'), "import { gone } from './gone.js';\n");
      await expect(relativeImportClosure(root, ['step.ts'])).rejects.toThrow(/gone\.js/);
      await writeFile(join(root, 'step.ts'), "import { out } from '../outside.js';\n");
      await expect(relativeImportClosure(root, ['step.ts'])).rejects.toThrow(/leaves/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
