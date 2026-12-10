---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-admin-actions": minor
"@endora-commerce/mod-admin-search": minor
"@endora-commerce/mod-cms": minor
"@endora-commerce/mod-customer-notifications": minor
"@endora-commerce/mod-forms": minor
"@endora-commerce/mod-pwa": minor
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-organizations": minor
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-tasks": patch
---

Backend consumers of operator-edited translations (`specs/206-module-translation-overrides/`, WP-6).

- `contracts`: `GetAdminActionsQuerySchema`, the palette reply's `meta.language`,
  `AdminSearchCapabilityQuerySchema`, `AdminSearchQuerySchema` and
  `AdminSearchProviderQuery.language` take a `TranslationLanguage` instead of `'en' | 'pl'`. A
  global-search provider that switches on the two values must handle any language code.
- `platform`: `isEnabledTranslationLanguage(code)` on `./kernel` — whether a route may answer in a
  language code; the rule the `_i18n` bundle route applies to `?language=`.
- `mod-admin-actions`: `GET /api/v1/admin/admin-actions` accepts any enabled translation language
  (400 for one that is not enabled). The palette asks for instance wording and, on
  `i18n.translations.changed` with `scope: 'instance'`, drops the snapshots of that language — every
  language's for English; channel and storefront changes leave it alone.
- `mod-admin-search`: the capability, search and configuration routes accept any enabled translation
  language and hand it to providers.
- `mod-cms`: the contact-form e-mail looks its sentences up with `translateRich` and renders them
  with the contracts' `renderHtml` (HTML part) and `renderPlain` (text part and subject), at
  instance scope: it is addressed to the shop's recipients.
- `mod-customer-notifications`: an entry is worded for the reader's resolved channel.
- `mod-forms`: the confirmation e-mail is worded for the entry's channel, the shop notification at
  instance scope; the notification dispatch's `translate` dependency takes the channel as a fourth
  argument.
- `mod-pwa`: an order status push is worded for the channel it is sent on.
- `mod-quote-requests`: a quote push is worded for the request's channel, or for the system default
  channel of a request raised with none.
- `mod-organizations`: the new-registration e-mail to the shop's recipients asks for instance
  wording (it is sent inside the buyer's registration request); `organizationsProse` and
  `OrganizationsTranslate` take optional translate options.
- `mod-catalog`, `mod-crm`, `mod-customers`, `mod-organizations`, `mod-projects`, `mod-tasks`: their
  global-search providers take any translation language.
