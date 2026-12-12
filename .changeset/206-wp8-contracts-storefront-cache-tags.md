---
"@endora-commerce/contracts": minor
---

`storefrontTranslationCacheTags(language, salesChannelCode)` — the one spelling of the storefront's
cache tags on its read of operator translation overrides (`specs/206-module-translation-overrides/`,
WP-8): `i18n:storefront:<language>`, plus `i18n:storefront:<language>:<channelCode>` when a channel
is given. The storefront tags its fetch with it; the backend posts the same tags to revalidate after
an instance or a channel change. Additive.
