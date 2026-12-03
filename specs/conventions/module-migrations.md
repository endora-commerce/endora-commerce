# Migrations (feature 065)

**Open this before writing a migration, adding an `@Entity()` class, or touching execution
order** — and before assuming there is a number to pick, because there is not. One of the
bodies `AGENTS.md` routes to; it is the single home for these rules, so never restate them in
`AGENTS.md` or in a tool-specific pointer file.

There is **no repo-wide sequential migration number**. Never write "the next free `NNN_*`
number", never pick a number, never edit an execution list.

1. **Scaffold it** — `pnpm --filter backend run migration:new -- --module <id> --name <slug>`.
   The file lands in the module's own `migrations/` directory, **resolved** rather than
   spelled: `--module core` is the **platform's** own `migrations/` directory — the twelve
   cross-cutting migrations moved there with `specs/110-instance-repository/` T116, beside
   the `./migrations` barrel that publishes them — and a module package's is the directory
   its own `exports` map publishes as `./migrations`. This step read
   *"`backend/src/modules/<id>/migrations/`"* while the scaffolder rejected all 67 module
   ids with `Valid ids are: core.`, because that is where the tool looked and F4 had emptied
   it. The path is not written into the tool at either end: the scaffolder resolves the
   platform by its own `endora.type: "platform"` declaration and refuses a checkout that
   has none, because a fallback to the old directory would write a migration the generator
   no longer walks — and an unregistered migration does not run. The file is named
   `<YYYYMMDDTHHmmss>_<module-segment>_<slug>.ts` with a UTC timestamp. The class name is derived mechanically from the filename
   (`Migration<STAMP><PascalCaseTail>`); it is the name persisted in `mikro_orm_migrations`,
   so never rename an applied class. **The tail must begin with the owning module's
   segment** (`orders` → `Migration…Orders…`, `_i18n` → `Migration…I18n…`, core →
   `Migration…Core…`) — that is what makes a class name unique across every module the
   platform can compose, including one installed from a package. `orderMigrations` refuses a
   violation as `unscoped-name` and `check:naming` refuses one in the core tree.
   **An overlay module's form** (`specs/190-overlay-full-modules/` FR-056, FR-057): here,
   `--module <overlay-id>` writes into `backend/src/apps/<deployment>/modules/<id>/migrations/`
   — `DEPLOYMENT`, when set, is the only deployment looked in, and an id two deployments hold
   is refused without it; in an instance, `endora new migration <id> --name <slug>` writes into
   `apps/<deployment>/modules/<id>/migrations/` of the deployment `.env` selects and refuses an
   id that is not an overlay module of it, since an installed package's migrations are its
   author's. Both name the file with one implementation,
   `@endora-commerce/cli/lib/migration-naming.js`, clamped above `BASELINE_THROUGH`, and
   `endora new module --entities` names an overlay's first migration with it too. There is no
   step 2 for either: an overlay's `migrations/` is read file by file at runtime and never
   emitted into the registry (D-104) — `composer:generate` validates it and emits nothing.
2. **Register it** — run `pnpm --filter backend run composer:generate` and commit
   **`backend/src/db/migrations-registry.generated.ts`** alongside the migration. The
   registry is generated from a filesystem walk (feature 071, F2) and replaced the
   hand-ordered `migrationsList` in `mikro-orm.config.ts`; never edit it by hand. An
   unregistered migration does not run; `test/unit/db/migrations-registry.test.ts` and
   `overlay:check` both fail the build for a stale artefact.
