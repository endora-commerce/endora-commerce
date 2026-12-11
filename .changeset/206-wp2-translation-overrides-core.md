---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-i18n": minor
---

Operator-editable module translations, backend core (`specs/206-module-translation-overrides/`, WP-2).

- `mod-i18n` stores translation overrides per instance and per sales channel in the new
  platform-global table `translation_overrides`, and resolves every key through the layers
  channel → instance → overlay → default, then the same chain in English. Lookups read
  per-process snapshots and channel deltas instead of the database; every process drops them on
  the Redis channel `b2b:_i18n:translations-changed`, with a 5-second rebuild while unsubscribed, and
  emits `i18n.translations.changed`. Each override carries a status (`current`, `base_changed`,
  `incompatible`, `orphaned`) re-derived after every bundle reconcile; only `current` and
  `base_changed` apply.
- Translation languages are English, Polish and every language active on the Languages screen.
  `GET /api/v1/admin/i18n/bundles` and `PATCH /api/v1/admin/me/preferred-language` accept any
  enabled language code (a disabled one is refused: 400 on the bundle route, 422
  `TRANSLATION_LANGUAGE_DISABLED` on the preference), the bundle reply carries an `ETag` and answers
  304 to a matching `If-None-Match`, and `GET /api/v1/admin/i18n/languages` lists the enabled
  languages. A request's `Accept-Language` resolves to any enabled language for module wording and
  error replies; `request.responseLanguage()`, which modules use to pick labels from their own
  records, still answers English or Polish.
- Overlay modules may declare `i18n.overridesDir` with `<namespace>.<language>.json` files laid over
  other modules' keys at instance scope; a core module or an installed package declaring it is
  refused at composition with `I18N_OVERRIDES_NOT_OFFERED`. An overlay that ships override files
  and no `<lang>.json` bundle of its own is counted as `skipped` in the
  `[i18n] reconcile complete` line.
- `AdminI18nTranslatePort` (`contracts`): `language` widens to `TranslationLanguage`, `translate`
  takes an optional `options: { channel?: string | null }`, and the port gains `translatePlural` and
  `translateRich`. Existing calls compile unchanged; an implementation or test double of the port
  must declare the two new methods. `TranslateOptions` is new.
- `platform`: `normalise` in the request-language resolver returns any enabled translation language,
  supplied by `registerTranslationLanguageProvider`; `currentRequestMeta` is exported for the
  channel rule; `assertTranslationOverridesOffered` refuses `overridesDir` outside overlays at
  composition.
