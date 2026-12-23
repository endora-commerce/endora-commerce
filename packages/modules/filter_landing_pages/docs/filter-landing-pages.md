---
title: Filter landing pages
description: Chosen filter combinations of a category, each served as a page of its own per sales channel and language
---

# Filter landing pages (`filter_landing_pages`)

A filter landing page is a chosen filter combination of a category — for example *Drills* filtered
to the brand *Bosch* — served at an address of its own, with its own title, description, heading and
content, on one sales channel and in each of the channel's languages.

Saving or deleting a landing page cannot be undone. Each save and delete is in the audit log, which
records the size and a hash of the content, not the content itself.

## The landing pages file

*Import / Export* offers **Filter landing pages** while this module is on: `filter_landing_pages:read`
exports, `filter_landing_pages:write` imports. The file has one row per landing page and language.
The introduction and the footer are not in it: an import never changes them, and a page it creates
starts with none.

| Column | Required | Content |
| --- | --- | --- |
| `channel` | yes | The sales channel's code |
| `code` | yes | The page's code: lower-case letters, digits, `-` and `_`, at most 64 characters. With `channel` it names the page |
| `language` | yes | A language the channel offers, such as `pl-PL` |
| `category` | for a new page | The category's id (what an export writes), its Global URL key, or its path of URL keys from the top category, such as `power-tools/drills` |
| `filters` | for a new page | Attribute keys and option values: `brand=bosch\|makita;cordless=true`. The order does not matter. Inside a key or a value write `%25`, `%3B`, `%7C` and `%3D` for `%`, `;`, `\|` and `=` |
| `active` | no | `true` or `false`. A new page without it is active |
| `position` | no | A whole number from 0 up. A new page without it has 0 |
| `slug` | yes | The URL key in this language: lower-case letters, digits and single hyphens, at most 160 characters |
| `title` | yes | At most 160 characters |
| `metaDescription` | no | At most 400 characters. An empty cell removes the description; a file without the column keeps it |
| `heading` | yes | At most 255 characters |

`channel`, `code`, `category`, `filters`, `active` and `position` belong to the page, so all of its
rows say the same. An empty `category`, `filters`, `active` or `position` cell says nothing: the page
keeps what it has. The category of an existing page cannot change.

### What an import does

The file is checked first and applied when you confirm. A refused row does not stop the others, and
the report names each refused row by its number with the reason. A fault in a column the whole page
shares refuses every row of that page; a fault in one language refuses that row.

- **Nothing is deleted.** A page or a language missing from the file stays as it is.
- **An unchanged row changes nothing**, so an exported file imports back as *unchanged* throughout,
  also where a page uses an attribute, a category or a language that has since gone.
- **URL keys and filter sets must be free after the whole file is applied**, so two pages can
  exchange theirs in one file. When two rows want the same one, the earlier row gets it.
- Naming a category and changing the filters take `catalog:read` beside `filter_landing_pages:write`.
  Without it such a row is refused for that reason; other edits work.

Two warnings do not stop a row: no product matches the page's filters now (a new page, or changed
filters; the check looks for this, the import itself does not), and the sales channel no longer offers
the language (an existing version).

An applied import is one entry in the audit log, `filter_landing_page.import`, with the file's name,
the counts and the pages it changed. **It cannot be undone as a whole.** Export the pages first if you
may need them back. Importing that export restores the texts, filters and switches of the pages in it,
with two limits. It does not delete the pages and language versions the import added. And it refuses an
old URL key or filter set that an added page now holds: delete that page first.

A file holds at most 50 000 rows and 20 MiB; the report lists the first 1 000 rows worth reading,
refused ones first. Checking 10 000 new rows takes about half a minute on categories of a thousand
products, because each page is asked whether it shows any. Split a larger file by sales channel or by
category. The export's address takes `salesChannelId`, `categoryId` and `isActive` to narrow it:
`GET /api/v1/admin/export/filter-landing-pages.csv?salesChannelId=<id>&isActive=true`.

### Coming from Magento 2

Magento layered-navigation extensions usually export one row per landing page and store view:

| Magento export | This file |
| --- | --- |
| Store view | `channel` and `language` |
| Page identifier | `code`, the same in every store view of one page |
| URL key | `slug` |
| Category | `category`, by its Global URL key or its path of URL keys |
| Applied filters (attribute code and option) | `filters`, with this platform's attribute keys and option values |
| Meta title, meta description | `title`, `metaDescription` |
| Page title | `heading` |

The old Magento addresses are not in this file. Import them as URL redirects to the new pages.

This page grows with the feature; the storefront, sitemap and redirect sections follow as they ship.
