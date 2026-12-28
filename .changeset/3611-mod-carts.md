---
"@endora-commerce/mod-carts": minor
---

An organization can set an amount up to which its members' carts need no approval. The net value of the goods after discounts is compared, on every read of the cart and again when the order is placed. A cart within the limit keeps `approvalStatus: "not_required"`, answers `primaryCta: "checkout"` and cannot be sent for approval. Its history gets `approval_auto_granted` when it is ordered. With no limit set, nothing changes.

Members who hold `carts.approve` set the limit through `GET` and `PUT /api/v1/organization/cart-approval-limit`. Operators who hold the new permission `carts:approval_limit:write` set it on the **Commerce** tab of the organization, or through `/api/v1/admin/organizations/:id/cart-approval-limit`.

`CartPlacementApplyPort` gains `judgeApproval`, which also answers an approval the limit gave. `awaitsApproval` is deprecated since 0.118.0: call `judgeApproval` instead and pass its `automatic` to `closeForOrder` (#3611).
