---
title: Filter landing pages
description: Chosen filter combinations of a category, each served as a page of its own per sales channel and language
---

# Filter landing pages (`filter_landing_pages`)

A filter landing page is a chosen filter combination of a category, for example *Drills* filtered to
the brand *Bosch*, served at an address of its own, with its own title, description, heading and
content, on one sales channel and in the languages of that channel you write it in.

Other filter combinations stay ordinary category listings.

## Create a landing page {#create}

The screen is under **Catalog → Filter landing pages**, and in the command palette as *Filter landing
pages* and *New filter landing page*.

| Field | Rules |
| --- | --- |
| Sales channel, category | Fixed once the page is created. |
| Code | Unique in the sales channel. Lower-case letters, digits, hyphens and underscores, starting with a letter or a digit, at most 64 characters. |
| Position | Pages with lower numbers come first in *Popular selections*. |
| Active | Shoppers who open an inactive page see "not found". |
| Filters | One to eight values of at most four attributes. |
| Heading, URL key, page title | Required in each language version. |
| Meta description | Optional. Without one, the page has no description, and neither does the card shown when it is shared. |
| Introduction, content below the products | Optional, built in the content editor. |

**Filters** are values of filterable attributes that have options or yes/no values. Brand is an
attribute like any other. A price range cannot be part of a landing page, because prices differ
between customers. Two pages of one sales channel cannot have the same category and the same filters.

**Languages.** A page needs at least one language version. Where it has none, its address is "not
found" in that language and the category stays an ordinary listing.

