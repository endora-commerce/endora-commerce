# Contract: the SEO metadata sheet (import/export entity `seo-meta`)

Adapter: `packages/modules/import_export/src/backend/services/adapters/seo-meta.adapter.ts`,
`owners: ['seo']`, `exportPermission: 'catalog:write'`, `importPermission: 'catalog:write'` [OQ-6],
`requiresProfile: false`, `guardsOwnCells: true`. Parsing with `parseCsv`, row numbering, the
`400`/`404`/`405` envelope and the entity list are the centre's; key resolution, validation against
stored data and the write are `seo`'s (`seoMetaOverrideCommandPort`, `contracts/ports.md`).

## 1. Columns

| Column | Import | Export | Rule |
| --- | --- | --- | --- |
| `entity_type` | required | yes | `category` \| `cms_page`; `product` ⇒ row refused `product_in_products_file`; else `invalid_entity_type` |
| `id` | optional | always | uuid of the page; when present the row is matched by it (214 ruling OQ-3); unknown ⇒ `not_found` |
| `key` | required without `id` | yes | category: Global URL key (`slug`); CMS page: path. No live match ⇒ `not_found`; several ⇒ `ambiguous_key`; with `id` and naming another page ⇒ row warning `key_differs`, the `id` wins |
| `language` | required | yes | `[A-Za-z]{2,3}(-[A-Za-z]{2})?`; else `invalid_language`; not offered by any channel ⇒ warning `language_not_offered` |
| `title`, `ogTitle` | optional | yes | ≤ 160 |
| `description`, `ogDescription` | optional | yes | ≤ 400 |
| `ogImageUrl` | optional | yes | `ogImageUrlSchema` (≤ 2 048, `http(s)` without credentials or a single-`/` path) |

Column order free on import. An unknown column, a missing `entity_type` or `language` column, or the
same column twice ⇒ the whole file refused (`400 VALIDATION_FAILED`, `details[].path = 'header'`).
More than 50 000 data rows or a body over 10 MiB ⇒ whole file refused (`400` / `413`).

## 2. Cells of the value columns

| Cell | Effect |
| --- | --- |
| empty | no change |
| text | set (verbatim; the formula guard removed) — over-long or unsafe ⇒ cell refused `too_long` / `unsafe_url`, the row's other cells apply |
| `INHERIT` | remove the field's override (the derived value applies) |
| `NULL` | cell refused `not_emptyable` |
| `\NULL`, `\INHERIT` | the literal texts |

A row whose resulting override holds no field ⇒ the override is removed (outcome `removed`). A row
whose values equal the stored override ⇒ `unchanged`. A row creating an override with only `INHERIT`
cells ⇒ `unchanged`.

## 3. Language spelling

A row's language matches an existing override of that page case-insensitively and keeps the stored
spelling; otherwise the spelling of the first sales channel (by code) that offers the language;
otherwise as written.

## 4. Duplicates

Two rows resolving to the same (page, language) ⇒ both refused `DUPLICATE_IN_FILE` (213's code).

## 5. Report (`SeoMetaImportReport`, mapped by the centre)

```json
{
  "data": {
    "dryRun": true,
    "imported": 1180,
    "created": 400, "updated": 780, "removed": 0, "unchanged": 312, "refused": 2,
    "importId": null,
    "errors": [{ "rowNumber": 14, "reason": "not_found", "code": "not_found" }],
    "fieldErrors": [{ "rowNumber": 22, "column": "ogImageUrl", "code": "unsafe_url" }],
    "warnings": [
      { "kind": "seo_display_length", "column": "title", "limit": 60, "rows": 37, "firstRows": [3, 8] },
      { "kind": "language_not_offered", "language": "de-DE", "rows": 12 },
      { "kind": "key_differs", "rowNumber": 40 }
    ],
    "truncated": { "errors": 0, "fieldErrors": 0 }
  }
}
```

`imported` = created + updated + removed. Lists capped at 1 000 row errors and 1 000 field errors
(the products report's bound), counts whole. `importId` is the id of the applied import, `null` on a
dry run or when nothing changed. Row numbers as in every report (header = row 1).

## 6. Apply

One `seo_meta_override.import` Command over the accepted rows (`contracts/ports.md` §2); refused
rows and cells are skipped. Re-uploading the corrected refused rows alone is safe.

## 7. Export

One row per override of a live, active category or an existing CMS page, ordered by `entity_type`,
`key`, `language`; a field without an override is empty. Overrides of deleted or inactive pages are
not exported. No product rows.

Round trip: export → import unchanged ⇒ every row `unchanged`, no write, no import record, no audit
entry.

## 8. Magento 2 mapping (for the documentation)

| Magento 2 | Row |
| --- | --- |
| `catalog_category_entity_varchar` `meta_title`, store view | `category`, key = the category's URL key here, `language` = the store view's locale, `title` |
| `catalog_category_entity_text` `meta_description` | `description` |
| `cms_page.meta_title`, `meta_description`, `cms_page_store` | `cms_page`, key = the page's path here, `title`, `description` |
