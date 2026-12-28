---
title: Declared extension columns
description: How an installed module package adds its own columns to an extensible core table — declaration, generated DDL, ledger, accessor, admin reads, uninstall and drop.
sidebar_label: Declared extension columns
---

# Declared extension columns

An installed module package, or a deployment's own overlay module, can add a few columns of its
own **to a core table** — an ERP code on an organization, say — without editing core, without a
hand-written `alter table`, and without losing them on the next platform upgrade. It declares
them; the platform does the rest. Everything below says "package"; an overlay module declares
in exactly the same way, from its `backend.ts`, under its own module id.

This is rung **D2** of the data ladder on
[The customisation ladder](./customisation-ladder.md). Try the lower rungs first: an operator
can add a runtime custom field without any code (D0), and a side table your module owns (D1)
needs nothing from the host at all. Reach for declared columns when the value belongs on the
host row — read with it, indexed with it, unique across it. When it belongs beside the row
instead, in a table your module owns, see [Side-table extensions](./side-table-extensions.md).
That page covers the declaration, the checks, the atomic write through a command hook and the
read through the host's read port.

## What you may extend

The **extensible tables** are exactly the tables that carry custom fields — they are derived
from the custom-field host bindings, never listed a second time. In this release one is open:

| Table | Owning module |
| --- | --- |
| `organizations` | `organizations` |

The other eight custom-field hosts (`customer_accounts`, `orders`, `quote_requests`,
`products`, `categories`, `crm_opportunities`, `projects`, `tasks`) open in a later release. A
declaration on a table that is not open is refused when the platform discovers the package,
and the message lists the tables that are.

## The rules

- **An installed package or an overlay module declares.** A declaration is exported as
  `schemaExtensions` from an installed package's `./backend`, or from a per-deployment overlay
  module's `backend.ts` and nowhere else under `apps/<deployment>/`. A module package of the
  platform's own repository owns its tables or uses a side table, and the generator refuses a
  declaration from one.
- **You must depend on the host.** The host's owning module must be in your manifest's
  `dependencies` closure, or the declaration is refused (`host-not-a-dependency`).
- **The columns are yours, and only yours.** Their physical names are
  `x_<moduleId>_<snake_case(key)>`; only your module's code writes them, through the accessor
  below, inside a Command or a command hook. The host keeps the table, its constraints and every
  column you did not declare.
- **Additive only.** A column is `text`, `varchar` (with `length`), `boolean`, `smallint`,
  `integer`, `bigint`, `numeric` (with `precision` and `scale`), `date`, `timestamptz`, `uuid` or
  `jsonb` (with a Zod `schema`). It is nullable, or NOT NULL with a constant `default`;
  `timestamptz` and `jsonb` are always nullable. `index: true` builds a btree index,
  `index: 'unique'` a unique partial index over the non-null values (nullable columns only).
  At most 32 columns per declaration; a physical name over 63 bytes is refused.
- **Two keys are reserved**: `id` and `organizationId` are the host's own columns as the
  platform maps them for you, and a declaration naming either is refused (`key`).
- **Physical names are unique across modules.** `x_<moduleId>_<snake_case(key)>` can come out the
  same for two modules (`acme` + `erpCode` and `acme_erp` + `code` are both `x_acme_erp_code`);
  discovery refuses the second with `physical-name-collision`, naming both modules. A back-fill
  may set only the exact columns your module declares.
- **Changing a column is not offered.** Changing a key's type, nullability or default is refused
  (`non-additive-change`) — declare a new key instead. Removing a key marks its column
  orphaned; it is not dropped.
- **Not offered (yet):** list filters and sorting on extension columns, extension input on core
  HTTP write bodies, search, exports, PDFs, storefront responses and events. A declaration that
  asks for `filterable` or `sortable` is refused as `not-offered-yet`.

## The worked example

The package `acme_erp` adds three columns to `organizations`. Its sources are the platform's own
test fixture, type-checked on every run, so this page cannot drift from what compiles.

The declaration:

