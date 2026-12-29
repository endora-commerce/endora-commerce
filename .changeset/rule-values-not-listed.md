---
"@endora-commerce/admin-kit": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-pwa": patch
"@endora-commerce/mod-promotions": patch
---

A rule condition keeps a stored value that is not among the options its editor lists, such as an organization the administrator has no access to. The rule builder and the push-message audience show it as "Not in the list" with the reasons it can have, picking another value leaves it in the condition, and it can be taken off like any other. `MultiSelect` takes a new optional `unlistedLabel` for this.
