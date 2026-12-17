# Contract: public sitemap API, storefront routes and the XML documents

Schemas in `packages/contracts/src/seo-sitemap.ts`. All public routes resolve the channel from the
request scope (`x-sales-channel`, host map, system default) and use `config: { salesChannelAccess:
'open' }` like the crawler-files route (a closed channel is answered — as advertising no sitemap).
Each is added to `backend/test/contract/http/unauthenticated-routes.ledger.ts`.

**D-302 markers** (re-review nit; `research.md` R-20): every `@extensible` enum below is its own
exported schema constant **with an exported `type X = z.infer<typeof xSchema>` alias, and the marker
is on that alias** — the comments shown on the constants here say what the alias carries.

**D-302 markers** (re-review nit; `research.md` R-20): every `@extensible` enum below is its own
exported schema constant **with an exported `type X = z.infer<typeof xSchema>` alias, and the marker
is on that alias** — the comments shown on the constants here say what the alias carries.

**D-302 markers** (re-review nit; `research.md` R-20): every `@extensible` enum below is its own
exported schema constant **with an exported `type X = z.infer<typeof xSchema>` alias, and the marker
is on that alias** — the comments shown on the constants here say what the alias carries.

Revised after the architecture review of PR #2696 (2026-12-17): `none` answers `404` (S1), the
`origin_unconfigured` reason and the storefront's origin check (S2), the pages route (S3), cache
lifetimes (S7), the D-302 markers (S13), compression (N14).

## 1. Backend — `GET /api/v1/storefront/seo/sitemap` (new)

