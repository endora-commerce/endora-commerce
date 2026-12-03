---
"@endora-commerce/mod-catalog": patch
---

A products-import dry run now holds field rules (`specs/193-admin-form-extensions/` D-300.95, issue
#2156). `catalogBulkImportPort.importProducts` with `dryRun` asks `CommandBus.checkFieldRules` for
the hook data the row's `product.scoped_values.import` Command would hand the check. A row a rule
refuses gets the same row error as on the real import, `code` and `details` included, and no field
errors. The dry run and the run build that hook data with one plan, which drops cells that write
what their scope already holds. An unchanged re-import of a value stored before the rule existed is
therefore not refused. The dry run still does not run other modules' `beforeCommit` hooks, does not
ask `admit` middleware, and does not check whether a URL key is free.
