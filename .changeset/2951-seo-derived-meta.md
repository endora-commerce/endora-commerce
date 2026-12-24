---
"@endora-commerce/mod-seo": patch
---

A CMS page's derived meta title and description on the SEO screen (`GET /api/v1/admin/seo/meta/cms_page/:entityId`) now come from the requested language only, as the storefront page carries them without an override: the meta title in that language, else the page's name in that language; the meta description in that language, else `""`. Before, a language without its own meta text showed another language's text as in force. Stored overrides and the storefront's output are unchanged.
