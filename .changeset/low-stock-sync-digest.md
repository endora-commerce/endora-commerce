---
"@endora-commerce/mod-inventory": minor
---

A stock synchronisation sends one low-stock e-mail for the whole run instead of one per product (#2897). The new transactional e-mail `low_stock_digest` lists the products the run took to their low-stock threshold or below it, lowest stock first, at most 50 and then how many more. It goes to the same recipient as `low_stock_alert`, which every other stock change still sends. `inventory.adjusted.v1` gains the optional `syncId`, present only on a change a stock synchronisation made.
