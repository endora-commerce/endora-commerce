---
'@endora-commerce/contracts': minor
---

A second buyer input surface (issue #2067) for custom fields, `organization.account`: the buyer's company page, where an Organization's values are edited after registration. `customFieldInputSurfaceSchema` now names `organization.register` and `organization.account`.

`CustomFieldValuePort` gains two methods:

- `validateAndMergeForCustomerInput(entityType, currentBag, patch, surface, language?)` — a buyer's edit of an existing record. It refuses a patch key not open on `surface` with `not_open_for_input`, judges `required` only for the keys the patch names (an empty value clears an optional field and is `missing_required` for a required one), applies the buyer limits of `validateForCustomerInput`, and keeps every stored key the patch does not name.
- `describeForCustomer(entityType, bag, surface, language)` — a record's `customer`-audience fields as the buyer reads them, `page_builder` excluded: labels and options in `language`, the stored value (`null` when none) and whether the field is open on `surface`, as `CustomFieldCustomerDescription`.

New entity-agnostic schemas for the buyer's read and edit: `customerCustomFieldSchema`, `customerCustomFieldsResponseSchema` and `customerCustomFieldValuesRequestSchema` (`{ values }`, strict). A `buyer-input` `CustomFieldWriteDeclaration` may now be `PATCH` as well as `POST`.

Code that implements `CustomFieldValuePort` by hand, a test double included, has to add the two methods.
