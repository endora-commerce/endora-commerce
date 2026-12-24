---
"@endora-commerce/mod-catalog": patch
---

`GET /api/v1/catalog/categories` and `GET /api/v1/admin/catalog/categories` name the slugs the 0.117.0 upgrade replaced as `formerSlugs`. `filter[category]` (product list, product count, filters), the external API's `categorySlug` and the admin product list's `categorySlug` accept such a slug, so a product block of a renamed category keeps its products (#3087).
