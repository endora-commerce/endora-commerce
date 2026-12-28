---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-promotions': minor
---

A module can take part in the removal of a promotion and in switching coupons on or off (issue #1886). `PROMOTION_HOOKABLE_ACTIONS` gains two refs, both with the `beforeCommit` and `afterCommit` phases, and the `promotions` manifest declares them:

- `delete` (`promotion.delete`), with the hook data `PromotionDeleteHookData`: `promotionId`, `kind`, `actionType` and `couponCount`. A hook can refuse the removal, for example while an external system still refers to the promotion. It runs after the removal on the same transaction, so the promotion and its coupons can no longer be read there. Removing a promotion that does not exist runs no hook.
- `setCouponsActive` (`coupon.set_active_bulk`), with the hook data `CouponSetActiveBulkHookData`: `promotionId`, `isActive`, `count` and `couponIds`. It is one call for the whole selection. The stored `afterCommit` data (`CouponSetActiveBulkOutbox`) leaves the coupon ids out.

Removing a promotion locks its row now. Of two removals at the same moment one is recorded and reported to hooks, and the other answers `204` and does nothing; before, both were recorded. Apart from that, the audit entries of both writes stay as they were. The named-rule writes are still not hookable.
