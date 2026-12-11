---
"@endora-commerce/contracts": minor
---

Reference settings: `SettingManifestEntrySchema` gains the optional `referenceSource` (`<module>.<kind>`, e.g. `catalog.attribute`) and `referenceFilter`. A `string` or `string_list` setting that declares `referenceSource` holds keys of that source's records; a refine refuses `referenceSource` on every other value type, and `referenceFilter` anywhere but on a `string` that declares a source. `SettingDtoSchema` gains both as optional, nullable fields. New exports: `valueSchemaForSetting` (the write schema of one declared setting: a reference `string` is one key of at most 200 characters, a reference `string_list` at most 50 distinct, non-empty keys, with a duplicate refused at its position), `REFERENCE_KEY_MAX_LENGTH`, `REFERENCE_LIST_MAX_ENTRIES`. `SettingValueTypeSchema` is unchanged.
