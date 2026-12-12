---
"@endora-commerce/admin-shell": minor
"@endora-commerce/mod-i18n": minor
---

The admin's language menu offers every enabled translation language
(`specs/206-module-translation-overrides/`, WP-5, FR-013). When it first opens it reads
`GET /api/v1/admin/i18n/languages` and lists each language in its own name, with the share of the
interface translated where it is incomplete (the new `core` key
`appShell.languageIndicator.completeness`, in English and Polish); until the list arrives, or if it
cannot, it offers English and Polish. The menu and its trigger no longer show flags. The command
palette and the global search ask in the admin language itself; the boot skeleton's name reads the
shipped language an admin language falls back to. The shell's ESLint config refuses `Intl.PluralRules` in `src/`.
