---
"@endora-commerce/mod-organizations": minor
---

The organization detail draws tabs other modules contribute to `organization.detail.tabs`
(`specs/197-universal-record-tabs/`, WP-5). With no contribution the screen's tabs, their order
and their behaviour are unchanged.

- Contributed tabs follow the screen's last tab (Sales, or Tax when Sales is not offered), ordered
  by weight, then module id, each with its label, count and `data-module="<module>"`. Their panels
  receive `organizationId` and save their own data immediately: the page's one Save, its unsaved
  count, its tab markers and its leave guard do not include them.
- `?tab=<id>` selects a contributed tab on first paint; selecting one replaces the history entry and
  keeps the other query parameters and the navigation state,
  and Overview stays the bare address. An id nobody may see now (module off on either axis,
  permission missing) opens Overview and leaves the address alone.
- The create form offers no contributed tab.
