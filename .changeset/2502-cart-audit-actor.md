---
"@endora-commerce/mod-carts": patch
---

The platform audit-log entry of a cart action (`cart.<action>`) takes its actor from the request's
tenant context, as an entry written by a Command does. A buyer acting on their own cart, an
organization administrator approving or rejecting one, is the entry's `actorCustomerAccountId`; an
operator acting as a buyer is recorded as the operator (`actorAdminUserId`) plus the buyer
(`impersonatedCustomerAccountId`); a platform administrator is `actorAdminUserId`; system steps and
the abandonment sweep name no actor. Where the request names no buyer yet, as when an anonymous cart
is merged at sign-in, a buyer's action still lands on `actorCustomerAccountId`. Until now a buyer's
own action landed on `impersonatedCustomerAccountId` and an operator acting as a buyer was not
recorded. Entries recorded before this release are left as they are.
