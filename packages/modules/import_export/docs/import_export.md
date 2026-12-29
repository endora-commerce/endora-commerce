---
title: Import / export
description: CSV import / export for bulk-edit entities
---

# Import / export (`import_export`)

CSV import and export for the bulk-edit cases. Owns a small RFC-4180 codec
(no new dependency), a per-entity adapter registry and the **import profiles**
the products import maps source languages with.

## Public surface

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/import-export/entities` | admin (any entity code below) | The entities this caller may use, with `canExport` / `canImport` |
| `GET /api/v1/admin/export/:entity.csv` | admin (the entity's export code) | Streaming CSV download with attachment headers |
| `POST /api/v1/admin/import/:entity` | admin (the entity's import code) | Apply a `text/csv` body (the products file, the product reviews file and the SEO metadata sheet at most 10 MiB, the URL redirects and filter landing pages files at most 20 MiB; other entities the server's default limit) |
| `GET /api/v1/admin/import-export/profiles?entity=products` | admin (`catalog:write`) | List the import profiles |
| `GET /api/v1/admin/import-export/profiles/:id` | admin (`catalog:write`) | One import profile |
| `POST /api/v1/admin/import-export/profiles` | admin (`catalog:write`) | Create an import profile |
| `PATCH /api/v1/admin/import-export/profiles/:id` | admin (`catalog:write`) | Change an import profile |
| `DELETE /api/v1/admin/import-export/profiles/:id` | admin (`catalog:write`) | Delete an import profile |
| `GET /api/v1/admin/import-export/channel-targets` | admin (`catalog:write`) | The channels a profile may target: id, code, per-language name and languages only |

## Supported entities

Each entity is gated by the permission that protects the same rows on the owning module's
own routes, so the centre opens nothing a role cannot already reach there. A caller must hold
at least one of these codes to reach the centre at all, and is offered only the entities whose
code they hold.

| Entity | Export | Import | Export code | Import code | Notes |
| --- | --- | --- | --- | --- | --- |
| `products` | ✓ | ✓ | `catalog:read` | `catalog:write` | Global, Channel and Channel × language columns; the import needs a profile and applies one product at a time; product `type` is immutable post-create |
| `categories` | ✓ | ✓ | `catalog:read` | `catalog:write` | Rows matched by `id`, else by `slug`; URL keys per sales channel and language; parents resolved by `parent_slug`; rows must list parents before children |
| `stock` | ✓ | ✓ | `inventory:read` | `inventory:write` | Operators only edit `on_hand`; reservations are read-only. A `variant_id` gives that variant its own stock, and the product then counts stock per variant (see *Stock of a product with variants* in the inventory module's documentation); the report names each product this happened to. Every row that can be stored is; a row with an unknown SKU, a wrong `variant_id`, an unreadable quantity or a warehouse that cannot take it is reported and the others stay stored ([below](#the-stock-file)). The export holds the quantities that count: the product's own while its variants share the stock, the variants' once each has its own. The other quantities are left out, not lost |
| `customers` | ✓ | — | `customers:read` | — | Import is intentionally unsupported — bulk account provisioning needs a password story that doesn't fit a CSV upload |
| `orders` | ✓ | — | `orders:read` | — | Orders are produced by the checkout flow; importing historical orders would bypass stock, payment, and credit-limit lifecycles |
| `url-redirects` | ✓ | ✓ | `url_redirects:read` | `url_redirects:write` | Offered while `url_redirects` is on; checked first, and a refused row does not stop the others (below) |
| `product-reviews` | ✓ | ✓ | `product_reviews:read` | `product_reviews:import` | Offered while `product_reviews` is on; checked first, and a refused row does not stop the others (below) |
| `filter-landing-pages` | ✓ | ✓ | `filter_landing_pages:read` | `filter_landing_pages:write` | Offered while `filter_landing_pages` is on; checked first, and a refused row does not stop the others (below) |
| `seo-meta` | ✓ | ✓ | `catalog:write` | `catalog:write` | The SEO metadata of categories and CMS pages. Offered while `seo` is on; a refused row does not stop the others ([below](#the-seo-metadata-sheet)) |

An import of an export-only entity is answered `405 IMPORT_NOT_SUPPORTED` with
`details.entity`, and the operator reads the sentence in their own language. The permission is
checked first, so a caller who may not use the entity at all is refused `403`. The code was
`405 VALIDATION_FAILED` until issue #644.

A sales representative exports only the customers and orders of the organizations they reach —
those assigned to them and every organization no representative is assigned to — the same rows the
customers and orders lists show them.

The customers sheet has the columns `email`, `organization_name`, `first_name`, `last_name`,
`organization_role_name`, `organization_role_kind`, `email_verified_at` and `last_login_at`.
`organization_role_name` is the name of the role the account holds in its organization (the
English label for the predefined *Administrator* and *Member* roles, a custom role's own name).
`organization_role_kind` is `administrator`, `member` or `custom`. They replace the `role` column
(`organization_admin` / `regular_user`) of earlier releases.

### The stock file

The export has the columns `product_sku`, `variant_id`, `on_hand`, `reserved` and
`warehouse_code`, one row per product or variant and warehouse. `warehouse_code` is the
warehouse's code, the default warehouse's included, so the file read back puts every quantity
where it came from: it changes nothing, sends no low-stock or back-in-stock message and adds no
entry to the audit log. `warehouse_code` was added last, so a reader of the first four columns
by position still finds them.

The import requires `product_sku`, `variant_id` and `on_hand`; `reserved` is ignored. Each row is
checked on its own and the rows that pass are stored:

- `warehouse_code` names the row's warehouse. A code no warehouse has is refused
  (`unknown_warehouse`). An empty cell means the default warehouse.
- A row for a switched-off warehouse is accepted when its quantity is the one stored there, and
  changes nothing; any other quantity is refused (`inactive_warehouse`). Where the warehouse holds
  no stock of the product or variant, 0 is accepted and no stock is added; any other quantity is
  refused. To change the stock of a switched-off warehouse, switch it on first.
- A file **without** the `warehouse_code` column keeps the meaning it always had: every row goes
  to the default warehouse.
- Two rows for the same product, variant and warehouse are both refused, since only the file's
  author knows which one is meant. In a file without `warehouse_code` the report says so
  (`repeated_stock_row_no_warehouse`): add the column, or keep one row. Until issue #3792 the
  later row replaced the earlier one.
- A file exported before the column existed names no warehouse, so its rows still go to the
  default warehouse, whichever warehouse they were exported from. Export the stock again rather
  than read such a file back.
- A row without `variant_id` for a product that counts stock per variant is refused
  (`stock_kept_per_variant`): the product's own quantity counts in no total. Give each variant's
  quantity instead.

## Opening an exported file in a spreadsheet {#open-in-a-spreadsheet}

Every export file is UTF-8, starts with a UTF-8 byte order mark and separates its cells with commas.
The mark tells a spreadsheet to read the letters as UTF-8, so `ą` and `ż` stay as they are. The
import accepts a file with or without it. A script that reads an export itself has to skip the mark
(U+FEFF) before the first column name.

Excel set to Polish, or to another language that writes a decimal comma, expects semicolons. A
double click may then show every row in one column. Open the file from an empty workbook instead:
**Data → From Text/CSV**, choose the file, **File origin: 65001: Unicode (UTF-8)** and **Delimiter:
Comma**. In LibreOffice Calc, choose **Unicode (UTF-8)** and the comma in the window that appears when
the file is opened. Both ways, set columns with codes, such as SKU, to text, or the spreadsheet may
drop leading zeros.

The other CSV files the admin downloads start with the same mark and separate their cells with commas:
orders, returns, coupon codes, newsletter subscribers, form entries, the issues of a product feed run
and the report of a redirect test. A product feed file has no mark, because a sales channel reads it.

A file saved from such an Excel with semicolons imports as well: see *Columns* under
*The products import*.

## Import semantics (every entity except products, URL redirects, product reviews, filter landing pages and the SEO metadata sheet)

The import runs inside one transaction. If any single row fails validation, the entire batch
rolls back and the response lists the errors by row number, the header line being row 1, which
matches what spreadsheet apps display. This makes re-uploads after a fix deterministic.

The `stock` file is the exception: every row that can be stored is stored, a large file in parts, and the
response lists the others by row number, so one bad line does not hold up a stock update.

After an import the screen says which of these happened: the file was imported, it was imported
with warnings, it was imported but some rows or cells were refused, it had no data rows, or it was rolled
back. Below that it lists the refused rows, the refused cells (`fieldErrors`) and the warnings, each
with the same row number. A refused cell, such as a category URL key another category holds, leaves
the rest of its row imported. A warning, such as a URL key that is also the old address of a URL
redirect, refuses nothing.

## A file refused as a whole {#refused-files}

A file can be refused before any of its rows is read. Nothing is imported then, and the import screen
says why in the operator's language. Over the API the answer is `400 VALIDATION_FAILED`; its `message`
and `issue` are English, and each entry of `details` carries a `code`:

| `code` | Meaning | Also in the entry |
| --- | --- | --- |
| `empty_file` | The file is empty | |
| `missing_column` | A required column is missing; one entry per column | `column` |
| `unknown_column` | URL redirects, product reviews, filter landing pages, SEO metadata: a column the file's format does not have; one entry per column | `column` |
| `duplicate_column` | The same column twice; one entry per column. A column without a name has an empty `column` | `column` |
| `too_many_rows` | Product files, URL redirects, product reviews, filter landing pages, SEO metadata: more rows than one file may hold | `rows`, `max` |
| `verified_not_accepted` | Product reviews: the `verified` column | |
| `not_utf8` | The file is not UTF-8 | `row` |

The other header errors of a product file (an unknown column, channel or language) carry no `code`: the
screen shows their English text after a translated sentence.

The address `/import-export#<entity>`, for example `/import-export#url-redirects`, opens the screen at
that entity's card. *Import a file* on the list of redirect imports, the SEO screen and the products list
use it.

