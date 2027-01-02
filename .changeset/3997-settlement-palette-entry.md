---
"@endora-commerce/mod-inventory": patch
"@endora-commerce/mod-orders": patch
---

The command palette's entry for the stock settlement screen (`stock-settlement`) is now declared by `inventory` instead of `orders`, so it disappears while Inventory is off, like the Inventory tab and the low-stock entry (#3997). The screen itself is unchanged and still opens at `/orders/stock-settlement`. The entry keeps `audience: 'all-customers'` (#3964), so an administrator who sees only some customers still does not find it under ⌘K / Ctrl+K.
