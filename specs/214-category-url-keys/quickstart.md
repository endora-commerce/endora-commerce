# Quickstart: verifying category URL keys end to end

Local stack: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`, `pnpm run dev`. The
demo seed has channels with Polish and English; below *Retail* is the default channel, English is
served under `/en`.

## 1. Upgrade keeps addresses (US3)

1. On a database at the commit before PR-1, create two categories with slug `akcesoria` under
   different parents. Note which one `/c/akcesoria` shows. List every `/c/` URL of the storefront
   sitemap and the backend sitemap of each channel.
2. Upgrade (`pnpm --filter backend run migrate`). The category that was shown keeps `akcesoria`; the
   other is now `<parent slug>-akcesoria`. Every other URL in both sitemaps is unchanged.

## 2. Per-language key (US1)

1. Admin → Catalog → Categories → *Wiertarki* → *Different address per sales channel or language* →
   *Retail* / English: `drills`. Save.
2. `/en/c/drills` → 200; page head canonical `/en/c/drills`, alternates `pl` `/c/wiertarki`,
   `en` `/en/c/drills`, `x-default` `/c/wiertarki`.
3. `/en/c/wiertarki` → 308 `/en/c/drills`. `/c/drills` → 307 `/c/wiertarki`.
4. English home page tiles, menu, a product in the category (breadcrumb), the storefront sitemap
   in English and the backend sitemap: all `/en/c/drills`.

## 3. Uniqueness (US2)

1. Give another category the Global key `wiertarki` → 409, panel names *Wiertarki*.
2. Give another category `drills` on *Retail* (any language) → 409; on *B2B* → saved.
3. Two terminals, `PATCH` two categories to the same new Global key at once → exactly one 200.

## 4. File and port (US5)

1. Import/export → Categories → Export: columns `urlKey@retail`, `urlKey@retail/en`, … present;
   *Wiertarki*'s `urlKey@retail/en` = `drills`.
2. Add a row cell taken by another category, import: report shows a field error on that cell;
   other cells applied. Re-export: cell-identical except the refused cell.

## 5. With spec 213 (US6)

With URL redirects on: change `drills` → `power-drills`. Within 60 s `/en/c/drills` → 308
`/en/c/power-drills` (spec 213 observed it through `category.url_keys.updated.v1`). `/en/c/wiertarki`
still answers 214's own 308 (a current key) — no automatic rule fires there. Switch URL redirects off, change it again → the former key answers 404.

## 6. Off-states

`seo` off: steps 2.3 unchanged. `megamenu` off: key save succeeds, no menu revalidation request.
