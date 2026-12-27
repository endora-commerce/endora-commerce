---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-i18n': patch
'@endora-commerce/mod-organizations': patch
---

Issue #3375: the cart in use belongs to the buyer's current organization. After a join request, an assignment or a detachment, the next cart read closes the cart of the organization the buyer left (`abandoned`, no notification) and opens one for the current organization with the same products, checked and priced again. A cart made from a quote is not carried over. A cart that is already in the wrong organization corrects itself on the next read.

- `GET /api/v1/cart` answers `previousOrganization`, `null` in every other case.
- An order placed from the old cart is refused with `409 VERSION_CONFLICT`, `details.code` `cart_organization_changed`.
- The cart history has two new actions, `closed_organization_changed` and `lines_carried_over`.

Issue #3378: the cart opened after a rejection and the restored lines are written together, so no read answers it empty first. The audit log has one `cart.lines_restored_from_rejection` entry for them instead of one more per line; the cart's own history still lists every line.
