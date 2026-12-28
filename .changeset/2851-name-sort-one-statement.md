---
"@endora-commerce/mod-catalog": patch
---

Sorting a very large category by name is several times faster (#2851). The effective names are now read by one join instead of by subqueries for every product. The order and the page cursors stay as they were, so a page loaded before the upgrade goes on in the same order. No migration. A name sort combined with a price range is as slow as before.
