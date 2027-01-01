---
"@endora-commerce/mod-settings": minor
---

A `json` setting is edited through the form its module contributes to `settings.setting.editor`, when there is one (#3777). The row keeps its one Save and write path: the form reports the value, and a save the owning module refuses with `422 VALIDATION_FAILED` hands its `details[].path` back to the form until the setting saves, its changes are discarded or *Editing for* changes. The JSON box stays with nothing contributed, when the stored value is not a JSON object, and when the form says it cannot show the value, so a stored value is never replaced unseen.
