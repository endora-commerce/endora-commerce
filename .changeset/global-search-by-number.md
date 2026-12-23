---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-admin-search": patch
"@endora-commerce/admin-shell": patch
---

Global search finds a record by its number written as the lists show it: `#120` searches only the numbers of orders, quote requests, sales opportunities, projects and tasks, and works below the minimum search length (`#1`). The contracts export `ADMIN_SEARCH_NUMBER_FIELD`, `adminSearchNumberOf` and `isAdminSearchTextLongEnough`.
