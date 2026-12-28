---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-customers": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-quick-order": minor
"@endora-commerce/demo-composition": minor
"@endora-commerce/platform": minor
---

**Breaking.** The personal address book of `customers` is removed (release 2 of 2, issue #762). Every customer has one address book, their Organization's, served by `organizations` at `/api/v1/organizations/mine/addresses`.

- `@endora-commerce/contracts`: `customerAddressSchema`, the type `CustomerAddress`, `CUSTOMER_ADDRESS_AUDIT_KEEP_KEYS` and the error code `CUSTOMER_ADDRESS_BOOK_RETIRED` are removed. `customerAddressBookSchema` is `{ organization }`: the `personal` key is gone. `updateCustomerDefaultsRequestSchema` is strict and holds only `paymentMethodId` and `deliveryMethodId`, so a body with `billingAddressId`, `shippingAddressId` or any other key fails to parse.
- `@endora-commerce/mod-customers`: the migration `20261227T163343_customers_drop_customer_addresses` drops `customer_addresses`. It refuses while any live row is left, a row the release-1 job refused included, names both counts and the 0.118.0 upgrade note, and changes nothing. An instance older than 0.110.0 must first run one of 0.110.0 to 0.117.0 with `customers` switched on until the job has finished. The former `/api/v1/me/customer/addresses` routes and `POST /api/v1/admin/customers/:id/addresses` answer `404`. `GET /api/v1/admin/customers/:id/addresses` answers `{ organization }`. `PUT /api/v1/me/customer/defaults` with an address field answers `400 VALIDATION_FAILED`. The entity `CustomerAddress` is gone and `entities` is empty. At boot, a process that runs workers removes the `customers.address-book-retirement` queue from Redis. Audit entries about the removed rows stay readable.
- `@endora-commerce/mod-orders` and `@endora-commerce/mod-quick-order`: the admin order-create page and the default-preferences panel read the customer's Organization book only.
- `@endora-commerce/demo-composition`: the demo reset no longer deletes from `customer_addresses`.
- `@endora-commerce/platform`: a comment only.
