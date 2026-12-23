# Contract: the SEO metadata sheet (import/export entity `seo-meta`)

Entity slug `seo-meta`, kebab-case as `url-redirects`: it is a segment of the static import route, which
`check:naming` holds to kebab-case, and the centre's `FILENAME_RE` takes a hyphen since spec 213.
*(2026-12-23, PR-3: was `seo_meta`.)*

Adapter: `packages/modules/import_export/src/backend/services/adapters/seo-meta.adapter.ts`,
`owners: ['seo', 'catalog', 'cms']`, `exportPermission: 'catalog:write'`, `importPermission: 'catalog:write'` (ruling
OQ-6), `requiresProfile: false`, `refusedToNarrowedProductScopes: false` (it carries no product),
`guardsOwnCells: true`, `exportByteOrderMark: true`. Parsing with `parseCsv`, the file-level checks
(§1), row numbering, the `400`/`404`/`405` envelope and the entity list are the centre's; key
resolution, validation against stored data and the write are `seo`'s (`seoMetaOverrideCommandPort`,
`contracts/ports.md` §2).

## 1. File

- UTF-8, with or without a byte order mark. A body that fails a strict UTF-8 decode is refused as
  a whole: `400 VALIDATION_FAILED`, `details: [{ path: 'body', issue: 'row <n>: not valid UTF-8',
  code: 'not_utf8', row: <n> }]`, `<n>` the first such CSV row (header = row 1). U+FFFD inside a cell
  is valid UTF-8 and is accepted (rulings of 2026-12-23 on review of #2987). The check is the
  centre's, for every entity's import: `import_export` registers its `text/csv` parser with
  `parseAs: 'buffer'` (before, `'string'`, which made Fastify decode lossily before the route saw a
  byte), the route decodes the buffer with a fatal `TextDecoder`, and the admin screens send the file
  as its bytes.
- Body ≤ 10 MiB (`413`, Fastify's body limit); ≤ 50 000 data rows, else `400 VALIDATION_FAILED` —
  checked by the adapter before the port is called (the port refuses the same with the same status
  as a defence).
- An unknown column, a missing `entity_type` or `language` column, or the same column twice ⇒ the
  whole file refused (`400 VALIDATION_FAILED`, one `details` entry per column, at most 20: `{ path:
  'header', issue, code: 'unknown_column' | 'missing_column' | 'duplicate_column', column }`).

## 2. Columns

| Column | Import | Export | Rule |
| --- | --- | --- | --- |
| `entity_type` | required | yes | `category` \| `cms_page`; `product` ⇒ row refused `product_in_products_file`; else `invalid_entity_type` |
| `id` | optional | always | uuid, looked up **within the row's `entity_type`**; when present the row is matched by it (214 ruling OQ-3); unknown ⇒ `not_found` |
| `key` | required without `id` (neither ⇒ `missing_identity`) | yes | category: Global URL key, compared after spec 214's normalisation (NFC, lower case); CMS page: its own slug (`CmsPageRecord.slug`, never the deprecated `path`; a per-language slug translation does not match — the export writes the own slug). No match ⇒ `not_found`; several ⇒ `ambiguous_key`; with `id` and naming another page ⇒ warning `key_differs`, the `id` wins |
| `language` | required | yes | what the SEO editor accepts: 2–10 characters (`seoMetaScopeQuerySchema.locale`); else `invalid_language`; not offered by any channel ⇒ warning `language_not_offered` |
| `title`, `ogTitle` | optional | yes | ≤ 160 |
| `description`, `ogDescription` | optional | yes | ≤ 400 |
| `ogImageUrl` | optional | yes | `ogImageUrlSchema` (≤ 2 048, `http(s)` without credentials or a single-`/` path) |

*(2026-12-23, requirements from spec 220)*: the value columns are the rows of §2a; this table's last
five lines are those rows, and later columns follow `ogImageUrl`.

Pages: every category that is not deleted, active or inactive — a migration sets SEO before a
category goes live. This is deliberately wider than the SEO editor's `PUT`, which refuses an inactive
category (`MetaTagResolverService.loadRuleSource`, feature 068); an inactive category's override has
no effect until the category is active. Its `GET` goes through the same check, so such an override
cannot be seen or edited in the SEO editor until activation; the sheet's export shows it, the sheet
changes or removes it, and undo reverts it (research R-7). Every existing CMS page.

## 2a. The column table *(2026-12-23, requirements from spec 220)*

`SEO_META_SHEET_VALUE_COLUMNS` (`packages/contracts/src/seo.ts`, `contracts/ports.md` §11). Positions
1–4 are the identity columns `entity_type`, `id`, `key`, `language` (fixed, not table rows). Reader
and check are `seo`'s binding of the row's `field`; the reader reads the override's projection
`seoMetaOverrideAuditState` — **as stored**.

| Pos. | Column | `field` | Reader (export) | Check (import cell; refusal code) | `NULL` | Added by |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | `title` | `title` | stored text; `null` ⇒ empty cell | ≤ 160 else `too_long` | refused `not_emptyable` | 216 |
| 6 | `description` | `description` | as `title` | ≤ 400 else `too_long` | refused `not_emptyable` | 216 |
| 7 | `ogTitle` | `ogTitle` | as `title` | ≤ 160 else `too_long` | refused `not_emptyable` | 216 |
| 8 | `ogDescription` | `ogDescription` | as `title` | ≤ 400 else `too_long` | refused `not_emptyable` | 216 |
| 9 | `ogImageUrl` | `ogImageUrl` | as `title` | ≤ 2 048 else `too_long`; `ogImageUrlSchema` without credentials else `unsafe_url` | refused `not_emptyable` | 216 |
| 10 | `robots` | `robots` | the stored token, upper case as stored | spec 220 (`import-export-columns.md` §1: one of the four tokens, case-insensitive, normalised to upper case; else `invalid_robots`) | refused `not_emptyable` | spec 220 PR-6 |
| 11 | `canonical` | `canonical` | the stored cell as written (`self`, `<type>:<uuid>`, the path) — never the address a path resolves to | spec 220 (§1 problems, `target_self`, `target_missing`; needs: the identity target page) | refused `not_emptyable` | spec 220 PR-6 |

`INHERIT` in any row removes that value. Display-length warnings: `title` 60, `description` 160. Rows
10–11 are PR-6's; 216 ships rows 5–9 and the seams that make adding 10–11 a table change only.

**The check step.** `seo`'s import service checks each cell on its own with `checkSeoCells`
(`contracts/ports.md` §11.2), giving it the row's page (resolved by §4) and language, in the dry run
and the apply alike, per batch of 1 000 rows; a stored-data check (row 11's target) looks up once per
page type per batch. A refused cell is a field error naming its column and code; the row's other
cells apply. The adapter refuses `NULL` from the row's `nullCell` before the port; where a row's
`nullCell` is `empty_value`, it sends the port `{ op: 'empty' }`.

## 3. Cells of the value columns

| Cell | Effect |
| --- | --- |
| empty | no change |
| text | set (verbatim; the formula guard removed) — over-long or unsafe ⇒ cell refused `too_long` / `unsafe_url`, the row's other cells apply |
| `INHERIT` | remove the field's override (the derived value applies) |
| `NULL` | cell refused `not_emptyable` (by the adapter, before the port) |
| `\NULL`, `\INHERIT` | the literal texts |

A row whose resulting override holds no field ⇒ the override is removed (outcome `removed`). A row
whose values equal the stored override ⇒ `unchanged`. A row creating an override with only `INHERIT`
cells ⇒ `unchanged`.

*(2026-12-23, requirements from spec 220)* — these three rules judge the **whole stored row**, never
the sheet's columns alone (`data-model.md` §8). The service loads the entity row, takes
`before = seoMetaOverrideAuditState(row)`, computes `after` = `before` with the accepted cells applied,
and decides: `changedSeoMetaKeys(before, after)` empty ⇒ `unchanged` (an override holding nothing is
not removed by a row that does not change it); otherwise `seoMetaOverrideHoldsNothing(after)` ⇒
`removed`, else `created` / `updated`, written with `applySeoMetaOverrideState`, so a value without a
column in the file keeps its value. `INHERIT` in all five value columns of an override that also holds
a robots directive or a canonical override is therefore `updated`, and the directive stays.

## 4. Which override a row addresses

1. The page (§2).
2. The language: an existing override of that page with **exactly** that spelling; else,
   case-insensitively, the existing override of that page if exactly one matches (several ⇒ row
   refused `ambiguous_language`); else a new override spelt as the first sales channel (by code) that
   offers the language spells it, else as written.

Two overrides of one page spelt `pl-PL` and `pl-pl` (the unique index is case-sensitive) therefore
export as two rows and re-import unchanged.

## 5. Duplicates

Two rows resolving to the same override (after §4) ⇒ both refused `DUPLICATE_IN_FILE` (213's code).

## 6. Report (the centre's `ImportReport`, schema `importExportImportReportSchema`)

```json
{
  "data": {
    "dryRun": true,
    "imported": 1180,
    "outcomes": { "created": 400, "updated": 780, "removed": 0, "unchanged": 312, "refused": 2 },
    "importId": null,
    "errors": [{ "rowNumber": 14, "reason": "not_found", "code": "not_found" }],
    "fieldErrors": [{ "rowNumber": 22, "column": "ogImageUrl", "code": "unsafe_url" }],
    "warnings": [
      { "kind": "seo_display_length", "column": "title", "limit": 60, "rows": 37, "firstRows": [3, 8] },
      { "kind": "language_not_offered", "language": "de-DE", "rows": 12 },
      { "kind": "key_differs", "rowNumber": 40 }
    ]
  }
}
```

`imported` = created + updated + removed. `importId` is always present: the applied import's id, or
`null` on a dry run or when nothing changed. Lists capped at 1 000 row errors and 1 000 field
errors, with `truncated` as in the products report; counts whole. The port answers 0-based
`index` / `firstIndexes`; the centre's service maps every one of them — errors, field errors,
`key_differs`, `firstRows` — to spreadsheet row numbers (+2), and passes `outcomes` and `importId`
through (today's mapping in `import-export-service.ts` copies a fixed set of fields and would drop
them).

## 7. Apply and its side effects

One `seo_meta_override.import` Command over **every** accepted row, those the first read found
unchanged included, so the counts are those of the rows it locked (`contracts/ports.md` §2); refused
rows and cells are skipped. Re-uploading the corrected refused rows alone is safe. After commit the
Command announces every changed (`entityType`, `entityId`) pair through the signal that bug #2688
gives the SEO editor's `seo_meta_override.upsert` / `.delete` (an event or a cache-tag
invalidation — whichever #2688 ships), once per Command, in batches of at most 1 000 pairs; the
revert Command does the same. The sheet has no search effect (search indexes no SEO field).

*(2026-12-23, requirements from spec 220; the earlier "no sitemap effect" is withdrawn)* — both
Commands hand their changes over in **one place, after the write**: one `SeoMetaRowChange` per
override created, updated, removed (import) or restored (revert), with its whole before and after
states and `changedKeys`, given once to every composed announcer (`contracts/ports.md` §7). 216's
announcer sends `SEO_META_CHANGED_EVENT` for the changed pages; spec 220's PR-6 adds one that sends
`SEO_PAGE_DIRECTIVES_CHANGED_EVENT` for the rows whose `robots` or `canonical` changed — which reaches
the sitemap.

## 8. Export

One row per override of a non-deleted category or an existing CMS page, ordered by `entity_type`,
`key`, `language`; a field without an override is empty. *(2026-12-23, requirements from spec 220)*:
columns from the table (§2a) by position; **every** override row is exported, including one holding
none of the table's values (only a robots directive, only a canonical override, or nothing) — its
value cells are then empty and its re-import is `unchanged`; each cell is the reader's stored value. Overrides of deleted pages are not
exported. No product rows. UTF-8 with a byte order mark.

Round trip: export → import unchanged ⇒ every row `unchanged`, no write, no import record, no audit
entry, no announcement — *(2026-12-23)* rows holding values without a column included.

## 9. Magento 2 mapping (for the documentation)

| Magento 2 | Row |
| --- | --- |
| `catalog_category_entity_varchar` `meta_title`, store view | `category`; the category's **`id`** here (best, after the categories import), or `key` = its `url_key` at `store_id = 0` (the Global key) — a store-view `url_key` is a Channel × language key (spec 214) and does not identify the category; `language` = the store view's locale; `title` |
| `catalog_category_entity_text` `meta_description` | `description` |
| `cms_page.meta_title`, `meta_description`, `cms_page_store` | `cms_page`, `key` = the page's slug here (or its `id`), `title`, `description` |
