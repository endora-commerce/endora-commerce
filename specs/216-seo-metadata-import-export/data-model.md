# Data model: Bulk import and export of SEO metadata

Migrations are scaffolded with `pnpm --filter backend run migration:new` and named by owner; no
number is assigned here (`specs/conventions/module-migrations.md`).

## 1. `seo_meta_overrides` (existing, `seo`) — unchanged by 216

No column, index or constraint changes. The import writes rows with the semantics of R-1:
product rows only through `seoProductMetaWritePort` inside `catalog`'s Command; category and CMS
page rows (language rows) through the new import Command. `updated_at` is stamped on every write
(the entity's `onUpdate` and the raw `update … updated_at = now()` of the product port). The unique
index on (`entity_type`, `entity_id`, `locale`) is case-sensitive, so `pl-PL` and `pl-pl` may both
exist; the sheet's language resolution (`contracts/seo-meta-sheet.md` §4) handles that without a
schema change.

*(2026-12-23, requirements from spec 220)* — spec 220's PR-1 adds five columns to this row
(`robots`, `canonical_kind`, `canonical_entity_type`, `canonical_entity_id`, `canonical_path`;
`specs/220-page-robots-canonical/data-model.md`). 216 does not list the row's columns anywhere: it
reads a row through `seoMetaOverrideAuditState` and writes one through `applySeoMetaOverrideState`
(§8), so the same code is correct before and after that migration, whichever merges first.

## 2. `seo_meta_imports` (new, `seo`) — one applied SEO sheet import

Migration (one, holding both tables of §2 and §3):
`pnpm --filter backend run migration:new -- --module seo --name seo_meta_imports`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | the import id; the Command's `objectId` |
| `created_at` | timestamptz not null | the database's clock, read under the import lock: servers' own clocks may differ, and the order decides what the retention keeps |
| `file_name` | varchar(255) null | as the upload named it; shown in Recent imports (not in the audit entry) |
| `actor_admin_user_id` | uuid null | who imported (FR-030); `null` for a system or API-key actor. *(2026-12-23, PR-3)* |
| `counts` | jsonb not null | `{ created, updated, removed, unchanged, refused }` |
| `revertible` | boolean not null default true | false after an undo that restored anything or met only `missing` conflicts, or after purge |
| `undo_status` | varchar(24) not null default `'none'` | `none` \| `reverted` \| `partially_reverted` (`UndoStatus`) |
| `reverted_at` | timestamptz null | |

No pre-state on this row: an import of 50 000 overrides would make it a ~25 MB jsonb value read and
written whole. The pre-state lives in §3, one row per override (the operation row of
`audit-state.md` §4, split by item). Index: `(created_at)`. Entity `SeoMetaImport`,
`@GlobalEntity()`, registered in `seo`'s `entities` array; classified in the tenant classification
ledger as platform-global configuration.

## 3. `seo_meta_import_items` (new, `seo`) — one changed override of an import

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `import_id` | uuid not null, FK → `seo_meta_imports.id` on delete cascade | |
| `ordinal` | integer not null | order of application; undo pages by it |
| `override_id` | uuid not null | the override row's id (kept on re-insert) |
| `entity_type` | varchar not null | the override's address … |
| `entity_id` | uuid not null | … |
| `locale` | varchar not null | … as stored |
| `before` | jsonb null | the override's whole state before the import — `seoMetaOverrideAuditState(row)` as returned, address and every value key *(2026-12-23, requirements from spec 220; was "the five fields")*; `null` = the override did not exist |
| `after` | jsonb null | the whole state after, the same projection; `null` = the import removed it |

Unique `(import_id, ordinal)`; index `(entity_type, entity_id, locale)` is not needed (undo reads by
import). Written in the same transaction as the overrides, in batches of 1 000. Entity
`SeoMetaImportItem`, `@GlobalEntity()`. Size: ≤ 50 000 rows per import, ≈ 1 KB each typically
(*2026-12-23*: at the field maxima one state is ≈ 3.2 KB for the five fields and ≈ 5.3 KB with spec
220's canonical path, before and after doubling it — T101 measures); the 20 kept imports bound the table at ≈ 1 M rows / ≈ 1 GB in the worst case and a few MB
in practice. *Measured 2026-12-23* (T101): ≈ 0.35 KB per state for ordinary texts, 72 MB after two imports
of 50 000 rows, so 20 such imports hold just under 1 GB.

**Retention**: the import Command deletes the items of every import beyond the 20 most recent
(`SEO_META_IMPORT_UNDO_DEPTH`) and sets `revertible = false` on it; the `seo_meta_imports` row stays
as history.

## 4. Undo (`seo_meta_override.import.revert`)

Reads the import's items by `ordinal` in pages of 1 000 and hands each as a `RevertRecord` to the
platform's `applyUndo` (feature 213's pattern):

- `recordId` = `override_id`; `before` / `after` = the item's, with an absent override represented
  as `{ exists: false }` and a present one as `{ exists: true, …state }` (never `null`), where `state`
  is the whole projection (*2026-12-23, requirements from spec 220*; was "five fields").
- *(2026-12-23)* **One projection for all four uses** — "is the row empty", the import's before
  state, its after state, and undo's compare and restore all use `seoMetaOverrideAuditState` and the
  functions of §8, never five named fields. Compare: equal when `changedSeoMetaKeys` is empty, an
  absent key read as `null` (an item recorded before spec 220's columns existed). Restore:
  `applySeoMetaOverrideState(row, before)`, which writes **every** value key, so a robots directive or
  canonical override the import removed with its row comes back with it, and one set after the import
  makes the override a conflict rather than being overwritten.
- `readCurrent` reads **by address** (`entity_type`, `entity_id`, `locale`), not by id. A
  removed-by-the-import override whose address is now held by another row (someone re-created it)
  therefore reads `{ exists: true, … }` ≠ `after` and is a conflict `changed_since_operation`; the
  undo never inserts a second row at an address.
- `applyUndo` checks `matchesBefore` first: an override the import created that somebody has since
  deleted reads `{ exists: false }` = `before` and counts as **reverted** (already in its prior
  state), not as a conflict. Otherwise `current ≠ after` ⇒ conflict.
  An override whose page was deleted since is a conflict `missing`, whatever it holds *(2026-12-23, first
  run on a server)*. Deleting a CMS page removes its row and deleting a category marks it; neither has a
  restore, and neither touches the page's overrides, which stay stored and unused. A blog post has no
  override. While CMS is off its pages count as existing.
  An override that would have to be inserted beside one of the same page whose language differs in
  case only (`pl-PL` / `pl-pl`) is a conflict too, whatever that one holds: every later file would
  refuse the page as `ambiguous_language`. An undo that wrote nothing and stays open writes no audit
  entry *(2026-12-23, review of PR-3)*.
- `restore` deletes (created), updates (updated) or re-inserts with `override_id` (removed) — the
  update and the re-insert through `applySeoMetaOverrideState`.
- *(2026-12-23)* The revert collects one `SeoMetaRowChange` per restored override and hands the list
  to the composed announcers after its writes (`contracts/ports.md` §7).

**State transitions**: `revertible, none` → (undo, all restored or already in prior state)
`reverted` / (some restored, some conflicts) `partially_reverted` / (nothing restored, all
conflicts) stays `none` **and revertible** — nothing was changed, so the operator may resolve the
conflicts and try again. *(2026-12-23, PR-3)*: "nothing restored" means nothing **written**: with
conflicts, overrides already in their prior state do not make the undo final. `reverted` and `partially_reverted` are final: a second undo is refused
`409 SEO_META_IMPORT_NOT_REVERTIBLE`, as in 213. Any → (purge) `revertible = false`.

## 5. `import_profiles` (existing, `import_export`) — one column

Migration: `pnpm --filter backend run migration:new -- --module import_export --name import_profile_allow_seo_columns`.

| Column | Type | Notes |
| --- | --- | --- |
| `allow_seo_columns` | boolean not null default false | every existing profile reads `false` after the upgrade (FR-010) |

Entity `ImportProfile` gains `allowSeoColumns: boolean = false` (in `OptionalProps`).
`auditStateOf` gains `allowSeoColumns` (a boolean — list 1 of `audit-state.md`; the record is
platform-global anyway). Contract: `importProfileSchema.allowSeoColumns: boolean`;
`createImportProfileRequestSchema.allowSeoColumns: boolean.optional().default(false)`; the update
schema follows (`partial`).

## 6. Contract records (no table)

- `SeoMetaSheetRow` — `{ entityType: string; id?: string; key?: string;
  language: string; cells: Readonly<Record<string, SeoSheetCellOp>> }`, `cells` keyed by the `field`
  of `SEO_META_SHEET_VALUE_COLUMNS`, where `SeoSheetCellOp` = `{ op: 'set'; value: string } | { op:
  'inherit' }` (the adapter refuses `NULL` and drops empty cells before the port). Position = array
  index. *(2026-12-23, requirements from spec 220; was five optional members.)* *(2026-12-23, PR-3)*: the identity is
  the file's own text, so the port, not a schema, answers `invalid_entity_type`,
  `product_in_products_file` and `invalid_language`; there is no `seoMetaSheetRowSchema`.
- `SeoMetaImportReport` (port, 0-based) — `{ dryRun, outcomes: { created, updated, removed,
  unchanged, refused }, importId: string | null, errors: [{ index, code }], fieldErrors: [{ index,
  column, code }], warnings }`, warnings `seo_display_length { column, limit, rows, firstIndexes }`
  | `language_not_offered { language, rows }` | `key_differs { index }`. *(2026-12-23, PR-3)*: `truncated?: { errors,
  fieldErrors }` with the whole counts when a list was cut at 1 000.
- `ImportReport` (centre, `importExportImportReportSchema`, 1-based spreadsheet rows) — today's
  fields plus `outcomes?`, `importId?` and the warning union of `contracts/ports.md` §5, where
  `key_differs { rowNumber }`, `seo_display_length { …, firstRows }` and `seo_columns_ignored {
  columns, cells, profileSetting: 'allowSeoColumns' }`. `rowNumber = index + 2`. Lists capped at
  1 000 row errors and 1 000 field errors with `truncated`; counts whole.
- `BulkImportReport` — unchanged.
- `ScopedValuesExport.globalColumns?: Array<{ field: SeoColumnFamily }>` — Global SEO columns, in
  table position order; values in the existing `values[productId][column]` map; a product without a
  Global own value has no entry (the file cell is empty, never `INHERIT`). *(2026-12-23, requirements
  from spec 220: `field` was `FieldPath`.)*
- `ScopedValuesExport.seoScopedColumns?: Array<{ field: SeoColumnFamily; channelId: string;
  channelCode: string; languageCode: string | null }>` *(2026-12-23, new)* — **every** Channel and
  Channel × language SEO column, 216's and later ones; SEO columns never enter `columns`. Ordered by
  table position, then channel code, then the channel scope before its languages. Values in the same
  `values` map.
- `SeoColumnFamily` = `` `seo:${string}` `` *(2026-12-23, new)*; `ProductImportCell.field: FieldPath |
  SeoColumnFamily` (parameter type, write direction).
- `SeoProductOverrideRow` (read port) — `{ productId, channelId: string | null, languageCode:
  string | null, values: Readonly<Record<string, SeoProductMetaOwnValue>> }`, every value the row
  holds keyed by its projection key, inherited keys absent; a row holding nothing is still listed
  with `values: {}` *(2026-12-23; was `Partial<Record<SeoProductMetaField, …>>`)*.
- `SeoMetaExportRow` (read port) — `{ entityType, id, key, language, values: Readonly<Record<string,
  string | null>> }` — every value key of the projection, as stored (canonical as its cell), `null`
  where it inherits; `key` = category Global key or CMS slug. The adapter writes the keys its table
  has columns for and skips the rest *(2026-12-23; was five named members)*.
- `SeoFileColumn`, `SEO_PRODUCT_FILE_COLUMNS`, `SEO_META_SHEET_VALUE_COLUMNS`, `SeoProductCellCheck`,
  `SeoCellCheckAnswer` *(2026-12-23, new)* — `contracts/ports.md` §11.

## 7. Validation summary

| Value | Products file | SEO sheet |
| --- | --- | --- |
| title, ogTitle | ≤ 160 (`too_long`; *2026-12-23*, was `invalid`) | ≤ 160 (`too_long`) |
| description, ogDescription | ≤ 400 | ≤ 400 |
| ogImageUrl | `ogImageUrlSchema`, ≤ 2 048 | `ogImageUrlSchema` |
| `NULL` | deliberately empty (*2026-12-23*: per the row's `nullCell`; spec 220's columns refuse it) | refused `not_emptyable` |
| `INHERIT` | remove own value; refused at Global (`inherit_at_global`) | remove the field |
| title > 60 / description > 160 | warning `seo_display_length` | warning `seo_display_length` |
| scope | channel membership and offered language (`SCOPE_INVALID`) | language 2–10 characters; exact, then unique case-insensitive match; not offered ⇒ warning |
| identity | `sku` | `id` within `entity_type` wins, else (`entity_type`, `key`) — key NFC + lower case for categories, slug for CMS pages |
| file | UTF-8 (buffer parser, fatal decode; U+FFFD in a cell accepted), ≤ 10 MiB, ≤ 50 000 rows, ≤ 500 columns on import; export refused only when SEO columns take it past 500 | UTF-8, ≤ 10 MiB, ≤ 50 000 rows (400, adapter before port) |

## 8. Whole-row functions (`seo`, no table) *(2026-12-23, requirements from spec 220)*

In `packages/modules/seo/src/backend/commands/seo-meta-override.commands.ts`, beside
`seoMetaOverrideAuditState` (the one projection of a row; spec 220 widens it with `robots` and
`canonical`):

```ts
/** A row's whole state: `seoMetaOverrideAuditState(row)`. */
export type SeoMetaOverrideState = Readonly<Record<string, unknown>>;

/** The address keys of the projection; every other key is a value. */
export const SEO_META_OVERRIDE_ADDRESS_KEYS = ['entityType', 'entityId', 'channelId', 'locale'] as const;

/** True when every value key is `null` — over the projection, not over a list of columns. */
export function seoMetaOverrideHoldsNothing(state: SeoMetaOverrideState): boolean;

/** The value keys whose values differ; a key absent on one side reads as `null`. */
export function changedSeoMetaKeys(before: SeoMetaOverrideState | null, after: SeoMetaOverrideState | null): string[];

/** The inverse of the projection: writes every value key of `state` onto `row`. */
export function applySeoMetaOverrideState(row: SeoMetaOverride, state: SeoMetaOverrideState): void;
```

| Use | Function |
| --- | --- |
| Is the override empty (sheet import's removal rule, FR-063) | `seoMetaOverrideHoldsNothing(after)`, only when `changedSeoMetaKeys(before, after)` is not empty |
| Import's before / after, items' `before` / `after` | `seoMetaOverrideAuditState(row)` |
| Undo compare (`readCurrent` vs `after`, `matchesBefore`) | `changedSeoMetaKeys(...)` empty ⇔ equal |
| Undo restore, import write | `applySeoMetaOverrideState(row, state)` |
| Which rows changed directives (R-17) | `changedSeoMetaKeys(before, after)` ∩ `{robots, canonical}` — PR-6's announcer |

Guard (T118): a unit test reads the value properties of `SeoMetaOverride` from the ORM metadata
(every property but `id`, the address and the timestamps), sets each from a fixture, and asserts each
changes the projection and survives `applySeoMetaOverrideState(blank, seoMetaOverrideAuditState(row))`.
A property without a fixture fails the test — so whichever of 216 and spec 220 merges second must
extend the inverse (spec 220 owns the mapping of `canonical` onto its four columns).
