---
'@endora-commerce/admin-kit': patch
---

`CustomFieldValuesPanel` shows a `read`-level field — or every field under `readOnly` — as a term
and its definition (`<dl><dt>label</dt><dd>value</dd></dl>`) instead of a paragraph carrying
`aria-readonly` (issue #2219). `aria-readonly` is not allowed on a paragraph, so axe reported
`aria-allowed-attr` wherever the panel showed such a field. The pairing is how a note's custom-field
value lines already show a value, and it ties the value to its label for a screen reader. The value
keeps the id `<fieldIdPrefix>-<key>`. Nothing changes visually.
