---
'@endora-commerce/mod-product-feeds': patch
---

**Installing the predefined feed templates is safe when the API and the worker boot together on a fresh database** (issue #2130). Both processes run `reconcilePredefinedTemplates` at boot. Each found the same templates missing, and the slower one's insert failed on `product_feed_templates_system_code_uq`; the plugin logged it and the reconcile stopped. A template is now inserted with `on conflict do nothing`, and only the process that inserted it writes the template's fields, so each template carries them once. A template whose name an operator's own template already holds still fails the reconcile, now with an error that names the template and the name.
