---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-search": patch
---

Categories announce their creation and deletion. The category create (the admin `POST …/categories` and `catalogCategoryCommandPort.create`) emits `category.created.v1`, and the category delete (the admin `DELETE …/categories/:id` and `catalogCategoryCommandPort.delete`) emits `category.deleted.v1`, each on commit with the category id as `categoryId`. Their payload schemas are the new `categoryCreatedEventSchema` and `categoryDeletedEventSchema` (types `CategoryCreatedEvent`, `CategoryDeletedEvent`) in `@endora-commerce/contracts`. Both events flush the storefront's `catalog:categories` cache, so a created or deleted category reaches the navigation at once; on `category.deleted.v1`, `mod-search` re-indexes the products of the deleted category (issue #1971).

`CatalogCategoryReadPort.listAssignmentsForProducts(ids, { activeOnly: true })` now also leaves out assignments to a soft-deleted category, so a re-indexed product no longer carries a deleted category's slug.

A new category is bound to the default sales channel inside the create's own transaction rather than after it commits: a create that fails leaves no category, no channel membership and no record of the membership in the change history, and repeating it with the same slug succeeds instead of answering `409 CATEGORY_SLUG_TAKEN` (issue #1970).

Scoped product writes (`catalogProductCommandPort.applyScopedValues`, the admin scoped-values save, the product scopes write, URL-key writes and the completeness gate) issue their reads on the transaction's connection one at a time instead of concurrently, so they no longer depend on the database driver to queue statements that share one connection; pg 8.20 warns about concurrent queries on one client and pg 9 refuses them (issue #1634).
