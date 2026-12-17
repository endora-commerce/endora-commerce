---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/contracts": patch
---

`catalogCategoryCommandPort` follow-ups from #1997:

- **A malformed `expectedVersion` is refused.** The port still ignores `expectedVersion`, since a
  category has no version, but a value that is not a non-negative integer is now refused with
  `422 VALIDATION_FAILED` (detail path `expectedVersion`) before anything is read or written, as
  `catalogProductCommandPort` refuses it. Drop the option or pass a valid integer.
- **`setInventoryThresholds` takes what the threshold write took before the port.** A key other
  than `high`, `medium` and `low` is ignored, and an integer written as a string (`"5"`) is
  accepted and stored as the integer. A non-integer is still refused with
  `422 VALIDATION_FAILED`.
- **`update` leaves a custom field alone when its value is `undefined`.** A
  `customFieldValues` key whose value is `undefined` counts as absent instead of clearing the
  field; `null` still clears it.
- **Moves in the category tree run one at a time.** `move`, an `update` that sets a parent, the
  admin `PATCH …/categories/:id` and a categories import that sets a parent take one
  transaction-scoped lock on the tree before they read it, so two moves at once — A under B and B
  under A — cannot both pass the cycle check: the second waits, then is refused with
  `409 CATEGORY_MOVE_CYCLE`. The tree has no depth limit.

The `CatalogCategoryCommandPort` documentation in `@endora-commerce/contracts` states the
`expectedVersion` refusal and the two input rules; its types are unchanged.
