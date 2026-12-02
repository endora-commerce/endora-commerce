---
'@endora-commerce/mod-catalog': patch
---

Restore the product create form at `/catalog/products/new` (issue #2134). Since D-221 that URL is a static route of its own with no `:id`, and the product editor recognised the create form only by the id `new`, so the page rendered blank and operators could not create a product from the admin. The editor now opens the create form when the route carries no id as well.