<!-- verbatim-from: backend/test/fixtures/installed-packages/mod-acme-erp/src/backend/columns.ts -->

```ts
export const acmeOrganizationColumns = defineColumnExtension({
  host: 'organizations',
  module: 'acme_erp',
  adminReads: true,
  columns: {
    erpCode: { type: 'varchar', length: 64, nullable: true, index: 'unique' },
    creditTier: { type: 'smallint', default: 0 },
    onboardedVia: { type: 'text', nullable: true },
  },
});
```

The package's `./backend` export lists it beside its entities:

<!-- verbatim-from: backend/test/fixtures/installed-packages/mod-acme-erp/src/backend/index.ts -->

```ts
export const schemaExtensions = [acmeOrganizationColumns];
export const entities = [];
```

Its manifest depends on the host: `dependencies: ['organizations']`.

After `pnpm install` and `migrate`, `organizations` carries `x_acme_erp_erp_code`,
`x_acme_erp_credit_tier` and `x_acme_erp_onboarded_via`, a unique partial index on the first,
and the platform's `schema_extensions` ledger records every element. The core `Organization`
entity, its responses and its audit entries are unchanged.

### Writing, from a Command

`extensionColumns(declaration, em)` returns `get(id)`, `load(ids)` and `set(id, patch)`. `set`
issues one UPDATE of the changed columns only, never inserts a row, refuses to run outside a
transaction, and returns the changed **keys** — never their values — for the audit entry:

<!-- verbatim-from: backend/test/fixtures/installed-packages/mod-acme-erp/src/backend/sync-erp-code.ts -->

```ts
export function syncErpCode(organizationId: string, erpCode: string): Command<void> {
  return {
    action: 'acme_erp.organization.sync',
    objectType: 'organization',
    objectId: organizationId,
    async run({ em }) {
      const { changedFields } = await extensionColumns(acmeOrganizationColumns, em).set(
        organizationId,
        columnExtensionPatchSchema(acmeOrganizationColumns).parse({ erpCode }),
      );
      // audit-state D-288: names, never values.
      return { result: undefined, after: { extensions: { acme_erp: { changedFields } } } };
    },
  };
}
```

`ColumnExtensionValues<typeof acmeOrganizationColumns>` is the inferred row type
(`{ erpCode: string | null; creditTier: number; onboardedVia: string | null }`), and
`columnExtensionSchema` / `columnExtensionPatchSchema` are the matching Zod schemas.

Every accessor method is gated on your module being present: while it is switched off, every
call throws `ModuleDisabledError` and the columns keep their values.

**The accessor does no authorisation.** On `organizations`, which is a global table, `load`,
`get` and `set` reach any organization by id: there is no tenant filter to narrow them and no
check of the caller's reach. Authorise in your own route or Command before you call it — as
the host's admin reads do, which attach extension values only to records they already
authorised.

### Back-filling, from your own migration

The generated step runs at the head of your module's migration block, so your own migrations run
after it and may back-fill your columns — and only your columns:

<!-- verbatim-from: backend/test/fixtures/installed-packages/mod-acme-erp/src/migrations/20261201T090000_acme_erp_backfill_credit_tier.ts -->

