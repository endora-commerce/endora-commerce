---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quick-order': minor
---

One-click buying orders in packaging units (issue #3810).

- `POST /api/v1/quick-order/one-click` takes an optional `packagingUnitId`; `quantity` counts units of it then, with the unit's minimum checked, as in `POST /api/v1/cart/items`. Without it nothing changes.
- The guide says which quantity the button on the product page orders, and that a shop selling to consumers should leave one-click buying off.
