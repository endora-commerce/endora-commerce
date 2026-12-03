---
"@endora-commerce/mod-catalog": patch
---

A products-import row that a field rule refuses now reports which field
(`specs/193-admin-form-extensions/` D-300.93, SC-002). `catalogBulkImportPort.importProducts` sets
the row error's `code` to `FIELD_RULE_VIOLATION` and its `details` to the rule's entries (path, code,
params), each with the CSV `column` of the row's one cell that maps to the path. Its `reason` is
unchanged. The refusal is not listed in `fieldErrors`: the rule discards the whole row, so nothing of
it is written.
