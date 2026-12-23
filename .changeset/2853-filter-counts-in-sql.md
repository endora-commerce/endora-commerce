---
'@endora-commerce/mod-catalog': patch
---

`GET /api/v1/catalog/filters` counts its options and ranges in PostgreSQL and no longer loads every matching product into the backend process (issue #2853). The memory a request takes now follows the number of options, not of products. The shape of the answer is unchanged. One value differs: a number, price or date attribute emptied for a channel or language is left out of that attribute's range, where it used to count as `0` and could pull the minimum down to it.
