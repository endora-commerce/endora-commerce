---
"@endora-commerce/mod-carts": minor
---

**Breaking.** `CartPlacementApplyPort` gains the required method `judgeApproval(input, em)`. It answers `awaits`, whether the cart may not be ordered yet, and `automatic`, the approval the limit gave, or `null`. An implementation or a test double of the port outside this repository no longer compiles until it has the method. One that knows no limit answers `{ awaits, automatic: null }` with what its `awaitsApproval` answers. `awaitsApproval` is deprecated since 0.118.0: a caller calls `judgeApproval` instead and passes its `automatic` to `closeForOrder`.

An organization can set an amount up to which its members' carts need no approval. The net value of the goods after discounts is compared, on every read of the cart and again when the order is placed. A cart within the limit keeps `approvalStatus: "not_required"`, answers `primaryCta: "checkout"` and cannot be sent for approval. Its history gets `approval_auto_granted` when it is ordered. With no limit set, nothing changes.

Members who hold both `carts.approve` and `carts.order_without_approval` set the limit through `PUT /api/v1/organization/cart-approval-limit`. Members who hold `carts.approve` read it through `GET`. Operators who hold the new permission `carts:approval_limit:write` set it on the **Commerce** tab of the organization, or through `/api/v1/admin/organizations/:id/cart-approval-limit`.

`GET /api/v1/cart` answers the limit as `approvalLimit` to a buyer whose role needs approval (#3611).
