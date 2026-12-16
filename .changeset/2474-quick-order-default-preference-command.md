---
"@endora-commerce/mod-quick-order": patch
---

A write of the quick-order default preferences runs as the `quick_order.default_preference.update` Command: `PUT /api/v1/quick-order/preferences`, `PUT /api/v1/admin/quick-order/preferences`, and `defaultPreferencePort.upsert`, through which `PUT /api/v1/me/customer/defaults` writes a buyer's default methods. The write and its one audit-log entry commit together, and the entry's actor is the one the Command Bus resolves from the request: the operator on the admin surface; the buyer, in `actorCustomerAccountId`, for a buyer's own change, which until now was recorded in `impersonatedCustomerAccountId` with no acting admin; and both the operator and the buyer when an operator acts while impersonating. The action name, the object and the recorded state are unchanged. The third argument of `defaultPreferencePort.upsert` is no longer read: the actor and the request details come from the request.