3. **Do not order by hand, and do not order by timestamp.** Declaration order in the
   registry has no effect — and there is nothing to reorder, since regenerating restores it.
   Execution order is computed by `@endora-commerce/platform/db`'s `migration-order.ts`
   (feature 081): a frozen
   historical prefix, then **module by module** in a topological order of the manifest
   `dependencies` graph, each module's migrations contiguous and ascending by timestamp. So a
   **timestamp orders a module's own migrations and nothing else** — two modules may legally
   share one, and moving a stamp cannot change a cross-module position. If `db:fresh` fails on
   ordering, the answer is always the manifest `dependencies` of the module that owns the
   referencing table. The 45-day correction horizon, the dependency-inversion edges and the
   `unresolvable-order` failure are gone; a dependency **cycle** is now a reported diagnostic
   rather than a boot failure — because the graph is the primary ordering and a manifest can
   arrive from an installed package, so a throw would let one stranger's declaration stop a
   shop's own schema from migrating. It has **three readers and three reactions**, and the
   split is the point: red in `test/unit/db/module-graph.test.ts` for a cycle in this
   repository, logged at `warn` at boot for one on a running platform, and **refused by the
   `_lifecycle` orchestrator** for one that is about to arrive — `install` walks the installed
   set plus the arriving module with `findModuleCycles` and refuses with `manifest-cycle`
   (exit `65`) when a component holds it. Only the arriving module's component is refused; a
   loop between two already-installed modules blocks nobody else's install.
4. **Cross-module FK ⇒ declare the dependency.** A new foreign key to another module's table
   requires that module in your manifest's `dependencies` (transitively), or
   `pnpm --filter backend exec vitest run test/unit/db/fk-dependency-drift.test.ts` fails.
4a. **And so does any other cross-module table reference — plus, for a *write*, a
   declaration is not enough** (feature 097). Item 4's rule is a rule about **DDL**, because
   its instrument reads `create table`, `alter table` and `references "…"` and no DML
   statement at all; until this landed, an `insert`, `update`, `delete` or `select` in a
   migration naming another module's table was judged by nothing in the repository. 76 such
   accesses stood in 28 migration files, 4 of them undeclared and 37 of them writes.
   `check:module-boundary` now judges them, under two rules with two ledgers:
   **R1** is item 4 with its predicate widened from `references` to every statement
   `sqlTableAccesses` recognises — DML, knex builders and, since issue #108, DDL against an
   existing table (`create index … on`, `alter table`, `drop table`, `drop index`,
   `comment on`, triggers), which counts as a write — and **R2** is that a migration owned by `A` may not
   **write** a table owned by `B` *whether or not R1 holds* — a declaration is an
   ordering-and-presence fact and a write is an ownership fact, so seeding, reseeding and
   correcting a module's rows is that module's own migration's job. Kernel-owned tables are
   outside both, derived from the owner map and never from a table list: the kernel cannot
   appear in a `dependencies` array. The three seams a write's repair takes are the owner's
   own migration, the writing module's `installHook` (idempotent by contract, and it re-runs
   after a soft-uninstall → install cycle) and the owner's port at boot. **A seed of your own
   reference rows into the owner's table takes the second**, and how it is written is
   `module-composition.md` item 9a's, not this document's — a hook has no container, so the
   choice there is the owner's published install surface and not raw SQL (ruled 2026-09-17,
   `specs/134-paid-module-extraction/contracts/foreign-write-repair.md`). Do **not** answer an
   R1 finding with a manifest line where your module is `nonDeactivatable` and the owner is
   switchable: that makes the owner's activation control a dead switch (`module-composition.md`
   item 4a), and it is the case that produced the feature.
   `specs/097-migration-sql-boundary/contracts/migration-cross-module-sql.md` is normative.

   **R2's one exception is column-granular** (`specs/178-extensible-columns/`, Constitution I as
   amended to 4.2.0): an installed package that declares extension columns on an extensible host
   owns its `x_<moduleId>_*` columns, so its own migration may `update "<host>" set` them — every
   set column its own, and nothing else in the statement a write. The columns themselves are never
   created by a hand-written migration: the platform generates that DDL from the declaration, as a
   step at the head of the declaring module's block, and records it in the `schema_extensions`
   ledger. A module of this repository does not declare extensions at all (the composer refuses a
   `schemaExtensions` export from a workspace module package); it owns its tables or uses a side
   table. A **deployment overlay module** declares them as an installed package does, from its
   `backend` export and nowhere else under `apps/<deployment>/` (`specs/190-overlay-full-modules/`
   FR-065 – FR-066): V9 – V11 hold with the overlay id as the declaring module and the dependency
   closure walked over core, the installed packages and the deployment's overlays, and the
   generated step, the ledger rows, the verifier, `module:schema-extensions` and the `orphaned`
   columns a hard uninstall leaves are a package's, under the overlay's id. And the owner of an extensible table owes the other side: a migration that rebuilds one
   (`drop table`, `rename to`, a `create table … as select` copy) loses every extension's columns,
   which `check:extensible-tables` refuses on the merge request and the preservation test in
   `test:backend` catches after the merge. In an **instance** every module arrives as an installed
   package or as a deployment overlay module, and there R2 is not a review finding but a refusal:
   the platform's foreign-schema guard wraps every package migration and refuses a write to a
   table the module does not own at `migrate`, letting through only R2's ledger entries
   (`composer:generate` renders them into `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS`). An overlay
   module's migrations take the same guard with **no** exemption (`overlay-modules.md`, OR-4), in
   an instance and in this repository's `backend/src/apps/` alike — so R2 reads them, and no R2
   entry excuses one. So a new R2 write in this tree is also a broken `migrate` for every client
   until it is ledgered or repaired.
