---
"@endora-commerce/mod-seo": patch
"@endora-commerce/contracts": patch
---

Undoing an import of the SEO metadata sheet reports an override whose category or CMS page was deleted since as a conflict with the reason `missing`, and leaves it, instead of counting it as restored. An undo that met only such overrides is final, and the import is no longer offered for undo. The messages of *Recent imports* name deleted pages beside overrides changed since. The name of an imported file is cut to 255 characters without splitting one.
