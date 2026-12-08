---
"@endora-commerce/platform": patch
"@endora-commerce/mod-credentials": patch
"@endora-commerce/mod-mfa": patch
"@endora-commerce/mod-product-feeds": patch
---

The AES-256-GCM key ring behind the settings and credentials secret values, the TOTP secret and the feed-token copy states a 16-byte authentication tag when they encrypt and when they decrypt, so a shortened tag is refused rather than checked on its first bytes. Sixteen bytes is the cipher's default, so every value written before reads as it did.
