---
"@endora-commerce/mod-orders": minor
"@endora-commerce/contracts": patch
"@endora-commerce/mod-product-visibility-rules": patch
---

**Breaking.** `orderCommandPort.place`, and the deprecated `orderPlacementPort.placeOrder` that runs it, refuse an administrator who is not impersonating a customer with `403 FORBIDDEN`. A job that acts for an administrator (`withSystemScopeActingFor`) is refused as well, and naming the administrator in `impersonatorAdminUserId` does not lift the refusal. The method places whatever the basket holds and never checked the lines against the administrator's product visibility. Code of your own that places this way moves to `POST /api/v1/admin/orders`, which checks each line, or runs in an impersonation session of the customer. Buyers, API keys and workers under `withSystemScope` place as before (#2389).

`CartWritePort` now states what its caller owes: a module that writes basket lines for an administrator checks them first with `adminProductVisibilityPort.assertLinesInCategory`. The port itself refuses nobody, as before.
