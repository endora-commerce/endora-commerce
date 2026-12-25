---
'@endora-commerce/mod-seo': patch
'@endora-commerce/mod-cms': patch
---

The module pages (`docs/seo.md` and `docs/cms/index.md`, English and Polish) describe what the storefront now does: a page in one language names no `hreflang` alternates, neither itself nor `x-default`, as its sitemap entry names none; an address in a language a page does not have answers "not found"; a page names an Open Graph image only when its address is an `http(s)` address, and a product then takes its next image; a product page carries `og:url`; a category page always carries its own Open Graph title and address; the product's structured data leaves out an empty description and names its address and images; and `llms.txt` links the fixed pages under the default language's prefix when it has one.
