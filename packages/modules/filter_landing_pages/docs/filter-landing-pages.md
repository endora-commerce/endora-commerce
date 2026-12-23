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
page would repeat the category, and when a URL redirect rule already uses the address. A warning does
not stop you from saving. **Open in shop** opens a version the shop serves now. It uses the sales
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
| Category unavailable | The category is deleted, switched off or not reachable in this sales channel. |
| Channel unavailable | The sales channel is deleted or switched off. |

In every state but *Served* the address answers "not found". Nothing is deleted, and the page is
served again once the reason is gone. A page is never shown with fewer filters than you chose.

## The address {#address}

A landing page is at the category's address followed by its URL key: `/c/drills/bosch`, or
`/pl/c/wiertarki/bosch` in a language with a prefix. The URL key is lower-case words joined by
hyphens, at most 160 characters, and unique in the category, sales channel and language. When the
category's URL key changes, the addresses of its landing pages change with it.

| Request | Answer |
| --- | --- |
| The URL key in upper case | One permanent redirect (`308`) to the right spelling. |
| The URL key of another language | One temporary redirect (`307`) to the page's address in this language, or "not found" where it has no version. |
| An older URL key of the category that still leads to it | One redirect straight to the landing page. |
| A further filter or a price range on the landing page's address | One temporary redirect to the category with all the filters, or to the landing page of exactly that combination. |

A changed or removed address answers "not found". Where links to it exist, add a rule for it in the
URL redirects module.

## Links and redirects from the category {#category}

- A category address whose filters are exactly those of a landing page answers one permanent redirect
  to it, whatever the order of the values. The redirect is temporary when the category's key or a page
  number in the same address redirects temporarily. All other parameters are carried over, such as the
  sort order and campaign tags.
- A filter that removes one value links straight to the landing page when the remaining filters are
  its own.
- The category page lists up to 24 of its landing pages under *Popular selections*.

A price range beside the filters never leads to a landing page.

## Search engines {#search-engines}

- A landing page may be indexed however many filter values it has, unless the sales channel's default
  forbids indexing. Its canonical address is its own, without sorting, page size or campaign
  parameters.
- Its language alternates name the versions that can be opened and list products.
- **A page that lists no product** still opens, with its content and an empty list, but asks not to be
  indexed and names no canonical address and no alternates.

## Page numbers {#pages}

In the default order a landing page is numbered like its category: page 1 is the bare address, page N
is `/c/drills/bosch?page=N`. The page's own filters do not count as a filter here.

- Page 2 and later name themselves canonical at the standard page size, carry no language alternates,
  and end their title with the page number. With another page size, the canonical is the bare address.
- The introduction and the content below the products are on page 1 only.
- A page number past the last page, or one that is not a whole number, answers "not found".
- In another sort order the list continues with "Next page" instead of page numbers.

## Switching the module off {#off}

Use **Platform → Modules**. While the module is off, every landing page address answers "not found",
categories neither redirect nor link to landing pages, and the admin screens are gone. Nothing is
deleted; switched back on, the module serves the same pages again.

To retire landing pages for good, first import redirect rules for their addresses into the URL
redirects module, then switch this module off. The shop tells browsers not to store the redirect from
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
