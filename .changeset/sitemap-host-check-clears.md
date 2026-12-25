---
"@endora-commerce/mod-seo": patch
---

The sitemap host check on the SEO › Sitemap card clears once requests on the channel's configured host are seen and none on another host for an hour, instead of staying *Host header does not match* for 24 hours after the last mismatch. A mismatch is still reported first while traffic arrives on both hosts, and stands for 24 hours when no request on the configured host follows it. A mismatch recorded while another storefront address was configured is no longer reported once the address changes. The migration `Migration20261225T065651SeoSitemapHostCheckConfiguredHost` adds the nullable column `sitemap_channel_host_check.mismatch_configured_host`.
