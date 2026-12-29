---
"@endora-commerce/mod-url-redirects": patch
---

The redirect checks and the URL checker read the language of an address with the function the storefront uses, not with a copy of it. An operator may notice this for a rule whose path starts with `/gone` or `/seo-sitemaps`: the checks now read such an address without a language, as the storefront does. The URL checker follows it once instead of once per language, and a rule bound to one language does not apply to it. `/sitemap.xml` was already read this way (#2707).
