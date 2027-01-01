---
"@endora-commerce/contracts": minor
---

`updatePromotionRequestSchema`: the body of `PUT /api/v1/admin/promotions/:id`. A body with neither `action` nor `kind` is accepted now and keeps the stored discount; it was refused with `400`. Creating a promotion still needs one of the two.
