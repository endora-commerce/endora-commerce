---
"@endora-commerce/platform": minor
---

`createStorefrontAddressResolver(readSetting, storefrontBaseUrl)` and `storefrontAddressFor(readSetting, salesChannelId)` on `./kernel`: one rule for the address of a channel's shop, `sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`. A setting that is not a usable `http(s)` address is passed over and logged once per channel; an unusable `STOREFRONT_BASE_URL` is logged once too and never put into a link.
