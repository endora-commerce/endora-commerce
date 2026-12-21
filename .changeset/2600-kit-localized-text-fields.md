---
'@endora-commerce/admin-kit': minor
'@endora-commerce/mod-i18n': patch
---

Issue #2600 — one per-language name editor for every admin screen that names something in the shop's languages.

- `LocalizedTextFields` (from `@endora-commerce/admin-kit/components`) draws one field per language the active sales channels offer, all at once. A stored language no channel offers stays read-only and flagged. While the channels load, cannot be read or offer nothing, a status line says so and the fields fall back to the stored languages plus the admin's own. Props: `idBase`, `offer`, `values`, `onChange`, `fieldLabel(languageName, code)`, and optional `multiline`, `disabled`, `requireFirst`, `maxLength`. It is the catalogue's category name editor (#1507), lifted into the kit.
- `useContentLanguageOffer(stored)` gives the offer for a record that stores those languages. It composes `useChannelLanguages`, `offerContentLanguages` and `contentLanguageFallback`.
- `contentLanguageFallback(stored, adminLanguage)` has moved here from `catalog`'s admin.
- `localizedTextToSave(values)` gives the map an editor sends: every language the form holds, with blank ones left out. A form that starts from the whole stored map therefore keeps the languages it does not draw.
- `@endora-commerce/mod-i18n`: the `core` bundle ships `localizedTextFields.*` in English and Polish (`loading`, `failed`, `noChannels`, `outside.badge`, `outside.hint`, `nameIn`). The `legacyMethods.fields.nameEn` / `namePl` labels are removed, because no screen reads them any more.
