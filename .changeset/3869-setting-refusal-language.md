---
"@endora-commerce/platform": minor
"@endora-commerce/mod-admin-search": patch
"@endora-commerce/mod-analytics": patch
"@endora-commerce/mod-assets-library": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-customer-notifications": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-product-reviews": patch
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-related-payers": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-sales-channels": patch
"@endora-commerce/mod-settings": patch
"@endora-commerce/mod-tasks": patch
"@endora-commerce/mod-url-redirects": patch
---

A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
