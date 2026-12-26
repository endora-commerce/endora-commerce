---
'@endora-commerce/admin-kit': minor
---

`ResponsiveTable` can sort by its column headers: name a `sortKey` on a column and pass `sort` and `onSortChange` to the table (new type `TableSort`). It is off unless a list passes `onSortChange`, so existing tables stay as they are.
