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

These answers say something else than before:

- `GET /api/v1/admin/catalog/bulk-operations` names the `limit` (1 to 100) and the `offset` it used, not the ones it was
  asked for.
- `GET /api/v1/admin/catalog/products` names `page: 0` for a `page` that is no number, and no longer `null`.
- An attribute option comes back as it is stored: a `sortOrder` of `"7"` as `7` and of `1.5` as `2`, an `isDefault` of `0`
  as `false`.
- An unknown `kind` of product link is refused with `details[0].path` `kind`, which was empty.

`isDefault` of an attribute option is read alike when the option is added and when it is changed: `true`, `1`, `"true"`
and `"1"` make it the default, `false`, `0`, `"false"` and `"0"` do not. Until now a new option with `"false"` or `"0"`
became the default, and a change with any of the texts or with `1` failed.
