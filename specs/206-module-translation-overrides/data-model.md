# Data model: Operator-editable module translations

Owner of everything below: `_i18n` (`packages/modules/_i18n`). Every table is `@GlobalEntity()`
(platform-global, Principle XI: instance configuration, no organization axis; `research.md` § R2).
Migrations are scaffolded with `pnpm --filter backend run migration:new` in `_i18n`'s
`src/migrations/` — no numbers here (`specs/conventions/module-migrations.md`). Each table arrives
with the work package that first needs it, in its own migration.

## `translation_overrides` (WP-2)

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | primary key |
| `surface` | varchar(16) | no | `platform` (module bundles: admin UI and API) · `storefront` |
| `namespace` | varchar(64) | no | `platform`: the module id as `translation_bundles` stores it (`_i18n`, never the client alias `core`). `storefront`: the literal `storefront` |
| `key` | varchar(255) | no | base key; a plural group is stored without its category suffix |
| `language` | varchar(12) | no | a translation language: lower-case primary subtag (`en`, `pl`, `de`) — `contracts/message-format.md` § 5 |
| `sales_channel_id` | uuid | yes | `null` = instance scope; otherwise the channel. A reference to a platform-global record, checked through the sales-channels read port on write; no cross-module foreign key |
| `shape` | varchar(8) | no | `message` · `plural` |
| `forms` | jsonb | no | `message`: `{ "other": "…" }`. `plural`: one entry per CLDR category of `language` (`pl`: `one`, `few`, `many`, `other`) |
| `base_hash` | char(64) | no | sha256 of the canonical inherited text at save time (`research.md` § R6) |
| `base_forms_at_save` | jsonb | yes | the inherited text `base_hash` was taken from, `{ "other": "…" }` for a message (WP-3). Written by `.set`, re-recorded by `.reviewed`; the editor serves it as `previousBase` of a `base_changed` override. `null` on a row saved before WP-3 |
| `status` | varchar(16) | no | `current` · `base_changed` · `incompatible` · `orphaned`; default `current`; re-derived, never written by a client |
| `revision` | integer | no | starts at 1, +1 per write; optimistic concurrency (`VERSION_CONFLICT`) |
| `created_at` | timestamptz | no | |
| `updated_at` | timestamptz | no | |
| `updated_by` | uuid | yes | admin user id; `null` for a system re-derivation |

Constraints and indexes:

- unique `(surface, namespace, key, language, sales_channel_id)` **nulls not distinct** (PostgreSQL ≥
  15; if the supported floor is lower, two partial unique indexes: one `where sales_channel_id is
  null`, one `where sales_channel_id is not null`) — WP-2 checks the floor in `deploy/compose*.yml`
  and picks;
- index `(surface, language, sales_channel_id)` — the snapshot and channel-delta builds;
- check `shape in ('message','plural')`, `status in (…)`, `surface in (…)`.

Table `translation_override_revision` (WP-3) — one row (`id = 1`, `value bigint`), bumped with
`update … returning` inside every override Command's transaction; its value is the **override
revision** in the cache key (`plan.md` § Cache design). It replaced WP-2's sequence
`translation_overrides_revision_seq`, which advanced outside the writing transaction: a snapshot read
in between paired the old rows with the new revision. The snapshot now reads the counter and the
instance rows in one statement.

Audit: every write is a Command (`plan.md` § Commands); the row is platform-global, so
`stateBefore` / `stateAfter` carry the full row including texts (`specs/conventions/audit-state.md`).

## `translation_catalogue_snapshots` (WP-7)

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `surface` | varchar(16) | no | PK part; only `storefront` today |
| `language` | varchar(12) | no | PK part; translation language (`en-US` → `en`) |
| `entries` | jsonb | no | flat `key → string`, plural groups as suffixed keys |
| `hash` | char(64) | no | the storefront's content hash, sent as `If-None-Match` |
| `fetched_at` | timestamptz | no | |

## Manifest field (WP-1 contracts, WP-2 loader)

`manifest.i18n.overridesDir?: string` — overlay modules only (refused at composition otherwise). Files
`<overridesDir>/<namespace>.<language>.json`, flat `key → string`, plural groups as suffixed keys.
Instance scope only.

## In-memory structures (per process, WP-2)

| Structure | Key | Holds | Invalidated by |
| --- | --- | --- | --- |
| Instance snapshot | `language` | merged layers 1–4 for `platform`, plus the derived catalogue (default, source, placeholders, tags, shape per key) | Redis `b2b:_i18n:translations-changed` (language, scope instance), bundle reconcile, module-state change, TTL 5 s while the subscriber is down |
| Channel delta | `(language, salesChannelId)` | channel overrides only | same channel message (scope = that channel), sales-channel lifecycle events |
| Translation languages | — | `{en, pl} ∪ primary subtags of active languages` with native labels | `languages.changed` |
| Storefront delta | `(language, salesChannelId \| null)` | layers 3–5 for `storefront`, expanded | same channel message (surface storefront) |

Every fill records the generation counter it started under and is not stored if an invalidation
landed meanwhile (the `custom-field-definitions-cache.ts` pattern).

## Status derivation (WP-2)

Run after: boot reconcile, `module:install` / uninstall, `i18n:reload`, storefront catalogue refresh,
any instance override write (for the channel overrides beneath it), sales-channel deletion. Rules in
`research.md` § R6; the statuses are written with one `update … where id = any(?)` per status,
system actor, `command-coverage-ignore` with the reconciler's reason (a derived field, not an operator
write).
