---
'@endora-commerce/mod-orders': minor
---

The note a customer typed at checkout leaves a completed order when their account is anonymized, and is kept apart for the shop's period. It is read on the order's screen with the new permission `order_customer_notes:read`, after giving a reason, and each reading is recorded in the audit log. A partner's reference sent through the external API stays on the order. The new column `orders.customer_note_source` says whose text a note is; a migration fills it for existing orders.
