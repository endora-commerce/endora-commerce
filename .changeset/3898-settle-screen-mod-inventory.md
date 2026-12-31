---
"@endora-commerce/mod-inventory": minor
---

A settlement item the operator confirmed as a free (#3898, reason `operator_confirmed`) can now be applied. `SentStockSettlementPlanItem` gains an optional `confirmedAt`. `settleSentBeforeUpgrade` frees such an item while the rules still list it, on the same rows, and no count or stock run reached the row after the confirmation. Otherwise it leaves the item as `changed_since_preview`. It never takes the item's pieces off on hand.
