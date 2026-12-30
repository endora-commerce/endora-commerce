---
"@endora-commerce/contracts": minor
---

A cart line says when an order would be refused for its stock (#3842). `unavailableReason` gains `insufficient_stock` beside `out_of_stock`, and a line may carry `orderableQuantity`, only where the shop shows exact stock numbers. A new port, `InventoryOrderabilityPort` (`inventoryOrderabilityPort`), answers which basket lines an order would be refused for. A saved list's skip and a seeded basket's left-out line gain the reason `out_of_stock`. A client that lists the reasons exhaustively has to add these values.
