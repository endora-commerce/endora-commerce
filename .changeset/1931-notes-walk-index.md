---
'@endora-commerce/mod-crm': patch
'@endora-commerce/mod-projects': patch
---

Reading the notes of all opportunities or all projects page by page, through `opportunityReadPort.listNotes` or `projectReadPort.listNotes`, no longer scans and sorts every comment for each page (issue #1931). Each module's own migration adds one index to its comments table. What the ports return does not change.
