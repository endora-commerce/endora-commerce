---
"@endora-commerce/mod-document-templates": patch
"@endora-commerce/mod-invoices": patch
---

The Line items table's own texts (the *No.* column's label, the *Other items* heading and the
item count of a grouped table) are read from the `document_templates` bundle in the document's
language, so any language enabled on the Languages screen and the wording set on the Translations
screen reach the PDF and the editor's canvas. English and Polish stay the fallback. The module now
declares `_i18n` as a dependency; `_i18n` cannot be switched off, so no operator choice changes.
`DocumentTypeRegistry` takes an optional translator as its third constructor argument and
`DocumentRendererDeps` an optional `translator`. The invoice template canvas reads its tree's
language through `useTranslationIn`, with no change in what it draws.
