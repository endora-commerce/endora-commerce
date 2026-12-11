---
"@endora-commerce/mod-catalog": minor
---

`catalog` contributes the attribute picker to the `settings.setting.input` zone (`match: { referenceSource: 'catalog.attribute' }`, `catalog:read`): a reference setting whose source is the catalogue's attributes is edited by choosing attributes by their label in the admin's language, never by typing keys. A list setting keeps the chosen order, reordered by drag or by Up/Down buttons named with the position; a single setting declaring `referenceFilter: 'single_select'` offers only single-select attributes and has a Clear action. A stored key that no longer resolves stays in place as "Unavailable attribute" until it is removed. Copy `settingsAttributeInput.*` in en and pl.
