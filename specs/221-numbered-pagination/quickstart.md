# Quickstart: Stable numbered pagination

Manual walk-through for a reviewer once the PRs are on a dev stack
(`pnpm run build:packages && pnpm run dev`). The automated tests are listed in `tasks.md`.

## 1. Prerequisites

- A category with more than 48 visible products on the channel (the demo data's largest category, or
  `wiertarki` with imported products), and one with none.
- For §5: spec 218 delivered and a landing page with more than 24 products.

## 2. The API (PR-2)

```bash
curl -s 'http://localhost:3000/api/v1/catalog/products?filter[category]=wiertarki&limit=24&page=2' \
  -H 'x-sales-channel: retail' | jq '{pageInfo, pagination, n: (.data | length)}'
#   pageInfo: { page: 2, pageSize: 24, totalPages: …, totalItems: … }; pagination.cursor non-null
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&page=2&cursor=abc' | jq .error.code
#   "VALIDATION_FAILED", details[0].path "page"
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&page=24999' | jq '{pageInfo, n: (.data | length)}'
#   n: 0, pageInfo.totalPages tells the end
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&limit=24' | jq 'has("pageInfo")'
#   false — unchanged without page
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&page=2&limit=10' | jq '.error.details[0].path'
#   "limit" — with page, only 24, 48 or 96
curl -s '…/api/v1/catalog/products?filter[category]=wiertarki&page=2&sort=name' | jq '.error.details[0].path'
#   "page" — numbered pages under the default order only
```

## 3. Category pages (PR-4)

```bash
curl -s  https://retail.localhost/c/wiertarki?page=2 | grep -E 'rel="canonical"|hreflang|<title>|robots'
#   canonical …/c/wiertarki?page=2; no hreflang; title "… – strona 2"
curl -sI 'https://retail.localhost/c/wiertarki?page=1&view=list'   # 308 → /c/wiertarki?view=list
curl -sI 'https://retail.localhost/c/wiertarki?page=007'           # 308 → ?page=7
curl -sI 'https://retail.localhost/c/wiertarki?page=2&cursor=x'    # 308 → ?page=2
curl -sI 'https://retail.localhost/c/wiertarki?sort=price&page=3'  # 307 → ?sort=price (state-dependent)
curl -sI 'https://retail.localhost/c/wiertarki?sort=name&page=3'   # 307 → ?sort=name
curl -sI 'https://retail.localhost/c/wiertarki?page=abc'           # 404
curl -sI 'https://retail.localhost/c/wiertarki?page=24999'         # 404 (past the end)
curl -sI 'https://retail.localhost/c/wiertarki?page=25001'         # 404 (above the maximum)
curl -s  'https://retail.localhost/c/wiertarki?limit=48&page=2' | grep 'rel="canonical"'
#   canonical …/c/wiertarki (not a canonical state)
curl -s  'https://retail.localhost/c/wiertarki?sort=-createdAt&page=2' | grep 'rel="canonical"'
#   canonical …/c/wiertarki?page=2 (the default order)
```

Open page 1 and check: the introduction is shown; the control links 2, 3, 11, … and the last page.
Open page 2: no introduction; the heading is the category name; the result line reads "25–48".

## 4. Head rules with the SEO module (PR-4)

1. Select two filter values on page 2: `noindex, follow`, no canonical, no alternates (spec 218).
2. With spec 220: set the category to *Noindex, follow* — every page is `noindex`; to *Index,
   nofollow* — every page carries `nofollow` beside its own canonical; set a canonical override to
   another category — every page names that category's bare address.
3. Switch the SEO module off: page 2 keeps its self canonical and its suffix.

## 5. Landing pages (PR-5)

```bash
curl -s  https://retail.localhost/c/wiertarki/bosch?page=2 | grep 'rel="canonical"'   # …/bosch?page=2
curl -sI 'https://retail.localhost/c/wiertarki?filter%5Battr.brand%5D=bosch&page=3'
#   one 308 → /c/wiertarki/bosch?page=3
```

## 6. Sitemap

`curl -s https://retail.localhost/sitemap.xml` (and the files it names): no URL contains `page=`.
