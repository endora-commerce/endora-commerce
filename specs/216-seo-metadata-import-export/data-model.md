# Data model: Bulk import and export of SEO metadata

Migrations are scaffolded with `pnpm --filter backend run migration:new` and named by owner; no
number is assigned here (`specs/conventions/module-migrations.md`).

## 1. `seo_meta_overrides` (existing, `seo`) — unchanged

No column, index or constraint changes. The import writes rows with the semantics of R-1:
product rows only through `seoProductMetaWritePort` inside `catalog`'s Command; category and CMS
page rows (language rows) through the new import Command. `updated_at` is stamped on every write
(the entity's `onUpdate` and the raw `update … updated_at = now()` of the product port). The unique
index on (`entity_type`, `entity_id`, `locale`) is case-sensitive, so `pl-PL` and `pl-pl` may both
exist; the sheet's language resolution (`contracts/seo-meta-sheet.md` §4) handles that without a
schema change.

## 2. `seo_meta_imports` (new, `seo`) — one applied SEO sheet import

Migration (one, holding both tables of §2 and §3):
`pnpm --filter backend run migration:new -- --module seo --name seo_meta_imports`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | the import id; the Command's `objectId` |
| `created_at` | timestamptz not null | |
| `file_name` | varchar(255) null | as the upload named it; shown in Recent imports (not in the audit entry) |
| `counts` | jsonb not null | `{ created, updated, removed, unchanged, refused }` |
| `revertible` | boolean not null default true | false after an undo that restored anything, or after purge |
| `undo_status` | varchar(24) not null default `'none'` | `none` \| `reverted` \| `partially_reverted` (`UndoStatus`) |
| `reverted_at` | timestamptz null | |

No pre-state on this row: an import of 50 000 overrides would make it a ~25 MB jsonb value read and
written whole. The pre-state lives in §3, one row per override (the operation row of
`audit-state.md` §4, split by item). Index: `(created_at desc)`. Entity `SeoMetaImport`,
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
| `before` | jsonb null | the five fields before the import; `null` = the override did not exist |
| `after` | jsonb null | the five fields after; `null` = the import removed it |

Unique `(import_id, ordinal)`; index `(entity_type, entity_id, locale)` is not needed (undo reads by
import). Written in the same transaction as the overrides, in batches of 1 000. Entity
`SeoMetaImportItem`, `@GlobalEntity()`. Size: ≤ 50 000 rows per import, ≈ 1 KB each at the field
maxima; the 20 kept imports bound the table at ≈ 1 M rows / ≈ 1 GB in the worst case and a few MB
in practice (T065 measures it).

**Retention**: the import Command deletes the items of every import beyond the 20 most recent
(`SEO_META_IMPORT_UNDO_DEPTH`) and sets `revertible = false` on it; the `seo_meta_imports` row stays
as history.

## 4. Undo (`seo_meta_override.import.revert`)

Reads the import's items by `ordinal` in pages of 1 000 and hands each as a `RevertRecord` to the
platform's `applyUndo` (feature 213's pattern):

- `recordId` = `override_id`; `before` / `after` = the item's, with an absent override represented
  as `{ exists: false }` and a present one as `{ exists: true, …five fields }` (never `null`).
- `readCurrent` reads **by address** (`entity_type`, `entity_id`, `locale`), not by id. A
  removed-by-the-import override whose address is now held by another row (someone re-created it)
  therefore reads `{ exists: true, … }` ≠ `after` and is a conflict `changed_since_operation`; the
  undo never inserts a second row at an address.
- `applyUndo` checks `matchesBefore` first: an override the import created that somebody has since
  deleted reads `{ exists: false }` = `before` and counts as **reverted** (already in its prior
  state), not as a conflict. Otherwise `current ≠ after` ⇒ conflict.
- `restore` deletes (created), updates (updated) or re-inserts with `override_id` (removed).

**State transitions**: `revertible, none` → (undo, all restored or already in prior state)
`reverted` / (some restored, some conflicts) `partially_reverted` / (nothing restored, all
conflicts) stays `none` **and revertible** — nothing was changed, so the operator may resolve the
conflicts and try again. `reverted` and `partially_reverted` are final: a second undo is refused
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

- `SeoMetaSheetRow` — `{ entityType: 'category' | 'cms_page'; id?: string; key?: string;
  language: string; title?: CellOp; description?: CellOp; ogTitle?: CellOp; ogDescription?: CellOp;
  ogImageUrl?: CellOp }` where `CellOp` = `{ op: 'set'; value: string } | { op: 'inherit' }` (the
  adapter refuses `NULL` and drops empty cells before the port). Position = array index.
- `SeoMetaImportReport` (port, 0-based) — `{ dryRun, outcomes: { created, updated, removed,
  unchanged, refused }, importId: string | null, errors: [{ index, code }], fieldErrors: [{ index,
  column, code }], warnings }`, warnings `seo_display_length { column, limit, rows, firstIndexes }`
  | `language_not_offered { language, rows }` | `key_differs { index }`.
- `ImportReport` (centre, `importExportImportReportSchema`, 1-based spreadsheet rows) — today's
  fields plus `outcomes?`, `importId?` and the warning union of `contracts/ports.md` §5, where
  `key_differs { rowNumber }`, `seo_display_length { …, firstRows }` and `seo_columns_ignored {
  columns, cells, profileSetting: 'allowSeoColumns' }`. `rowNumber = index + 2`. Lists capped at
  1 000 row errors and 1 000 field errors with `truncated`; counts whole.
- `BulkImportReport` — unchanged.
- `ScopedValuesExport.globalColumns?: Array<{ field: FieldPath }>` — Global SEO columns; values in
  the existing `values[productId][column]` map; a product without a Global own value has no entry
  (the file cell is empty, never `INHERIT`).
- `SeoProductOverrideRow` (read port) — `{ productId, channelId: string | null, languageCode:
  string | null, values: Partial<Record<SeoProductMetaField, SeoProductMetaOwnValue>> }`.
- `SeoMetaExportRow` (read port) — `{ entityType, id, key, language, title, description, ogTitle,
  ogDescription, ogImageUrl }` (nulls for fields without an override); `key` = category Global key
  or CMS slug.

## 7. Validation summary

| Value | Products file | SEO sheet |
| --- | --- | --- |
| title, ogTitle | ≤ 160 (`invalid`) | ≤ 160 (`too_long`) |
| description, ogDescription | ≤ 400 | ≤ 400 |
| ogImageUrl | `ogImageUrlSchema`, ≤ 2 048 | `ogImageUrlSchema` |
| `NULL` | deliberately empty | refused `not_emptyable` |
| `INHERIT` | remove own value; refused at Global (`inherit_at_global`) | remove the field |
| title > 60 / description > 160 | warning `seo_display_length` | warning `seo_display_length` |
| scope | channel membership and offered language (`SCOPE_INVALID`) | language 2–10 characters; exact, then unique case-insensitive match; not offered ⇒ warning |
| identity | `sku` | `id` within `entity_type` wins, else (`entity_type`, `key`) — key NFC + lower case for categories, slug for CMS pages |
| file | UTF-8 (buffer parser, fatal decode, no U+FFFD), ≤ 10 MiB, ≤ 50 000 rows, ≤ 500 columns on import; export refused only when SEO columns take it past 500 | UTF-8, ≤ 10 MiB, ≤ 50 000 rows (400, adapter before port) |
