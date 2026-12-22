---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
---

Per-page robots directives and canonical overrides: stored, resolved, readable by a storefront and editable by an operator.

`@endora-commerce/contracts`:

- The package root now exports `seo-page-directives` and `seo-page-head`, so `resolvePageHead`, `parseSeoCanonicalOverride` and the rest are importable from `@endora-commerce/contracts` as well as through their subpaths.
- `ERROR_CODES.SEO_CANONICAL_INVALID`, answered `422` by an admin write whose canonical override is refused; `seoCanonicalInvalidDetailsSchema` / `SeoCanonicalInvalidDetails` is its `details`: `{ reason }`, a `SeoCanonicalProblem`, `target_self` (the page names itself) or `target_missing` (the named page does not exist). The reason is `@extensible unknown values: show the cell as refused, without a reason.`: keep a default branch.
- `upsertSeoMetaOverrideRequestSchema` accepts two optional members: `robots` (a `SeoPageRobotsToken`, `null` = inherit) and `canonical` (the override as one string: `self`, `<entityType>:<uuid>` or a storefront path; `null` = inherit). A request without them is unchanged.
- `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(entityType, entityId)` → `seo:directives:<type>:<id>`, the tag a storefront keeps a page's directives under; `seo` revalidates it when they change.

`@endora-commerce/mod-seo`:

- `PUT /api/v1/admin/seo/meta/:entityType/:entityId` saves `robots` and `canonical` for a category or a CMS page beside the other fields, and refuses a malformed, unsafe, query-carrying, protected or over-long path, a page naming itself, or a named page that does not exist with `422 SEO_CANONICAL_INVALID`. A product is still saved with the product only. The audit entry's `before` / `after` carry `robots` and `canonical`.
- `GET` on the same route answers, additively, `override.robots`, `override.canonical` and `directives: { robots, canonical, status }`, where `status` says per sales channel serving the page whether its canonical override applies there, and why not (`SeoDirectiveStatus`).
- `GET /api/v1/storefront/seo/directives/:entityType/:entityId?language=` answers a product's, category's or CMS page's directives on the request's sales channel: the robots pair, the address of an active canonical override, and the language versions left out of the sitemap and the alternates. Its members map onto `resolvePageHead`'s `directives`. `404` for a language or a page the channel does not serve; `503 MODULE_DISABLED` while `seo` is off. The sales channel's access rule applies, as on the meta read beside it.
- A canonical override applies when the page it names exists, is open to an anonymous visitor on the channel in that language, is not `noindex`, has no canonical override of its own and is not the source of a public URL redirect; a storefront path applies in its own language only and is not yet checked against the page it is the address of. A page's own `noindex` always wins.
- New admin components for the product tab and the SEO screen to place: `RobotsSelect`, `CanonicalTargetField`, `DirectiveStatusList` and `NoindexCanonicalWarning`.
- Switching `seo` off withdraws every page's own directives too; nothing is deleted. Database migration `Migration20261222T185627SeoPageDirectives` adds five nullable columns to `seo_meta_overrides`; existing rows are unchanged.
