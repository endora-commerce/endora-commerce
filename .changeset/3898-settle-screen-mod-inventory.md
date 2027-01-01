---
"@endora-commerce/mod-inventory": minor
---

A settlement item the operator confirmed as a free (#3898, reason `operator_confirmed`) can now be applied. `SentStockSettlementPlanItem` gains an optional `confirmedAt` and an optional `listedReason`, the reason the item was listed for. `settleSentBeforeUpgrade` frees such an item while the rules still list it, on the same rows, and no count or stock run reached the row after the confirmation. An item listed as `on_hand_short` is found as a consume under the lock, because that rule weighs the whole settlement, and this counts as still listed. Otherwise it leaves the item as `changed_since_preview`. It never takes the item's pieces off on hand.

The inventory guide now has a section on settling the orders sent before the upgrade. It covers the screen, the outcomes, confirming listed lines, applying, and entering returned goods by hand afterwards.
