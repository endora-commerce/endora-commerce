---
"@endora-commerce/mod-catalog": minor
---

`@endora-commerce/mod-catalog`'s attachment types answer a restricted administrator over the products they may see (`specs/202-product-visibility-rules/` FR-031): `usageCount` in `GET /api/v1/admin/catalog/attachment-types` and in the `PATCH /api/v1/admin/catalog/attachment-types/:id` answer counts the attachments of visible products only, and the delete refused because attachments still use the type (`409 ATTACHMENT_TYPE_IN_USE`) — still refused while any product, hidden ones included, uses it — carries no count in its message and no `details`. The platform administrator, unrestricted roles and everyone while `product_visibility_rules` is off keep today's answers. `AttachmentService.listTypesCounting(visible)` is added for the admin list (`listTypes()`, the `CatalogAttachmentPort` read, still counts every product); `updateType` takes the visibility clause and `deleteType` whether to disclose the count.
