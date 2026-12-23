---
'@endora-commerce/mod-orders': minor
---

`orders` adds an index on `order_items (product_id, order_id)`, `order_items_product_id_order_id_index`, which serves the read of one product's orders behind the *Verified purchase* marker of product reviews. The migration builds it without `concurrently`, so writes to `order_items` wait until the upgrade's migrations finish; on a large table, create it beforehand under that name with `create index concurrently`, and the migration then does nothing.
