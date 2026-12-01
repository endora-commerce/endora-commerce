---
'@endora-commerce/mod-customers': patch
---

**The customer page no longer offers a save of module fields that the server will refuse** (`specs/193-admin-form-extensions/` T138, D-300.56).

- While a stored *Customer* custom field is keyed `extensions`, `PATCH /api/v1/admin/customers/:id/custom-fields` refuses every module field value with `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`. The page now shows the fields that modules add under *Additional details* as read-only, with a notice that explains why. The notice links to the upgrade note *A customer field keyed `extensions`* in the operator's language (English or Polish). The custom fields stay editable.
- The page reads the customer's custom-field definitions once and passes them to the custom-field panel, so it sends no extra request. If that read fails, the panel reads the definitions again and reports a failure as before. The fields are then not locked, and a refusal is still shown at each changed field after a save.
