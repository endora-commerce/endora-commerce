---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-i18n": patch
---

`TranslationSummaryResponseSchema` gains `data.moduleNames`, a record from module id to that
module's name in the reader's language, for every module the summary lists.

`GET /api/v1/admin/i18n/translations/summary` (`translations:read`) now answers it. Each name is
the one `GET /api/v1/admin/modules` gives: the module's `module.name` bundle key, with overrides
applied and English as the fallback. A namespace that is not a module, such as the storefront
catalogue's `storefront`, has no entry.

The Translations screen's **Module** filter and completeness report now take their names from the
summary and no longer read `GET /api/v1/admin/modules`. A role holding only `translations:read`
sees module names instead of ids, and needs no `platform.modules.read`.
