# Contract: the reference storefront's page heads

The reference storefront applies `page-head-resolution.md` through `resolvePageHead` and nothing
else. Every route still returns its metadata as an object literal naming `alternates: { canonical: … }`
— `check:storefront-indexability` (`backend/scripts/check-storefront-indexability.ts`) reads that
literal per returned object, and a `robots` member holding an expression rather than a literal
`index: false` does not make the object contradictory. PR-4 runs the check; if it reports the new
shape, PR-4 follows whatever spec 218 PR-9 settles for `listingMetadata` (the same situation: a head
that is either canonical or `noindex` depending on runtime input) rather than inventing a second
declaration.

| File | Change |
| --- | --- |
| `storefront/lib/api/seo-directives.ts` (new) | `getPageDirectives({ entityType, entityId, language? }, ctx, modules)` → `PageHeadDirectives \| null`: `null` when `seo` is not in the presence projection, on `MODULE_DISABLED`, on any failure, and for an older backend (`404` on the route) — the head is then today's (FR-031). Anonymous, shared, `revalidate: 300`, tag `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity` |
| `storefront/lib/seo/page-head.ts` (new) | `pageHeadMetadata(own, input)` → the `robots` and `alternates` members of a route's `Metadata` from `resolvePageHead`; emits `robots` only when the result restricts |
| `storefront/app/(catalog)/p/[slug]/page.tsx` | `generateMetadata`: `own` = `product.paths` (canonical, `alternateLanguages`); directives by product id |
| `storefront/app/(catalog)/c/[slug]/page.tsx` | `generateMetadata`: `own` = spec 214's `resolution.paths`; directives by category id; `listingNoindex` = spec 218's `listingIsNoindex` when PR-9 has landed, else `false`; spec 221's page-number canonical becomes `own.canonical` when it lands |
| `storefront/app/(content)/[...slug]/page.tsx` | `generateMetadata`: `own` = the page's `url` and `hreflangAlternates`; directives by page id in `page.language` |
| `storefront/lib/seo/page-head.test.ts` (new) | runs `seo-page-head.vectors.ts`; one test per route above with directives `null` ⇒ byte-identical head (SC-002); with `seo` absent from the presence projection ⇒ the same heads as with no override stored (SC-006, storefront half) |

Not edited: `storefront/app/page.tsx` (the home page has no directives, spec FR-018), `middleware.ts`, `lib/seo/robots-directive.ts` (layer D is unchanged, ruling OQ-2
recommendation), `/search`, `/catalog`, the landing route, the blog.

A custom storefront that ignores the new endpoint keeps today's heads; the module documentation and
the upgrade note say what it adds: one read per page, one call of `resolvePageHead`.
