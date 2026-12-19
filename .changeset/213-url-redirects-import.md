---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

URL redirects can be imported and exported as a file, and an applied import can be undone.

- `@endora-commerce/mod-url-redirects` publishes `urlRedirectRuleReadPort` (`exportRows(filter, cursor, limit)`: one page of the rules, then the former product and blog addresses as read-only rows, leaving out and counting the rules whose target the calling administrator may not see) and `urlRedirectRuleCommandPort` (`importRules(rows, { dryRun, flattenChains, fileName })`). Every row is validated as a save is, loops and chains are checked over the whole file and the stored rules, and a refused row is reported with its code and sentence while the other rows are applied. An apply is one `url_redirect.import` audit entry; a dry run writes nothing.
- `GET /api/v1/admin/url-redirects/imports` lists the applied imports, newest first, and `POST /api/v1/admin/url-redirects/imports/:id/revert` undoes one as one `url_redirect.import.revert` Command: created rules are deleted and changed or deleted ones put back, except rules changed since, which are answered as `conflicts`. A second undo answers `409 URL_REDIRECT_IMPORT_NOT_REVERTIBLE`.
- The admin gains an Imports tab beside Rules and Status per channel, with the undo.
- `@endora-commerce/contracts` adds the port interfaces `UrlRedirectRuleReadPort` and `UrlRedirectRuleCommandPort`, `UrlRedirectImportRulesOptions`, `urlRedirectImportQuerySchema`, `urlRedirectImportSummarySchema` and its list response, `urlRedirectImportRevertResultSchema`, `URL_REDIRECT_CSV_COLUMNS`, `URL_REDIRECT_IMPORT_ROWS_MAX` (100 000), `URL_REDIRECT_IMPORT_REPORT_ROWS_MAX` (5 000), an optional `message` on `UrlRedirectImportReportRow`, the error code `URL_REDIRECT_IMPORT_NOT_REVERTIBLE`, and `answeringRuleIds(map, request)`, which names every rule of a compiled map that alone would answer a request.
