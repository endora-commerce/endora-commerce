# Feature Specification: Automatic approval of a cart up to an amount

**Feature Branch**: `feat/automatic-cart-approval`
**Created**: 2026-12-28
**Status**: Accepted (issue #3611)
**Input**: An organization that approves its members' carts does not want a person to approve
every small one. It sets one amount; a cart worth no more than that is ordered without asking.

## Context

- Whether a member's cart needs approval is their role's `carts.order_without_approval`
  (`specs/170-organization-roles/`, OR-3). `basketAwaitsApproval`
  (`packages/modules/carts/src/backend/services/cart-approval-policy.ts`) is the one statement of
  the rule: the cart read, the submission and order placement ask it.
- An approval covers the cart as it was approved. What the buyer changes withdraws it; what the
  system changes (a price, a coupon) sends the cart back to its approver (issue #3633).

## Requirements

**The limit**

- **FR-001** An organization has at most one approval limit: an amount greater than zero, with at
  most two decimal places, and its currency. With none, nothing changes for its carts.
- **FR-002** A member whose role holds both `carts.approve` and `carts.order_without_approval` sets,
  changes and removes it in the store, on the page of the organization's carts. A member who holds
  only `carts.approve` reads it there: nobody approves their own cart, so nobody whose carts need
  approval may free them with the limit either. An operator holding `carts:approval_limit:write` does the
  same on the organization's screen in the admin panel, which the command palette reaches.
- **FR-003** The last change wins. Each change is one Command (`cart.approval_limit_set`) and one
  audit entry that names the changed fields and never the amount.
- **FR-004** When two organizations are merged, the surviving one keeps its own limit. If it had
  none, it has none.

**The rule**

- **FR-010** The limit is compared with the net value of the goods after every discount. Delivery
  and payment surcharges are left out. A cart worth exactly the limit is within it.
- **FR-011** A cart with a line in another currency, or with a line that has no price, needs
  approval. Nothing is converted.
- **FR-012** A cart within the limit needs no approval: its approval state stays `not_required`, no
  message is sent, and sending it for approval is refused with `CART_APPROVAL_NOT_REQUIRED`.
- **FR-013** The rule is judged at every read of the cart and again at placement, inside the
  order's transaction, at the prices the lines may be ordered at then. A cart that comes to more
  than the limit, through a line, a price or a lost coupon, needs approval from then on. An order
  placed from it is refused with `ORDER_CART_APPROVAL_REQUIRED`.
- **FR-014** A cart that already waits for approval keeps waiting when the limit is raised. The
  buyer takes it back by changing it.
- **FR-015** What the system changes in an approved cart does not send it back to its approver when
  the limit covers the cart as it is now. The cart then needs no approval (`not_required`) and is
  judged by FR-013 like any other.
- **FR-016** A limit that is lowered or removed does not affect placed orders.
- **FR-017** When a cart is ordered only thanks to the limit, its history gets
  `approval_auto_granted` with the limit, the amount and the currency.
- **FR-018** The cart page tells a buyer whose role needs approval up to what amount none is needed.

**Unchanged**

- **FR-020** `carts.order_without_approval`, the credit limits, operators' orders, the
  order API and one-click orders.

## Not solved

A buyer can split one purchase into several carts, each within the limit. The documentation says
so; the page of the organization's carts lists them all.

## Design

`carts` owns the table `cart_approval_limits` (`@OrgScoped`, one row per organization).
`CartApprovalLimitService.approvalWithin` values a cart through the chain placement prices by
(`currentCartLinePrices`), the promotions of the cart read and the one VAT method.
A change the system makes to an approved cart is valued before its transaction opens
(`valuationOf`); a cart whose contents differ once it is locked is valued again. A cart that
cannot be valued keeps its approval state.
`CartPlacementApplyPort.judgeApproval` replaces `awaitsApproval`, which stays and is deprecated: it
also answers the automatic approval, which `closeForOrder` writes to the cart's history.

| Route | Gate |
| --- | --- |
| `GET /api/v1/organization/cart-approval-limit` | `carts.approve` |
| `PUT /api/v1/organization/cart-approval-limit` | `carts.approve` and `carts.order_without_approval` |
| `GET`, `PUT /api/v1/admin/organizations/:id/cart-approval-limit` | `carts:approval_limit:write` |

`GET /api/v1/cart` gains `approvalLimit`.