```ts
/**
 * `ready`: files below are served. `pending`: never built, a build is requested (retry later).
 * `none`: the channel advertises no sitemap (`research.md` R-6 step 2).
 * @extensible unknown values: treat as "no sitemap advertised" (answer 404, name no Sitemap line).
 */
export const sitemapManifestStateSchema = z.enum(['ready', 'pending', 'none']);
/**
 * Why `none`: `closed` (inactive, or closed to anonymous visitors), `noindex` (default robots
 * NOINDEX, or unreadable — N1), `origin_unconfigured` (the address came from the fallback rung — S2).
 * @extensible unknown values: treat as "no sitemap advertised" and show the value as text.
 */
export const sitemapManifestReasonSchema = z.enum(['closed', 'noindex', 'origin_unconfigured']);

export const sitemapManifestSchema = z.object({
  state: sitemapManifestStateSchema,
  reason: sitemapManifestReasonSchema.optional(),       // only with `none`
  /**
   * The request host the storefront sent in `x-sitemap-request-host`, compared with `origin`'s host
   * (owner ruling OQ-11, `research.md` R-21): `mismatch` ⇒ the storefront answers 503.
   * @extensible unknown values: treat as "mismatch".
   */
  hostCheck: sitemapHostCheckSchema,   // z.enum(['ok', 'mismatch', 'unchecked']); alias SitemapHostCheck carries the marker
  /** Rendered URL count of `sitemap-pages.xml` for the `path`s sent; `0` ⇒ the index omits the file. */
  pagesUrlCount: z.number().int().min(0),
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

Files are those of the served generation whose stored contributor is effectively present now
(FR-071), ordered by type code alphabetically, then part — no list of types decides the order
(FR-081). `files` is empty unless `state` is `ready`. A `pending` answer has also requested a build —
rate-limited (at most one request write per channel per 30 s per process) and idempotent (`research.md`
R-3, FR-044). The storefront sends its `SITEMAP_STATIC_ROUTES` as `path` query
parameters (the §2a rules) and `x-sitemap-request-host` (R-21); `pagesUrlCount` is what §2a would
render for them. `seo` off ⇒ `503 MODULE_DISABLED` (gate). `Cache-Control: no-store` (the storefront
caches what it renders from it).

## 2. Backend — `GET /api/v1/storefront/seo/sitemap/files/:name` (new)

`:name` must match `SITEMAP_FILE_NAME_RE`, else `404`. Answers the stored `payload`,
`Content-Type: application/xml; charset=utf-8`, `Content-Encoding` absent (identity — N14),
`ETag: "<content_hash>"` (strong), `Last-Modified: <content_changed_at>`, **`Cache-Control: public,
no-cache`** — a shared cache may keep the bytes but revalidates on every use (review S7);
`If-None-Match` ⇒ `304`. The name is looked up in the served generation, then in the retired
generation while `retired_until` has not passed (so an index cached before a flip still names files
that answer — S7). A name in neither, of a file whose contributor is not effectively present, or of a
channel that advertises no sitemap ⇒ `404`. Never generates.

## 2a. Backend — `GET /api/v1/storefront/seo/sitemap/pages?path=<logical path>&path=…` (new — review S3)

The storefront's fixed pages, filtered and rendered by the central pipeline like every other type
(`sitemap-sources.md` §2a). The storefront passes its `SITEMAP_STATIC_ROUTES`; the backend owns no
list of storefront routes (`research.md` R-1). Each `path` must match `^/[a-z0-9][a-z0-9/-]{0,254}$` or
be `/`; at most 32; otherwise `400`. Answers a `<urlset>`: each path once per channel language under
its prefix, `x-default` at the unprefixed path (as `pageAlternates`), no `lastmod`, after steps 2 – 6
(a public 213 rule over `/kontakt` omits it). The reference storefront sends `/`, `/catalog` and
`/kontakt` — never `/search` (ruling OQ-13, FR-018); a `path` with a query cannot pass the pattern. **Every path filtered out ⇒ `404`** (re-review nit).
`none` ⇒ `404`; `seo` off ⇒ `503 MODULE_DISABLED`.
`Cache-Control: public, no-cache`, `ETag` = SHA-256 of the body, `304` on `If-None-Match`. Rendered per
request (four paths × the channel's languages; one `redirectSources` call), never stored.

## 3. Backend — `GET /api/v1/catalog/sitemap.xml` (existing, meaning changed — ruling OQ-2, **breaking**)

`200` `<sitemapindex>` of §1's files (`renderSitemapIndex`), `Cache-Control: public, max-age=300`;
**`none` ⇒ `404`** — an index naming no `<sitemap>` is invalid under sitemaps.org's `siteindex.xsd`, and
the storefront answers the same (review S1); a `ready` channel whose served generation lists no file
(nothing to list) ⇒ `404` as well, for the same reason — the storefront's index still names its pages
file; `pending` ⇒ `503`, `Retry-After: 120`, `Cache-Control:
no-store`. With no queue in the composition the `pending` case builds inline and answers the index
(tests, single-process dev), and a served generation older than `staleAfterMs` or marked stale is
rebuilt inline first (N7). Deprecated in favour of §1 (doc comment and changeset); not removed.

**Breaking for a custom storefront that proxied this address as a flat sitemap** (ruling OQ-2): the
`<loc>`s are now the channel's file addresses on its storefront host (`<origin>/sitemap-<type>-<n>.xml`).
The upgrade note gives the two ways to adapt: (a) keep proxying this address as `/sitemap.xml` **and**
serve `/sitemap-<type>-<n>.xml` at the host root by proxying §2 (the §5 rewrite and route handler,
given as code); or (b) render the index from §1 and proxy §2, as the reference storefront does.

## 4. Backend — crawler files (existing, additive)

`storefrontCrawlerFilesSchema` gains `sitemapUrl: z.string().url().nullable().optional()`:
the §1 `indexUrl`, or `null` when §1 would answer `none` — closed, `noindex` (or unreadable robots) or
an unconfigured origin. Absent from an older backend.

## 5. Storefront routes

| Address | Served by | Answer |
| --- | --- | --- |
| `/sitemap.xml` | `storefront/app/sitemap.xml/route.ts` | §1 `ready` ⇒ index of `sitemap-pages.xml` + §1 files, `Cache-Control: public, max-age=300`; **`none` ⇒ `404`**, `public, max-age=300` (S1); `pending` ⇒ `503` `Retry-After: 120`; `MODULE_DISABLED` ⇒ `404`; unreachable ⇒ `503` `Retry-After: 300`; **origin mismatch ⇒ `503` `Retry-After: 300`** and a `sitemapOriginMismatch` log line (S2). |
| `/sitemap-pages.xml` | rewrite → `storefront/app/seo-sitemaps/[file]/route.ts` | stream of §2a with `SITEMAP_STATIC_ROUTES` as `path`s (S3), forwarding `ETag`/`If-None-Match`/`304` and `Cache-Control`; same `404`/`503` and origin rules (it asks §1 for `origin` and state). |
| `/sitemap-<type>-<n>.xml` | rewrite → same route | stream of §2, forwarding `ETag`/`If-None-Match`/`304`, `Last-Modified`, `Cache-Control`; §2 `404` ⇒ `404`; same origin rule. |

**Origin check** (review S2; owner ruling OQ-11): every route above calls §1 first with the request
header `x-sitemap-request-host: <request.nextUrl.host>` (the `Host` / forwarded host the deployment's
proxy sets). The **backend** compares it with `origin`'s host, records a mismatch on the channel's
state for the admin and logs `seo.sitemap.host_mismatch` (warn), and answers `hostCheck`; on
`mismatch` the route answers `503` `Retry-After: 300` and logs `sitemapOriginMismatch`. The header is
only compared — the channel is still the request's resolved channel. It is a check, never a source of
stamped URLs (`research.md` R-10, R-15, R-21). A storefront that sends no header gets `unchecked`.

**Compression** (N14): the storefront asks the backend for `identity` and lets Next compress towards
the client; it never forwards a backend `Content-Encoding`.

Rewrite (`storefront/next.config.js`, `rewrites().beforeFiles`):
`{ source: '/:file(sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\\.xml)', destination: '/seo-sitemaps/:file' }`.

The index `<loc>`s and every URL in `sitemap-pages.xml` use §1 `origin`, so the storefront's file and
the backend's files are on one host — the host the origin check holds the request to.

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
- Every `loc`/`href` is the percent-encoded path joined to `origin`, then XML-escaped; one longer
  than 2 048 characters is not written, and neither is any alternate pointing at it (N2).
- `lastmod` in W3C datetime, seconds precision, UTC — the entry's `lastModified` exactly; absent when
  it is `null`; never the build or request time (ruling OQ-5).
- No `<changefreq>`, no `<priority>` (ruling OQ-5).
