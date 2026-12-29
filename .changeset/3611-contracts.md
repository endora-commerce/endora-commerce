---
"@endora-commerce/contracts": minor
---

`cartApprovalLimitSchema`, `setCartApprovalLimitRequestSchema` and `cartApprovalLimitViewSchema`: an organization's limit up to which its members' carts need no approval. `GET /api/v1/cart` answers it as `approvalLimit` to a buyer whose role needs approval, and `null` otherwise (#3611).
