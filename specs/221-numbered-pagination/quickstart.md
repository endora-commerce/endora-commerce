# Quickstart: Stable numbered pagination

Manual walk-through on a dev stack (`pnpm run build:packages && pnpm run dev`). Automated tests are in
`tasks.md`.

## 1. The API (PR-2, PR-3)

```bash
curl -s 'http://localhost:3000/api/v1/catalog/products?filter[category]=wiertarki&limit=24&page=2' \
  -H 'x-sales-channel: retail' | jq '{pageInfo, pagination, n: (.data | length)}'
#   pageInfo: { page: 2, pageSize: 24 }; pagination.cursor non-null
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&page=2&sort=name' | jq '.error.details[0].path'
#   "page" — numbered pages under the default order only
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&page=24999' | jq '.data | length'
#   0 (past the end)
curl -s '…/api/v1/catalog/product-count?filter[category]=wiertarki' -H 'x-sales-channel: retail'
#   { "totalItems": … }
```

## 2. Category pages and `/catalog` (PR-5)

```bash
curl -s  https://retail.localhost/c/wiertarki?page=2 | grep -E 'rel="canonical"|hreflang|<title>'
#   canonical …/c/wiertarki?page=2; no hreflang; title "… – strona 2"
curl -sI 'https://retail.localhost/c/wiertarki?page=1&view=list'    # 308 → /c/wiertarki?view=list
curl -sI 'https://retail.localhost/c/wiertarki?page=007'            # 308 → ?page=7
curl -sI 'https://retail.localhost/c/wiertarki?sort=price&page=3'   # 307 → ?sort=price
curl -sI 'https://retail.localhost/c/wiertarki?filter%5Battr.colour%5D=red&page=3'   # 307 → without page
curl -sI 'https://retail.localhost/c/wiertarki?page=24999'          # 404 (past the end)
curl -s  https://retail.localhost/catalog?page=2 | grep 'rel="canonical"'   # …/catalog?page=2
```

Page 1 shows the introduction and links 2, 3, 11, … and the last page; page 2 shows no introduction
and the result line "25–48". Stop Redis or make the count time out: pages still render with
previous/next.

## 3. Head rules with spec 220 (once it is on the branch)

*Noindex, follow* on the category: every page `noindex`; *Index, nofollow*: every page `nofollow`
beside its own canonical; a canonical override: every page names the target's bare address.

## 4. Landing pages (PR-6)

```bash
curl -s  https://retail.localhost/c/wiertarki/bosch?page=2 | grep 'rel="canonical"'   # …/bosch?page=2
curl -sI 'https://retail.localhost/c/wiertarki?filter%5Battr.brand%5D=bosch&page=3'   # one 308 → /c/wiertarki/bosch?page=3
```

## 5. Sitemap

`curl -s https://retail.localhost/sitemap.xml` (and the files it names): no URL contains `page=`.
