---
'@endora-commerce/mod-returns': patch
---

Issue #2701 — `returns` declares an `uninstallHook`. On a hard uninstall (`module:uninstall returns --hard`), before the module's migrations drop `return_case_attachments`, it logs a warning for each storage backend that still holds attachment files: the backend, the key prefix `returns/`, the number of files, how many of them are unclaimed uploads, and up to three example keys. It deletes no file and no row; the files are left in object storage and the operator removes them by hand after the uninstall, as the module page's *Uninstalling* section and the 0.116.0 upgrade note describe. A soft uninstall returns at once and logs nothing. A database without the table logs nothing either, so the hook never refuses an uninstall.
