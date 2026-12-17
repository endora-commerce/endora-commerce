# Data model: Bulk import and export of SEO metadata

Migrations are scaffolded with `pnpm --filter backend run migration:new` and named by owner; no
number is assigned here (`specs/conventions/module-migrations.md`).

## 1. `seo_meta_overrides` (existing, `seo`) — unchanged

No column, index or constraint changes. The import writes rows with the semantics of R-1:
product rows only through `seoProductMetaWritePort` inside `catalog`'s Command; category and CMS
page rows (language rows) through the new import Command. `updated_at` is stamped on every write
(the entity's `onUpdate` and the raw `update … updated_at = now()` of the product port).

## 2. `seo_meta_imports` (new, `seo`) — one applied SEO sheet import

Migration: `pnpm --filter backend run migration:new -- --module seo --name seo_meta_imports`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | the import id; the Command's `objectId` |
| `created_at` | timestamptz not null | |
| `file_name` | varchar(255) null | as the upload named it; shown in Recent imports (not in the audit entry) |
| `counts` | jsonb not null | `{ created, updated, removed, unchanged, refused }` |
| `revert_state` | jsonb null | `RevertRecord[]`; `null` once purged |
| `revertible` | boolean not null default true | false after undo or purge |
| `undo_status` | varchar(24) not null default `'none'` | `none` \| `reverted` \| `partially_reverted` (`UndoStatus`) |
| `reverted_at` | timestamptz null | |

Index: `(created_at desc)`. Entity `SeoMetaImport`, `@GlobalEntity()`, registered in `seo`'s
`entities` array; classified in the tenant classification ledger as platform-global configuration.

**`RevertRecord` for one override** (`recordId` = the override row id):

| Import outcome | `before` | `after` |
| --- | --- | --- |
| created | `{ exists: false }` | `{ exists: true, title, description, ogTitle, ogDescription, ogImageUrl }` |
| updated | `{ exists: true, …five fields }` | `{ exists: true, …five fields }` |
| removed | `{ exists: true, entityType, entityId, locale, …five fields }` | `{ exists: false }` |

The handlers' `readCurrent` returns `{ exists: false }` for an absent row (never `null`), so
`applyUndo` compares presence like any field; `restore` deletes, updates or re-inserts with the
original id. A row the import created and somebody deleted since compares `{ exists: false }` ≠
`after` ⇒ conflict `changed_since_operation`.

**Retention**: the import Command sets `revert_state = null, revertible = false` on every row
beyond the 20 most recent (`SEO_META_IMPORT_UNDO_DEPTH`).

**State transitions**: `revertible, none` → (undo, all restored) `reverted` / (some conflicts)
`partially_reverted` / (none restored) `none`; any → (purge) `revertible = false`. A second undo is
refused (`SEO_META_IMPORT_NOT_REVERTIBLE`) — `partially_reverted` is final, as in 213.

## 3. `import_profiles` (existing, `import_export`) — one column

Migration: `pnpm --filter backend run migration:new -- --module import_export --name import_profile_allow_seo_columns`.

| Column | Type | Notes |
| --- | --- | --- |
| `allow_seo_columns` | boolean not null default false | every existing profile reads `false` after the upgrade (FR-010) |

Entity `ImportProfile` gains `allowSeoColumns: boolean = false` (in `OptionalProps`).
`auditStateOf` gains `allowSeoColumns` (a boolean — list 1 of `audit-state.md`; the record is
platform-global anyway). Contract: `importProfileSchema.allowSeoColumns: boolean`;
`createImportProfileRequestSchema.allowSeoColumns: boolean.optional().default(false)`; the update
schema follows (`partial`).

## 4. Contract records (no table)

- `SeoMetaSheetRow` — `{ entityType: 'category' | 'cms_page'; id?: string; key?: string;
  language: string; title?: CellOp; description?: CellOp; ogTitle?: CellOp; ogDescription?: CellOp;
  ogImageUrl?: CellOp; line: number }` where `CellOp` = `{ op: 'set'; value: string } |
  { op: 'inherit' }` (the adapter refuses `NULL` and drops empty cells before the port).
- `SeoMetaImportReport` — `{ dryRun, importId?, created, updated, removed, unchanged, refused,
  rows: Array<{ line, outcome: 'created' | 'updated' | 'removed' | 'unchanged' | 'refused', code?,
  column?, warnings?: string[] }>, warnings: SeoImportWarning[], truncated? }`; refusals listed up
  to 1 000 row errors and 1 000 field errors (the products report's bound), counts always whole.
- `SeoImportWarning` — `{ kind: 'seo_display_length'; column; limit; rows; firstRows: number[] }`
  | `{ kind: 'language_not_offered'; language; rows }` | `{ kind: 'key_differs'; line; column: 'key' }`.
- `BulkImportReport.warnings` (products) gains `{ kind: 'seo_columns_ignored'; columns: string[];
  cells: number; profileSetting: 'allowSeoColumns' }` and `{ kind: 'seo_display_length'; column; limit; rows; firstRows }`.
- `ScopedValuesExport.globalColumns?: Array<{ field: FieldPath }>` — Global SEO columns; values in
  the existing `values[productId][column]` map.
- `SeoProductOverrideRow` (read port) — `{ productId, channelId: string | null, languageCode:
  string | null, values: Partial<Record<SeoProductMetaField, SeoProductMetaOwnValue>> }`.
- `SeoMetaExportRow` (read port) — `{ entityType, id, key, language, title, description, ogTitle,
  ogDescription, ogImageUrl }` (nulls for fields without an override).

## 5. Validation summary

| Value | Products file | SEO sheet |
| --- | --- | --- |
| title, ogTitle | ≤ 160 (`invalid`) | ≤ 160 (`too_long`) |
| description, ogDescription | ≤ 400 | ≤ 400 |
| ogImageUrl | `ogImageUrlSchema`, ≤ 2 048 | `ogImageUrlSchema` |
| `NULL` | deliberately empty (refused at nothing) | refused `not_emptyable` |
| `INHERIT` | remove own value; refused at Global (`inherit_at_global`) | remove the field |
| title > 60 / description > 160 | warning `seo_display_length` | warning `seo_display_length` |
| scope | channel membership and offered language (`SCOPE_INVALID`) | language grammar; not offered ⇒ warning |
| identity | `sku` | `id` wins, else (`entity_type`, `key`) |
