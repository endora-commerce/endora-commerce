---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-i18n": patch
---

Serve module display names for the Translations screen's module filter behind
`translations:read`. `GET /api/v1/admin/i18n/translations/modules` returns
`{ id, name }[]` in the reader's language (`ListTranslationScopeModulesResponseSchema`),
so a role that holds only the translation codes sees names rather than raw module
ids. The screen no longer reads `GET /api/v1/admin/modules` for those labels.
