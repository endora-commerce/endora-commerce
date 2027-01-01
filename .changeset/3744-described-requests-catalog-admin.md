---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
---

The API description lists what ten catalogue requests of the admin API accept (issue #3744): the product list and one
product, its links, its gallery and its attribute set preview, the bulk operations, the attributes by flag, the preview of
a scope change, and the two writes of one attribute option. Each of them now has a schema in `@endora-commerce/contracts`.

A request accepted until now is still accepted. Values that made one of these requests fail with `500 INTERNAL` are now
refused with `400 VALIDATION_FAILED`: a repeated text filter, a page size that is no number and a page past the largest
safe integer on the product list, an offset past it on the bulk operations, a `targetSetId` that is no id, and an
attribute option whose `value`, `labelDefault`, `isDefault` or `sortOrder` cannot be stored.

`GET /api/v1/admin/catalog/bulk-operations` names the `limit` it used, from 1 to 100, and no longer the one it was asked
for. An attribute option that is written with a `sortOrder` of `"7"` or `1.5` comes back with the number that is stored.
