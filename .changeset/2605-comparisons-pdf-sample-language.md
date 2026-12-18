---
"@endora-commerce/mod-comparisons": patch
---

The fixed-layout comparison PDF, printed while Document templates is switched off, names each attribute row in the PDF's language: the channel language the request's `Accept-Language` asks for, then its primary language, then English, then any label the row has. Before, the label was English first whatever the language. The document editor's sample comparison now names its products and rows from this module's bundle (`documentSample.*`) in the language being edited, any enabled language, so an override from the Translations screen applies; a language that is not enabled keeps the built-in English sample and gets no label filed under its tag. The module now declares `_i18n` (non-deactivatable) as a dependency for that.
