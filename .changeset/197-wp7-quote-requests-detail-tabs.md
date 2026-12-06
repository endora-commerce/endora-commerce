---
"@endora-commerce/mod-quote-requests": minor
---

The quote request detail draws tabs other modules contribute to `quote_request.detail.tabs`, and
its open tab is now part of the address (`specs/197-universal-record-tabs/`, WP-7). With no
contribution the screen's tabs, their order and their behaviour are unchanged.

- Contributed tabs sit between Modify and History, which stays last (after Overview on a closed
  request, which has no Modify), ordered by weight, then module id, each with its label, count and
  `data-module="<module>"`. Their panels receive `quoteRequestId` and save their own data
  immediately: the Modify draft and its unsaved-changes guard do not include them, and the draft
  is kept, hidden, while a contributed tab is open.
- New: `?tab=<id>` selects a tab on first paint — `overview`, `modify`, `history` or a contributed
  tab's id — so a link can open the request on a given tab. Selecting a tab replaces the history
  entry and keeps `returnTo` and the other parameters. An address without `?tab=` opens Overview,
  as before. An id nobody may see now (module off on either axis, permission missing, Modify on a
  closed request) opens Overview and leaves the address alone.
