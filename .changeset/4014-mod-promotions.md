---
'@endora-commerce/mod-promotions': minor
---

**Breaking.** `POST /api/v1/admin/promotions` only creates. With a code another promotion has, it answers `409 PROMOTION_CODE_TAKEN` and changes nothing; it used to edit that promotion, as the documentation said. An integration that relied on this edits with `PUT /api/v1/admin/promotions/:id`. `PUT` refuses a taken code the same way, and `PromotionService.upsert` is now `create`. A `POST` with a taken code no longer runs the `promotion.update` hooks.

In `PUT /api/v1/admin/promotions/:id`, `minCartSubtotal: null` now clears the minimum cart value; it used to be ignored. An integration that sends `null` for a field it does not mean to change leaves the field out.

*New promotion* in the panel no longer overwrites a promotion with the same code: the refusal is shown at the code field.
