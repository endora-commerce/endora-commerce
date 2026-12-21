---
'@endora-commerce/admin-kit': minor
'@endora-commerce/mod-i18n': patch
---

Issue #2713: a second source of languages for the per-language name editor.

- `useTranslationLanguageOffer(stored)` (from `@endora-commerce/admin-kit/components`) offers every enabled translation language (`GET /api/v1/admin/i18n/languages`, the Languages screen) and then every stored language that is not enabled. Nothing is flagged read-only. While the list loads or cannot be read, it offers English, the admin's language and the stored ones. `translationLanguageOffer(enabled, stored, adminLanguage)` is the same rule as a pure function. This follows the owner ruling of 2026-12-15 on #2583: an operator-named status, reason or clause is written in every enabled language.
- `LocalizedTextFields` draws each field through the kit's `FormField`. New props: `error` (a refusal of the whole set, said at the first field), `hint` (under the last field) and `source: 'channels' | 'translationLanguages'` (which status line it shows). The read-only flag of a language outside the channels is the field's badge and hint, as before.
- `@endora-commerce/mod-i18n`: `core` adds `localizedTextFields.languages.loading` and `localizedTextFields.languages.failed` in English and Polish.
