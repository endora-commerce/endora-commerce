---
"@endora-commerce/page-builder-admin": minor
---

The e-mail builder shows the labels of the fields inside its blocks in the administrator's language: *Level*, *Align*, *Column gap (px)* and the others were English everywhere (#3198). They are the `core` texts `pageBuilder.emailFields.*`. A module's own e-mail block can translate its fields in its own bundle, under the stem of its `labelKey`, as a page block can.

`EmailEditorPane` takes `templateOptions`, the templates that *Insert template* offers; without it the block is not offered. The column-layout menu of a row, `RowLayoutFlyout`, is drawn at the size of the editor's own text at every zoom of the preview.
