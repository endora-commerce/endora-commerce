---
'@endora-commerce/mod-product-feeds': patch
---

The unused column `product_feeds.next_run_at` is dropped (issue #3489). Since 0.118.0 the next run of a feed is computed from its schedule when the feed is read, and nothing read or wrote the column. **0.117.0 and earlier cannot run on a database migrated by this release**: their product feed entity reads the column, so every read of a feed fails. Take the database backup before this release's migrations, since it is the only way back to them. 0.118.0 can. `nextRunAt` in the API stays as it is.
