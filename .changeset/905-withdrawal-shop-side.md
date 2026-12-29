---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-customers': minor
---

The consumer's withdrawal, from the shop's side (issue #905).

- The admin warns when private customers can order and no product is marked as returnable, because then nobody can withdraw from a contract in the shop: on the empty list of returns and on *Statuses*. New: `GET /api/v1/admin/returns/withdrawal-readiness`.
- The e-mail about an authorised return no longer asks for a parcel when the customer withdrew before the order was completed. New variables of that e-mail: `goodsExpected` and `goodsNotExpected`. A template you saved yourself keeps its text.
- After a customer's data was erased, an account number for the refund is recorded only while money is still owed to them.
- The storefront's footer keeps the link to withdraw from a contract while a private customer has an account, also when private registration is off. `GET /api/v1/storefront/settings/customer-registration` answers `personalAccountExists`.
- New ports: `catalogReturnableReadPort` and `personalOrganizationReadPort`.
