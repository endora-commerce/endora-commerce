---
'@endora-commerce/mod-url-redirects': patch
---

`GET /api/v1/admin/url-redirects/rules` bounds the work of one request where a filter is applied after the rows are read.

- **`health`** (any value but `disabled`): one request reads at most 5 000 of the rules the other filters leave, in the requested order, and reads the last compile once for the filter and the answer alike, so every row answers the health it was filtered by. A page may hold fewer rows than `limit`, or none, while `nextCursor` is not `null`; follow it to go on.
- **`origin=product`** and **`origin=blog`**: one request asks the owners for at most 10 pages of 200 former keys, so a selective `q` or `targetEntityId` no longer reads every page at once. Here too a page may be short or empty with a `nextCursor`.
