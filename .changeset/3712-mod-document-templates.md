---
"@endora-commerce/mod-document-templates": minor
---

The fields inside a block of the document template editor, their choices and the field a refused save names are in the administrator's language (#3712). They come from the bundle of the module that owns the block: `<stem>.fields.<field>.label` and `.options.<value>`, where `<stem>` is the block's `labelKey` without `.label`, then the same path under `blocks.fields.`, shared by the module's blocks. A field with no text keeps its declared label.
