---
"@endora-commerce/mod-invoices": patch
---

The invoice template editor's canvas draws the labels a template leaves empty in the language of the document being edited for any enabled language, read by its primary subtag (`de-DE` reads German), as the generated PDF does. Before, a document in a language other than English or Polish showed English (or Polish) labels on the canvas. While that language's wording is loading, when it cannot be read, and for a label it does not translate, the canvas shows English.
