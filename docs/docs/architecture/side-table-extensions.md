---
title: Side-table extensions
description: How a module keeps its own data about a core record in a table it owns — the declaration, the checks at migrate and boot, atomic writes through a command hook, reads through the host's read port, the off state and uninstall.
sidebar_label: Side-table extensions
---

# Side-table extensions

Your instance needs to keep something about a core record that core does not model. A common
case is the key your ERP knows each organization by. The usual answer is a table of your own,
keyed by the core row's id. This is a **side table**, rung **D1** of the data ladder on
[The customisation ladder](./customisation-ladder.md#the-data-ladder-where-new-data-lives).
You write the table and its entity. The platform checks that they are shaped correctly at every
`migrate` and every boot. A core upgrade cannot break the table without the platform noticing.

This page is written for an instance author building a per-deployment overlay module. An
installed package and a core module declare side tables in exactly the same way. Only the
`origin` shown in messages and listings differs.

The rule itself has one full statement, item 4b of `specs/conventions/module-migrations.md` in
the repository. This page walks through it with a working module. Where the two seem to
disagree, the convention is right.

## The reference module

`backend/src/apps/example/modules/example_erp_keys/` is the reference overlay module of the
`example` deployment. Copy it when you build your own. It keeps one ERP key per organization,
unique across the shop, in a side table on `organizations`:

| File | What it holds |
| --- | --- |
| `manifest.ts` | the `extends` declaration, the dependency on `organizations`, the activation control |
| `entities/example-erp-organization-key.entity.ts` | the side entity |
| `migrations/20261127T080901_example_erp_keys_create_organization_keys.ts` | the side table and its cascading foreign key |
| `hooks/fill-erp-key.ts` | the module's own write Command, and the `beforeCommit` hook that runs it |
| `services/erp-keys.ts` | the loader behind `include: ['extensions.example_erp_keys']` |
| `ports.ts` | the schema of the value the loader attaches |
| `backend.ts` | the registrations: entities, hook, loader, port, admin route |

Its behaviour is covered by tests you can copy:
`backend/test/integration/overlay/example-erp-keys.test.ts` (the hook, the read, tenant
isolation, the off state) and
`backend/test/integration/_lifecycle/example-erp-keys-uninstall.integration.test.ts` (the
checks over a discovered overlay module, and the hard uninstall).

## When a side table is the answer

Data has three rungs below "ask the owner", and you start at the bottom:

| You need | Use |
| --- | --- |
| A field an operator defines and edits in the admin, with no code | **D0** — [runtime custom fields](./custom-fields.md) |
| Data your module owns about a core record: its own constraints (a key unique across the shop), its own types, rows your module alone writes, a table that goes away when the module does | **D1** — a side table (this page) |
| A value that belongs **on** the core row: read with it, indexed with it, unique across it | **D2** — [declared extension columns](./schema-extensions.md) |

A side table has a few things D2 columns do not. The custom-field host tables can carry one:
`organizations`, `customer_accounts`, `orders`, `quote_requests`, `products`, `categories`,
`crm_opportunities`, `projects`, `tasks` and `project_comments`. The CRM opportunity notes table,
`crm_opportunity_comments`, is a host too, but its tenancy admits no side table. D2 opens
`organizations` only. The host table is
not touched, apart from the foreign key that points at it. A hard uninstall drops the table
with your module.

## Declaring it

The manifest names the host as `<ownerModuleId>.<EntityClassName>` and the table your module
owns:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/manifest.ts -->

```ts
/** The host this module extends, and the side table it owns on it. */
export const EXAMPLE_ERP_KEYS_HOST = 'organizations.Organization';
export const EXAMPLE_ERP_KEYS_TABLE = 'example_erp_keys_organization_keys';
```

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/manifest.ts -->

```ts
  dependencies: ['auth', 'organizations', 'settings'],
  activation: { settingCode: EXAMPLE_ERP_KEYS_SETTING_CODES.ACTIVATION, default: true },
  settings,
  i18n: { bundlesDir: 'i18n' },
  extends: [{ entity: EXAMPLE_ERP_KEYS_HOST, table: EXAMPLE_ERP_KEYS_TABLE }],
```

The host's owning module must be among your `dependencies`, directly or through another
dependency. That dependency also makes your migration run after the one that creates the host
table. A declaration that names a table which is not a host, leaves out the dependency, or
repeats a table is refused before anything starts, and the message names the module, the table
and the remedy.

## The table and its entity

The table's primary key is **one column**, which is the host row's id and a foreign key to it
with `on delete cascade`. Write it in your own migration:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/migrations/20261127T080901_example_erp_keys_create_organization_keys.ts -->

```ts
export class Migration20261127T080901ExampleErpKeysCreateOrganizationKeys extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "example_erp_keys_organization_keys" (
        "organization_id" uuid not null,
        "erp_key" text not null,
        "created_at" timestamptz not null default now(),
        constraint "example_erp_keys_organization_keys_pkey" primary key ("organization_id"),
        constraint "example_erp_keys_organization_keys_erp_key_unique" unique ("erp_key"),
        constraint "example_erp_keys_organization_keys_organization_fk"
          foreign key ("organization_id") references "organizations" ("id") on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "example_erp_keys_organization_keys";`);
  }
}
```

The foreign key is not a write to `organizations`, so the foreign-schema guard every overlay
and package migration runs under lets it through. The table is your module's because your
entity maps it:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/entities/example-erp-organization-key.entity.ts -->

```ts
@OrgScoped()
@Entity({ tableName: 'example_erp_keys_organization_keys' })
export class ExampleErpOrganizationKey {
  [OptionalProps]?: 'createdAt';

