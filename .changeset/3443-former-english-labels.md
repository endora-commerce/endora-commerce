---
'@endora-commerce/mod-document-templates': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/page-builder-core': minor
---

The document template editor says how many English labels and footers an earlier version filled into the blocks of an invoice template, and clears them with one button (issue #3443). Only a text equal to the former default of its own field is cleared, the change is one step to undo, and nothing is stored until the template is saved. A module declares such texts with the new optional `formerEnglishDefaults` of `DocumentBlockEditorConfig`.
