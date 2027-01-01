---
"@endora-commerce/contracts": minor
---

A new admin zone, `settings.setting.editor` (#3777): the form that edits one `json` setting on the Settings screen in place of its JSON text, contributed by the module that declared the setting and narrowed with `match: { settingCode: '…' }`. Its props are `SettingsSettingEditorZoneProps`: `settingCode`, `ownerModule`, `channelCode` (the sales channel being viewed, or `null`), `value` (the parsed draft, a JSON object or `null`), `onChange(next)`, `readOnly`, `describedById`, `errors` (the last refused save's `details[].path` → `issue`) and `onUnsupportedValue()`. The contributor reports, the Settings page saves. `settings.setting.input` is unchanged.
