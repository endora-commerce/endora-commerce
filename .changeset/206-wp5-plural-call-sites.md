---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-megamenu": patch
"@endora-commerce/mod-newsletter": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-pwa": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-sales-channels": patch
"@endora-commerce/mod-admin-search": patch
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-settings": patch
---

Counted sentences in these modules' admin screens select their plural form through the admin kit's
`tPlural` (`specs/206-module-translation-overrides/`, WP-5): an admin language without the group
reads the whole English group, with English rules, instead of an English form picked by its own
rules. `quote_requests`' internal `translatePlural` helper and its `shareConfirmMessage(t, input)`
signature change: `shareConfirmMessage(t, plural, input)` takes the kit's `tPlural` bound to
`quote_requests`. Neither is exported from the package.

`@endora-commerce/mod-admin-search`, `@endora-commerce/mod-admin-users` and
`@endora-commerce/mod-settings` take any admin language: `admin_search`'s screens ask its endpoints
in the shipped language the admin language falls back to, and the permission and setting label
resolvers accept a `TranslationLanguage`.
