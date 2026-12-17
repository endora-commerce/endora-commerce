# Contract: the SEO metadata sheet (import/export entity `seo_meta`)

Entity slug `seo_meta` — the centre's slugs must match `FILENAME_RE = /^[a-z][a-z0-9_]*$/`
(`packages/modules/import_export/src/backend/routes.ts`); a hyphen would be refused `400`.

Adapter: `packages/modules/import_export/src/backend/services/adapters/seo-meta.adapter.ts`,
`owners: ['seo']`, `exportPermission: 'catalog:write'`, `importPermission: 'catalog:write'` (ruling
OQ-6), `requiresProfile: false`, `refusedToNarrowedProductScopes: false` (it carries no product),
`guardsOwnCells: true`, `exportByteOrderMark: true`. Parsing with `parseCsv`, the file-level checks
(§1), row numbering, the `400`/`404`/`405` envelope and the entity list are the centre's; key
resolution, validation against stored data and the write are `seo`'s (`seoMetaOverrideCommandPort`,
`contracts/ports.md` §2).

## 1. File

- UTF-8, with or without a byte order mark. A body that is not valid UTF-8, or that contains
  U+FFFD (what a lossy re-encoding leaves), is refused as a whole: `400 VALIDATION_FAILED`,
  `details: [{ path: 'body', issue: 'not UTF-8 from row <n>' }]`. The check is the centre's, for
  every entity's import: `import_export` registers its `text/csv` parser with `parseAs: 'buffer'`
  (today `'string'`, which makes Fastify decode lossily before the route sees a byte —
  `packages/modules/import_export/src/backend/index.ts`), and `importCsv` decodes the buffer with a
  fatal `TextDecoder`, then scans for U+FFFD (a file re-saved lossily before upload).
- Body ≤ 10 MiB (`413`, Fastify's body limit); ≤ 50 000 data rows, else `400 VALIDATION_FAILED` —
  checked by the adapter before the port is called (the port refuses the same with the same status
  as a defence).
- An unknown column, a missing `entity_type` or `language` column, or the same column twice ⇒ the
  whole file refused (`400 VALIDATION_FAILED`, `details[].path = 'header'`).

## 2. Columns

| Column | Import | Export | Rule |
| --- | --- | --- | --- |
| `entity_type` | required | yes | `category` \| `cms_page`; `product` ⇒ row refused `product_in_products_file`; else `invalid_entity_type` |
| `id` | optional | always | uuid, looked up **within the row's `entity_type`**; when present the row is matched by it (214 ruling OQ-3); unknown ⇒ `not_found` |
| `key` | required without `id` | yes | category: Global URL key, compared after spec 214's normalisation (NFC, lower case); CMS page: its own slug (`CmsPageRecord.slug`, never the deprecated `path`; a per-language slug translation does not match — the export writes the own slug). No match ⇒ `not_found`; several ⇒ `ambiguous_key`; with `id` and naming another page ⇒ warning `key_differs`, the `id` wins |
| `language` | required | yes | what the SEO editor accepts: 2–10 characters (`seoMetaScopeQuerySchema.locale`); else `invalid_language`; not offered by any channel ⇒ warning `language_not_offered` |
| `title`, `ogTitle` | optional | yes | ≤ 160 |
| `description`, `ogDescription` | optional | yes | ≤ 400 |
| `ogImageUrl` | optional | yes | `ogImageUrlSchema` (≤ 2 048, `http(s)` without credentials or a single-`/` path) |

Pages: every category that is not deleted, active or inactive — a migration sets SEO before a
category goes live. This is deliberately wider than the SEO editor's `PUT`, which refuses an inactive
category (`MetaTagResolverService.loadRuleSource`, feature 068); an inactive category's override has
no effect until the category is active. Its `GET` goes through the same check, so such an override
cannot be seen or edited in the SEO editor until activation; the sheet's export shows it, the sheet
changes or removes it, and undo reverts it (research R-7). Every existing CMS page.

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

One `seo_meta_override.import` Command over the accepted rows (`contracts/ports.md` §2); refused
rows and cells are skipped. Re-uploading the corrected refused rows alone is safe. After commit the
Command announces every changed (`entityType`, `entityId`) pair through the signal that bug #2688
gives the SEO editor's `seo_meta_override.upsert` / `.delete` (an event or a cache-tag
invalidation — whichever #2688 ships), once per Command, in batches of at most 1 000 pairs; the
revert Command does the same. The sheet has no sitemap effect (the sitemap lists addresses, not
meta) and no search effect (search indexes no SEO field).

## 8. Export

One row per override of a non-deleted category or an existing CMS page, ordered by `entity_type`,
`key`, `language`; a field without an override is empty. Overrides of deleted pages are not
exported. No product rows. UTF-8 with a byte order mark.

Round trip: export → import unchanged ⇒ every row `unchanged`, no write, no import record, no audit
entry.

## 9. Magento 2 mapping (for the documentation)

| Magento 2 | Row |
| --- | --- |
| `catalog_category_entity_varchar` `meta_title`, store view | `category`; the category's **`id`** here (best, after the categories import), or `key` = its `url_key` at `store_id = 0` (the Global key) — a store-view `url_key` is a Channel × language key (spec 214) and does not identify the category; `language` = the store view's locale; `title` |
| `catalog_category_entity_text` `meta_description` | `description` |
| `cms_page.meta_title`, `meta_description`, `cms_page_store` | `cms_page`, `key` = the page's slug here (or its `id`), `title`, `description` |
