---
"@endora-commerce/mod-customer-accounts": patch
---

The audit entry of a buyer's own `customer_account.create` or `customer_account.register_standalone`
now names the module that claimed it (issue #2250). When `customerAccountCommandPort.create` or
`createStandalone` accepts a `buyerSelfService` call grant, the Command's after-state carries
`buyerSelfServiceCaller: '<moduleId>'`, the module id of the verified grant — `customers` for the
storefront registration, `organizations` for the invitation acceptance. A call without the option,
and a creation run as another Command's child, record no such key. No signature changes.