  @PrimaryKey({ type: 'uuid', fieldName: 'organization_id' })
  organizationId!: string;

  @Unique({ name: ERP_KEY_UNIQUE_CONSTRAINT })
  @Property({ type: 'text' })
  erpKey!: string;

  @Property({ type: 'timestamptz', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
```

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/backend.ts -->

```ts
export const entities = [ExampleErpOrganizationKey];
```

**The tenancy decorator follows the host.** The side row belongs to the tenant its host row
belongs to, and it never carries its own copy of an `organization_id` that could go stale. On
`organizations`, which is the tenant itself, the side entity is `@GlobalEntity()` or
`@OrgScoped()` keyed by its primary key. The reference module uses the second, so another
organization's key reads as "not found". Each other host admits one form. If you pick the wrong
one, the platform refuses it and the message names the form your host needs. The full table is
in the convention.

## What `migrate` and boot check

You never run these checks yourself. They run wherever the platform opens the database:

- **When the ORM starts** (every `migrate`, every boot, every lifecycle `install`), the entity is
  checked: your module's entity maps the declared table, it has one `uuid` primary-key property,
  and its tenancy decorator is one the host admits.
- **Inside the `migrate` transaction**, after your migrations have run, one catalog query checks
  every declared side table at once: the table exists, a foreign key equal to its primary key
  references the host's primary key, and that key cascades. A violation rolls the whole run
  back. Lifecycle `install` goes through the same path.
- **At boot**, the same query runs read-only, and a violation stops the backend from starting.
  This is what catches a foreign key dropped by hand or lost in an upgrade.

Every finding names its rule, the module, the table and the fix. All findings of one run are
printed together.

To see every side table, run `pnpm run module:schema-extensions list` in the instance root. In a
checkout of the Endora Commerce repository, the same command is
`pnpm --filter backend run module:schema-extensions list`. Each side
table is an `entity-extension` row with status `verified`, `violation:<rule>`, `undeclared` or
`unowned`. `--json` and `--module <id>` work as they do for columns.

**Declare every side table you already have.** The same query also finds tables that are shaped
like a side table but that nobody declared: any table whose whole primary key is also a foreign key
to a host, with any on-delete action (`cascade`, `restrict`, `set null`…). Once you declare one, its
key must be `on delete cascade` like any other. One mapped by a module's entity is reported as
`undeclared-entity-extension`. Since 0.114.0 it is refused at `migrate` and at boot, like a
violation; in 0.113.0 it was a warning. The finding names the `extends` entry to add. A table
that no module maps any more is `unowned-entity-extension`, which is always a warning.

## Writing, atomically with the core row

The platform offers no write path into your table. Your module writes its own rows through its
own Commands, so the writes are audited like every other write. Here the write is one Command:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/hooks/fill-erp-key.ts -->

```ts
export function setErpKeyCommand(organizationId: string, erpKey: string): Command<null> {
  return {
    action: SET_ERP_KEY_ACTION,
    objectType: 'organization',
    objectId: organizationId,
    async run({ em }) {
      em.create(ExampleErpOrganizationKey, { organizationId, erpKey });
      try {
        await em.flush();
      } catch (error) {
        // The flush writes everything pending on the transaction, so only a
        // violation of this module's own constraint is a key already taken;
        // another hook's violation reaches its caller unchanged.
        if (
          error instanceof UniqueConstraintViolationException &&
          (error as UniqueConstraintViolationException & { constraint?: unknown }).constraint === ERP_KEY_UNIQUE_CONSTRAINT
        ) {
          throw new CommandHookRefusal(
            409,
            EXAMPLE_ERP_KEYS_ERROR_CODES.KEY_TAKEN,
            'Another organization already holds this ERP key.',
          );
        }
        throw error;
      }
      return { result: null, before: null, after: { changedFields: ['erpKey'] } };
    },
  };
}
```

To create the side row **in the same transaction** as the organization, the module registers a
`beforeCommit` [command hook](./command-bus.md#command-hooks-beforecommit) on the host's hookable
action:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/backend.ts -->

```ts
ctx.commandHooks([
  {
    id: 'fill-erp-key',
    on: ORGANIZATION_HOOKABLE_ACTIONS.create,
    phase: 'beforeCommit',
    handler: fillErpKeyOnCreate,
  },
]);
```

The hook runs the Command with `ctx.run`, on the create's own transaction. It then reports the
field it wrote by **name**, never by value:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/hooks/fill-erp-key.ts -->

```ts
export async function fillErpKeyOnCreate(ctx: CommandHookContext<OrganizationCreateHookData>): Promise<void> {
  if (ctx.extension === undefined) return;
  const parsed = ErpKeyInputSchema.safeParse(ctx.extension);
  const erpKey = parsed.success ? normalizeErpKey(parsed.data.erpKey) : '';
  if (!ERP_KEY_PATTERN.test(erpKey)) {
    throw new CommandHookRefusal(
      422,
      EXAMPLE_ERP_KEYS_ERROR_CODES.KEY_INVALID,
      'An ERP key is 1–40 letters, digits and hyphens, starting with a letter or a digit.',
    );
  }
  await ctx.run(setErpKeyCommand(ctx.data.organization.id, erpKey));
  ctx.noteAuditChanges(['erpKey']);
}
```

A server-side caller, such as an ERP import, passes the key as extension input:
`organizationCommandPort.create(input, { extensions: { example_erp_keys: { erpKey } } })`. No
HTTP body carries `extensions`, so an administrator's create passes through untouched. The
results:

- The organization and its key commit together, or neither does. A refused key (`422`
  malformed, `409` already taken) rolls back the whole create.
- The organization's own audit entry gains
  `extensions.example_erp_keys.changedFields: ['erpKey']`. The module's Command writes its own
  entry, `example_erp_keys.key.set`. Neither entry contains the key itself.

A hook holds the host's transaction open while it runs, so it makes no remote call.

## Reading, through the host's read port

Other modules read your data through the host's published read port, not through a port of
yours. Your module registers one **loader** for the host, beside the hook:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/backend.ts -->

```ts
ctx.entityExtensionLoaders([
  {
    host: EXAMPLE_ERP_KEYS_HOST,
    schema: ExampleErpKeyExtensionSchema,
    load: loadErpKeys,
    // Also on the Organization admin reads (`?extensions=example_erp_keys`),
    // and only to an admin holding this module's own read code (issue #2078).
    adminReads: true,
    readPermission: EXAMPLE_ERP_KEYS_PERMISSION,
  },
]);
```

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/ports.ts -->

```ts
/** The extension attribute's value on an Organization record. */
export const ExampleErpKeyExtensionSchema = z.object({ erpKey: z.string().regex(ERP_KEY_PATTERN) }).strict();
export type ExampleErpKeyExtension = z.infer<typeof ExampleErpKeyExtensionSchema>;
```

The loader reads every requested id with one statement:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/services/erp-keys.ts -->

```ts
export async function loadErpKeys(
  ids: readonly string[],
  { em }: { readonly em: EntityManager },
): Promise<ReadonlyMap<string, ExampleErpKeyExtension>> {
  if (ids.length === 0) return new Map();
  const rows = await em.find(ExampleErpOrganizationKey, { organizationId: { $in: [...ids] } });
  return new Map(rows.map((row) => [row.organizationId, { erpKey: row.erpKey }]));
}
```

A consumer asks for the module by name:
`organizationDetailsPort.findByIds(ids, { include: ['extensions.example_erp_keys'] })`. Each
record then carries `extensions: { example_erp_keys: { erpKey: 'SAP-42' } }`, or
`{ example_erp_keys: null }` when the organization has no key. The read ports of the nine aggregates
(every host above except the two note tables, which have no read port of their own) accept
`include` on the methods that return records.

The same loader also serves the organizations admin detail and list reads under
`?extensions=example_erp_keys`, because it opts in with `adminReads: true`. Its `readPermission`
keeps the keys there for admins holding `example_erp_keys:read`; every other admin gets no
`example_erp_keys` key ([Guarding the reads with a permission](./schema-extensions.md#guarding-admin-reads-with-a-permission)).
The read ports are not affected by either option. Without `readPermission`, the same keys would go
to anyone who can read the organization record through those admin routes.

- **One call per read.** The loader is called once with the ids of every record the port is
  about to return, however many there are. Without `include`, it is never called and the
  records are exactly what they were before.
- **The loader sees what the caller may see, and no more.** It receives only records the host
  port has already authorised, it runs on the port's entity manager and in the caller's tenant
  context, and it must never widen its scope. In the reference module, a caller in another
  organization gets the organization record with `example_erp_keys: null`.
- **Values are checked.** Every value is parsed with the loader's `schema`. A value the schema
  refuses fails the read with a `500` that names your module.
- **A name nothing serves is an error.** If no module in the build registered a loader for that
  name on that host, the read is refused with `422 ENTITY_EXTENSION_UNCLAIMED`. That usually
  means a typo or a missing dependency.
- One loader per host per module. A module with two side tables on one host reads both in that
  one loader.

### Your own code goes through the host's scope too

On a host scoped to an organization (`orders`, `customer_accounts`, `quote_requests` and
`crm_opportunities`), the side entity is `@TransitivelyScoped('<HostClass>', '<pkProperty>')`.
That decorator names the host for the checks at `migrate` and boot, and it adds **no** filter to
queries. A direct `em.find` of the side entity therefore returns the rows of every organization,
whatever the caller's tenant, and nothing stops a flush from writing another organization's row.
The protection is the host's scope. Your module reaches a side row only for a host row that the
caller's scope has already returned:

- **Reading.** Other modules read through the loader, which is handed only ids the host port has
  already authorised. In your module's own routes and services, load the host row first, through
  the host's read port, and read the side row by its primary key only if the host row came back.
- **Writing.** Write from your own Command after loading the host row the same way, or from a
  `beforeCommit` hook on the host's action, which runs for a host row the host's Command has
  already authorised.
- **System scope.** A read under `withSystemScope` is for a host row the caller is already
  authorised for. Never use it to find out which host rows have a side row.

`organizations` works differently, because the organization **is** the tenant and its scope is
global. `organizationDetailsPort` returns any organization to any caller inside the backend, and
it hands that organization's id to your loader. On this host, the side entity's own decorator is
the only guard. With `@OrgScoped()` keyed by the primary key, as in the reference module, another
organization's row reads as not found. With `@GlobalEntity()`, any caller inside the backend can
read any organization's side row, just as it can read the organization itself. That is by design,
so pick `@OrgScoped()` for anything one organization must not see of another.

`backend/test/contract/quote_requests/side-table-host-scope.test.ts` checks both cases against the
two side tables of the `quote_requests` module.

To show the value on the host's admin screens as well, the loader can opt in with
`adminReads: true`. See
[Serving the same key from a side table](./schema-extensions.md#serving-the-same-key-from-a-side-table).

## Switching the module off

Switching the module off removes everything it adds and keeps its rows:

- A read that includes `extensions.example_erp_keys` returns records with **no** key for the
  module. The key is absent, not `null`, and there is no error. The loader is not called.
- The hook does not run. A create that carries `extensions.example_erp_keys` input is refused
  with `422 COMMAND_EXTENSION_UNCLAIMED`, as it would be if the module had never been installed.
  A create without that input goes through as usual.
- The module's routes, port, admin screen and palette action are withdrawn, as for any module.
- Its rows stay. Switching the module back on brings back every key as it was.

The reference module's integration test asserts each of these points, and your module's
off-state test should do the same.

## Uninstalling, and deleting the host row

- `module:uninstall <id> --hard` reverts your module's migrations, so your own `down()` drops
  your own table. Nothing on the host table changes. The guard refuses a `down()` that would
  drop a table another module's entity maps.
- An overlay module that is still in the deployment's tree is installed again at the next boot,
  and the next `migrate` recreates its table, empty. To keep a module gone, remove it from the
  tree.
- A soft uninstall, like switching the module off, keeps the table and its rows.
- Uninstalling the host's module while yours is installed is refused (`dependents-block`).
- Deleting a host row deletes its side row through the cascade. A soft delete (`deleted_at`)
  leaves it in place.

## When two host records are merged

Two organizations, or two projects, can be merged into one. Your side table on such a host holds
a row for each, so your manifest says what a merge does with it, in `merge.participates`. The
reference is the key of your entity, whatever it is called:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/manifest.ts -->

```ts
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'erp-keys',
        phase: 'configuration',
        references: [
          { entity: 'ExampleErpOrganizationKey', property: 'organizationId', disposition: 'survivor_wins_fill_gaps' },
        ],
      },
    ],
  },
```

`survivor_wins_fill_gaps` moves the row only when the record that stays has none, and `kept` leaves
it on the archived record. A disposition that moves rows also needs a participant, which
`registerModule` hands to `ctx.merge.participate(…)`; the reference module's is in `merge.ts`.
`kept` needs neither a participant nor a `phase`.

While your module is on and its table is not declared, a merge of that host is refused with
`409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`, naming your module, the entity and the property.
`endora generate` prints the same as a warning for the overlay modules of an instance, before
anybody tries a merge.

## What a side table does not get

The platform does not generate a side table from the declaration. You write the migration, and
the platform checks it. Side-table values are not carried into the host's list filters or
sorting, search, exports, PDFs, storefront responses or events.
