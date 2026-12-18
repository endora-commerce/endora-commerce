---
"@endora-commerce/mod-document-templates": patch
---

The Line items table's own texts (the *No.* column's label, the *Other items* heading and the item
count) are read at the document's sales channel, so a channel's wording on the Translations screen
applies whoever produces the PDF. A table that does not print the document's groups no longer reads
the heading and the count. Until the edited layout's language has loaded, the editor's canvas draws
the built-in English or Polish wording of that language, which is what the PDF prints when its
texts cannot be read. `DocumentTypeRegistry.catalogue` takes an optional sales channel, and the
translator's methods an optional `options`.
