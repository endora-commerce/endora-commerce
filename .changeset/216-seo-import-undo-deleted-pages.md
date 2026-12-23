---
"@endora-commerce/mod-seo": patch
---

Undoing an import of the SEO metadata sheet reports an override whose category or CMS page was deleted since as a conflict with the reason `missing`, and leaves it, instead of counting it as restored. The name of an imported file is cut to 255 characters without splitting one.
