---
"@endora-commerce/mod-seo": patch
---

The SEO screen's effective values for a category or a CMS page are now what the storefront page carries without an override. A category no longer shows the English sentence "Browse <name>." as its description and Open Graph description: a category has no description field, so the derived value is empty in every language. A CMS page derives its meta title and meta description in the requested language only, with the page's name in that language as the title fallback, and never another language's meta text. An empty effective value reads as "—". Stored overrides are unchanged, and the storefront's output does not change.
