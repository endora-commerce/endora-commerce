---
"@endora-commerce/mod-custom-fields": minor
"@endora-commerce/contracts": patch
---

**A new order field cannot be keyed `extensions`** (`specs/193-admin-form-extensions/` D-300.56, T137 (a), issue #2201). The key a *Customer* field has been refused since 0.113.0 is now reserved on *Order* fields too, so that it stays free for the fields modules will add to orders beside the flat order custom-field body.

- Creating an **Order** definition keyed `extensions` through `POST /api/v1/admin/custom-fields/definitions` is refused with `422 CUSTOM_FIELD_KEY_RESERVED` (`details.key`, `details.entityType`), before anything is read or written, as a customer one is. The definition form says so before it sends anything. The error code is unchanged; its sentence (`errors.CUSTOM_FIELD_KEY_RESERVED`) and the form's (`customFields.validation.keyReserved`) now name customer and order fields, in `en` and `pl`.
- Only the create: other record types, the `apply*` seam (`applyCreateDefinition`, `applyRenameDefinitionKey`), the shared key grammar and `PATCH /api/v1/admin/orders/:id/custom-fields` are unchanged. A stored order field keyed `extensions` is not refused or migrated, and keeps working.
- `@endora-commerce/contracts`: the doc comments of `ENTITY_EXTENSIONS_INPUT_KEY` and `ERROR_CODES.CUSTOM_FIELD_KEY_RESERVED` name order fields too. No value or type changed.

**Breaking change** for a deployment that creates an order field keyed `extensions`: the create is now refused. Choose another key. See _Upgrading to 0.114.0 → Admin form extensions, continued → For operators_.
