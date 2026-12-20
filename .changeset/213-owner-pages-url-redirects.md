---
'@endora-commerce/mod-cms': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-seo': patch
'@endora-commerce/mod-sales-channels': patch
---

Module pages (English and Polish) describe how they meet the URL redirects module.

- `mod-cms`: renaming or moving a page now leaves an automatic permanent redirect from its old address, and from each nested page that moved with it, while URL redirects is on.
- `mod-catalog`: a category slug change leaves no redirect, and a URL redirects rule keeps the old address working; a URL redirects rule on a product's old address answers before the product's own redirect, and the two are switched separately.
- `mod-seo`: the product and blog redirects follow `seo`'s switch and the URL redirects rules do not; the two switches are independent.
- `mod-sales-channels`: how the default-language prefix switch affects a URL redirects rule with and without a language.