```ts
export class Migration20261201T090000AcmeErpBackfillCreditTier extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "organizations" set "x_acme_erp_credit_tier" = 1 where "vat_status" = 'valid'`);
  }
}
```

### Reading, on the admin screens

With `adminReads: true` (the default is `false`), the organizations admin detail and list reads
accept `?extensions=acme_erp` and attach the values to each record:

```
GET /api/v1/admin/organizations/<id>?extensions=acme_erp
→ { "data": { …, "extensions": { "acme_erp": { "erpCode": "ERP-42", "creditTier": 0, "onboardedVia": null } } } }
```

A list of fifty organizations costs one extra query per named module, not one per row. A module
that is switched off, not installed or not exposing the host is simply absent from
`extensions`, without an error; without the parameter the response is unchanged. Your
package's admin zone on the organization detail screen is the place to show them — there is no
new UI slot.

### Serving the same key from a side table {#serving-the-same-key-from-a-side-table}

A module that keeps its value in a side table of its own (rung D1: an `extends` entry in its
manifest and a loader registered with `ctx.entityExtensionLoaders`, described on
[Side-table extensions](./side-table-extensions.md)) can serve the same
`?extensions=<moduleId>` key on the host's admin reads. It opts in on the loader, with
`adminReads: true` (the default is `false`):

```ts
ctx.entityExtensionLoaders([
  {
    host: 'organizations.Organization',
    schema: z.object({ externalRef: z.string() }),
    adminReads: true,
    load: async (ids, { em }) => loadRefs(em, ids),
  },
]);
```

The read calls the loader once per response, with the ids of the records it already authorised,
and parses each value with the loader's `schema`. The answer differs from columns in three ways:

- **A record with no value reads `null`**, not an absent key: `{ "acme_links": null }`.
- **Each value is an object keyed by field, or `null`.** An array, a string, a number or a
  boolean fails the read, and so does a class instance nested anywhere inside the value — a
  `Map`, a `Set` or your own class — rather than being sent as `{}`. A nested `Date` is sent as
  its ISO string. A failure is an `EntityExtensionLoaderOutputError` naming your module, and
  the response is `500`.
- **One source per key.** A module serves a host's key from its columns or from a loader, never
  both: registering an `adminReads` loader on a host where the same module also declares
  `adminReads` columns is refused when the platform composes (`loader-and-columns-on-one-host`).

As with columns, a module that is switched off, not installed or not requested is absent from
`extensions`, its loader is not called, and without the parameter the response is unchanged.

### Guarding the reads with a permission {#guarding-admin-reads-with-a-permission}

Opting into `adminReads` serves your data to **every administrator who may read the host**. If
your module keeps its data behind a permission of its own, for example ERP keys that only holders
of `acme_erp:read` may see, name that permission on the same declaration with `readPermission`:

```ts
defineColumnExtension({ host: 'organizations', module: 'acme_erp', adminReads: true, readPermission: 'acme_erp:read', columns: { … } });

