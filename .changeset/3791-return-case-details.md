---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-returns": minor
---

The admin shows everything a return or complaint holds (#3791). The case page has the reason, the description and the serial number under each product, and names the customer and the organization, as links for an administrator who may open them. The *Customer* and *Organization* columns of the returns list are filled. `ReturnCaseDetail` has two new optional members for this, `customer` (`id`, `name`) and `organization` (`id`, `name`, `hasPage`), in the admin's view only; `customerName` and `organizationName` of `AdminReturnRow` are no longer always `null` for a customer with an account.