## The categories file

| Column | Export | Import | Meaning |
| --- | --- | --- | --- |
| `id` | always, first | optional | With an `id` the row is matched by it, and the id must name a live category (an unknown id is a row error). Without one the row is matched by `slug`. |
| `slug` | yes | required, or `urlKey` | The category's **Global URL key**. On a row with an `id`, a different value renames the Global key. It is compared after normalisation (Unicode NFC, lower case), so `Buty` names the category `buty`. |
| `urlKey` | — | alias of `slug` | A file with both `slug` and `urlKey` is refused as a whole. |
| `parent_slug` | yes | required | The parent's Global key; empty means a root category. |
| `sort_order`, `name_en`, `is_active` | yes | as before | — |
| `urlKey@<channel code>` | one per sales channel | optional | The **Channel** key, for example `urlKey@pl_retail`. |
| `urlKey@<channel code>/<language>` | one per language the channel offers | optional | The **Channel × language** key, for example `urlKey@pl_retail/en-US`. |

The export lists the key columns by channel code, each channel's column followed by its languages.
A cell holds the category's own key at that scope and is empty where the category inherits, so
importing an exported file unchanged writes no key and changes nothing. Channel codes and languages
in the header are compared ignoring case.

| Key cell | Effect |
| --- | --- |
| a key | Sets the key, normalised to lower case: lower-case words joined by hyphens, at most 160 characters. |
| `INHERIT` (exactly, whole cell) | Removes the own key; the scope uses the key of the level above again. |
| empty | No change. |
| `NULL` | A row error: a key is never empty. |

