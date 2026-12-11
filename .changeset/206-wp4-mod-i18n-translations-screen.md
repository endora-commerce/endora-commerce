---
"@endora-commerce/mod-i18n": minor
---

Settings → Translations, the admin screen for operator-editable wording (`specs/206-module-translation-overrides/`, WP-4).

- New `./admin` subpath: the route `/settings/translations` and a sidebar entry under *Platform*, both gated on `translations:read`, and the `open-translations` command-palette action. The screen lists every key with its English and target-language text, searches keys and texts, filters by module, surface and status, picks the language (with its completeness) and the scope (the whole instance or one active sales channel), counts the overrides needing review, and reports completeness per surface and module.
- The editor shows one field per plural category the target language requires, with a preview at counts that select each form; inserts placeholders and tags as chips; runs the shared `validateOverride` before a save; and offers *Revert to default* (instance), *Reset to inherited* (channel), *Mark as reviewed* and deleting an orphaned override. Without `translations:write` it is read-only.
- It calls the editor API of WP-3 and `GET /api/v1/admin/i18n/languages` of WP-2, with the shapes in `@endora-commerce/contracts`.
- New optional peer dependencies for the admin layer: `@endora-commerce/admin-kit`, `react`, `lucide-react`.
