# Quickstart: verifying the sitemap index

Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`, `pnpm run dev`
(API, worker and storefront). Seed a channel `pl_retail` (languages `pl`, `en`; `en` under `/en`) with
the demo catalogue, and **configure its storefront address** — the channel's `sales_channels.storefront_url`
setting, or `STOREFRONT_BASE_URL=http://localhost:3000` for the API: a channel whose address comes from
the built-in fallback advertises no sitemap (`404`, and the admin card says why).

1. **Index** — `curl -s http://localhost:3000/sitemap.xml` → a `<sitemapindex>` naming
   `sitemap-pages.xml`, `sitemap-products-1.xml`, `sitemap-categories-1.xml`, `sitemap-cms-1.xml`,
   `sitemap-blog-1.xml` on the channel's storefront origin. Right after `setup` it may answer `503`
   with `Retry-After` until the first build finishes (watch the worker log).
2. **Files** — fetch each `<loc>`; every file is a `<urlset>` with ≤ 10 000 `<url>`; product entries
   carry `xhtml:link` for `pl` and `en` (in the same file) and at most one absolute `image:loc`; no
   `changefreq`/`priority`; every `lastmod` is an entity's modification time, none is "now".
3. **Parity** — `curl -s -H 'x-sales-channel: pl_retail' http://localhost:4000/api/v1/catalog/sitemap.xml`
   names the same entity files (without `sitemap-pages.xml`).
4. **No cap** — `pnpm --filter backend exec vitest run test/perf/seo/sitemap-500k.test.ts` (needs
   `TEST_DATABASE_URL`); the product files together list every product × live language.
5. **Incremental** — change a product's URL key in the admin; within 2 minutes only its product file's
   `<lastmod>` in the index moves and the file lists the new address.
6. **Qualification** — restrict a product to one organisation; it disappears from its file after the
   next render. Close the channel to anonymous visitors: `/sitemap.xml` answers `404` (no sitemap is
   advertised; an empty index would be invalid) and `robots.txt` has no `Sitemap:` line.
7. **robots.txt** — `curl -s http://localhost:3000/robots.txt` ends with
   `Sitemap: <channel storefront URL>/sitemap.xml`.
8. **Admin** — SEO screen → Sitemap card: state `built`, expand the row, preview a product file, press
   Rebuild and watch `queued → building → built`; press it again while it builds — another build
   follows. Stop the worker during a build and start it again: the row shows `failed` (`interrupted`),
   then a new build runs on its own.
9. **Off-state** — switch Blog off on `/platform/modules`: the next index has no blog file, and the
   card lists the blog files as withheld (they are kept). Switch CMS off: the sitemap is still served,
   without the content-page file, and SEO stays on. Switch SEO
   off: `/sitemap.xml` answers `404`, `robots.txt` names no sitemap, the card disappears — and the
   module's description on `/platform/modules` (English and Polish) said so before you switched it.
   Switch it on: the index is served again and a build is queued.
