---
"@endora-commerce/mod-catalog": patch
---

Listing pages of a large category no longer evaluate the availability of the whole catalogue. The availability condition read `products` a second time, which the database planner misestimated, so every page cost about 2 s on a catalogue of 300 000 products; a page now stops once it is full and takes a few milliseconds. The buyer quick search gains the same way. The filter counts beside a listing (`GET /api/v1/catalog/filters`) read the same products in about half the time or less. Which products a buyer sees is unchanged, and there is no migration.