ctx.entityExtensionLoaders([
  { host: 'organizations.Organization', schema, adminReads: true, readPermission: 'acme_erp:read', load },
]);
```

- **An administrator without the permission gets no key for your module.** The request is not
  refused and the rest of the record still reads. Your loader is not called and your columns are
  not queried for that request. This is the same "absent" an administrator sees when your module
  is switched off.
- **`readPermission` needs `adminReads: true`.** It guards the admin reads and nothing else, so a
  declaration or a loader that names one without the opt-in is refused
  (`read-permission-without-admin-reads`). A host's read ports are not affected.
- **The code must be your module's own, or declared by a module it depends on.** The platform
  checks this when it composes and refuses any other code with `undeclared-read-permission`.
- **Your slot fields follow it without a second copy.** On the host's edit form a slot renders only
  when the read served your module's key, so the form leaves your slots out for an administrator
  who lacks the code instead of rendering an empty slot whose save could overwrite the stored value.
  Do not repeat the code on the slot contribution: its `readPermission` is deprecated and ignored
  ([Permissions](./admin-form-extensions.md#permissions)).

**Without `readPermission`, an `adminReads` loader or column set is served to anyone who can read
the host record.** Nothing else stands between the caller and your values: whoever the host's admin
read route answers — every administrator whose role opens that route, and any other caller the
route accepts — gets your module's key whenever they ask for it with `?extensions=`. The platform
does not refuse such a declaration and does not warn about it, because for many modules that is the
intended reach.

Leave `readPermission` out only when everyone who may read the host may also see your values.

## Migrating, upgrading and verifying

The platform turns your declarations into one generated migration step,
`Migration10000101T000000AcmeErpSchemaExtensions<hash12>`, which is pending exactly when the
declarations change. The step reconciles them with the ledger — adds what is missing, adopts a
matching column that already exists, re-attaches an orphaned one with an unchanged spec, and
refuses anything non-additive. `migrate up` and lifecycle `install` check every declared column
and index inside the migration transaction, so a run that loses one rolls back, and the backend
refuses to boot on drift, naming the module, the column, the table and the last executed
migration of the table's owner.

Core keeps its side of the bargain in CI: every core migration is applied in order to a fresh
database carrying sample extension columns on each open extensible table, and a migration that
loses one fails the build.

**Operator note.** Adding a nullable or constant-defaulted column is a catalog-only change in
PostgreSQL. Building an index takes a lock on the table for the length of the build, during
`migrate`; plan large tables accordingly.

## Uninstalling and dropping

In an instance root:

```bash
pnpm run module:uninstall acme_erp --hard       # columns kept, ledger: orphaned
```

Listing and dropping the elements is `module:schema-extensions`, in the same instance root:

```bash
pnpm run module:schema-extensions list                        # every element, its status
pnpm run module:schema-extensions drop acme_erp               # prints the plan
pnpm run module:schema-extensions drop acme_erp --confirm     # drops, one audit entry
pnpm run module:schema-extensions drop acme_erp --key erpCode --confirm  # one key's elements only
```

`list --json` and `list --module <id>` narrow the listing. In a checkout of the Endora Commerce
repository the same command is `pnpm --filter backend run module:schema-extensions …`.

Uninstalling your module keeps its columns and their values; only an explicit, audited
`drop … --confirm` removes them, and only for elements that are orphaned and no longer
declared.

**A package removed without `module:uninstall --hard`** — deleted from the instance's
dependencies — is handled at the next `migrate`: its ledger rows are marked orphaned (and its
generated step is forgotten from the migration history), so `drop … --confirm` can clean up after
it. Nothing is dropped by that `migrate`, and if the same package comes back its columns are
re-attached. A `migrate` run under another `DEPLOYMENT` treats the overlay modules it does not see
the same way, and prints a notice naming their deployment first
([Overlay Pattern](./overlay-pattern.md#in-an-instance)). Starting the backend never changes the ledger; it only warns about orphaned
columns. Uninstalling the host while your module is installed is refused with
`dependents-block`.

## What a package migration may not do

Declaring is the only route onto a core table. Every migration an installed package ships runs
inside the platform's foreign-schema guard, which refuses — and rolls the `migrate` run back —
any statement that writes a table your module does not own: an `alter table "organizations"`,
an index on it, an `insert` into `orders`, a policy on it. It reads every write path a
migration has: what it hands to `addSql` and `execute`, `do $$ … $$` blocks, the bodies of
functions it creates, the strings a PL/pgSQL `execute` runs, and `getEntityManager()` — its
flush, its `insert*`, `upsert*`, `native*` and `execute` shortcuts, its query builders, its
connection and its forks. A PL/pgSQL `execute` of a computed string (`format(…)`, a variable) and
the entity manager's raw kysely handle (`getKysely()`) cannot be attributed to a table and are refused. A
`create table if not exists` on a table another module's entity maps creates nothing you may
then alter, and **no migration of yours may drop, truncate or `alter … drop` a table another
module's entity maps — in `up()` or in `down()`, whatever it created** — so a hard uninstall of
your package can never take another module's table with it. The one exception is a `down()` whose
target cannot outlive your module: its owner depends on your module (so it is removed first), or
both modules are non-deactivatable.

A table is yours when one of your entities maps it, or one of your migrations creates it and no
other module's entity maps it. **The guard fails closed**: a table it cannot attribute to you is
refused, never allowed — so map your tables with entities, and create every table you use in your
own migrations. Your own
tables, the platform's tables and the back-fill of your own `x_<moduleId>_*` columns on a host
you declare are allowed; the rules are on [Migrations](./migrations.md), under *The
foreign-schema guard*.

To see what a release would refuse before upgrading to it, in the instance root:

```bash
pnpm run module:schema-extensions audit-packages
```

It reads every installed package's migrations without executing any of them, prints each
statement the guard would refuse, and exits 65 when there is one.

## Packaging

There are no instance-local packages yet: build your module, `pnpm pack` it and install the
tarball into the instance, as for any other module package.
