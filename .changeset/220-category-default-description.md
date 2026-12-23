---
'@endora-commerce/mod-seo': patch
---

A category without a description override has an empty derived description and Open Graph description, instead of the English sentence "Browse <name>." in every language (issue #2951). `GET /api/v1/admin/seo/meta/category/:entityId` answers `resolved.description` and `resolved.openGraph.description` as `""`, and the SEO screen shows an empty effective value as "—". Storefront pages never carried the sentence, and stored overrides are unchanged.
