---
'@endora-commerce/mod-returns': patch
---

The links in the e-mails about a return or complaint open the shop of the case's own sales channel (**Storefront URL**, `sales_channels.storefront_url`). They always used `STOREFRONT_BASE_URL` before, so a shop with two channels on two hosts sent every buyer to one of them. A channel without a Storefront URL still uses `STOREFRONT_BASE_URL`.
