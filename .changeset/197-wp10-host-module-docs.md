---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-tasks": patch
---

Each module's documentation page now says that other modules may add tabs to its record screen,
names the record-tab zone (`product.editor.tabs`, `order.detail.tabs`, `organization.detail.tabs`,
`customer.detail.tabs`, `quote_request.detail.tabs`, `project.detail.tabs`, `task.detail.tabs`),
what the zone hands a contribution and where contributed tabs go, and points to the *Admin record
tabs* guide (`specs/197-universal-record-tabs/`, WP-10). The Projects page no longer says a project
takes no contributed tab. Documentation only; no code changes.
