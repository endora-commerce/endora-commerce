---
"@endora-commerce/mod-carts": patch
---

A cart in approval that changes because of a coupon, a payer, a reorder, an accepted quote or a refreshed price goes back to its approver or its buyer through the Command `cart.approval_resubmission_required`, as a changed line already does. The change and the move are saved together or not at all. The audit entry and the cart's history read as before (#2474).
