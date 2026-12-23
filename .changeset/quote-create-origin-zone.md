---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/mod-projects": minor
---

A new admin zone, `quote_request.create.origin`, is mounted at the top of the quote request create screen while the screen was opened from another record. It hands a contribution `{ originType, originId }`. The Projects module contributes a line naming the project the quote request is created from, by its number and title, and saying it is linked when its branch is one of the project's organizations.
