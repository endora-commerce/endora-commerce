---
"@endora-commerce/mod-settings": minor
---

The admin settings API serves `referenceSource` and `referenceFilter` for every setting. A write to a `string_list` setting that declares `referenceSource` refuses a duplicate key, more than 50 keys, an empty key, a key over 200 characters or a key padded with whitespace with `400 SETTING_VALUE_SHAPE_MISMATCH`, naming the position; a `string` reference setting refuses a key over 200 characters or padded with whitespace (`''` stays "none"). A plain `string_list` is unchanged. New `parseDraft(setting, text)`: a reference `string_list` draft is its JSON array text, so keys are never split on commas; every other setting parses as `parseValue` does.

On the Settings screen a reference setting is edited through the `settings.setting.input` zone instead of a text field. It is read-only without `settings:write` and in a sales-channel view, where it says it applies to all sales channels and offers no Reset; with no contribution for its source the row shows how many keys are stored and why the list is unavailable, with no editable field.
