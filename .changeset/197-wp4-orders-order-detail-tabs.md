---
"@endora-commerce/mod-orders": minor
---

The order detail draws tabs other modules contribute to `order.detail.tabs`, and its tabs gain an
address (`specs/197-universal-record-tabs/`, WP-4). With no contribution the screen's tabs, their
order and their behaviour are unchanged, and an address without `?tab=` opens Overview, as before.

- Contributed tabs follow Comments, the screen's last tab, ordered by weight, then module id, each
  with its label, count and `data-module="<module>"`. Their panels receive `orderId` and write
  their own data immediately, through their own module's routes; no order route, Command or write
  changes.
- `?tab=<id>` selects a tab — Payment, Delivery, Comments or a contributed one — on first paint;
  selecting a tab replaces the history entry and keeps the other query parameters (`returnTo`) and
  the navigation state. Overview is the bare address. An id nobody may see now (Payment while
  nothing fills it, a contributed module off on either axis, a permission missing) opens Overview
  and leaves the address alone.
- `order.detail.payment`, the body of the Payment tab, is unchanged.
- The create form offers no contributed tab.
