---
"@endora-commerce/contracts": minor
---

`BulkImportRowError` gains an optional `details` (`specs/193-admin-form-extensions/` D-300.93): when
a field rule refused an import row, the rule's `422 FIELD_RULE_VIOLATION` entries, each a `path`, a
`code` and optional `params`, plus the CSV `column` where a cell of the row maps to the path. The
entry type is exported as `BulkImportRowErrorDetail`. A report without a rule refusal is unchanged,
and code that reads `index`, `reason` and `code` needs no change.
