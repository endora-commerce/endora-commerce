---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quote-requests': minor
---

New platform-wide setting `quote_requests.visibility` (`everyone` by default, or `own`) and permission `rfqs:see_all`. With `own`, an administrator without the permission sees only the quote requests they created, are assigned to, or whose organization they are assigned to; any other answers as one that does not exist, on every admin route and through `quoteRequestReadPort` and `quoteRequestCommandPort`. Nothing changes until the setting is changed. `@endora-commerce/contracts` exports `QUOTE_REQUEST_VISIBILITY_SETTING_CODE`, `quoteRequestVisibilitySettingSchema` and `QuoteRequestVisibilitySetting`. A module that stores a figure derived from a quote request must read it in a system scope.

While the setting is `own`, a quote request that an administrator without `rfqs:see_all` raises by cloning an order or by a quick order records them as its creator (`createdByAdminUserId`), so they can open it.
