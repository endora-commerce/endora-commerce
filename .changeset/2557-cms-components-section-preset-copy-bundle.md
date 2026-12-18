---
"@endora-commerce/cms-components": minor
---

New `sectionPresetCopyFromBundle(translate, locale)` in `@endora-commerce/cms-components/editor/section-preset-copy` builds the section presets' placeholder copy from a translator of the `core` bundle, one key per string under `pageBuilder.contentDefaults.sectionPresets.<path>`, with the `SECTION_PRESET_COPY` row of `locale` answering any string the bundle does not. A section preset inserted into a page in any enabled language then gets that language's copy.
