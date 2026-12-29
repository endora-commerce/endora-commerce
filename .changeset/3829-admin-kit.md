---
"@endora-commerce/admin-kit": minor
---

`useEditorRead(missing, read, apply)` in `./lib`, for a screen that reads what it edits after the operator chooses a record, a language or a sales channel (#3829). `missing` names what still has to be read and is `null` once the screen holds it. The hook applies only the answer of the last choice and returns `state` (`loading`, `ready`, `failed`), `error` and `retry`. Let the operator edit and save only when `state` is `ready`.
