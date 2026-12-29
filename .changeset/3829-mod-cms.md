---
"@endora-commerce/mod-cms": patch
---

Unticking a language of a CMS page, block or template no longer moves its unsaved changes to another language (#3829). They are not saved, and are there again if the language is ticked back before the editor is left. Changes made while a save runs are kept. Nothing can be edited or saved before the record has been read, and a failed read offers **Retry**.
