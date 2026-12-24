---
'@endora-commerce/mod-sales-channels': patch
---

The reference storefront serves a signed-in customer the whole shop on a sales channel closed to anonymous visitors. Before, the category pages, the blog and the checkout answered an error, a product page carried the title "not found", and the shop's contact details, the stock of a product and the "Add to quote" display settings were missing. The tracking tools configured for such a channel now load there too, under the channel's consent setting. An anonymous visitor is still sent to sign in, and an address that looks like a file answers 404 instead of an error.
