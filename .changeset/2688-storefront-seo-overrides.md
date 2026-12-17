---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-seo': minor
---

Issue #2688 — the storefront renders category and CMS page SEO overrides. Until now the category page titled itself with the category's name and the CMS page used its own meta fields, so an override saved in the SEO editor never reached the page head, Open Graph tags included.

`@endora-commerce/mod-seo` adds `GET /api/v1/storefront/seo/meta/:entityType/:entityId` (`category` or `cms_page`): the overrides in force at a language, field by field — `title`, `description`, `ogTitle`, `ogDescription`, `ogImageUrl` — each `null` where none is. The language is `?language=`, else the request's `Accept-Language` matched against the sales channel's languages. A category that is not live and active, a CMS page that is not published and active, and a product answer `404`. Every non-null field equals the admin editor's resolved value at that language. While `seo` is off the route answers `503 MODULE_DISABLED`, like the module's other routes.

The `seo_meta_override.upsert` and `.delete` Commands now emit `SEO_META_CHANGED_EVENT` (`seo.meta_override.changed`) on commit for a category or CMS page row, and `seo` answers it by dropping the storefront's cached read of each target through `/api/revalidate` (`STOREFRONT_BASE_URL`, `REVALIDATE_SECRET`). Another writer of those rows announces through the same event: at most `SEO_META_CHANGED_MAX_TARGETS` (1 000) targets per event.

`@endora-commerce/contracts` adds `storefrontSeoMetaEntityTypeSchema`, `storefrontSeoMetaQuerySchema`, `storefrontSeoMetaSchema`, `storefrontSeoMetaResponseSchema` and their types, `SEO_META_CHANGED_EVENT`, `SEO_META_CHANGED_MAX_TARGETS`, `seoMetaChangedEventSchema` / `SeoMetaChangedEvent` / `SeoMetaChangedTarget`, and `SEO_META_STOREFRONT_CACHE_TAGS.entity(entityType, entityId)`.

**Notable fix — behaviour change on upgrade.** Category and CMS page overrides that operators already saved now appear in the page head: `<title>`, the meta description and `og:title` / `og:description` / `og:image` (and the Twitter card of a CMS page). A field without an override keeps the page's own value, and with `seo` switched off the pages render as before. A storefront built from the reference theme before this release needs `lib/api/seo-meta.ts`, `lib/seo/seo-meta-overrides.ts` and the `generateMetadata` of `app/(catalog)/c/[slug]/page.tsx`, `app/(content)/[...slug]/page.tsx` and `app/page.tsx` to render them.
