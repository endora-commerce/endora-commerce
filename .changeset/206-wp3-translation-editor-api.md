---
"@endora-commerce/mod-i18n": minor
"@endora-commerce/contracts": minor
---

The translations editor API (`specs/206-module-translation-overrides/`, WP-3).

- `_i18n` serves the editor under `/api/v1/admin/i18n/translations`: the list (one row per key of
  every module that is on, a plural group as one row, with each shown language's effective text,
  where it is inherited from and the override at the requested scope; filters, search and paging),
  one key's entry (required forms, the layer chain, the shipped defaults, and `previousBase` for a
  `base_changed` override), and a completeness summary per enabled language. Orphaned overrides (removed key, uninstalled
  module, deleted channel) are listed and open with their stored text only; at the instance scope
  `filter=status:orphaned` lists every channel's. A disabled language in `languages` or `missingIn`
  answers 422 `TRANSLATION_LANGUAGE_DISABLED`; `surface=storefront` lists nothing yet.
- Writes are five Commands: `i18n.translation_override.set`, `.reverted` (instance), `.reset`
  (channel), `.reviewed` and `.deleted` (an orphaned override). Each records the whole override in its
  before and after states, with `changedFields`. A save is validated with `validateOverride`; errors
  answer 422 `TRANSLATION_OVERRIDE_INVALID` with `details.findings`, warnings come back on 200. A
  stale `revision`, or a delete or review of an override that is gone, answers 409
  `VERSION_CONFLICT`. Status re-derivation writes a row only at the revision it read; a failure in
  the work after a commit is logged and the write still answers success.
- New permission codes `translations:read` and `translations:write`, held by no role. A caller
  without the code is answered 403 before the request is validated; a body that is not valid JSON
  answers 400 first.
- New error code `TRANSLATION_OVERRIDE_INVALID`, with sentences in English and Polish.
- Migration: `translation_overrides.base_forms_at_save` keeps the text an override was saved over;
  the override revision moves from the sequence `translation_overrides_revision_seq` to the one-row
  table `translation_override_revision`, bumped inside each write's transaction, and the snapshot
  reads it with the instance overrides in one statement.
- `@endora-commerce/contracts`: `ERROR_CODES.TRANSLATION_OVERRIDE_INVALID` is new;
  `TranslationOverrideStateSchema` gains the optional `salesChannelId` (an orphaned channel override
  listed at the instance scope). `I18nCoverageQuerySchema.language` and
  `I18nCoverageLanguageSchema.languageCode` accept any translation language (they accepted English and
  Polish only); the coverage report lists every enabled translation language.
