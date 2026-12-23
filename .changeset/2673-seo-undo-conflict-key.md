---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-seo": minor
---

`POST /api/v1/admin/seo/meta-imports/:id/revert` names each conflict's page by `key`, the Global URL key or slug the SEO metadata sheet writes, or `null` when the page is gone (`specs/216-seo-metadata-import-export/`). `seoMetaImportRevertResultSchema` requires it.