4b. **A side table on an extensible host is declared, and the platform verifies it**
   (`specs/187-side-table-extensions/`, D-294; rung D1 of the data ladder). A *side table* is a
   table of your module whose primary key is exactly one column, and that column is a foreign key
   to an extensible host's primary key. The extensible hosts are the custom-field host bindings
   (`CUSTOM_FIELD_HOST_BINDINGS` in `@endora-commerce/contracts`; read the list there, D-100), each named
   `<ownerModuleId>.<EntityClassName>` — `organizations.Organization`, `orders.Order`. The rules
   are the same for a core module, an installed package and an overlay module. The origin appears
   in messages and list rows only.

   - **Declare it in the manifest**:
     `extends: [{ entity: '<ownerModuleId>.<EntityClassName>', table: '<own table>' }]`. There are
     at most 16 entries, and `table` is a lower-case identifier of at most 63 bytes. The host's
     owner must be in your `dependencies` closure (item 4's edge), which also orders your
     migration after the one that creates the host. The manifest-registry derivation refuses a
     bad entry before anything opens (`EntityExtensionInvalidError`): `declaration-shape`,
     `host-not-extensible` (the message lists the hosts), `host-not-a-dependency`,
     `self-extension` (the host's own module keeps a 1:1 table as ordinary ownership and declares
     nothing) and `duplicate-table` (the same table twice in one manifest, or declared by two
     modules). Every `module:*` command, boot, `migrate` and `audit-packages` go through that
     derivation.
   - **Shape the entity as the host requires.** Every ORM initialisation checks it in
     `discovery.afterDiscovered`, after D2's table-mapping rule. An entity of the declaring module
     maps the table (`table-not-owned`). It has one primary-key property (`primary-key-not-single`),
     of the host key's type, `uuid` (`primary-key-type-mismatch`). Its tenancy follows its host
     (Principle XI), and it never carries a copy of a tenant key that could go stale when the host
     moves (`tenancy-mismatch`, or `host-scope-not-offered`):

     | Host classification | Hosts | The side entity is |
     | --- | --- | --- |
     | global, the tenant root | `organizations` | `@GlobalEntity()`, or `@OrgScoped()` whose tenant key is the primary-key property |
     | global | `products`, `categories` | `@GlobalEntity()` |
     | org | `orders`, `customer_accounts`, `quote_requests`, `crm_opportunities` | `@TransitivelyScoped('<HostClass>', '<pkProperty>')` |
     | rule | `projects`, `tasks`, `project_comments` | `@RuleScoped()` |
     | transitive | `crm_opportunity_comments` | none: `host-scope-not-offered`, so this host takes no side table |

   - **Create it in your own migration**, with a foreign key from the primary-key column to the
     host's `id`, `on delete cascade`. The foreign-schema guard reads `references` as no write
     (R-15), so an installed package's or an overlay's migration passes it. One catalog query
     then checks every declared table: the table exists (`table-missing`); a foreign key equal to
     its primary key references the declared host's primary key (`foreign-key-missing`); and that
     key cascades (`foreign-key-not-cascade`). `migrateUpVerified` runs the check inside the
     migration transaction after D2's verifier, for `migrate up`, `migrate fresh` and lifecycle
     `install`, and a finding rolls the whole run back. `composeApp` runs it read-only at boot,
     after D2's boot check, and a finding stops the start. Every finding of a run is reported at
     once (`EntityExtensionDriftError`). `table-missing` is waived only for a package whose
     schema is gone by design: no registration row, and none of its migrations recorded.
   - **An undeclared side table is reported.** The same query finds tables nobody declared: any
     table whose whole primary key is also a foreign key into a host table, whatever its on-delete
     action (`cascade`, `restrict`, `set null`…); the cascade is judged only once it is declared
     (`foreign-key-not-cascade`). One
     that a composed module's entity maps is `undeclared-entity-extension`, and it is refused at
     `migrate` and at boot: `ENTITY_EXTENSION_UNDECLARED_POLICY`
     (`packages/platform/src/db/entity-extension-verifier.ts`) is `'refuse'` from 0.114.0, after
     one release at `'warn'` (OR-8). Declare the table in `extends`; there is no switch back to
     `warn` outside a test's injected `policy`. One that no composed module maps is `unowned-entity-extension`, which is always a
     `warn`, because no author can fix residue by declaring it. A table the host's own module
     maps is neither. `module:schema-extensions list` prints every side table as an
     `entity-extension` row (`verified`, `violation:<rule>`, `undeclared` or `unowned`). The rows
     are derived on each run and never written to the `schema_extensions` ledger, and `drop`
     does not apply to side tables.
   - **Writes are your module's own Commands** (Principle XIII). The platform offers no write path
     into a side table. To create the side row in the same transaction as the host row, register
     a `beforeCommit` hook (`specs/176-command-hooks-outbox/`) on the host's hookable action,
     for example `ORGANIZATION_HOOKABLE_ACTIONS.create`. Inside it, run your own Command with
     `ctx.run(…)`, which runs on the host Command's transaction, and report the field **names**
     with `ctx.noteAuditChanges([...])`, never their values (`audit-state.md`). A refusal from
     the hook rolls the host write back.
   - **Reads go through the host's read port.** A declaring module may register one loader per
     host with `ctx.entityExtensionLoaders([{ host, schema, load }])`. The registry refuses a loader
     on an undeclared host (`loader-without-extension`), a second loader for the same host
     (`duplicate-loader`) and a registration after the composition is sealed
     (`registration-after-seal`). A consumer passes `include: ['extensions.<moduleId>']` to the
     host's read port. The loader runs once per read, with the ids of the records the port already
     authorised, on the port's entity manager, in the caller's tenant context, and it must not
     widen scope (`withSystemScope`). Every value is parsed with `schema`, and a refused value is
     `EntityExtensionLoaderOutputError`, a 500. A key that no composed module registered a loader
     for is `422 ENTITY_EXTENSION_UNCLAIMED`. That depends on the build, never on presence. Serving
     the key on the host's admin read as well (`adminReads: true`) is
     `specs/193-admin-form-extensions/` FR-015's opt-in.
   - **A side table of an `org` host is read and written only through the host's scope** (issue
     #1980). `@TransitivelyScoped` registers the chain that discovery verifies and attaches **no**
     query filter, and the org-write guard (`tenancy/org-write-guard.ts`) judges `@OrgScoped`
     classes only. So the side table has no tenant guard of its own: a bare `em.find` of the side
     entity returns every organization's rows in any tenant context, and a flush writes any of
     them. D-294 (OR-9, research R-6) put the guard in the host's scope instead, so a side row is
     reached only for a host row the caller's scope has already answered:
     - **read** it through your loader, which receives only the ids the host's port authorised,
       or in your own code by loading the host row under its `@OrgScoped` filter first and the
       side row by primary key only for a host that answered (the `QuoteRequestAccountPolicy`
       precedent, whose entity comment records the discipline);
     - **write** it from your own Command, after loading the host row the same way, or from a
       `beforeCommit` hook on the host's action, which runs for a host row the host's Command
       has already authorised;
     - a read by primary key under a named `withSystemScope` is admissible only for a host row
       the caller has already been authorised for (enforcement reads, feature 146 R11), never to
       find which host rows have a side row.

     **`organizations` is the exception, because its scope is global.** `Organization` is a
     `@GlobalEntity()`, and `organizationDetailsPort` answers any organization to any in-process
     caller and hands its id to the loader. On that host the side entity's own decorator is the
     only guard: `@OrgScoped()` keyed by its primary key answers nothing across tenants, and a
     `@GlobalEntity()` side row is readable by any in-process caller, exactly as the
     organization itself is — by design, so choose `@OrgScoped()` for anything a tenant must not
     see of another. `backend/test/contract/quote_requests/side-table-host-scope.test.ts` pins
     both halves; a platform filter on transitive side entities (OR-9's option B) turns its first
     case red, and this bullet changes with it.
   - **Off keeps the rows and withdraws everything else** (Principle XVII). While the module is
     off, its loader is not called and the record carries no key for it (absent, not `null`),
     its hooks do not run, and its routes and ports are gated as for any module. A host write
     that carries `extensions.<moduleId>` input is refused `422 COMMAND_EXTENSION_UNCLAIMED`,
     exactly as if the module were not installed. Switching it back on restores all of it. The
     off-state test of `module-activation.md` item 6 covers the hook and the include.
   - **Uninstall drops only your table.** `module:uninstall --hard` reverts your own migrations,
     and your `down()` drops your own table. Nothing on the host changes, and the guard refuses
     a `down()` that drops a table another module's entity maps. Uninstalling the host while you
     are installed is refused with `dependents-block`. A hard delete of a host row cascades to its
     side row, and a soft delete (`deleted_at`) leaves it.

   `contracts/verification-rules.md`, `contracts/entity-extension-declaration.md` and
   `contracts/extension-attributes-read-ports.md` of that spec are normative. The published guide
   for instance authors is `docs/docs/architecture/side-table-extensions.md`, and
   `backend/src/apps/example/modules/example_erp_keys/` is the reference module.
5. **Renaming an applied migration class costs a database rebuild.** Since feature 072 there
   is no frozen name map and nothing in the repository forbids the rename — but
   `mikro_orm_migrations` stores the **class name**, so every database that already ran the
   migration under its old name will see the new name as pending and try to re-apply it.
   Rename only when moving a migration between groups is genuinely required (as feature 072
   T020 did), and ship the rename with a note telling every developer to rebuild the **dev**
   database: `pnpm --filter backend run db:reset`. The test suite needs nothing, since issue
   #289: its migration template is named after a digest of the migration set, so a renamed
   class is a different set and the next invocation builds its own template rather than
   re-applying anything into yours.
6. **Never scaffold a migration stamped at or before `BASELINE_THROUGH`**
   (`20260801T000000`, `@endora-commerce/platform/db`). Everything the committed core
   registry contributed at or before it is the **frozen historical prefix**: its order is
   history — the pre-065 block contradicts the manifest graph in 37 places, and recomputing it
   produces an order a fresh database cannot apply — so a migration landing there is ordered
   by that history instead of by its module's `dependencies`. The block is closed and is never
   drained. `migration:new` clamps the stamp for you; do not hand-write one below the
   watermark. **The watermark is a generation-time rule and no longer a runtime membership
   test** (`specs/110-instance-repository/contracts/instance-migration-order.md` R1.2):
   membership is an **identity** — the class name is on `BASELINE_MIGRATIONS`, the ordered
   list `@endora-commerce/platform` publishes on its host-internal `./migrations` subpath,
   generated by `composer:generate` from what the committed core registry contributes at or
   below the watermark. It used to take the entry's `origin` as well, which answers *"did
   this come out of our build"* rather than *"is this one of the migrations whose order is
   history"*: the two are the same question only while every module is compiled in, and the
   moment the modules are installed packages — which is every instance — the prefix falls
   from 112 entries to 11, 181 of 182 positions move, and six migrations land before the
   migration that creates a table they touch. A name is not a claim an arriving package can
   make, so a package's back-dated stamp still cannot join.

**Entities are registered the same way.** `backend/src/db/entities-registry.generated.ts`
comes out of the same command and the same walk: add the `@Entity()` class under the
module's `entities/`, run `composer:generate`, commit the artefact. An **overlay** module
contributes to neither. Since D-297 (`overlay-modules.md`, #1850) it may own entities and
migrations, and they are **discovered at runtime** from the deployment root — `backend.ts`'
`entities` export, and the module's `migrations/` read file by file, with origin `overlay` —
take the foreign-schema guard with no deployment exemption, and are never baked into the
committed registries: the generator validates an entity or a migration under
`backend/src/apps/` (classification, `/legacy` imports, filename and class agreement, the
module-scoped name) and emits none of it.

**A module that has become a workspace package contributes to all four artefacts, with a
bare specifier** (feature 080, T041a; D-149). Until then the generator had no notion of one:
every walk was rooted at `backend/src`, `MODULE_MIGRATION_RE` was anchored at
`^modules/<id>/migrations/`, and `specifierFromDb` emitted a relative path and nothing else —
so the first module to move would have left the migration registry, which is the one artefact
where an absence is invisible. Four things about how it works now, because each is a rule an
author can trip over:

- **A package is discovered by its own `endora: { type: 'module', id }` block**, over the
  members `pnpm-workspace.yaml` globs, and by nothing else. `packages/modules` appears in no
  check and in no generator (D-100), so **the glob and the move belong in one merge request**:
  a package no glob reaches is not a member, is not discovered, and drops out of every
  artefact silently.
- **An *installed* package contributes nothing** (D-119/D-155). It is discovered at runtime;
  baking it into a committed artefact registers it twice, and `overlay:check`'s `foreign`
  verdict refuses it by **real path**.
- **The specifier is derived from the package's own `exports` map** — the most specific
  declared subpath whose target covers the file, where a target named `index.*` covers its
  directory. Nothing spells `./backend` or `./migrations` anywhere in the tree; a package that
  names its layers differently is followed. A file **no** declared subpath covers is
  **refused**, because a committed registry importing it would get
  `ERR_PACKAGE_PATH_NOT_EXPORTED` and skipping it is how a migration goes missing without a
  word. Wildcard subpaths (`"./i18n/*"`) are outside the rule.
- **A packaged migration is attributed to `endora.id`, never to a path segment** (D-142) — a
  hard uninstall reverts exactly the migrations registered under the module being removed.

**A module package's own `package.json` is generated too, and it is the one generated artefact that
is also install-affecting** (feature 080, T041). `pnpm --filter backend run manifests:generate`
renders it from the layer inventory — peers from the bare specifiers the module's sources actually
import, `exports` from which layers exist, the `endora` block from the module's `manifest.ts` — and
`manifests:check` fails on drift. Everything about it is **derived**: `google_analytics` gets
`bullmq` and `ioredis` because it runs a real worker and `quote_requests` gets neither because its
"worker" is a plain sweep, and that difference falls out of the walk rather than out of an author
remembering. Node's built-ins are excluded by asking `isBuiltin`, not by a list, and the package's
own name by reading specifiers as literal AST nodes — a text scan reports every package as depending
on itself, measured.

**Two fields that look like boilerplate and are derived like everything else here.** `license` is
the workspace root's `license`, or the module's own override — `export const packageLicense = '…'`
beside its `src/manifest.ts`, read as a literal AST node and **refused** when it is computed,
because falling back would fall back to the *permissive* value and the silent answer would be a
licence grant nobody wrote. The owner's ruling of 2026-09-06 is the model: open core `MIT`, a paid
package `SEE LICENSE IN LICENSE.md`, the split by **package**, entitlement contractual. Which
modules are paid is a product decision nobody has taken, so the generator renders the mechanism and
never a guess. And `peerDependenciesMeta` marks a peer **optional** when every non-test reach into
it came from a UI layer (FR-022), which is the answer to the question the field's own header used to
say was vacuous: measured on `master`, 56 of 70 packages required `vitest`, 55 the admin kit and 54
`react`, with no `peerDependenciesMeta` anywhere, so a backend-only instance installed a test
runner, React, a router and a charting library. `src/admin/` and `src/admin-ui/` are the only layers
a consumer can decline to resolve; `src/backend/`, `src/migrations/`, `src/ports/` and the root
manifest are on every consumer's path. A name **only a test file** reaches is not a peer at all —
every module package's `tsconfig.json` excludes the test spellings from the program its
`tsconfig.build.json` emits, so nothing a test imports survives into anything published — and it
stays a `devDependency`, which is what `vitest` and `@fastify/type-provider-zod` now are.

**It also writes one file that is not a package's: `admin/package.json`'s dependency on the module
packages the admin composes** (feature 091). The admin contribution registry names each
contributing module by a **bare** specifier, and pnpm links a workspace member into `node_modules`
only for a package that declares it — so a module that ships `src/admin/` and is not a dependency
of the admin is a registry entry the bundler cannot resolve. The reconciliation is deliberately
narrow: a module package this run found, or a dependency carrying a `workspace:` range naming no
current member (a package that has *gone*). A third-party package from a registry carries a semver
range and is never touched, whatever it is called, and every other key of that file — the React,
Radix and Tailwind ranges, which are a human's with Constitution IV's justification behind them —
keeps its value and its position. The alternative, a refusal telling the author to `pnpm add`, was
rejected for re-creating the thing feature 091 removes: a shared file every module author edits by
hand. **The ranges a module package peers on come from the applications, plural**, for the same
reason — `react` and `lucide-react` are declared by `admin` and by no other member — and which
workspace members are applications is derived from the shape of their `pnpm-workspace.yaml` entry
(a literal names one deployable, a glob enumerates a library family), never from a list.

**And `backend/package.json`'s dependency on every module package, on the same terms** (issue
#445). The generated manifest index imports every module's manifest by bare specifier, whatever
layers it ships, so a module package the backend does not declare is `ERR_MODULE_NOT_FOUND` at
`overlay:check` and at every boot. Until then each new module added the line by hand. The backend
is found as the member whose directory holds the manifest index, not by its name; the population
is every module package this run derived, not the names the committed index registers, because
`composer:generate` runs after this command and a module scaffolded a moment ago is in the first
set only. `manifests:check` refuses either application manifest drifting. **Do not add the entry
by hand** — run `manifests:generate`.

**A new package needs one generator run before its build, and none between.** The first run admits
a package it is writing a first `package.json` for (it cannot have been built — nothing builds a
non-member) and renders its `LICENSE` and `README.md` from the manifest it is about to write. Any
later run — `manifests:generate` or `manifests:check` — refuses a package that has a manifest and no
`dist`, because D-181's peer/devDependency split is read off the package's emitted declarations and
a render without them is a fail-closed guess. That refusal is intended, not a defect: `pnpm install`,
build the package, then regenerate or check.

**Run `pnpm install --lockfile-only` in the same breath and commit `pnpm-lock.yaml`.** A generated
manifest changes what a workspace declares, so `pnpm-lock.yaml` goes stale the moment the render
differs — and `pnpm install --frozen-lockfile` is the **first** thing every CI job does, so the
whole pipeline dies in `quality` before a single check runs. That is not hypothetical: it is how
`master` went red on 2026-08-24, from three lines of lockfile left behind after the generator
correctly dropped a `zod` the package imports nowhere. The pairing is the same one
`composer:generate` has with its four artefacts; this one is newer and easier to forget, because a
hand-written manifest never needed it — whoever edited one was already running an install.

**And `manifest-index.generated.ts` carries each entry's real `manifestPath`.**
`registered-manifests.ts` used to compute it as `<modules root>/<id>/manifest.ts`, a
convention nothing verified, and every consumer takes `dirname` of it to reach the module's
own directory — the `_i18n` boot reconciler joins `bundlesDir` to it and **logs and skips** a
directory that is not there. A packaged module would therefore have loaded no bundle and
rendered every command-palette entry as its raw i18n key, with no error anywhere. The
generator emits the location it walked (`src/manifest-locations.ts` resolves it against
the index's own `import.meta.url`, so it follows a `dist` run and a moved index alike), and
both halves **refuse** rather than substitute: a specifier reaching no file throws at the
first import of the index, and an entry with no path throws in `coreManifestEntries`.

Full guide: `docs/docs/architecture/migrations.md`. Contracts:
`specs/081-per-module-migration-order/contracts/ordering-algorithm.md` (normative for the
order) and `migration-identity.md` (naming and uniqueness);
`specs/065-manifest-aware-migrations/contracts/naming-convention.md` §1–§2 (still the only
filename and class-name recognizers) and `fk-dependency-check.md`. The `065` ordering contract
is superseded.

