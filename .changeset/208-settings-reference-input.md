---
"@endora-commerce/mod-settings": minor
---

The admin settings API serves `referenceSource` and `referenceFilter` for every setting. A write to a `string_list` setting that declares `referenceSource` refuses a duplicate key, more than 50 keys, an empty key or a key over 200 characters with `400 SETTING_VALUE_SHAPE_MISMATCH`, naming the position; a `string` reference setting refuses a key over 200 characters. A plain `string_list` is unchanged. `parseValue` takes the setting's `referenceSource`: a reference `string_list` draft is its JSON array text, so keys are never split on commas.
