---
'@endora-commerce/mod-seo': patch
---

Issue #2703 — the SEO screen's meta card picks each entity type's id with that type's own picker: a product from the product picker, a category from the category select, and a CMS page from admin-kit's `CmsPagePicker`, so a CMS page's metadata is now saved against a CMS page rather than chosen from the categories. The CMS page type is offered only while the `cms` module is present and the administrator holds `cms.read`, the permission the CMS page list needs; while `cms` is absent or switched off, neither the type select nor a `?entityType=cms_page` link reaches it. The types are shown by their labels in English and Polish (`entityType.*` in the module's bundle) instead of their codes. Stored metadata and the admin API are unchanged.