| What | Result |
| --- | --- |
| An unknown channel code, a language the channel does not offer, one scope named twice, `slug` and `urlKey` together | The whole file is refused (`400 VALIDATION_FAILED`); nothing is imported. |
| An unknown `id` or `parent_slug`; `NULL` or an invalid key in a key cell; a `slug` that is not a valid key; a new category whose Global key another category already holds (`CATEGORY_SLUG_TAKEN`) | A row error: the file applies nothing. |
| A Channel or Channel × language key another category holds (`CATEGORY_URL_KEY_TAKEN`); a rename to a Global key another category holds (`CATEGORY_SLUG_TAKEN`); each new key beyond the file's 1 000th (`limit_reached`) | A refused cell in `fieldErrors`: that key is not written, and the rest of the row and of the file is imported. |

New categories are created before the file's renames and key changes are applied, so a new category
cannot take a Global key that a rename in the same file gives up. Import such a change as two files.

**A large file holds the category keys while it imports.** A file that writes more than 64 keys
reserves every category URL key for the whole of its import, instead of one key at a time. Meanwhile
every write that changes a category key waits for it for up to 30 seconds: a save of the category
editor that changes the URL key or a per-channel key, creating or deleting a category, an
integration's new key and a smaller categories file. A save that changes no key, such as a new name,
does not wait. One still waiting after 30 seconds is refused with
`409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` and writes nothing; the admin says that a categories file
is being imported, and the save can be repeated once it has finished. A smaller file still waiting
after 30 seconds is refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS`: nothing is imported
and there is no report.

A large file waits as well, for up to 30 seconds, for another large file or for key changes being
saved. A large file that cannot start in that time is refused as a whole with
`409 CATEGORIES_IMPORT_IN_PROGRESS`: nothing is imported and there is no report, as for any other
refusal of the whole file. Import it again in a moment, and import large categories files one at a
time.

A file with a `parent_slug` column, whatever its size, waits in the same way for another such file or
for a category being moved, and is refused with the same code after 30 seconds. While it imports, a
category cannot be moved: a move waits for up to 30 seconds and is then refused with
`409 CATEGORY_TREE_BUSY`, and nothing is changed. Any other save of a category that the file changes
waits as long and is refused with the same code.

A file that changes the keys of a category while another save of that category or of the same key is
in progress waits for it for up to 5 seconds. A file still waiting is refused as a whole with
`409 CATEGORY_URL_KEY_WRITE_CONTENDED`: nothing is imported and there is no report. Import it again
in a moment.

The import is one audited change (`catalog.categories.import`); its record counts the keys written
and the keys refused. Every existing category whose keys, name, parent, order or visibility changed is
announced once, as a save in the category editor is, so the storefront, the menus, the search index and
the sitemaps pick up the change. Every category the file creates is announced once too. A row that
repeats what the category already holds announces nothing.

## The URL redirects import

The file and its rows are described on the *URL redirects* module page. Two things
differ from the other entities here. The screen always checks the file first
(`POST /api/v1/admin/import/url-redirects?dryRun=true`) and shows the report before *Apply* posts
the same file again; *Point chains at their final page* sends `flattenChains=true` with both, and
the file's name travels as `fileName`. And a refused row does not stop the run: `url_redirects`
applies the rows it accepts as one change, so the report's `errors` stays empty and the answer
carries `summary` (created, updated, unchanged, deleted, skipped, refused), `rows` (each row that is
not a plain create, by its row number, with its code, details and sentence, and each warning's code
with its sentence in `warningMessages` — the sentences in the language the request is answered in,
the codes the same in every language), `rowsTruncated` past
5 000 listed rows, and `importId` for an applied file, which is undone on URL redirects' *Imports*
screen. The export takes the rule list's `channelId`, `languageCode`, `origin` and `enabled`
filters and answers how many rules it left out in `X-Export-Omitted-Not-Visible`.

## The product reviews import

The columns are described on the *Importing and exporting reviews* page of the *Product reviews* module.
The screen checks the file first (`POST /api/v1/admin/import/product-reviews?dryRun=true`) and *Apply*
posts the same file again. A refused row does not stop the run: the report's `errors` stays empty, and
the answer carries `summary` (`created`, `unchanged` for reviews already imported, `refused`), `rows`
(the first 5,000 refused rows by row number, each with its code and a sentence in the language the
request is answered in) and `rowsTruncated` past that.

The reviews are stored in batches of 500 rows. When a run breaks off, the batches already stored stay,
and sending the same file again adds only the missing reviews.

## The filter landing pages import

The file is described on the *Filter landing pages* module page. It works as the URL redirects import
does: checked first (`POST /api/v1/admin/import/filter-landing-pages?dryRun=true`), then applied, the
refused rows left out and the same report. It has no options, `rowsTruncated` counts the rows past the
1 000 listed, and `importId` names the audit entry of an applied file; the import cannot be undone as a
whole. The export takes the `salesChannelId`, `categoryId` and `isActive` filters.

## The SEO metadata sheet

`GET /api/v1/admin/export/seo-meta.csv` and `POST /api/v1/admin/import/seo-meta` carry the SEO
overrides of categories and CMS pages, one row per page and language. Products are not here: their
SEO metadata travels in the products file ([SEO columns](#seo-columns)). The import/export centre
checks and applies the file in two steps ([In the admin](#sheet-in-the-admin)); over the API, send it with
`?dryRun=true` first.

| Column | Import | Meaning |
| --- | --- | --- |
| `entity_type` | required | `category` or `cms_page` |
| `id` | optional | The page's id. With it the row is matched by it, and `key` is only compared |
| `key` | required without `id` | The category's Global URL key, or the CMS page's own slug (not a translated one). A category key is compared after normalisation (Unicode NFC, lower case) |
| `language` | required | The language of the override, for example `pl-PL`. An existing override is found whatever the case of its spelling |
| `title`, `ogTitle` | optional | At most 160 characters |
| `description`, `ogDescription` | optional | At most 400 characters |
| `ogImageUrl` | optional | An `http(s)` address without a user name or password, or a path starting with a single `/`; at most 2 048 characters |
| `robots` | optional | `INDEX, FOLLOW`, `NOINDEX, FOLLOW`, `INDEX, NOFOLLOW` or `NOINDEX, NOFOLLOW`, in any letter case; exported in upper case |
| `canonical` | optional | `self` (the page itself), a page as `<type>:<id>` with the type `product`, `category` or `cms_page`, or a storefront path with its language prefix, such as `/en/c/drills`; at most 2 048 characters |

A column the file lacks is left alone. An unknown column, a missing required one or the same column
twice refuses the whole file, with one `{ path: 'header', issue, code, column }` per column; `code` is
`unknown_column`, `missing_column` or `duplicate_column`. So does a file over 10 MiB or 50 000 rows,
and one that is not UTF-8.

| Cell of a value column | Meaning |
| --- | --- |
| empty | No change. |
| `INHERIT` | Remove the value, so the page's own applies. A row that leaves an override with no value removes the override. |
| `NULL` | Refused (`not_emptyable`): a category or a CMS page has no deliberately empty value. |
| `\NULL`, `\INHERIT` | The texts `NULL` and `INHERIT`. |
| anything else | The value. The formula guard is that of the products file. |

**Inactive categories are accepted**, so a migration can set their SEO before they go live. The SEO
editor does not open an inactive category: until it is activated, use the export, the sheet or the
undo to see and change its overrides.

**A refused row or cell does not stop the rest.** The report says what became of every row:

```json
{
  "data": {
    "dryRun": true,
    "imported": 1180,
    "outcomes": { "created": 400, "updated": 780, "removed": 0, "unchanged": 312, "refused": 2 },
    "importId": null,
    "errors": [{ "rowNumber": 14, "reason": "not_found", "code": "not_found" }],
    "fieldErrors": [{ "rowNumber": 22, "column": "ogImageUrl", "code": "unsafe_url" }],
    "warnings": [{ "kind": "language_not_offered", "language": "de-DE", "rows": 12 }]
  }
}
```

`imported` is created, updated and removed together. `importId` names the applied import, and is `null`
on a dry run or when nothing changed. A row is refused with:

| Code | Meaning |
| --- | --- |
| `missing_identity` | The row has neither an `id` nor a `key`. |
| `not_found` | No page of this type has the id or key. |
| `ambiguous_key` | Several CMS pages have this slug; give the `id`. |
| `ambiguous_language` | The page has overrides in several spellings of the language; use one of them exactly. |
| `invalid_entity_type`, `invalid_language` | The cell is not one the column takes. |
| `product_in_products_file` | A `product` row: use the products file. |
| `DUPLICATE_IN_FILE` | Two rows name the same page and language; both are refused. |

A refused cell is `too_long`, `unsafe_url`, `not_emptyable` or a [directive's code](#directive-cells), and the
row's other cells are written.
The warnings refuse nothing: `seo_display_length` as in the products file, `language_not_offered` (no
sales channel offers the language) and `key_differs { rowNumber }` (the `key` names another page than
the `id`, which was used). At most 1 000 refused rows and 1 000 refused cells are listed; with more,
`truncated` counts them all.

An applied file is one audited change, and `?fileName=` names it in the list of recent imports, where
it can be undone: see *Undoing an import* on the SEO module's page.

The export writes one row per override, by page type, key and language, and holds no override of a deleted page. An exported file imports back unchanged.

#### SEO metadata of categories and CMS pages from Magento 2 {#seo-sheet-from-magento}

| Magento 2 | Column |
| --- | --- |
| `url_key` of the category at `store_id = 0` | `key`, or use the category's `id` in this system, which is safer after the categories were imported. A store view's own `url_key` does not identify the category |
| `cms_page.identifier` | `key`, when the page has the same slug here |
| the store view's locale, `general/locale/code` in `core_config_data` | `language`, with a hyphen: `pl-PL`, not `pl_PL` |
| `meta_title` | `title` |
| `meta_description` | `description` |

An override of a category or a CMS page belongs to a language, not to a sales channel. When two store
views share a language, take the values of one of them: two rows for the same page and language refuse
each other. Run the queries once per store view (MySQL 8), with its `store_id` and its language:

```sql
SELECT 'category' AS entity_type,
       k.value AS `key`,
       'pl-PL' AS language,
       COALESCE(t.value, t0.value, '') AS title,
       COALESCE(d.value, d0.value, '') AS description
