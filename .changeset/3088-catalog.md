---
'@endora-commerce/mod-catalog': minor
---

Page Builder blocks and e-mails that name a category by its Global key keep the category after the key changes. The catalog records the earlier key with every change — in the editor, through the API, by an import or an integration — and the category tree lists it in `formerSlugs`; `filter[category]` accepts it. A key that a category has now always wins, and deleting a category removes its earlier keys. The earlier key is not an address: what the storefront answers there does not change. Adds the table `category_former_slugs`, filled once from the audit log; keys changed earlier by a categories file are not covered.
