# Contract: public sitemap API, storefront routes and the XML documents

Schemas in `packages/contracts/src/seo-sitemap.ts`. All public routes resolve the channel from the
request scope (`x-sales-channel`, host map, system default) and use `config: { salesChannelAccess:
'open' }` like the crawler-files route (a closed channel is answered, with no files). Each is added to
`backend/test/contract/http/unauthenticated-routes.ledger.ts`.

## 1. Backend — `GET /api/v1/storefront/seo/sitemap` (new)

```ts
export const sitemapManifestSchema = z.object({
  /** `ready`: files below are served. `pending`: never built, a build is queued (retry later).
   *  `none`: the channel advertises no sitemap (closed, or default robots NOINDEX). */
  state: z.enum(['ready', 'pending', 'none']),
  reason: z.enum(['closed', 'noindex']).optional(),     // only with `none`
  /** Absolute origin the URLs are stamped with, no trailing slash. */
  origin: z.string().url(),
  /** `<origin>/sitemap.xml`. */
  indexUrl: z.string().url(),
  files: z.array(z.object({
    name: z.string().regex(SITEMAP_FILE_NAME_RE),      // `sitemap-products-3.xml`
    type: z.string().regex(SITEMAP_TYPE_RE),
    part: z.number().int().min(1),
    url: z.string().url(),                             // `<origin>/<name>`
    lastModified: z.string().datetime(),               // content_changed_at
    urlCount: z.number().int().min(1).max(50_000),
  })),
});
// response: { data: SitemapManifest }
```

Files are those of the served generation whose type's source is present now (FR-071), ordered by
type code alphabetically, then part — no list of types decides the order (FR-081). `seo` off ⇒ `503
MODULE_DISABLED` (gate).

## 2. Backend — `GET /api/v1/storefront/seo/sitemap/files/:name` (new)

`:name` must match `SITEMAP_FILE_NAME_RE`, else `404`. Answers the stored `payload`,
`Content-Type: application/xml; charset=utf-8`, `ETag: "<content_hash>"`, `Last-Modified:
<content_changed_at>`, `Cache-Control: public, max-age=3600`; `If-None-Match` ⇒ `304`. A name not in
the served generation, or of an absent source ⇒ `404`. Never generates.

## 3. Backend — `GET /api/v1/catalog/sitemap.xml` (existing, meaning changed — ruling OQ-2, **breaking**)

`200` `<sitemapindex>` of §1's files (`renderSitemapIndex`); `none` ⇒ an empty `<sitemapindex/>`;
`pending` ⇒ `503`, `Retry-After: 120`, `Cache-Control: no-store`. With no queue in the composition the
`pending` case builds inline and answers the index (tests, single-process dev). Deprecated in favour
of §1 (doc comment and changeset); not removed.

**Breaking for a custom storefront that proxied this address as a flat sitemap** (ruling OQ-2): the
`<loc>`s are now the channel's file addresses on its storefront host (`<origin>/sitemap-<type>-<n>.xml`).
The upgrade note gives the two ways to adapt: (a) keep proxying this address as `/sitemap.xml` **and**
serve `/sitemap-<type>-<n>.xml` at the host root by proxying §2 (the §5 rewrite and route handler,
given as code); or (b) render the index from §1 and proxy §2, as the reference storefront does.

## 4. Backend — crawler files (existing, additive)

`storefrontCrawlerFilesSchema` gains `sitemapUrl: z.string().url().nullable().optional()`:
the §1 `indexUrl`, or `null` when §1 would answer `none`. Absent from an older backend.

## 5. Storefront routes

| Address | Served by | Answer |
| --- | --- | --- |
| `/sitemap.xml` | `storefront/app/sitemap.xml/route.ts` | §1 `ready` ⇒ index of `sitemap-pages.xml` + §1 files; `none` ⇒ empty index `200`; `pending` ⇒ `503` `Retry-After: 120`; `MODULE_DISABLED` ⇒ `404`; unreachable ⇒ `503` `Retry-After: 300`. `Cache-Control: public, max-age=300` on `200`. |
| `/sitemap-pages.xml` | rewrite → `storefront/app/seo-sitemaps/[file]/route.ts` | `SITEMAP_STATIC_ROUTES` × channel languages under each prefix, alternates by `pageAlternates`, no `lastmod`; same `404`/`503` rules (it asks §1 for `origin` and state). |
| `/sitemap-<type>-<n>.xml` | rewrite → same route | stream of §2, forwarding `ETag`/`If-None-Match`/`304`, `Last-Modified`, `Cache-Control`; §2 `404` ⇒ `404`. |

Rewrite (`storefront/next.config.js`, `rewrites().beforeFiles`):
`{ source: '/:file(sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\\.xml)', destination: '/seo-sitemaps/:file' }`.

The index `<loc>`s and every URL in `sitemap-pages.xml` use §1 `origin`, so the storefront's file and
the backend's files are on one host.

## 6. XML shapes

Index (shared `renderSitemapIndex(files)`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://shop.example.pl/sitemap-pages.xml</loc></sitemap>
  <sitemap><loc>https://shop.example.pl/sitemap-products-1.xml</loc><lastmod>2026-12-17T10:02:11Z</lastmod></sitemap>
</sitemapindex>
```

File:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>https://shop.example.pl/p/wiertarka-x</loc>
    <lastmod>2026-12-01T08:00:00Z</lastmod>
    <xhtml:link rel="alternate" hreflang="pl" href="https://shop.example.pl/p/wiertarka-x"/>
    <xhtml:link rel="alternate" hreflang="en" href="https://shop.example.pl/en/p/drill-x"/>
    <image:image><image:loc>https://cdn.example.pl/i/123.jpg</image:loc></image:image>
  </url>
</urlset>
```

- All of an entity's language versions are in the same file (ruling OQ-1). `xhtml:link` only when
  the entity has ≥ 2 entries after the central filters; `hreflang="x-default"` only when the source
  gave `xDefaultPath`. The `image:` namespace is declared in a file exactly when one of its entries
  carries an image — decided from the entries, never from the type name; among the built-in types only
  `products` supplies images (ruling OQ-4: the main image, absolute, publicly reachable).
- Every `loc`/`href` is the percent-encoded path joined to `origin`, then XML-escaped.
- `lastmod` in W3C datetime, seconds precision, UTC — the entry's `lastModified` exactly; absent when
  it is `null`; never the build or request time (ruling OQ-5).
- No `<changefreq>`, no `<priority>` (ruling OQ-5).
