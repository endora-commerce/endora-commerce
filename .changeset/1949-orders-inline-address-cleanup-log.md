---
"@endora-commerce/mod-orders": patch
---

An admin-created order now logs a failed cleanup of the inline addresses it wrote to the
Organization's address book (issue #1949). When the order is refused, every inline address the
request saved is removed again; after a placed order, the one-time addresses are removed. A
removal that fails is still tolerated, and is now a structured warning on the module's logger:
`{ organizationId, addressId, reason, error }`, where `reason` is `order_refused` or
`one_time_address`. A switched-off `addresses` module still reaches the caller unchanged and is not
logged. `OrderCreationAdminService` gains an optional trailing constructor parameter,
`log?: PlatformLogger`; without it the failure is tolerated and not reported, as before. No route,
response, setting, permission or migration changes.
