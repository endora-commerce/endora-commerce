---
"@endora-commerce/mod-projects": minor
"@endora-commerce/mod-customers": minor
---

An order status is named by the one ladder every admin screen uses, `orderStatusName` from `@endora-commerce/contracts` (#3976): the admin's language, a regional variant, the default name, English, any name, the code. `projects` dropped its own copy; the customer detail's order history now falls back to English before any other language.
