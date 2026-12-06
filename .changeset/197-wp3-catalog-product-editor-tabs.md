---
"@endora-commerce/mod-catalog": minor
---

The product editor draws tabs other modules contribute to `product.editor.tabs`
(`specs/197-universal-record-tabs/`, WP-3). With no contribution the editor's tabs, their order and
their behaviour are unchanged.

- Contributed tabs follow the editor's last tab (SEO), ordered by weight, then module id, each with
  its label, count and `data-module="<module>"`. Their panels receive `productId`, `productType`
  and the editor `scope`, render at every scope, and save their own data immediately: the editor's
  one Save, its unsaved count and its guard do not include them.
- `?tab=<id>` selects a contributed tab on first paint and keeps `?scope=` and the other
  parameters; selecting one replaces the history entry. An id nobody may see now (module off on
  either axis, permission missing, `match` disagreeing) opens Details and leaves the address alone.
- The create form offers no contributed tab.