While you edit, the page is checked: the editor shows each version's address and about how many
products match. It warns when no product matches, when every product of the category matches, so the
page would repeat the category, and when a URL redirect rule already uses the address. The first two do
not stop you from saving; for the third the editor asks you to confirm first (see
[Automatic redirects](#redirects)). The line above
the versions also names every required field that is still empty, with its language, because the page
cannot be saved without it. **Open in shop** opens a version the shop serves now. It uses the sales
channel's storefront address (`sales_channels.storefront_url`), or else the instance's
`STOREFRONT_BASE_URL`; with neither set there is no link.

One sales channel holds at most 20 000 landing pages.

### Permissions {#permissions}

`filter_landing_pages:read` opens the list and the editor, `filter_landing_pages:write` saves and
deletes. Editing the content also needs `cms.read`.

### Saving and deleting {#audit}

Saving or deleting a landing page cannot be undone. Each save and delete is in the audit log, which
records the size and a hash of the content, not the content itself.

## When a page is served {#states}

| State in the list | What it means |
| --- | --- |
| Served | Its address works in each of its language versions whose language the sales channel offers. |
| Inactive | It is switched off. |
| Needs attention | A filter can no longer be used: the attribute was deleted, changed type or is no longer filterable, or the value is no longer offered. |
| Category unavailable | The category or one of its parents is deleted or switched off, or the sales channel has assigned categories and this one, or a parent of it, is not among them. The list says which. |
| Channel unavailable | The sales channel is deleted or switched off. |

In every state but *Served* the address answers "not found". Nothing is deleted, and the page is
served again once the reason is gone. A page is never shown with fewer filters than you chose.

The products on a page come from the shop's listing cache: a product added to or taken out of the
category, or a subcategory hidden from the sales channel, can take about a minute to show there.

## The address {#address}

A landing page is at the category's address followed by its URL key: `/c/drills/bosch`, or
`/pl/c/wiertarki/bosch` in a language with a prefix. The URL key is lower-case words joined by
hyphens, at most 160 characters, and unique in the category, sales channel and language. When the
category's URL key changes, the addresses of its landing pages change with it, and the old addresses
redirect to the new ones (see [Automatic redirects](#redirects)).

| Request | Answer |
| --- | --- |
| The URL key in upper case | One permanent redirect (`308`) to the right spelling. |
| The URL key of another language | One temporary redirect (`307`) to the page's address in this language, or "not found" where it has no version. |
| An older URL key of the category that still leads to it | One redirect straight to the landing page. |
| A further filter or a price range on the landing page's address | One temporary redirect to the category with all the filters, or to the landing page of exactly that combination. |

A removed address — of a deleted page or a removed language version — answers "not found". Where links
to it exist, add a rule for it in the URL redirects module. A changed address is redirected, as the next
section describes.

## Automatic redirects {#redirects}

While the URL redirects module is on and its *Automatic redirects* setting is on for the sales
channel, a changed landing page address leaves a redirect behind:

- **What makes one.** A change of the page's URL key, or of its category's URL key — then for every
  landing page of that category.
- **What it does.** One permanent redirect (`308`) per sales channel and language, from the old address
  straight to the page's current one, in one hop, also after several changes. It applies only while
  the old address is not in use, so a page that later takes that address is served there.
- **When it appears.** Usually within a minute of the save; at the latest on URL redirects' pass every
  15 minutes.
- **A change saved while URL redirects is off** makes no redirect, not even once it is switched back
  on.
- **A page that is not served** — inactive, needing attention, or with its category or channel
  unavailable — keeps the redirects from its former addresses. They lead to it again once it is served.
  Its current address is not treated as in use, so a rule set up for it, for example to send
  visitors to the category, applies meanwhile.
- In URL redirects these rules show as **Automatic (page moved)**.

**Saving at an address where a rule starts.** When a save would give a page an address where a URL
redirects rule starts — automatic or added by hand — the editor names each such address and says what
the rule does there: a rule that always redirects keeps visitors from the page, and a rule that
redirects only when no page is found gives way to it. The page is saved only once you confirm; an
integrator's save is refused with `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` until the
rule ids come back in `acceptedRedirectWarnings`. An address the page already had is not asked about
again. The check of an import warns of the same with `shadows_redirect`.

A redirect rule may also target a landing page: in a rule file, `target_type` `filter_landing_page`
and `target` `<sales channel code>/<landing page code>`.

## Links and redirects from the category {#category}

- A category address whose filters are exactly those of a landing page answers one permanent redirect
  to it, whatever the order of the values. The redirect is temporary when the category's key or a page
  number in the same address redirects temporarily. All other parameters are carried over, such as the
  sort order and campaign tags.
- A filter that removes one value links straight to the landing page when the remaining filters are
  its own.
- The category page lists up to 24 of its landing pages under *Popular selections*. A page that lists
  no product is left out, so it takes no place of another. After a product change the list follows
  within about 20 minutes.

A price range beside the filters never leads to a landing page.

## Search engines {#search-engines}

- A landing page may be indexed however many filter values it has, unless the sales channel's default
  forbids indexing. Its canonical address is its own, without sorting, page size or campaign
  parameters. An ordinary category or catalogue listing with two or more filters is different: it stays
  out of search unless the SEO module's setting *Do not index filtered listings* is *Never* or that
  module is off.
- Its language alternates name the versions that can be opened and list products.
- **A page that lists no product** still opens, with its content and an empty list, but asks not to be
  indexed and names no canonical address and no alternates.

## Sitemap {#sitemap}

The sales channel's sitemap lists its landing pages in files of their own,
`sitemap-landing-1.xml` and so on. It lists every version that can be opened and lists at least one
product, with the time the page was last changed. On a channel with assigned categories it therefore
lists only the pages of categories that are assigned together with all their parent categories.

A change to a landing page, its category or the channel's assigned categories reaches the sitemap by
itself, shortly after you save it. A change to products or attributes that empties a page, fills it or
makes it unavailable is picked up within six hours.

On the **Sitemap** card of the SEO screen these files have the type *Filter landing pages*.

## Page numbers {#pages}

In the default order a landing page is numbered like its category: page 1 is the bare address, page N
is `/c/drills/bosch?page=N`. The page's own filters do not count as a filter here.

- Page 2 and later name themselves canonical at the standard page size, carry no language alternates,
  and end their title with the page number. With another page size, the canonical is the bare address.
- The introduction and the content below the products are on page 1 only.
- A page number past the last page, or one that is not a whole number, answers "not found".
- In another sort order the list continues with "Next page" instead of page numbers.

## The landing pages file

*Import / Export* offers **Filter landing pages** while this module is on: `filter_landing_pages:read`
exports, `filter_landing_pages:write` imports. The file has one row per landing page and language.
The introduction and the footer are not in it: an import never changes them, and a page it creates
starts with none.

| Column | Required | Content |
| --- | --- | --- |
| `channel` | yes | The sales channel's code |
| `code` | yes | The page's code: lower-case letters, digits, `-` and `_`, starting with a letter or a digit, at most 64 characters. With `channel` it names the page |
| `language` | yes | A language the channel offers, such as `pl-PL` |
| `category` | for a new page | The category's id (what an export writes), its Global URL key, or its path of URL keys from the top category, such as `power-tools/drills` |
| `filters` | for a new page | Attribute keys and option values: `brand=bosch\|makita;cordless=true`. The order does not matter. Inside a key or a value write `%25`, `%3B`, `%7C` and `%3D` for `%`, `;`, `\|` and `=` |
| `active` | no | `true` or `false`; `TRUE`, `FALSE` and the `PRAWDA`, `FAŁSZ` of a Polish spreadsheet are read too. A new page without it is active |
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

Three warnings do not stop a row: no product matches the page's filters now (a new page, or changed
filters), a URL redirects rule starts at the address the row gives the page (`shadows_redirect`, with
the rule; only while URL redirects is on), and the sales channel no longer offers the language (an
existing version). The check looks for the first two; the import itself does not.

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

The old Magento addresses are not in this file, and no automatic redirect covers them: automatic
redirects start from addresses this platform served. Import them as URL redirects with `target_type`
`filter_landing_page` and `target` `<sales channel code>/<landing page code>`.

## Switching the module off {#off}

Use **Platform → Modules**. While the module is off, every landing page address answers "not found",
categories neither redirect nor link to landing pages, and the admin screens are gone. Nothing is
deleted; switched back on, the module serves the same pages again.

To retire landing pages for good, first import redirect rules for their current addresses into the URL
redirects module, then switch this module off. No automatic rule covers a current address, and while
the module is off the automatic rules from former addresses have no page to lead to, so they redirect
nowhere. The shop tells browsers not to store the redirect from
a category to a landing page, so none of them keeps leading there.

## Custom storefronts {#custom-storefronts}

A storefront that does not implement the landing route serves no landing pages. Both reads are
public and answer for the request's sales channel:

| Read | Answer |
| --- | --- |
| `GET /api/v1/storefront/filter-landing-pages/categories/:categoryId?channel=…&language=…` | The category's served pages: `signature`, `path`, `heading`, in display order. |
| `GET /api/v1/storefront/filter-landing-pages/resolve?categoryId=…&slug=…&channel=…&language=…` | `kind: 'landing'` with the page and its `paths`, `kind: 'redirect'` with `path` and `permanent`, or `404`. |

- Compare the visitor's filters with a page through `requestLandingSignature` from
  `@endora-commerce/contracts/filter-landing-page-signature`. Values are compared exactly, so upper
  and lower case differ.
- `channel` is the code of the request's own sales channel. Another channel's code answers `400`.
- `path` already carries the language prefix of the requested language, and so do `paths.canonical` and
  `paths.alternates`. Use them as they are. Only `paths.xDefault` has no prefix.
- `404`, `414` and `503` with the code `MODULE_DISABLED` from `resolve` mean there is no landing page:
  answer "not found". For any other failure answer a server error, so that a search engine keeps the
  page. When the category read fails, render the category without landing pages.
- Tag what you cache with `filter-landing-pages`, `filter-landing-pages:category:<id>` and
  `catalog:categories`. After every change the module drops the first two: it sends
  `POST <STOREFRONT_BASE_URL>/api/revalidate` with the body `{ "tags": [...] }` and `REVALIDATE_SECRET`
  in the header `x-revalidate-secret`. Your storefront has to provide that endpoint; without it, what
  you cached stays until it expires.