FROM catalog_category_entity e
JOIN catalog_category_entity_varchar k ON k.entity_id = e.entity_id AND k.store_id = 0
  AND k.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'url_key')
LEFT JOIN catalog_category_entity_varchar t ON t.entity_id = e.entity_id AND t.store_id = :store_id
  AND t.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_title')
LEFT JOIN catalog_category_entity_text d ON d.entity_id = e.entity_id AND d.store_id = :store_id
  AND d.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_description')
LEFT JOIN catalog_category_entity_varchar t0 ON t0.entity_id = e.entity_id AND t0.store_id = 0
  AND t0.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_title')
LEFT JOIN catalog_category_entity_text d0 ON d0.entity_id = e.entity_id AND d0.store_id = 0
  AND d0.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_description')
WHERE COALESCE(t.value, t0.value, d.value, d0.value) IS NOT NULL;
```

```sql
SELECT 'cms_page' AS entity_type,
       p.identifier AS `key`,
       'pl-PL' AS language,
       COALESCE(p.meta_title, '') AS title,
       COALESCE(p.meta_description, '') AS description
FROM (
  SELECT c.*, ROW_NUMBER() OVER (
    PARTITION BY c.identifier ORDER BY c.is_active DESC, s.store_id DESC, c.page_id) AS place
  FROM cms_page c
  JOIN cms_page_store s ON s.page_id = c.page_id AND s.store_id IN (0, :store_id)
) p
WHERE p.place = 1 AND COALESCE(p.meta_title, p.meta_description) IS NOT NULL;
```

A category with no value of its own in the store view gets the default one (`store_id = 0`), as Magento
shows it. When a page of the store and one for all store views share an identifier, the query takes the
store's.

What [the products query](#seo-products-from-magento) needs applies here too: `COALESCE`, UTF-8 and,
on Adobe Commerce, `row_id`.

### Robots directive and canonical page cells {#directive-cells}

The columns `robots` and `canonical` here, and `seo:robots` and `seo:canonical` in the products file,
hold the two settings described under
*Robots directive and canonical page of a single page* on the SEO module's page. Their cells are
checked in the dry run as when they are applied:

| Code | Meaning |
| --- | --- |
| `invalid_robots` | Not one of the four robots values. |
| `canonical_malformed` | Neither `self`, a page as `<type>:<id>`, nor a path. A full address such as `https://…` is refused too. |
| `canonical_unsafe_path` | A path that could lead out of the shop, or that is not a plain path. |
| `canonical_has_query` | The path has a `?` or a `#`. |
| `canonical_protected_path` | The path is reserved by the system. |
| `canonical_too_long` | Longer than 2 048 characters. |
| `canonical_target_self` | The page names itself by its id; use `self`. |
| `canonical_target_missing` | No such page exists, or the product is archived. |

