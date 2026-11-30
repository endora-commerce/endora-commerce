---
"@endora-commerce/mod-custom-fields": patch
---

Documentation: the module page (English and Polish) now says that the reserved customer key
`extensions` is refused only by `POST /api/v1/admin/custom-fields/definitions`
(`CUSTOM_FIELD_KEY_RESERVED`). A module writing definitions through the
`customFieldDefinitionService` apply seam is not refused it: `applyCreateDefinition` creates a
customer field keyed `extensions`, and `applyRenameDefinitionKey` renames a customer field to it,
so such a module keeps clear of the key itself. No code changed.
