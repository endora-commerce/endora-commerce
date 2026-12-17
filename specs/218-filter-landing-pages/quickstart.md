# Quickstart: Filter landing pages

Manual walk-through for a reviewer once the series is on a dev stack
(`pnpm run build:packages && pnpm run dev`). It exercises the acceptance scenarios end to end; the
automated tests are listed in tasks.md.

## 1. Prerequisites

- A category *Wiertarki* (Global key `wiertarki`; with spec 214, English key `drills` on *Retail*).
- A filterable `select` attribute `brand` with option `bosch`, and a few products in the category with
  `brand = bosch` on *Retail*.
- An admin role with `filter_landing_pages:write` and `catalog:read`.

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
curl -s 'https://retail.localhost/c/wiertarki?filter%5Battr.brand%5D=bosch&filter%5Battr.voltage%5D=18v' \
  | grep robots                                                           # noindex, follow
```

The category page shows "Popular selections: Wiertarki Bosch".

## 4. Sitemap (US4, after spec 217)

Fetch `/sitemap.xml`; it names `sitemap-landing-1.xml`; that file lists both addresses with
alternates equal to the page head's.

## 5. Redirects (US6, with URL redirects on)

Change the Polish slug to `wiertarki-bosch`, save, wait a few seconds:
`curl -sI https://retail.localhost/c/wiertarki/bosch` → `308` to `/c/wiertarki/wiertarki-bosch`.

## 6. File (US7)

Import/export centre → *Filter landing pages* → export; change a title; import with **dry run**; read
the report; apply; export again and compare.

## 7. Off-state (US8)

`/platform/modules` → switch *Filter landing pages* off. `/c/wiertarki/wiertarki-bosch` → 404; the
query form is served without redirect and without the filter-count `noindex`; no sidebar entry, no ⌘K
action, no import entity; `sitemap.xml` names no landing file. Switch it on again: everything is back.
