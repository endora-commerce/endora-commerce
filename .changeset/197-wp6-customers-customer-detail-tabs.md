---
"@endora-commerce/mod-customers": minor
---

The customer detail draws tabs other modules contribute to `customer.detail.tabs`
(`specs/197-universal-record-tabs/`, WP-6). With no contribution the screen's tabs, their order and
their behaviour are unchanged.

- Contributed tabs sit between Profile and Activity, which stays last, ordered by weight, then
  module id, each with its label, count and `data-module="<module>"`. Their panels receive
  `customerId` and save their own data immediately: the page's one Save, its unsaved count and its
  guard do not include them.
- Profile stays mounted, hidden, while a contributed tab is open, as it does for Activity, so an
  unsaved draft on Profile survives the switch.
- `?tab=<id>` selects a contributed tab on first paint; selecting one replaces the history entry and
  keeps the other query parameters and the navigation state, and Profile stays the bare address. An id nobody may see now
  (module off on either axis, permission missing) opens Profile and leaves the address alone.
