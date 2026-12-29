---
"@endora-commerce/contracts": minor
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-dictionaries": minor
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-assets-library": patch
---

Five admin screens (#3838). `Combobox`, and with it every country field, takes text that names one option when the field is left ("PL"), and the only option left by the text on Tab; a list filtered by the server is unchanged. The refusal to issue an invoice names the one seller field that is missing (`details.fields`, and `details.code` when it is one). `/dictionary` asks for the translated languages of a whole list at once: `GET /api/v1/admin/dictionary/translations/:entryType`. The asset library puts an asset's details above the list on a narrow screen and moves the reader there. The new-product form no longer says that the SKU cannot be changed later.