A path is stored as written, and is never turned into the page it leads to; whether a canonical page
applies is shown in the SEO editor, not in the report. An exported cell whose page was deleted since, or
whose product was archived, is refused with `canonical_target_missing` when the file is imported again. The stored value stays; write
`INHERIT`, or another page, to replace it.

### In the admin {#sheet-in-the-admin}

The *SEO metadata* card, offered while `seo` is on and to an administrator holding `catalog:write`,
imports the sheet in two steps, as the products import does.

1. Choose **Check CSV** and pick the file. The screen sends its bytes as they are, with
   `?dryRun=true` and the file's name as `fileName`; nothing is saved. A refused file is said with
   its reason: the header's columns by name, or, for a file that is not UTF-8, its row and the remedy
   — save it as "CSV UTF-8" and upload it again.
2. Read the report under the heading that names the checked file: the overrides to create, change
   and remove, the unchanged ones and the refused rows; the refused rows by row number and reason;
   the refused cells; and the warnings.
3. Choose **Apply import** to post the same file for real, or **Discard**. Refused rows and cells
   are left out, so uploading the corrected refused rows alone afterwards is safe.

After an apply that changed anything, the link *Undo is available on the SEO screen* opens **Recent
imports** on the SEO screen, where the whole import can be undone. An apply that changed nothing
says so, and there is nothing to undo. **Export CSV** downloads the sheet as one file; it has no
choice of columns.

## The products import

### Import profiles

A products import always runs with an **import profile**:
`POST /api/v1/admin/import/products?profileId=<uuid>`. Without one the answer is
`422 IMPORT_PROFILE_REQUIRED`; an unknown id is `404 IMPORT_PROFILE_NOT_FOUND`.

A profile says:

- `sourceLanguageForGlobal` — the file locale whose values become the **Global** value
  (for example `en_US`), or `null` when no locale writes Global;
- `localeMapping` — for each source locale (and optionally a source channel), the sales channel
  and language pairs it writes to;
