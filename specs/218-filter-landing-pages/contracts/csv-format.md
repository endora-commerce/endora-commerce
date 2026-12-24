# Contract: the "Filter landing pages" file `[OQ-8]`

Entity `filter-landing-pages` of the import/export centre. The centre owns parsing, cell escaping
(`readCsvCell` round trip — a cell beginning with `=`, `+`, `-` or `@` survives export → import) and
the report; the adapter (`packages/modules/import_export/src/backend/services/adapters/filter-landing-pages.adapter.ts`)
maps rows onto `filterLandingPageReadPort` / `filterLandingPageCommandPort`
(`contracts/sources-and-events.md` §2). Gate: `filter_landing_pages:read` to export,
`filter_landing_pages:write` to import.

## 1. Columns

One row per landing page × language. Header names are fixed, case-sensitive, in any order.

| Column | Required | Shared across a page's rows | Content |
| --- | --- | --- | --- |
| `channel` | yes | yes | sales channel code |
| `code` | yes | yes | page code `^[a-z0-9][a-z0-9_-]{0,63}$`; with `channel`, the natural key |
| `language` | yes | — | a language the channel offers (`pl`, `en-US`; compared case-insensitively) |
| `category` | yes on create | yes | category id, or its Global key (unique after spec 214), or its slug path (`elektronarzedzia/wiertarki`, spec 213's business key) |
| `filters` | yes on create | yes | `key=value|value;key2=value` — attribute keys and option values; `%`, `;`, `|`, `=` percent-encoded; order free (the file is compared as a set) |
| `active` | no | yes | `true` / `false`, also as a spreadsheet writes them (`TRUE`, `PRAWDA`, `FAŁSZ`); empty on create = `true`, on update = unchanged |
| `position` | no | yes | integer ≥ 0; empty on create = 0, on update = unchanged |
| `slug` | yes | — | the version's slug (grammar of `data-model.md` §2) |
| `title` | yes | — | ≤ 160 |
| `metaDescription` | no | — | ≤ 400; empty = none, an absent column = unchanged |
| `heading` | yes | — | ≤ 255 |

Introduction and footer documents are not in the file; an import never changes them, and an
imported new version starts with none.

## 2. Semantics

- Rows are grouped by (`channel`, `code`). A group naming an existing page updates it; otherwise it
  creates one. A shared column that disagrees within a group refuses the whole group
  (`conflicting_page_columns`); an empty cell of a shared column says nothing and disagrees with nothing.
- A refused row or group does not stop the others. A fault in a shared column refuses its group, a fault
  in a version refuses its row.
- Slugs and filter sets are judged on the state after the file, so pages may exchange them; of two rows
  that want one, the earlier row that is accepted gets it; a refused row holds nothing and does not count
  towards the channel's limit.
- `category` of an existing page must name its current category (a category cannot change); otherwise
  `category_mismatch`.
- A version (group, `language`) present in the file is created or updated; a version absent from the
  file is left untouched — no delete by omission. Deleting is an admin action only.
- An exported, unchanged file re-imports with every row `unchanged`; what did not change is not
  validated again.
- Category and attribute references resolve within what the importing administrator may read.

## 3. Dry run and report

Per row: `created`, `updated`, `unchanged`, or `refused` with one reason — `unknown_channel`,
`language_not_offered`, `catalog_not_readable` (a category named or filters changed without `catalog:read`),
`unknown_category`, `category_mismatch`, `filters_syntax`,
`attribute_not_filterable`, `unknown_value`, `too_many_values`, `slug_invalid`, `slug_taken`
(names the holder), `duplicate_filters` (names the page), `code_invalid`, `conflicting_page_columns`,
`duplicate_row` (same group and language twice), `limit_reached`; warnings —
`shadows_redirect` (rule id and `applies`, only while URL redirects is present), `language_not_offered_any_more` (existing
versions only), `no_matching_products` (new versions and changed filters, on a dry run only). A dry run writes nothing; an applied import writes every
non-refused group in one `filter_landing_page.import` Command. At most 50 000 rows and
20 MiB per file; the report lists at most 1 000 rows, the refused ones first. A concurrent save is planned
again, up to three times, then `409 FILTER_LANDING_PAGE_VERSION_CONFLICT`. An import has no undo of its own.

## 4. Magento mapping (documentation)

The module page shows the mapping from a typical Magento 2 layered-navigation landing-page export
(one row per store view): store view → `channel` + `language`; URL key → `slug`; category → `category`
(by Global key after spec 214); applied filters (attribute code and option) → `filters` using the
platform's attribute keys and option codes; meta title / description → `title` / `metaDescription`;
page title → `heading`. Old Magento addresses go into URL redirects (spec 213) pointing at
`target_type` `filter_landing_page`, `target` `<channel>/<code>`.
