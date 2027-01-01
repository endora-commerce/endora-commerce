# Quickstart: Filter landing pages

Manual walk-through for a reviewer once the series is on a dev stack
(`pnpm run build:packages && pnpm run dev`). It exercises the acceptance scenarios end to end; the
automated tests are listed in tasks.md.

## 1. Prerequisites

- A category *Wiertarki* (Global key `wiertarki`; with spec 214, English key `drills` on *Retail*).
- A filterable `select` attribute `brand` with option `bosch`, and a few products in the category with
  `brand = bosch` on *Retail*.
- An admin role with `filter_landing_pages:read` and `filter_landing_pages:write`.

## 2. Create a landing page (US5)

1. ⌘K → "Filter landing pages" → **New**.
2. Channel *Retail*, category *Wiertarki*, filter *brand = Bosch*. The editor shows "N products match".
3. Polish version: slug `bosch`, title "Wiertarki Bosch – sklep", heading "Wiertarki Bosch", an
   introduction block. English version: slug `bosch-drills`, heading "Bosch drills". Save.
4. The audit log has one `filter_landing_page.create` entry.

## 3. Storefront (US1, US2, US3)

```bash
curl -sI https://retail.localhost/c/wiertarki/bosch                       # 200
curl -s  https://retail.localhost/c/wiertarki/bosch | grep -E 'canonical|hreflang|robots'
curl -sI 'https://retail.localhost/c/wiertarki?filter%5Battr.brand%5D=bosch&sort=price_asc'
#   308 Location: /c/wiertarki/bosch?sort=price_asc
curl -sI https://retail.localhost/c/wiertarki/BOSCH                       # 308 → /c/wiertarki/bosch
curl -sI https://retail.localhost/c/wiertarki/bosch-drills                # 307 → /c/wiertarki/bosch
curl -s 'https://retail.localhost/c/wiertarki/bosch?sort=price_asc' | grep canonical
#   canonical is /c/wiertarki/bosch — no query part (ruling OQ-5)
```

The category page shows "Popular selections: Wiertarki Bosch".

## 3a. Listing robots (SEO module, rulings OQ-2, A, B, C; independent of landing pages)

```bash
curl -s 'https://retail.localhost/c/wiertarki?filter%5Battr.brand%5D=bosch&filter%5Battr.voltage%5D=18v' \
  | grep -E 'robots|canonical|hreflang'            # noindex, follow — and no canonical, no hreflang
curl -s 'https://retail.localhost/c/wiertarki?filter%5Battr.voltage%5D=18v' | grep canonical
#   one filter: canonical /c/wiertarki, as before
curl -s 'https://retail.localhost/catalog?filter%5Battr.brand%5D=bosch&filter%5Battr.voltage%5D=18v' \
  | grep -E 'robots|canonical|hreflang'            # same rule on /catalog
curl -s 'https://retail.localhost/catalog?q=wiertarka' | grep -E 'robots|canonical|hreflang'
#   noindex, follow — no canonical, no hreflang, whatever the setting or SEO on/off (ruling C)
```

`/search` itself (bare or with `q`) is spec 217's: `noindex, follow` in every state (its ruling OQ-13).

Settings → SEO → "Do not index filtered listings" → *Never* on *Retail*: the first request is back to
today's head within a minute (`/catalog?q=…` stays `noindex`). Switch *Filter landing pages* off: nothing in this section changes.
Switch *SEO* off: every state without a query canonicalises to its listing again; `/catalog?q=…`
stays `noindex`.

## 4. Sitemap (US4, after spec 217)

Fetch `/sitemap.xml`; it names `sitemap-landing-1.xml` (between the `cms` and `products` files —
the index orders by type code); that file lists both addresses with alternates equal to the page
head's. Change the Polish heading and save: after 217's dirty render, only that file's `lastmod`
moves.

## 5. Redirects (US6, with URL redirects on)

Change the Polish slug to `wiertarki-bosch`, save, wait a few seconds:
`curl -sI https://retail.localhost/c/wiertarki/bosch` → `308` to `/c/wiertarki/wiertarki-bosch`.

## 6. File (US7)

Import/export centre → *Filter landing pages* → export; change a title; import with **dry run**; read
the report; apply; export again and compare.

## 7. Off-state (US8)

`/platform/modules` → read the *Filter landing pages* description: it warns that every landing
address will answer "not found". Switch it off. `/c/wiertarki/wiertarki-bosch` → 404; the query form
is served without redirect (the SEO module's filtered-listing rule still applies to it, §3a); no sidebar entry, no ⌘K
action, no import entity; `sitemap.xml` names no landing file. Switch it on again: everything is back.
