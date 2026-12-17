---
'@endora-commerce/mod-i18n': patch
---

Issue #2483 — when `module:install` changes a translation bundle the database already held, the `_i18n` lifecycle participant logs a line naming the module and the changed languages and pointing at `i18n:reload`: key renames and override statuses are completed by the next start or `i18n:reload`, not by the install (spec 206 FR-041 and FR-071, amended). `I18nService.installBundlesForModule` also returns `changed`, the languages whose stored entries differed from the bundle files (a language with no stored bundle before the call is not in it); `installed` is unchanged.