- `allowSeoColumns` — **Allow SEO metadata columns**: whether the file's `seo:*` columns are
  imported (see [SEO columns](#seo-columns)). Off by default, and off on every profile that existed
  before the setting.

The profile is read once when the run starts, so editing it during a run changes nothing for
that run. Profile names are unique, ignoring case (`409 IMPORT_PROFILE_NAME_TAKEN`). In the
admin, the **Import profiles** section of the Import / Export screen lists, creates, edits and
deletes profiles; it is shown only to operators holding `catalog:write`. The section starts
collapsed. The products import's **Manage profiles** link opens it, and with no profile yet,
**Create a profile** opens the create dialog directly.

The profile dialog has an **Allow SEO metadata columns** checkbox, off for a new profile. Tick it
only on a profile meant to write product SEO texts, such as a one-off SEO migration. Leave it off on
a profile used for a recurring synchronisation, so the SEO texts written by hand are never
overwritten. Profiles that allow SEO columns carry an **SEO** badge in the list. While the SEO
module is switched off, neither the checkbox nor the badge is shown, and saving a profile keeps its
setting as it was.

### Dry run first

`&dryRun=true` parses, maps and validates the whole file, including the catalog's own checks,
and writes nothing. The admin screen walks through three numbered steps (*Profile*,
*Check file*, *Apply*) and shows "Step n of 3" above them. It always runs the dry run first and
shows, before **Apply import**:

- the number of rows that would be imported and refused;
- for each column, how many cells hold `NULL` and how many hold `INHERIT`;
- one warning per source locale the profile does not map, with the number of products affected;
- the refused rows and the refused cells.

The dry run also applies the deployment's field rules (issue #2156). A row a rule refuses is
reported exactly as the import reports it, and the screen lists each refused column with the rule's
sentence. Some checks run only when you import, so a row the check passes can still be refused
then: other modules' checks of the write, and whether a URL key is free (a taken key is refused
with `URL_KEY_TAKEN`). The screen says so beside the check's result.

### One transaction per product

Each product row applies in its own transaction. A refused row leaves the other rows applied,
and a refused cell leaves the rest of its row applied. Re-running the same file is safe: it
writes the same values again.

A row refused with `PRODUCT_URL_KEYS_BUSY` waited 5 seconds for another write of the same product or URL
key, or for many products being added to a sales channel. Nothing of the row was written, and nothing in
the file is wrong: import the file, or that row, again.

An import that wrote (not a dry run) asks `catalog`, through `catalogBulkImportPort`, to refresh
the database statistics of the product tables in the background about a minute later (the
`catalog.table-maintenance` queue, issue #409), so the admin product list stays fast right after
a large import. The import neither waits for that nor fails on it.

### Columns

| Column | Meaning |
| --- | --- |
| `sku` | The product key (required). |
| `id`, `slug`, `type` | Written by the export, ignored by the import. |
| `visibility` | Global only. |
| `name`, `description`, `urlKey`, `status`, `minOrderQuantity`, `returnable`, `attribute:<key>` | The **Global** value. |
| `<field>@<channel code>` | The **Channel** value, for example `name@pl_b2b_vip`. |
| `<field>@<channel code>/<language>` | The **Channel × language** value, for example `description@pl_retail/en-US`. Not for `minOrderQuantity` or `returnable`, which have no such level. |
| `<field>[<locale>]`, `<field>[<locale>\|<source channel>]` | A source-locale value, written where the profile maps that locale. |

`minOrderQuantity` is a number, `returnable` is `true` or `false`, and a multiselect attribute
lists its option values separated by `|`.

A Page Builder content attribute is edited on the product content screen only, so it is never
exported, and a non-empty cell under its `attribute:<key>` column is refused for that cell
(`content_attribute`); the rest of the row is imported.

A header that matches none of these rules, two headers naming the same column, an unknown
channel code or a language the channel does not offer refuses the **whole file**
(`400 VALIDATION_FAILED`, nothing imported). A file is also refused above 50 000 rows or
500 columns. A price column is refused: prices are set in price books.

A file that is not UTF-8 (for example one a spreadsheet saved as plain "CSV" in Windows-1250) is
refused as a whole. This applies to every entity's import, not only products, and to API callers as
well as the admin. The import screen says so in the operator's language, with the row: save the file
in Excel as "CSV UTF-8 (Comma delimited)" and upload it again. Over the API the answer is
`400 VALIDATION_FAILED` with one detail, `{ path: 'body', issue: 'row N: not valid UTF-8',
code: 'not_utf8', row: N }`. `row` is the first CSV row holding a byte that is not valid UTF-8: the
header is row 1, and a line break inside a quoted cell does not start a new row. A byte order mark at
the start is accepted, and so is the character U+FFFD inside a cell, which is valid UTF-8 that an
earlier import may have left in stored data. The check reads the file's bytes, sent as
`Content-Type: text/csv`, which is how the admin sends it; a body sent as a JSON string is read as
text, as before, and a JSON body that is not a string is `400 VALIDATION_FAILED`.

A file whose cells are separated by semicolons is accepted too, for every entity's import. That is
how Excel saves "CSV UTF-8 (Comma delimited)" on a Windows set to Polish, and to other languages that
write a decimal comma. The header row decides: a header with semicolons and no comma is read as
semicolon-separated, anything else as comma-separated, as before. In a semicolon file a comma inside
a cell is plain text and needs no quotes, but a column name must not contain one: the header row would
then be read as comma-separated and the file refused for a missing column. The row number of a file that is not UTF-8 counts by the
same separator. Exports are always comma-separated.

**Upgrading from a file with per-language columns.** Before feature 174 the products file carried
one column per language, such as `name_en` or `description_pl`. Those headers now refuse the
whole file. Rename each to the scope it should write: `name_en` becomes `name@<channel>/en-US` for
each channel that sells in English, or `name[en_US]` with a profile that maps `en_US`.

### SEO columns {#seo-columns}

A products file can carry each product's SEO metadata beside its catalog values. The SEO columns
use the same scope grammar as the other columns:

| Column | Meaning |
| --- | --- |
| `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`, `seo:robots`, `seo:canonical` | The **Global** SEO value. |
| `seo:<field>@<channel code>` | The **Channel** value, for example `seo:title@pl_b2b_vip`. |
| `seo:<field>@<channel code>/<language>` | The **Channel × language** value, for example `seo:description@pl_retail/en-US`. |
| `seo:<field>[<locale>]`, `seo:<field>[<locale>\|<source channel>]` | A source-locale value, written where the profile maps that locale. |

The cells follow the [cell values](#cell-values) below: empty is no change, `NULL` the deliberately
empty value, `INHERIT` removes the own value (refused on a Global column), and the formula guard
applies. A product's SEO cells and catalog cells of one row are one change: one audit entry and one
product update, as a save in the product editor.

Whether the columns are imported is the run's **profile** choice:

| Profile allows SEO columns | SEO module | Result |
| --- | --- | --- |
| no | on or off | The SEO columns are ignored and the rest of the file is imported. The report carries one `seo_columns_ignored` warning naming the columns and how many filled cells were ignored. |
| yes | on | The SEO cells are imported. |
| yes | off | The whole file is refused (`400 VALIDATION_FAILED`), one issue per SEO column: "SEO is switched off". Remove the columns, or use a profile that does not allow them. |

So a scheduled import keeps working when SEO is switched off, as long as its profile does not
allow SEO columns.

A cell the SEO module refuses is a refused cell with its own code, and the rest of the row is
imported:

| Code | Meaning |
| --- | --- |
| `too_long` | Longer than the field allows (title and Open Graph title 160 characters, descriptions 400, image URL 2 048). |
| `unsafe_url` | `seo:ogImageUrl` that is neither an `http`/`https` address without a user name or password nor a path starting with a single `/`. |
| `inherit_at_global` | `INHERIT` in a Global column. |
| `not_supported` | SEO was switched off between the check and the write. |
| `not_emptyable` | `NULL` in `seo:robots` or `seo:canonical`, which have no deliberately empty value. |
| `invalid_robots`, `canonical_*` | See [robots directive and canonical page cells](#directive-cells). |

At Global there is nothing to inherit from, so `INHERIT` cannot clear a directive there. Write
`INDEX, FOLLOW` in `seo:robots`, or `self` in `seo:canonical`: each behaves exactly as no value.

A title longer than 60 characters, or a description longer than 160, is imported, and the report
warns with `seo_display_length`: search results usually shorten such texts. The warning names the
column, the limit, how many values are longer and the first rows (at most 20).

#### SEO metadata of products from Magento 2 {#seo-products-from-magento}

| Magento 2 | Column |
| --- | --- |
| `meta_title` at `store_id = 0` | `seo:title` |
| `meta_title` of a store view | `seo:title@<channel>/<language>`, with the store view's channel and its locale (`general/locale/code` in `core_config_data`) |
| `meta_description` | `seo:description`, the same way |
| `meta_keyword` | none: it is not stored |

Run the query once per store view (MySQL 8), with its `store_id`, and with your channel's code and
language in the two column names; for `store_id = 0` name them `seo:title` and `seo:description`:

```sql
SELECT e.sku,
       COALESCE(t.value, '') AS `seo:title@pl_retail/pl-PL`,
       COALESCE(d.value, '') AS `seo:description@pl_retail/pl-PL`
FROM catalog_product_entity e
LEFT JOIN catalog_product_entity_varchar t ON t.entity_id = e.entity_id AND t.store_id = :store_id
  AND t.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_product' AND a.attribute_code = 'meta_title')
LEFT JOIN catalog_product_entity_varchar d ON d.entity_id = e.entity_id AND d.store_id = :store_id
  AND d.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_product' AND a.attribute_code = 'meta_description')
WHERE COALESCE(t.value, d.value) IS NOT NULL
ORDER BY e.sku;
```

- **Keep the `COALESCE`.** Many tools write a missing value as the text `NULL`, which this import reads
  as *deliberately empty*. An empty cell changes nothing.
- **Save the result as UTF-8**, with commas or semicolons between the columns.
- On Adobe Commerce, join on `row_id` instead of `entity_id`.
- If a description is missing, look at the attribute's `backend_type` in `eav_attribute`: some
  installations keep it in the `_text` table.
- You can also name the columns by the source locale (`seo:title[pl_PL]`) and map the locales in the
  profile.

**Before you apply the file:** tick *Allow SEO metadata columns* in the profile, check the file, and
export the products with `?columns=seo`. A products import has no undo, and that file holds the values
the import is about to replace: importing it puts them back. A value added where there was none can
stay behind; remove it with `INHERIT` in its cell, or `NULL` in a Global column.

**Large catalogues** go in several files, of at most 10 MiB and 50 000 rows each. Keep to about 10 000
products per file: products are written one by one, so such a file takes several minutes to check and to
apply. Add `LIMIT 10000 OFFSET 0` to the query, then `OFFSET 10000`, and so on. If a proxy ends the
request before the answer, the products written until then stay written; import the same file again,
and only the rest changes.

### Cell values

| Cell | Meaning |
| --- | --- |
| empty | No change. |
| `NULL` (exactly, whole cell) | Deliberately empty. On `minOrderQuantity`: no minimum. On a multiselect: nothing selected. |
| `INHERIT` (exactly, whole cell) | Remove the own value and use the value of the level above. |
| `\NULL`, `\INHERIT` | The texts `NULL` and `INHERIT`. |
| anything else | The value. |

The tokens are upper case and must fill the whole cell: `null` or ` NULL ` is ordinary text.
`NULL` on a required field (`name`, `urlKey`, a required attribute), `NULL` on `status`,
`visibility` or `returnable`, and `INHERIT` on a Global column are refused for that cell.

**Formula guard.** Spreadsheet programs run a cell that starts with `=`, `+`, `-`, `@`, a tab or
a carriage return as a formula. The export therefore prefixes such a text with `'`, and the
import removes exactly one leading `'` from a text column. Select and multiselect columns count as
text here: their option values can come from a PIM. Numeric and boolean columns are never changed.

### Report

```json
{
  "data": {
    "imported": 2,
    "dryRun": true,
    "errors": [{ "rowNumber": 4, "reason": "unknown sku: SKU-XYZ" }],
    "fieldErrors": [{ "rowNumber": 3, "column": "name@pl_b2b_vip", "code": "required_empty" }],
    "cellCounts": [{ "column": "description@pl_retail/pl-PL", "null": 3, "inherit": 1 }],
    "warnings": [{ "kind": "unmapped_locale", "locale": "fr_FR", "sourceChannel": null, "products": 7 }]
  }
}
```

The warnings the products file can carry:

| `kind` | Fields | Meaning |
| --- | --- | --- |
| `unmapped_locale` | `locale`, `sourceChannel`, `products` | The profile does not map this source locale, so its columns were skipped. |
| `url_key_shadows_redirect` | `index`, `column`, `key`, `ruleIds` | The URL key written is the old address of enabled URL redirects. |
| `seo_columns_ignored` | `columns`, `cells`, `profileSetting` | The profile does not allow SEO columns, so these were ignored (`cells` filled cells). |
| `seo_display_length` | `column`, `limit`, `rows`, `firstRows` | `rows` values of the column are longer than `limit` characters; `firstRows` are spreadsheet row numbers. |

The admin screen shows each warning as a sentence: for `seo_columns_ignored` the columns and how
many filled cells were ignored, and the profile setting that would import them (while the SEO module
is switched off, it says that SEO metadata is not imported while the module is off); for
`seo_display_length` the column, how many values are longer and the first rows. Each refused SEO cell
is listed with its row, its column and a sentence for its code.

The report lists at most 1 000 row errors and 1 000 refused cells. When there are more, it also
carries `"truncated": { "errors": <all row errors>, "fieldErrors": <all refused cells> }`; fix the
listed ones and check the file again.

### Export

`GET /api/v1/admin/export/products.csv` uses no profile. It writes the Global columns and one
`<field>@<channel>` or `<field>@<channel>/<language>` column wherever any product holds its own
value. A product that inherits there gets `INHERIT`, a deliberately empty value `NULL`, and a
text equal to a token is escaped. Importing the exported file unchanged writes nothing new.

The SEO columns are asked for with `?columns=` (below): the export without it is the catalog file,
byte for byte as before SEO columns existed. With `all` or `seo`, while the SEO module is on, the export writes
the SEO columns wherever any product holds its own SEO value: the Global ones (`seo:title`, …) right after the fixed columns, the Channel and
Channel × language ones after the catalog columns. A product without a Global SEO value gets an
**empty** cell in a Global SEO column (Global has nothing to inherit from), and `INHERIT` in a
scoped one. A value at a channel the product is no longer sold in, or in a language the channel no
longer offers, is not exported.

`?columns=` chooses the columns:

| Value | File |
| --- | --- |
| `catalog` (default) | The catalog columns only, as before SEO columns existed. |
| `all` | The catalog and the SEO columns. |
| `seo` | `sku` and the SEO columns only. Refused with `400` while SEO is switched off. |

A file is limited to 500 columns. When the SEO columns would take `all` past 500, the export is
refused with `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` (`details: { columns, limit }`); export
`columns=catalog` and `columns=seo` as two files instead. `catalog` is never refused for its width.

In the admin, the products card of the Import / Export screen offers the choice under **Columns to
export**: **Catalog only** (preselected, no `columns`), **Catalog and SEO** (`columns=all`) and
**SEO only** (`columns=seo`), then **Export CSV**. When the export is too wide, the screen says how
many columns it would have and offers **Export catalog only** and **Export SEO only** as buttons. The
two files with SEO columns are named `products-catalog-seo-<date>.csv` and `products-seo-<date>.csv`,
with the date of the computer that downloads them; the catalog file keeps the server's name. While
the SEO module is switched off there is no choice: **Export CSV** downloads the catalog file.

A file larger than the 10 MiB import limit is re-imported in slices of rows, each keeping the
header row.

```http
POST /api/v1/admin/import/products?profileId=7c2e…&dryRun=true
Content-Type: text/csv

sku,name,name@pl_b2b_vip/pl-PL,description@pl_retail,minOrderQuantity
SKU-001,Drill X,Wiertarka X,NULL,5
```

## Extension points

- **New entity** — implement `ImportExportAdapter` (`name`, `owners`,
  `exportPermission`, `exportHeader`, `exportRows`, optional
  `importPermission` + `importHeader` + `importRows`), register it in
  `import-export-service.ts`, and add its codes to the any-of gate in
  `routes.ts` and the admin route's `requiredPermission`.
- **Different delimiter / Excel quirks** — extend `csv-codec.ts`. RFC
  4180 covers the common cases; if a real-world file fails, the codec is
  the single place to evolve.
- **Streaming export** — the in-memory loader fits hundreds of thousands
  of rows comfortably; for sustained million-row exports, swap
  `serializeCsv` for an async iterator that pipes into Fastify's
  `reply.raw`.
